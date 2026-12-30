//! What a reader does with a post: favouriting, boosting, bookmarking, pinning
//! and muting it, and who else has.
//!
//! Mastodon: app/controllers/api/v1/statuses/bookmarks_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/favourites_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/favourited_by_accounts_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/reblogs_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/reblogged_by_accounts_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/pins_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/mutes_controller.rb
//! Mastodon: app/services/reblog_service.rb

use crate::{
    accounts::find::fetch_account,
    db::{
        lookup,
        models::{Account, Status as DbStatus},
    },
    entities::{
        accounts::batch_accounts_to_api,
        statuses::{
            apply_filters, build_status, build_viewer_context, fetch_reblog_data,
            fetch_status_media, serialize_status_for_viewer,
        },
        types::{PaginationParams, Status},
    },
    error::{AppError, AppResult},
    http::extractors::rails,
    http::middleware::AuthenticatedUser,
    push,
    state::AppState,
    statuses::{
        favourites::{favourite, unfavourite},
        protected_interactions::{self, Audience},
        visibility::{check_status_visible, fetch_status_with_account},
    },
};
use axum::{
    extract::{Extension, Path, Query},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

// ── POST /api/v1/statuses/:id/favourite ───────────────────────────────────

pub async fn favourite_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:favourites")?;
    let (s, _) = fetch_status_with_account(&state, id).await?;
    check_status_visible(&state, &s, auth.account_id).await?;
    favourite(&state, auth.account_id, id, None).await?;
    let (status, _) = fetch_status_with_account(&state, id).await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── POST /api/v1/statuses/:id/unfavourite ─────────────────────────────────

pub async fn unfavourite_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:favourites")?;
    let (s, _) = fetch_status_with_account(&state, id).await?;
    check_status_visible(&state, &s, auth.account_id).await?;
    unfavourite(&state, auth.account_id, id).await?;
    let (status, _) = fetch_status_with_account(&state, id).await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── POST /api/v1/statuses/:id/reblog ──────────────────────────────────────

#[derive(Debug, Deserialize, Default)]
pub struct ReblogForm {
    #[serde(default, deserialize_with = "rails::opt_string")]
    pub visibility: Option<String>,
}

pub async fn reblog_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<ReblogForm>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:statuses")?;
    let (fetched, _) = fetch_status_with_account(&state, id).await?;
    // If this is itself a reblog, boost the original instead
    let original_id = fetched.reblog_of_id.unwrap_or(id);
    let original = if original_id != id {
        let (o, _) = fetch_status_with_account(&state, original_id).await?;
        o
    } else {
        fetched
    };
    // visibility check: 404 if not visible, 403 if visible but not rebloggable
    check_status_visible(&state, &original, auth.account_id).await?;
    // direct messages are never rebloggable; private statuses only by their author
    if matches!(
        original.visibility,
        crate::db::models::vis::DIRECT | crate::db::models::vis::LIMITED
    ) || (original.visibility == crate::db::models::vis::PRIVATE
        && original.account_id != auth.account_id)
    {
        return Err(AppError::Forbidden);
    }

    // Reject an unrecognized requested visibility rather than coercing to direct.
    if let Some(v) = form.visibility.as_deref() {
        if !matches!(v, "public" | "unlisted" | "private" | "direct") {
            return Err(AppError::Unprocessable(format!(
                "Validation failed: Visibility is not included in the list: {v}"
            )));
        }
    }

    crate::accounts::protected::check(&state.db, auth.account_id, form.visibility.as_deref())
        .await?;

    let boost_account = fetch_account(&state, auth.account_id).await?;

    // Determine visibility: hidden originals keep their own visibility;
    // otherwise use the requested visibility or fall back to the user's default.
    let boost_visibility = if matches!(
        original.visibility,
        crate::db::models::vis::PRIVATE
            | crate::db::models::vis::DIRECT
            | crate::db::models::vis::LIMITED
    ) {
        // Hidden originals keep their own visibility (Mastodon: reblogged_status.hidden?).
        original.visibility
    } else {
        match form.visibility.as_deref() {
            Some(v) => crate::db::models::vis::from_str(v),
            // Mastodon falls back to the booster's default posting privacy.
            None => {
                let defaults =
                    crate::accounts::preferences::user_defaults(&state, auth.account_id).await;
                crate::db::models::vis::from_str(&defaults.privacy)
            }
        }
    };

    // `ReblogsController#create`: `ReblogService` under
    // `with_redis_lock("reblog:<account>:<status>")`, which, held by another,
    // raises `RaceConditionError`.
    let lock = crate::redis::lock::try_acquire_lockable(
        &state,
        &format!("reblog:{}:{id}", auth.account_id),
        crate::redis::lock::DEFAULT_TTL_MS,
    )
    .await
    .ok_or_else(|| {
        AppError::ServiceUnavailable(
            "There was a temporary problem serving your request, please try again".into(),
        )
    })?;
    let result: AppResult<Json<Status>> = async {
    // Idempotent: if already reblogged, return the existing boost
    let existing = sqlx::query_as!(
        DbStatus,
        "SELECT
         id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url, sensitive,
         visibility, spoiler_text, reply, language, conversation_id, local, account_id,
         application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at, trendable,
         ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         FROM statuses WHERE account_id = $1 AND reblog_of_id = $2 AND deleted_at IS NULL",
        auth.account_id,
        original_id,
    )
    .fetch_optional(&state.db)
    .await?;
    if let Some(boost) = existing {
        let ctx = build_viewer_context(&state, auth.account_id, original_id).await?;
        let media = fetch_status_media(&state, boost.id).await?;
        let reblog = fetch_reblog_data(&state, &boost).await?;
        let mut api_boost =
            build_status(&state, &boost, &boost_account, media, reblog, Some(ctx)).await?;
        apply_filters(&state, auth.account_id, &boost, &mut api_boost).await;
        return Ok(Json(api_boost));
    }

    let audience =
        protected_interactions::audience(&state.db, auth.account_id, &original).await?;
    let boost_id = crate::db::snowflake::next_id();
    // `Status#store_uri`: a local boost's `uri` is `uri_for` it, the id of
    // its `Announce`.
    let boost_uri = crate::federation::tag::activity_uri(
        state.instance.web_domain(),
        boost_account.id,
        boost_account.id_scheme,
        &boost_account.username,
        boost_id,
    );
    let mut tx = state.db.begin().await?;
    let boost = sqlx::query_as!(
        DbStatus,
        r#"INSERT INTO statuses (id, account_id, text, visibility, reblog_of_id, local, uri, created_at, updated_at)
           VALUES ($1,$2,'',$3,$4, true, $5, now(), now())
           RETURNING
             id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
             sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
             account_id, application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at,
             trendable, ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         "#,
        boost_id,
        auth.account_id,
        boost_visibility,
        original_id,
        boost_uri,
    )
    .fetch_one(&mut *tx)
    .await?;
    protected_interactions::record_reblog(&mut tx, boost.id, audience).await?;
    tx.commit().await?;
    // `set_conversation`: a boost starts a conversation of its own.
    crate::statuses::conversation::assign(&state.db, boost.id).await?;

    if audience == Audience::Open {
    sqlx::query!(
        r#"INSERT INTO status_stats (status_id, reblogs_count, created_at, updated_at)
           VALUES ($1, 1, now(), now())
           ON CONFLICT (status_id) DO UPDATE
             SET reblogs_count = status_stats.reblogs_count + 1,
                 untrusted_reblogs_count = CASE
                   WHEN status_stats.untrusted_reblogs_count IS NULL
                     OR EXISTS (SELECT 1 FROM statuses WHERE id = $1 AND (COALESCE(local, false) OR uri IS NULL))
                   THEN status_stats.untrusted_reblogs_count
                   ELSE LEAST(GREATEST(status_stats.untrusted_reblogs_count + 1, 0), 100000000) END,
                 updated_at = now()"#,
        original_id
    )
    .execute(&state.db)
    .await?;
    }

    // A boost is a status of the booster's, counted like any other.
    if let Err(e) = crate::accounts::counters::on_status_created(
        &state.db,
        auth.account_id,
        boost.visibility,
        None,
        boost.created_at,
    )
    .await
    {
        tracing::error!(error = %e, "failed to count a boost");
    }
    // `update_index('statuses', :proper)`: the boosted post, which the booster
    // may now search.
    crate::search::elasticsearch::indexing::status(&state, original_id).await;
    crate::search::elasticsearch::indexing::account(&state, auth.account_id).await;

    // `ReblogService`: `Trends.register!`.
    if audience == Audience::Open {
        crate::trends::register(&state, boost.id).await;
    }
    // `Status#update_statistics` for the boost, and `ReblogService#increment_statistics`.
    crate::monitoring::activity_tracker::local_status_created(&state, boost.visibility).await;
    crate::monitoring::activity_tracker::increment(&state, crate::monitoring::activity_tracker::INTERACTIONS).await;
    crate::fasp::events::status_created(&state, boost.id).await;

    // Notify original author
    if audience.tells_author() {
        push::create_and_push(
            &state,
            original.account_id,
            auth.account_id,
            "reblog",
            Some(original_id),
        )
        .await;
    }

    // Build viewer context against the ORIGINAL so the nested reblog object
    // carries correct favourited/bookmarked/reblogged flags for the iOS client.
    let ctx = build_viewer_context(&state, auth.account_id, original_id).await?;
    let media = fetch_status_media(&state, boost.id).await?;
    let reblog = fetch_reblog_data(&state, &boost).await?;
    let mut api_boost =
        build_status(&state, &boost, &boost_account, media, reblog, Some(ctx)).await?;
    // `filtered`, of the boost and of the post it boosts, as
    // `REST::StatusSerializer` renders them for `current_user`.
    apply_filters(&state, auth.account_id, &boost, &mut api_boost).await;

    // Fan the boost into followers' home feeds (mirrors the post path) so it
    // appears immediately, not only after a feed repopulate, then stream it
    // (`DistributionWorker`).
    crate::feed::distribute_later(&state, boost.id).await;

    // Send Announce activity to followers and original status author (if remote)
    if crate::federation::keypair::has_signing_key(&state, boost_account.id)
        .await
        .unwrap_or(false)
    {
        let actor_url =
            crate::federation::tag::account_uri_of(state.instance.web_domain(), &boost_account);
        // `ActivityPub::AnnounceNoteSerializer`, as the outbox serves it: the
        // id `TagManager#activity_uri_for` names, addressed by `#to` and
        // `#cc`, and the booster's own followers-only post inline.
        let announce = crate::portability::backup::announce_note(
            &state,
            &boost_account,
            boost.id,
            original_id,
            boost_visibility,
            boost.created_at,
            true,
        )
        .await?
        .map(crate::portability::backup::announce_document);
        let key_id = format!("{}#main-key", actor_url);

        // Reach the reblog audience (StatusReachFinder reblog branch): the
        // original author + the booster's followers + relays (public).
        use crate::db::models::vis;
        let inboxes = crate::federation::delivery::status_reach_inboxes(
            &state,
            boost.id,
            boost_account.id,
            None,
            matches!(boost_visibility, vis::PUBLIC | vis::UNLISTED),
            false,
            boost_visibility == vis::PUBLIC,
            matches!(boost_visibility, vis::PUBLIC | vis::UNLISTED | vis::PRIVATE),
            audience.tells_author().then_some(original.account_id),
            &[],
        )
        .await
        .unwrap_or_default();
        let inboxes = if audience.tells_author() {
            inboxes
        } else {
            protected_interactions::without_server_of(
                &state.db,
                original.account_id,
                boost_account.id,
                inboxes,
            )
            .await?
        };
        if let Some(announce) = announce.filter(|_| !inboxes.is_empty()) {
            let signed = crate::federation::delivery::LinkedData::for_status(
                matches!(boost_visibility, vis::PUBLIC | vis::UNLISTED),
                crate::federation::delivery::LinkedData::UnlessAuthorizedFetch,
            );
            let synchronize = crate::federation::followers_synchronization::synchronizes(
                &state,
                boost_account.id,
                boost_visibility,
            )
            .await;
            if let Err(e) = crate::federation::delivery::deliver_status_to_inboxes(
                &state,
                announce,
                inboxes,
                key_id,
                signed,
                synchronize,
            )
            .await
            {
                tracing::warn!(error = %e, "failed to enqueue Announce delivery");
            }
        }
    }

    Ok(Json(api_boost))
    }
    .await;
    lock.release().await;
    result
}

