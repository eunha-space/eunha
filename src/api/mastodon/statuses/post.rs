//! Creating statuses: `POST /api/v1/statuses`, including multipart/form
//! parsing, poll/media/quote assembly, scheduling, and federation.
//!
//! Mastodon: app/controllers/api/v1/statuses_controller.rb
//! Mastodon: app/services/post_status_service.rb
//! Mastodon: app/services/process_mentions_service.rb
//! Mastodon: app/services/process_hashtags_service.rb

use super::*;
use crate::{
    db::{lookup, models::quote_policy::ForAccount},
    statuses::post::{
        process_status, promote_spoiler_text, quote_policy_for, validate_media, PostError, Posting,
    },
};

// ── POST /api/v1/statuses ──────────────────────────────────────────────────

pub async fn post_status(
    state: AppState,
    Extension(ResolvedInstance(_instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    request: axum::extract::Request,
) -> AppResult<axum::response::Response> {
    auth.require_scope("write:statuses")?;

    // Capture the Idempotency-Key header before the request body is consumed.
    let idempotency_key = request
        .headers()
        .get("Idempotency-Key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let form = match extract_post_status_form(request).await {
        Ok(form) => form,
        Err(rejection) => return Ok(*rejection),
    };
    create(state, auth, form, idempotency_key).await
}

/// Makes the post `form` describes, and answers with it.
pub async fn create(
    state: AppState,
    auth: AuthenticatedUser,
    form: PostStatusForm,
    idempotency_key: Option<String>,
) -> AppResult<axum::response::Response> {
    use axum::response::IntoResponse;
    let account = fetch_account(&state, auth.account_id).await?;

    // `set_thread`: the post replied to, which the poster must be able to
    // see (`authorize(@thread, :show?)`); one that is not there, or that
    // they may not see, is a 404 of its own.
    if let Some(parent) = form.in_reply_to_id.as_deref().filter(|id| !blank(id)) {
        find_thread(&state, auth.account_id, parent).await?;
    }
    // `set_quoted_status` and `quote_approval_policy`: the controller's,
    // which run before the service, for a scheduled post as for any other.
    let quoted = match form.quoted_status_id.as_deref() {
        Some(qid) => Some(find_quotable(&state, &account, qid).await?),
        None => None,
    };
    let quote_policy = requested_quote_policy(&state, account.id, &form).await?;

    // `preprocess_attributes!`'s `@scheduled_at`, `String#to_datetime`: a
    // time without a zone is UTC, a blank one none, and one that does not
    // parse raises `ArgumentError`, turned into a bare `RecordInvalid`. A
    // time in the past is ignored, and the status posts now. Whether the
    // request schedules is decided before `with_idempotency`, which looks
    // its duplicate up by it.
    let scheduled_at = match form.scheduled_at.as_deref().filter(|s| !blank(s)) {
        Some(s) => {
            let t = crate::federation::date_time::to_datetime(s)
                .ok_or_else(|| AppError::Unprocessable("Record invalid".into()))?;
            (t > chrono::Utc::now().naive_utc()).then_some(t)
        }
        None => None,
    };

    // `with_idempotency`: under `with_redis_lock`, a key already recorded
    // answers with what it recorded, so that a request sent twice at once does
    // not post twice. The lock is released once the key is recorded below.
    let idempotency_key = idempotency_key.filter(|k| !k.trim().is_empty());
    let idempotency_lock = match idempotency_key.as_deref() {
        Some(ik) => {
            let lock = crate::redis::lock::try_acquire_lockable(
                &state,
                &format!("idempotency:lock:status:{}:{ik}", account.id),
                crate::redis::lock::DEFAULT_TTL_MS,
            )
            .await
            .ok_or_else(|| {
                AppError::ServiceUnavailable(
                    "There was a temporary problem serving your request, please try again".into(),
                )
            })?;
            if let Some(existing_id) = idempotency_duplicate(&state, account.id, ik).await {
                return replay_idempotent(
                    &state,
                    &auth,
                    &account,
                    existing_id,
                    scheduled_at.is_some(),
                )
                .await;
            }
            Some(lock)
        }
        None => None,
    };

    // `validate_media!`, the first thing `with_idempotency` runs, before the
    // status is built or scheduled.
    let parsed_media_ids =
        validate_media(&state, account.id, form.media_ids.as_deref(), None).await?;

    // Handle scheduled statuses. Mastodon's PostStatusService ignores a
    // scheduled_at in the past (posts immediately); otherwise ScheduledStatus
    // must be at least MINIMUM_OFFSET (5 min) in the future and is bounded by
    // total (300) and daily (25) per-account limits.
    if let Some(scheduled_at) = scheduled_at {
        if form.chat_name.is_some() {
            return Err(AppError::Unprocessable(
                "A message that renames a chat cannot be scheduled".into(),
            ));
        }
        crate::accounts::protected::check(&state.db, account.id, form.visibility.as_deref())
            .await?;
        // `schedule_status!`: the post it would be is validated
        // (`status_for_validation.valid?`), and one that is not valid is a
        // bare `RecordInvalid`.
        let (text, spoiler_text) = promote_spoiler_text(&form, quoted.is_some());
        let poll_options = form
            .poll
            .as_ref()
            .map(|p| (prepare_poll_options(&p.options), p.expires_in));
        let errors = status_errors(
            &state,
            &text,
            &spoiler_text,
            !parsed_media_ids.is_empty() || quoted.is_some(),
            poll_options
                .as_ref()
                .map(|(options, expires_in)| (options.as_slice(), *expires_in)),
        )
        .await?;
        if !errors.is_empty() {
            return Err(AppError::Unprocessable("Record invalid".into()));
        }
        let now = chrono::Utc::now().naive_utc();
        if scheduled_at <= now + chrono::Duration::minutes(5) {
            return Err(AppError::Unprocessable(
                "Validation failed: Scheduled date must be in the future".into(),
            ));
        }
        let total = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM scheduled_statuses WHERE account_id = $1",
            account.id,
        )
        .fetch_one(&state.db)
        .await?
        .unwrap_or(0);
        if total >= 300 {
            return Err(AppError::Unprocessable(
                "Validation failed: Total number of scheduled statuses exceeded".into(),
            ));
        }
        let daily = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM scheduled_statuses WHERE account_id = $1 AND scheduled_at::date = $2",
            account.id,
            scheduled_at.date(),
        )
        .fetch_one(&state.db)
        .await?
        .unwrap_or(0);
        if daily >= 25 {
            return Err(AppError::Unprocessable(
                "Validation failed: Daily number of scheduled statuses exceeded".into(),
            ));
        }
        // The post replied to, which `set_thread` found, kept by its id
        // (`thread&.id`).
        let in_reply_to = form
            .in_reply_to_id
            .as_deref()
            .and_then(|id| id.trim().parse::<i64>().ok());
        // `scheduled_options`: the options as the controller passed them —
        // so a spoiler never given stays `null` — and the publishing worker
        // promotes a lone spoiler to the text as posting now would.
        let mut params = serde_json::json!({
            "text": form.status,
            "visibility": form.visibility,
            "spoiler_text": form.spoiler_text,
            "sensitive": form.sensitive,
            "language": form.language,
            "in_reply_to_id": in_reply_to,
            "media_ids": form.media_ids,
            // `scheduled_options`: the quoted post by its id, the policy as
            // the controller made it, the application by its id.
            "quoted_status_id": quoted.as_ref().map(|q| q.id),
            "quote_approval_policy": quote_policy,
            "application_id": auth.application_id,
            "allowed_mentions": form.allowed_mentions,
            "poll": form.poll.as_ref().map(|p| serde_json::json!({
                "options": p.options,
                "expires_in": p.expires_in,
                "multiple": p.multiple,
                "hide_totals": p.hide_totals,
            })),
            // Cleared for the post the schedule will become, which is
            // neither scheduled again nor rate limited.
            "scheduled_at": null,
            "idempotency": null,
            "with_rate_limit": false,
        });
        if let Some(only) = &form.only_mention {
            params["only_mention"] = serde_json::json!(only);
        }
        // `scheduled_statuses.create!(media_attachments: @media, …)` in one
        // transaction: the uploads are the scheduled status's until it is
        // published, and `REST::ScheduledStatusSerializer` shows them.
        let mut tx = state.db.begin().await?;
        let scheduled_id = sqlx::query_scalar!(
            r#"INSERT INTO scheduled_statuses (account_id, scheduled_at, params)
               VALUES ($1, $2, $3)
               RETURNING id"#,
            account.id,
            scheduled_at,
            params,
        )
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query!(
            "UPDATE media_attachments SET scheduled_status_id = $1, updated_at = now()
             WHERE id = ANY($2) AND account_id = $3",
            scheduled_id,
            &parsed_media_ids,
            account.id,
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        state
            .queues
            .raise(crate::jobs::background::Wake::ScheduledStatuses);
        let resp = crate::api::mastodon::scheduled_statuses::load(&state, account.id, scheduled_id)
            .await?
            .ok_or(AppError::NotFound)?;
        record_idempotency(&state, account.id, idempotency_key.as_deref(), scheduled_id).await;
        if let Some(lock) = idempotency_lock {
            lock.release().await;
        }
        // `render json: @status` with no status: 200, as for a status.
        return Ok((axum::http::StatusCode::OK, Json(resp)).into_response());
    }

    let status_id = crate::db::snowflake::next_id();
    let status = match process_status(
        &state,
        Posting {
            account: &account,
            application_id: auth.application_id,
            form: &form,
            media_ids: parsed_media_ids,
            quoted,
            quote_policy,
            status_id,
        },
    )
    .await
    {
        Ok(status) => status,
        Err(PostError::App(e)) => return Err(e),
        Err(PostError::UnexpectedMentions(body)) => {
            return Ok((axum::http::StatusCode::UNPROCESSABLE_ENTITY, Json(body)).into_response());
        }
    };

    // Load the application that created this status (for the author's view)
    let application = if let Some(app_id) = auth.application_id {
        sqlx::query!(
            "SELECT name, website FROM oauth_applications WHERE id = $1",
            app_id,
        )
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .map(|r| crate::entities::types::Application {
            name: r.name,
            website: r.website,
        })
    } else {
        None
    };

    let media = fetch_status_media(&state, status.id).await?;
    let viewer_ctx = build_viewer_context(&state, auth.account_id, status.id)
        .await
        .ok();
    let mut api_status = crate::entities::statuses::build_status_with_app(
        &state,
        &status,
        &account,
        media,
        None,
        viewer_ctx,
        application,
    )
    .await?;
    // `filtered`, as `REST::StatusSerializer` renders it for `current_user`.
    crate::entities::statuses::apply_filters(&state, auth.account_id, &status, &mut api_status)
        .await;

    // Record the idempotency key so a retried request replays this status.
    record_idempotency(&state, account.id, idempotency_key.as_deref(), status.id).await;
    // Released as the block `with_redis_lock` runs ends, so that a retry
    // right behind finds the key recorded rather than the lock held.
    if let Some(lock) = idempotency_lock {
        lock.release().await;
    }
    Ok((axum::http::StatusCode::OK, Json(api_status)).into_response())
}

/// `set_thread`: `Status.find(in_reply_to_id)` and `authorize(@thread,
/// :show?)`, a 404 with `statuses.errors.in_reply_not_found` when either
/// fails.
async fn find_thread(state: &AppState, viewer_id: i64, id: &str) -> AppResult<DbStatus> {
    let not_found = || {
        AppError::NotFoundMsg(
            "The post you are trying to reply to does not appear to exist.".into(),
        )
    };
    let id = id.trim().parse::<i64>().map_err(|_| not_found())?;
    let thread = lookup::status(&state.db, id).await?.ok_or_else(not_found)?;
    match check_status_visible(state, &thread, viewer_id).await {
        Ok(()) => Ok(thread),
        Err(AppError::NotFound) => Err(not_found()),
        Err(error) => Err(error),
    }
}

async fn find_quotable(state: &AppState, account: &Account, id: &str) -> AppResult<DbStatus> {
    let quoted_not_found = || {
        AppError::NotFoundMsg("The post you are trying to quote does not appear to exist.".into())
    };
    let qid = id.parse::<i64>().map_err(|_| quoted_not_found())?;
    let found = sqlx::query!(
        r#"SELECT COALESCE(s.reblog_of_id, s.id) AS "id!" FROM statuses s
           WHERE s.id = $1 AND s.deleted_at IS NULL"#,
        qid,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(quoted_not_found)?;
    let quoted = lookup::status(&state.db, found.id)
        .await?
        .ok_or_else(quoted_not_found)?;
    // Any public or unlisted post one can see may be quoted, whatever its
    // policy: it is as open to being linked.
    let public = matches!(
        quoted.visibility,
        crate::db::models::vis::PUBLIC | crate::db::models::vis::UNLISTED
    );
    match quote_policy_for(state, account, &quoted).await? {
        None => return Err(quoted_not_found()),
        Some(ForAccount::Denied) if !public => return Err(quoted_not_found()),
        Some(_) => {}
    }
    Ok(quoted)
}

/// `Api::InteractionPoliciesConcern#quote_approval_policy`: the policy asked
/// for, or the user's default, as its bits; anything else is refused.
async fn requested_quote_policy(
    state: &AppState,
    account_id: i64,
    form: &PostStatusForm,
) -> AppResult<i32> {
    let requested = match form
        .quote_approval_policy
        .as_deref()
        .filter(|p| !p.is_empty())
    {
        Some(policy) => policy.to_owned(),
        None => {
            crate::accounts::preferences::user_defaults(state, account_id)
                .await
                .quote_policy
        }
    };
    // `raise ActiveRecord::RecordInvalid`, with no record to name.
    crate::db::models::quote_policy::from_api(&requested)
        .ok_or_else(|| AppError::Unprocessable("Record invalid".into()))
}

/// `PostStatusService#idempotency_key`.
fn idempotency_redis_key(state: &AppState, account_id: i64, key: &str) -> String {
    state
        .redis_keys
        .key(format!("idempotency:status:{account_id}:{key}"))
}

/// `idempotency_duplicate?`: the id a request with this key already created.
async fn idempotency_duplicate(state: &AppState, account_id: i64, key: &str) -> Option<i64> {
    use redis::AsyncCommands;
    let mut redis = state.redis_coordination.clone();
    let id: Option<String> = redis
        .get(idempotency_redis_key(state, account_id, key))
        .await
        .ok()
        .flatten();
    id.and_then(|id| id.parse().ok())
}

/// `redis.setex(idempotency_key, 3_600, @status.id)`, for a status or a
/// scheduled status alike.
async fn record_idempotency(state: &AppState, account_id: i64, key: Option<&str>, id: i64) {
    use redis::AsyncCommands;
    let Some(key) = key else {
        return;
    };
    let mut redis = state.redis_coordination.clone();
    let _: redis::RedisResult<()> = redis
        .set_ex(idempotency_redis_key(state, account_id, key), id, 3_600)
        .await;
}

/// `raise IdempotencyError, idempotency_duplicate`: what the first request
/// created, looked up as this request would have created it — among the
/// account's scheduled statuses when it schedules, among its statuses
/// otherwise. `find` raises when it is not there, which is a 404.
async fn replay_idempotent(
    state: &AppState,
    auth: &AuthenticatedUser,
    account: &Account,
    id: i64,
    scheduled: bool,
) -> AppResult<axum::response::Response> {
    use axum::response::IntoResponse;
    if scheduled {
        let scheduled_status =
            crate::api::mastodon::scheduled_statuses::load(state, account.id, id)
                .await?
                .ok_or(AppError::NotFound)?;
        return Ok((axum::http::StatusCode::OK, Json(scheduled_status)).into_response());
    }
    let status = sqlx::query_as!(
        DbStatus,
        "SELECT
         id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url, sensitive,
         visibility, spoiler_text, reply, language, conversation_id, local, account_id,
         application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at, trendable,
         ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         FROM statuses WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL",
        id,
        account.id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let media = fetch_status_media(state, status.id).await?;
    let viewer_ctx = build_viewer_context(state, auth.account_id, status.id)
        .await
        .ok();
    let mut api_status = crate::entities::statuses::build_status_with_app(
        state, &status, account, media, None, viewer_ctx, None,
    )
    .await?;
    crate::entities::statuses::apply_filters(state, auth.account_id, &status, &mut api_status)
        .await;
    Ok((axum::http::StatusCode::OK, Json(api_status)).into_response())
}

/// `status_params`: the query string and the body, JSON, form-encoded or
/// multipart, read as Rails reads them (`media_ids[]`, `poll[options][]`,
/// `sensitive=1`, `"expires_in": "300"`).
async fn extract_post_status_form(
    request: axum::extract::Request,
) -> Result<PostStatusForm, Box<axum::response::Response>> {
    use axum::response::IntoResponse;
    let crate::http::extractors::NestedParams(params) =
        crate::http::extractors::NestedParams::from_request(request, &())
            .await
            .map_err(Box::new)?;
    serde_json::from_value(params)
        .map_err(|e| Box::new(AppError::Unprocessable(e.to_string()).into_response()))
}

// ── GET /api/v1/statuses/:id ───────────────────────────────────────────────
