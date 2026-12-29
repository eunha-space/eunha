//! Statuses: showing and deleting them, and favouriting, reblogging,
//! bookmarking, pinning and muting them.
//!
//! Mastodon: app/controllers/api/v1/statuses_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/bookmarks_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/favourites_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/favourited_by_accounts_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/reblogs_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/reblogged_by_accounts_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/pins_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/mutes_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/interaction_policies_controller.rb
//! Mastodon: app/services/favourite_service.rb
//! Mastodon: app/services/unfavourite_service.rb
//! Mastodon: app/services/reblog_service.rb
//! Mastodon: app/services/remove_status_service.rb

use crate::entities::statuses::apply_filters;
use crate::entities::statuses::build_viewer_context;
use crate::entities::statuses::serialize_status_for_viewer;
use crate::statuses::favourites::favourite;
use crate::statuses::favourites::unfavourite;
use crate::statuses::mentions::extract_hashtags;
use crate::statuses::mentions::extract_mention_handles;
use crate::statuses::mentions::keep_mentions;
use crate::statuses::mentions::resolve_mention_accounts;
use crate::statuses::mentions::store_status_mentions;
use crate::statuses::mentions::store_statuses_tags;
use crate::statuses::post::blank;
use crate::statuses::post::prepare_poll_options;
use crate::statuses::post::status_errors;
use crate::statuses::post::validate_poll_form;
use crate::statuses::post::PollForm;
use crate::statuses::post::PostStatusForm;
use crate::statuses::updates::federate_status_update;
use crate::statuses::visibility::check_status_public;
use crate::statuses::visibility::check_status_visible;
use crate::statuses::visibility::fetch_status_with_account;
use axum::{
    extract::{Extension, FromRequest, Path, Query, RawQuery},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

use crate::accounts::find::fetch_account;
use crate::extractors::rails;

use crate::entities::accounts::{batch_account_emojis, batch_account_roles, batch_accounts_to_api};
use crate::entities::{
    convert::account_from_db,
    statuses::{build_status, fetch_reblog_data, fetch_status_media},
    types::{PaginationParams, Status, StatusContext, StatusEdit, StatusSource},
};
use crate::{
    db::{
        lookup,
        models::{Account, Status as DbStatus},
    },
    error::{AppError, AppResult},
    middleware::{AuthenticatedUser, ResolvedInstance},
    push,
    state::AppState,
};

pub(crate) mod post;
use crate::statuses::post::validate_media;
pub use post::post_status;
pub(crate) mod context;
pub use context::get_status_context;
pub(crate) mod edit;
pub(crate) use edit::status_edits;
pub use edit::{edit_status, get_status_history, get_status_source};
pub(crate) mod quotes;
pub use quotes::{get_status_quotes, revoke_quote};

/// Embed the (context-less) quote `note` as a QuoteRequest's `instrument`,
/// folding the Note's JSON-LD term definitions into the request's compound
/// `@context` so the embedded terms (`quote`, `Hashtag`, `sensitive`, …) still
/// resolve. Mirrors how [`crate::federation::note::NoteBundle::into_create`] hoists
/// the note context to the activity's top level.
pub(crate) fn inline_quote_instrument(request: &mut serde_json::Value, note: serde_json::Value) {
    let note_ctx = crate::federation::note::note_context();
    if let (Some(req_terms), Some(note_terms)) = (
        request
            .get_mut("@context")
            .and_then(serde_json::Value::as_array_mut)
            .and_then(|ctx| ctx.get_mut(1))
            .and_then(serde_json::Value::as_object_mut),
        note_ctx
            .as_array()
            .and_then(|ctx| ctx.get(1))
            .and_then(serde_json::Value::as_object),
    ) {
        for (key, value) in note_terms {
            req_terms
                .entry(key.clone())
                .or_insert_with(|| value.clone());
        }
    }
    request["instrument"] = note;
}

/// `poll`: a hash of its parameters; anything else (a form's lone `poll=`)
/// is none.
pub(crate) fn poll_form<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<PollForm>, D::Error> {
    match serde_json::Value::deserialize(d)? {
        serde_json::Value::Object(map) => serde_json::from_value(serde_json::Value::Object(map))
            .map(Some)
            .map_err(serde::de::Error::custom),
        _ => Ok(None),
    }
}

// ── GET /api/v1/statuses (batch) ──────────────────────────────────────────

pub async fn get_statuses_batch(
    state: AppState,
    RawQuery(qs): RawQuery,
    Query(with_above): Query<crate::entities::posts_above::WithAbove>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<Status>>> {
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);

    let ids: Vec<i64> = url::form_urlencoded::parse(qs.as_deref().unwrap_or("").as_bytes())
        .filter(|(k, _)| k == "id[]" || k == "id")
        .filter_map(|(_, v)| v.parse::<i64>().ok())
        .collect();

    if ids.len() > 20 {
        return Err(AppError::Unprocessable("Too many IDs requested".into()));
    }

    if ids.is_empty() {
        return Ok(Json(vec![]));
    }

    // `Status.permitted_statuses_from_ids(ids, current_account, stable:
    // true)`: what `StatusFilter` lets the viewer see, in the order asked.
    let visible = crate::statuses::visibility::permitted_statuses(&state, &ids, viewer_id).await?;

    let mut out =
        crate::entities::status_lists::build_status_list_with_filters(&state, visible, viewer_id)
            .await?;
    if with_above.asked() {
        crate::entities::posts_above::attach(&state, &mut out, viewer_id).await?;
    }
    Ok(Json(out))
}

// ── GET /api/v1/statuses/:id ──────────────────────────────────────────────

pub async fn get_status(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Status>> {
    // `Status.find`, under the default scope: a status that was discarded but
    // kept for moderators is not found, as one destroyed is not.
    let (status, account) = fetch_status_with_account(&state, id).await?;

    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);

    // Block check: if viewer is not the author and there's a block in either direction, 404.
    if let Some(vid) = viewer_id {
        if vid != status.account_id {
            let blocked = sqlx::query_scalar!(
                r#"SELECT 1 FROM blocks
                   WHERE (account_id = $1 AND target_account_id = $2)
                      OR (account_id = $2 AND target_account_id = $1)"#,
                vid,
                status.account_id
            )
            .fetch_optional(&state.db)
            .await?
            .is_some();
            if blocked {
                return Err(AppError::NotFound);
            }
        }
    }

    match status.visibility {
        crate::db::models::vis::PRIVATE => {
            let is_author = viewer_id == Some(status.account_id);
            let is_follower = if let Some(vid) = viewer_id {
                sqlx::query_scalar!(
                    "SELECT 1 as e FROM follows WHERE account_id = $1 AND target_account_id = $2",
                    vid,
                    status.account_id
                )
                .fetch_optional(&state.db)
                .await?
                .is_some()
            } else {
                false
            };
            // Being mentioned is not enough: followers only.
            if !is_author && !is_follower {
                return Err(AppError::NotFound);
            }
        }
        crate::db::models::vis::DIRECT | crate::db::models::vis::LIMITED
            if viewer_id != Some(status.account_id) =>
        {
            let is_mentioned = if let Some(vid) = viewer_id {
                sqlx::query_scalar!(
                    "SELECT 1 as e FROM mentions WHERE status_id = $1 AND account_id = $2",
                    id,
                    vid,
                )
                .fetch_optional(&state.db)
                .await?
                .is_some()
            } else {
                false
            };
            if !is_mentioned {
                return Err(AppError::NotFound);
            }
        }
        _ => {}
    }

    let media = fetch_status_media(&state, id).await?;
    let reblog = fetch_reblog_data(&state, &status).await?;
    let viewer_ctx = if let Some(Extension(auth)) = auth {
        Some(build_viewer_context(&state, auth.account_id, id).await?)
    } else {
        None
    };
    // `show_application?`: the author's setting, or the author asking.
    let application = crate::entities::statuses::fetch_status_applications(
        &state,
        &[status.id],
        viewer_ctx.as_ref().map(|c| c.account_id),
    )
    .await
    .remove(&status.id);

    let viewer_id = viewer_ctx.as_ref().map(|c| c.account_id);
    let mut s = crate::entities::statuses::build_status_with_app(
        &state,
        &status,
        &account,
        media,
        reblog,
        viewer_ctx,
        application,
    )
    .await?;
    if let Some(viewer_id) = viewer_id {
        apply_filters(&state, viewer_id, &status, &mut s).await;
    }
    Ok(Json(s))
}

// ── DELETE /api/v1/statuses/:id ────────────────────────────────────────────

/// `status`, rendered as `s` for `viewer_id`, as `REST::StatusSerializer`
/// renders it with `source_requested: true`. The option reaches every
/// serializer under it: each post, the boosted and quoted ones included,
/// has its source `text` in place of `content`, and the quote
/// (`REST::BaseQuoteSerializer#quoted_status`) and its post's own
/// (`REST::ShallowQuoteSerializer#quoted_status_id`) show their post even
/// when they are not accepted.
async fn source_requested(
    state: &AppState,
    status: &DbStatus,
    mut s: crate::entities::types::Status,
    viewer_id: i64,
) -> AppResult<serde_json::Value> {
    use crate::entities::statuses::{hydrate_without_quotes, render_quotes, QuoteRendering};
    let rendering = QuoteRendering {
        source_requested: true,
        ..QuoteRendering::STATUS
    };
    let proper = if s.reblog.is_some() {
        s.reblog.as_deref_mut().unwrap()
    } else {
        &mut s
    };
    let proper_id = status.reblog_of_id.unwrap_or(status.id);
    if let Some((_, mut quote)) = render_quotes(state, &[proper_id], Some(viewer_id), rendering)
        .await?
        .remove(&proper_id)
    {
        if let Some(quoted) = quote.quoted_status.as_deref_mut() {
            hydrate_without_quotes(state, vec![quoted], Some(viewer_id)).await;
        }
        proper.quote = Some(quote);
    }

    let mut value = serde_json::to_value(&s).map_err(|e| AppError::Internal(e.into()))?;
    fn ids(value: &serde_json::Value, out: &mut Vec<i64>) {
        out.extend(value["id"].as_str().and_then(|id| id.parse::<i64>().ok()));
        for nested in [&value["reblog"], &value["quote"]["quoted_status"]] {
            if nested.is_object() {
                ids(nested, out);
            }
        }
    }
    let mut status_ids = Vec::new();
    ids(&value, &mut status_ids);
    let texts: std::collections::HashMap<i64, String> =
        sqlx::query_as::<_, (i64, String)>("SELECT id, text FROM statuses WHERE id = ANY($1)")
            .bind(&status_ids)
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect();
    fn source(value: &mut serde_json::Value, texts: &std::collections::HashMap<i64, String>) {
        let id = value["id"].as_str().and_then(|id| id.parse::<i64>().ok());
        if let Some(fields) = value.as_object_mut() {
            fields.remove("content");
            let text = id
                .and_then(|id| texts.get(&id))
                .cloned()
                .unwrap_or_default();
            fields.insert("text".to_owned(), serde_json::Value::String(text));
        }
        if value["reblog"].is_object() {
            source(&mut value["reblog"], texts);
        }
        if value["quote"]["quoted_status"].is_object() {
            source(&mut value["quote"]["quoted_status"], texts);
        }
    }
    source(&mut value, &texts);
    Ok(value)
}

#[derive(Debug, Default, Deserialize)]
pub struct DeleteStatusParams {
    #[serde(default)]
    pub delete_media: Option<crate::extractors::FlexBool>,
}

/// `Api::V1::StatusesController#destroy`: the status rendered as it was, then
/// discarded with its boosts and unpinned, and removed by
/// `RemovalWorker`, which keeps its media for a redraft unless
/// `delete_media` is given. eunha removes it before answering.
pub async fn delete_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::extractors::Params(params): crate::extractors::Params<DeleteStatusParams>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:statuses")?;
    let (status, _account) = fetch_status_with_account(&state, id).await?;
    // Mastodon scopes to `current_account.statuses.find`, so another user's
    // status is a 404 (not 403) — it also avoids confirming the status exists.
    if status.account_id != auth.account_id {
        return Err(AppError::NotFound);
    }

    // Rendered before `discard_with_reblogs`, for the media's own URLs, for
    // the author asking (`favourited`, `pinned` and the rest), and with
    // `source_requested: true`, which reaches the serializers of what the
    // post carries too: the source `text` in place of `content` on each
    // post, and its quote's post shown whatever the quote's state.
    let s = serialize_status_for_viewer(&state, &status, auth.account_id).await?;
    let s = source_requested(&state, &status, s, auth.account_id).await?;

    crate::remove_status::discard_with_reblogs(&state, &status).await?;
    sqlx::query!("DELETE FROM status_pins WHERE status_id = $1", id)
        .execute(&state.db)
        .await?;
    let delete_media = params.delete_media.is_some_and(|b| b.0);
    crate::remove_status::call(
        &state,
        id,
        crate::remove_status::Options {
            redraft: !delete_media,
            ..Default::default()
        },
    )
    .await?;

    Ok(Json(s))
}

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
    crate::extractors::Params(form): crate::extractors::Params<ReblogForm>,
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

    crate::protected::check(&state.db, auth.account_id, form.visibility.as_deref()).await?;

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
    let lock = crate::redis_lock::try_acquire_lockable(
        &state,
        &format!("reblog:{}:{id}", auth.account_id),
        crate::redis_lock::DEFAULT_TTL_MS,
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

    let boost_id = crate::snowflake::next_id();
    // `Status#store_uri`: a local boost's `uri` is `uri_for` it, the id of
    // its `Announce`.
    let boost_uri = crate::federation::tag::activity_uri(
        state.instance.web_domain(),
        boost_account.id,
        boost_account.id_scheme,
        &boost_account.username,
        boost_id,
    );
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
    .fetch_one(&state.db)
    .await?;
    // `set_conversation`: a boost starts a conversation of its own.
    crate::conversation::assign(&state.db, boost.id).await?;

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

    // A boost is a status of the booster's, counted like any other.
    if let Err(e) = crate::counters::on_status_created(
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
    crate::trends::register(&state, boost.id).await;
    // `Status#update_statistics` for the boost, and `ReblogService#increment_statistics`.
    crate::activity_tracker::local_status_created(&state, boost.visibility).await;
    crate::activity_tracker::increment(&state, crate::activity_tracker::INTERACTIONS).await;
    crate::fasp::events::status_created(&state, boost.id).await;

    // Notify original author
    push::create_and_push(
        &state,
        original.account_id,
        auth.account_id,
        "reblog",
        Some(original_id),
    )
    .await;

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
            Some(original.account_id),
            &[],
        )
        .await
        .unwrap_or_default();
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
        crate::remove_status::discard(&state, boost_id).await?;
        crate::remove_status::call(&state, boost_id, crate::remove_status::Options::default())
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
        crate::statuses_cleanup::invalidate_cleanup_info(
            &state,
            auth.account_id,
            id,
            crate::statuses_cleanup::Undone::Unbookmark,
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
async fn federate_pin_change(state: &AppState, account: &Account, status: &DbStatus, is_add: bool) {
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
        crate::statuses_cleanup::invalidate_cleanup_info(
            &state,
            auth.account_id,
            id,
            crate::statuses_cleanup::Undone::Unpin,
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
    let resp_headers = super::link_headers(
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
    let resp_headers = super::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((resp_headers, Json(result)))
}

// ── PATCH /api/v1/statuses/:id/interaction_policy ─────────────────────────

#[derive(Debug, serde::Deserialize, Default)]
pub struct InteractionPolicyForm {
    pub quote_approval_policy: Option<String>,
}

/// `Api::V1::Statuses::InteractionPoliciesController#update`.
pub async fn update_interaction_policy(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::extractors::Params(form): crate::extractors::Params<InteractionPolicyForm>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:statuses")?;
    let (status, account) = fetch_status_with_account(&state, id).await?;
    // `set_status`: `authorize @status, :show?` hides what the caller may not
    // see; then `authorize @status, :update?`.
    check_status_visible(&state, &status, auth.account_id).await?;
    if status.account_id != auth.account_id {
        return Err(AppError::Forbidden);
    }
    // `quote_approval_policy`, else the user's default.
    let requested = match form.quote_approval_policy.filter(|p| !p.is_empty()) {
        Some(p) => p,
        None => {
            crate::accounts::preferences::user_defaults(&state, auth.account_id)
                .await
                .quote_policy
        }
    };
    // `raise ActiveRecord::RecordInvalid`, with no record to name.
    let mut policy = crate::db::models::quote_policy::from_api(&requested)
        .ok_or_else(|| AppError::Unprocessable("Record invalid".into()))?;
    // `downgrade_quote_policy`: a local post no one else may see allows no
    // quotes.
    if !matches!(
        status.visibility,
        crate::db::models::vis::PUBLIC | crate::db::models::vis::UNLISTED
    ) {
        policy = 0;
    }
    let changed = policy != status.quote_approval_policy;
    if changed {
        sqlx::query!(
            "UPDATE statuses SET quote_approval_policy = $1, updated_at = now() WHERE id = $2",
            policy,
            id,
        )
        .execute(&state.db)
        .await?;
        // `@status.update!`: its `after_update_commit`s.
        crate::moderation::webhooks::status_updated(&state, id).await;
        crate::fasp::events::status_updated(&state, id).await;
    }
    let status = lookup::status_or_discarded(&state.db, id)
        .await?
        .ok_or(sqlx::Error::RowNotFound)?;
    if changed {
        // `broadcast_updates!`: local timelines, without notifying anyone, and
        // the servers that have it.
        crate::quotes::distribute_update(&state, id, true).await;
        if let Err(error) = federate_status_update(&state, id, &account, &status).await {
            tracing::warn!(
                status_id = id,
                ?error,
                "could not federate a quote policy change"
            );
        }
    }
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

#[cfg(test)]
mod inline_quote_tests {
    use super::inline_quote_instrument;
    use serde_json::json;

    #[test]
    fn inlines_note_and_merges_context() {
        // A QuoteRequest as ojak-vocab emits it: compound @context declaring the
        // FEP-044f `QuoteRequest` term, with `instrument` as a bare URI.
        let mut request = json!({
            "@context": [
                "https://www.w3.org/ns/activitystreams",
                { "QuoteRequest": "https://w3id.org/fep/044f#QuoteRequest" }
            ],
            "type": "QuoteRequest",
            "id": "https://seoul.earth/users/sohu/quote_requests/1",
            "actor": "https://seoul.earth/users/sohu",
            "object": "https://hackers.pub/ap/notes/abc",
            "instrument": "https://seoul.earth/users/sohu/statuses/1",
        });
        // The context-less Note we inline (as `NoteBundle::note` is built).
        let note = json!({
            "id": "https://seoul.earth/users/sohu/statuses/1",
            "type": "Note",
            "attributedTo": "https://seoul.earth/users/sohu",
            "quote": "https://hackers.pub/ap/notes/abc",
            "quoteUri": "https://hackers.pub/ap/notes/abc",
        });

        inline_quote_instrument(&mut request, note.clone());

        // The instrument is now the embedded Note object, not a URI.
        assert_eq!(request["instrument"], note);
        assert_eq!(
            request["instrument"]["quote"],
            "https://hackers.pub/ap/notes/abc"
        );

        // The request context keeps the QuoteRequest term and gains the Note's
        // JSON-LD terms so the embedded fields resolve.
        let terms = &request["@context"][1];
        assert_eq!(
            terms["QuoteRequest"],
            "https://w3id.org/fep/044f#QuoteRequest"
        );
        assert_eq!(
            terms["quote"],
            json!({ "@id": "https://w3id.org/fep/044f#quote", "@type": "@id" })
        );
        assert_eq!(terms["Hashtag"], "as:Hashtag");
        assert_eq!(terms["sensitive"], "as:sensitive");
    }
}