// ── POST /api/v1/statuses/:id/unreblog ────────────────────────────────────

pub async fn unreblog_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:statuses")?;
    let (status_raw, _) = fetch_status_with_account(&state, id).await?;

    // Accept both the original status ID and the reblog's own ID.
    // When iOS sends the reblog wrapper's ID, resolve it to the original.
    let original_id = status_raw.reblog_of_id.unwrap_or(id);

    // `current_account.statuses.find_by(reblog_of_id:)`.
    let boost_id = sqlx::query_scalar!(
        "SELECT id FROM statuses WHERE account_id = $1 AND reblog_of_id = $2 AND deleted_at IS NULL",
        auth.account_id,
        original_id
    )
    .fetch_optional(&state.db)
    .await?;
    // `ReblogsController#destroy`: one's own boost goes whoever may see the
    // post now; without one, the post is shown only if `show?` allows it.
    if boost_id.is_none() {
        check_status_visible(&state, &status_raw, auth.account_id).await?;
    }

    let (original, _) = fetch_status_with_account(&state, original_id).await?;
    let mut rendered = serialize_status_for_viewer(&state, &original, auth.account_id).await?;
    if let Some(boost_id) = boost_id {
        // `count = [@reblog.reblogs_count - 1, 0].max`, then `@status.discard`
        // and `RemovalWorker`.
        let count = (rendered.reblogs_count - 1).max(0);
        crate::statuses::remove::discard(&state, boost_id).await?;
        crate::statuses::remove::call(
            &state,
            boost_id,
            crate::statuses::remove::Options::default(),
        )
        .await?;
        rendered = serialize_status_for_viewer(&state, &original, auth.account_id).await?;
        rendered.reblogs_count = count;
        rendered.reblogged = Some(false);
    }
    Ok(Json(rendered))
}

// ── POST /api/v1/statuses/:id/bookmark ────────────────────────────────────

pub async fn bookmark_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:bookmarks")?;
    let (s, _) = fetch_status_with_account(&state, id).await?;
    check_status_visible(&state, &s, auth.account_id).await?;

    sqlx::query!(
        "INSERT INTO bookmarks (account_id, status_id, created_at, updated_at) VALUES ($1, $2, now(), now()) ON CONFLICT DO NOTHING",
        auth.account_id, id
    )
    .execute(&state.db)
    .await?;
    // `Bookmark`'s `update_index('statuses', :status)`.
    crate::search::elasticsearch::indexing::status_interaction(&state, id).await;

    let (status, _) = fetch_status_with_account(&state, id).await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── POST /api/v1/statuses/:id/unbookmark ──────────────────────────────────

pub async fn unbookmark_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:bookmarks")?;
    let (s, _) = fetch_status_with_account(&state, id).await?;
    check_status_visible(&state, &s, auth.account_id).await?;

    let unbookmarked = sqlx::query!(
        "DELETE FROM bookmarks WHERE account_id = $1 AND status_id = $2",
        auth.account_id,
        id
    )
    .execute(&state.db)
    .await?;
    if unbookmarked.rows_affected() > 0 {
        crate::statuses::cleanup::invalidate_cleanup_info(
            &state,
            auth.account_id,
            id,
            crate::statuses::cleanup::Undone::Unbookmark,
        )
        .await;
    }
    crate::search::elasticsearch::indexing::status_interaction(&state, id).await;

    let (status, _) = fetch_status_with_account(&state, id).await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── POST /api/v1/statuses/:id/pin ─────────────────────────────────────────

/// Federate an `Add`/`Remove` of a status to/from the actor's featured (pinned)
/// collection, delivered to followers (Mastodon PinsController). No-op for
/// remote authors or accounts without a signing key.
pub(crate) async fn federate_pin_change(
    state: &AppState,
    account: &Account,
    status: &DbStatus,
    is_add: bool,
) {
    if account.domain.is_some()
        || !crate::federation::keypair::has_signing_key(state, account.id)
            .await
            .unwrap_or(false)
    {
        return;
    }
    let Some(status_uri) = status.uri.clone().filter(|s| !s.is_empty()) else {
        return;
    };
    let domain = &state.instance.web_domain();
    let actor_url = crate::federation::tag::account_uri_of(domain, account);
    let target = format!("{actor_url}/collections/featured");
    let activity = if is_add {
        crate::federation::activity::add_to_collection(&actor_url, &status_uri, &target)
    } else {
        crate::federation::activity::remove_from_collection(&actor_url, &status_uri, &target)
    };
    let key_id = format!("{actor_url}#main-key");
    if let Err(e) =
        crate::federation::delivery::fanout_to_followers(state, activity, account.id, key_id).await
    {
        tracing::warn!(error = %e, "failed to enqueue pin Add/Remove delivery");
    }
}

pub async fn pin_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:accounts")?;
    let (status, account) = fetch_status_with_account(&state, id).await?;
    if status.account_id != auth.account_id {
        return Err(AppError::Unprocessable(
            "Validation failed: You can only pin your own statuses".into(),
        ));
    }
    if status.reblog_of_id.is_some() {
        return Err(AppError::Unprocessable(
            "Validation failed: Reblogs cannot be pinned".into(),
        ));
    }
    let pin_count = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM status_pins WHERE account_id = $1",
        auth.account_id
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(0);
    if pin_count >= 5 {
        return Err(AppError::Unprocessable(
            "Validation failed: You have already pinned the maximum number of statuses".into(),
        ));
    }
    let inserted = sqlx::query!(
        "INSERT INTO status_pins (account_id, status_id, created_at, updated_at) VALUES ($1, $2, now(), now()) ON CONFLICT DO NOTHING",
        auth.account_id, id
    )
    .execute(&state.db)
    .await?;
    if inserted.rows_affected() > 0 {
        federate_pin_change(&state, &account, &status, true).await;
    }
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── POST /api/v1/statuses/:id/unpin ───────────────────────────────────────

pub async fn unpin_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:accounts")?;
    let (status, account) = fetch_status_with_account(&state, id).await?;
    // `Statuses::BaseController#set_status`: `authorize @status, :show?`.
    check_status_visible(&state, &status, auth.account_id).await?;
    let deleted = sqlx::query!(
        "DELETE FROM status_pins WHERE account_id = $1 AND status_id = $2",
        auth.account_id,
        id
    )
    .execute(&state.db)
    .await?;
    if deleted.rows_affected() > 0 {
        crate::statuses::cleanup::invalidate_cleanup_info(
            &state,
            auth.account_id,
            id,
            crate::statuses::cleanup::Undone::Unpin,
        )
        .await;
        federate_pin_change(&state, &account, &status, false).await;
    }
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── POST /api/v1/statuses/:id/mute ────────────────────────────────────────

pub async fn mute_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:mutes")?;
    let (status, _) = fetch_status_with_account(&state, id).await?;
    // `authorize @status, :show?`, then the status's conversation, which
    // every status is given (`Mastodon::ValidationError` without one).
    check_status_visible(&state, &status, auth.account_id).await?;
    let cid = status
        .conversation_id
        .ok_or_else(|| AppError::Unprocessable("Validation failed".into()))?;
    sqlx::query!(
        "INSERT INTO conversation_mutes (account_id, conversation_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        auth.account_id, cid
    )
    .execute(&state.db)
    .await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── POST /api/v1/statuses/:id/unmute ──────────────────────────────────────

pub async fn unmute_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:mutes")?;
    let (status, _) = fetch_status_with_account(&state, id).await?;
    check_status_visible(&state, &status, auth.account_id).await?;
    let cid = status
        .conversation_id
        .ok_or_else(|| AppError::Unprocessable("Validation failed".into()))?;
    sqlx::query!(
        "DELETE FROM conversation_mutes WHERE account_id = $1 AND conversation_id = $2",
        auth.account_id,
        cid
    )
    .execute(&state.db)
    .await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

// ── GET /api/v1/statuses/:id/favourited_by ────────────────────────────────

pub async fn favourited_by(
    state: AppState,
    Path(id): Path<i64>,
    Query(pagination): Query<PaginationParams>,
    uri: Uri,
    req_headers: HeaderMap,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<impl IntoResponse> {
    let (status, _) = fetch_status_with_account(&state, id).await?;
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);
    if let Some(vid) = viewer_id {
        check_status_visible(&state, &status, vid).await?;
    } else if matches!(
        status.visibility,
        crate::db::models::vis::PRIVATE
            | crate::db::models::vis::DIRECT
            | crate::db::models::vis::LIMITED
    ) {
        return Err(AppError::NotFound);
    }

    let limit = pagination.limit_clamped(40, 80);
    let max_id = pagination
        .max_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let since_id = pagination
        .since_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let min_id = pagination
        .min_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());

    // Paginate by favourite.id (matching Mastodon's Favourite.paginate_by_max_id).
    // Those a remote post's server lists (`crate::federation::interactions`)
    // come after those known here, under ids below zero.
    let fav_rows: Vec<(i64, i64)> = sqlx::query_as(
        r#"SELECT f.id, f.account_id FROM (
               SELECT id, account_id FROM favourites WHERE status_id = $1
               UNION ALL
               SELECT -l.id, l.account_id FROM eunha.listed_interactions l
               WHERE l.status_id = $1 AND l.kind = 'like'
                 AND NOT EXISTS (SELECT 1 FROM favourites known
                                 WHERE known.status_id = $1 AND known.account_id = l.account_id)
           ) f
           JOIN accounts a ON a.id = f.account_id
           WHERE a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM blocks
                 WHERE (account_id = $2 AND target_account_id = a.id)
                    OR (account_id = a.id AND target_account_id = $2)
             ))
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM mutes WHERE account_id = $2 AND target_account_id = a.id
             ))
             -- `crate::statuses::protected_interactions`
             AND NOT EXISTS (
                 SELECT 1 FROM eunha.protected_favourites p
                 WHERE p.favourite_id = f.id AND f.account_id IS DISTINCT FROM $2
                   AND NOT EXISTS (SELECT 1 FROM follows
                                   WHERE account_id = $2 AND target_account_id = f.account_id)
             )
             AND ($3::bigint IS NULL OR f.id < $3)
             AND ($4::bigint IS NULL OR f.id > $4)
             AND ($5::bigint IS NULL OR f.id > $5)
           ORDER BY f.id DESC LIMIT $6"#,
    )
    .bind(id)
    .bind(viewer_id)
    .bind(max_id)
    .bind(since_id)
    .bind(min_id)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    let first_fav_id = fav_rows.first().map(|(id, _)| id.to_string());
    let last_fav_id = fav_rows.last().map(|(id, _)| id.to_string());
    let account_ids: Vec<i64> = fav_rows.iter().map(|(_, account)| *account).collect();
    let account_map: std::collections::HashMap<i64, Account> = if account_ids.is_empty() {
        std::collections::HashMap::new()
    } else {
        lookup::accounts(&state.db, &account_ids)
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect()
    };
    let accounts: Vec<Account> = fav_rows
        .iter()
        .filter_map(|(_, account)| account_map.get(account).cloned())
        .collect();

    let result = batch_accounts_to_api(&state, &accounts).await;
    let bounds = first_fav_id.zip(last_fav_id);
    let resp_headers = crate::api::mastodon::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((resp_headers, Json(result)))
}

// ── GET /api/v1/statuses/:id/reblogged_by ─────────────────────────────────

pub async fn reblogged_by(
    state: AppState,
    Path(id): Path<i64>,
    Query(pagination): Query<PaginationParams>,
    uri: Uri,
    req_headers: HeaderMap,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<impl IntoResponse> {
    let (status, _) = fetch_status_with_account(&state, id).await?;
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);
    if let Some(vid) = viewer_id {
        check_status_visible(&state, &status, vid).await?;
    } else if matches!(
        status.visibility,
        crate::db::models::vis::PRIVATE
            | crate::db::models::vis::DIRECT
            | crate::db::models::vis::LIMITED
    ) {
        return Err(AppError::NotFound);
    }

    let limit = pagination.limit_clamped(40, 80);
    let max_id = pagination
        .max_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let since_id = pagination
        .since_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let min_id = pagination
        .min_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());

    // Paginate by reblog status.id (matching Mastodon's Status.paginate_by_max_id),
    // with those a remote post's server lists after them, as in `favourited_by`.
    let reblog_rows: Vec<(i64, i64)> = sqlx::query_as(
        r#"SELECT s.id, s.account_id FROM (
               SELECT id, account_id FROM statuses
               WHERE reblog_of_id = $1 AND deleted_at IS NULL AND visibility IN (0, 1)
               UNION ALL
               SELECT -l.id, l.account_id FROM eunha.listed_interactions l
               WHERE l.status_id = $1 AND l.kind = 'share'
                 AND NOT EXISTS (SELECT 1 FROM statuses known
                                 WHERE known.reblog_of_id = $1 AND known.deleted_at IS NULL
                                   AND known.account_id = l.account_id)
           ) s
           JOIN accounts a ON a.id = s.account_id
           WHERE a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM blocks
                 WHERE (account_id = $2 AND target_account_id = a.id)
                    OR (account_id = a.id AND target_account_id = $2)
             ))
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM mutes WHERE account_id = $2 AND target_account_id = a.id
             ))
             AND ($3::bigint IS NULL OR s.id < $3)
             AND ($4::bigint IS NULL OR s.id > $4)
             AND ($5::bigint IS NULL OR s.id > $5)
           ORDER BY s.id DESC LIMIT $6"#,
    )
    .bind(id)
    .bind(viewer_id)
    .bind(max_id)
    .bind(since_id)
    .bind(min_id)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    let first_reblog_id = reblog_rows.first().map(|(id, _)| id.to_string());
    let last_reblog_id = reblog_rows.last().map(|(id, _)| id.to_string());
    let account_ids: Vec<i64> = reblog_rows.iter().map(|(_, account)| *account).collect();
    let account_map: std::collections::HashMap<i64, Account> = if account_ids.is_empty() {
        std::collections::HashMap::new()
    } else {
        lookup::accounts(&state.db, &account_ids)
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect()
    };
    let accounts: Vec<Account> = reblog_rows
        .iter()
        .filter_map(|(_, account)| account_map.get(account).cloned())
        .collect();

    let result = batch_accounts_to_api(&state, &accounts).await;
    let bounds = first_reblog_id.zip(last_reblog_id);
    let resp_headers = crate::api::mastodon::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((resp_headers, Json(result)))
}
