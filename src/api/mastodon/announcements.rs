//! Announcements: listing them, dismissing one, and reacting to one.
//!
//! Mastodon: app/controllers/api/v1/announcements_controller.rb
//! Mastodon: app/controllers/api/v1/announcements/reactions_controller.rb
//! Mastodon: app/serializers/rest/announcement_serializer.rb
//! Mastodon: app/serializers/rest/reaction_serializer.rb
//! Mastodon: app/workers/publish_announcement_reaction_worker.rb

use axum::{
    extract::{Extension, Path},
    Json,
};

use crate::entities::types::{Announcement, AnnouncementReaction};
use crate::{error::AppResult, middleware::AuthenticatedUser, state::AppState};

/// `REST::AnnouncementSerializer` of the announcements with these ids, in
/// that order, for `viewer` (with `read` and `me`) or for nobody, as the
/// streaming payload is rendered.
pub async fn render(
    state: &AppState,
    ids: &[i64],
    viewer_id: Option<i64>,
) -> AppResult<Vec<Announcement>> {
    let mut rows = sqlx::query!(
        r#"SELECT id, text, all_day, starts_at, ends_at, published_at, updated_at, status_ids
           FROM announcements WHERE id = ANY($1)"#,
        ids,
    )
    .fetch_all(&state.db)
    .await?;
    rows.sort_by_key(|r| ids.iter().position(|id| *id == r.id));
    let ann_ids: Vec<i64> = rows.iter().map(|r| r.id).collect();

    // Batch-fetch dismissed announcements for the viewer
    let dismissed_set: std::collections::HashSet<i64> = if let Some(vid) = viewer_id {
        sqlx::query_scalar!(
            "SELECT announcement_id FROM announcement_mutes WHERE account_id = $1 AND announcement_id = ANY($2::bigint[])",
            vid, &ann_ids,
        )
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .collect()
    } else {
        std::collections::HashSet::new()
    };

    // `grouped_ordered_announcement_reactions`: by name, first reacted first.
    let all_reactions = sqlx::query!(
        r#"SELECT ar.announcement_id, ar.name,
                  COUNT(*) AS "count!",
                  ce.id AS "emoji_id?", ce.domain AS "emoji_domain?",
                  ce.image_file_name AS "image_file_name?",
                  ce.image_remote_url AS "image_remote_url?",
                  ce.image_storage_schema_version AS "image_storage_schema_version?"
           FROM announcement_reactions ar
           LEFT JOIN custom_emojis ce ON ce.id = ar.custom_emoji_id
           WHERE ar.announcement_id = ANY($1::bigint[])
           GROUP BY ar.announcement_id, ar.name, ce.id
           ORDER BY ar.announcement_id, MIN(ar.created_at)"#,
        &ann_ids,
    )
    .fetch_all(&state.db)
    .await?;

    // Batch-fetch the viewer's own reactions
    let my_reactions: std::collections::HashSet<(i64, String)> = if let Some(vid) = viewer_id {
        sqlx::query!(
            "SELECT announcement_id, name FROM announcement_reactions WHERE account_id = $1 AND announcement_id = ANY($2::bigint[])",
            vid, &ann_ids,
        )
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(|r| (r.announcement_id, r.name))
        .collect()
    } else {
        std::collections::HashSet::new()
    };

    // Group reactions by announcement_id
    let mut reactions_by_ann: std::collections::HashMap<i64, Vec<AnnouncementReaction>> =
        std::collections::HashMap::new();
    for row in all_reactions {
        let me = my_reactions.contains(&(row.announcement_id, row.name.clone()));
        // `REST::ReactionSerializer#url` and `#static_url`, for a custom
        // emoji's reaction.
        let image = row.emoji_id.map(|id| crate::custom_emoji::ImageRef {
            id,
            domain: row.emoji_domain.as_deref(),
            image_file_name: row.image_file_name.as_deref(),
            image_remote_url: row.image_remote_url.as_deref(),
            image_storage_schema_version: row.image_storage_schema_version,
        });
        let domain = &state.instance.web_domain();
        let url = image.map(|i| i.url(&state.storage, domain, "original"));
        let static_url = image.map(|i| i.url(&state.storage, domain, "static"));
        reactions_by_ann
            .entry(row.announcement_id)
            .or_default()
            .push(AnnouncementReaction {
                name: row.name,
                count: row.count,
                me: viewer_id.map(|_| me),
                url,
                static_url,
            });
    }

    let mut result = Vec::with_capacity(rows.len());
    for r in &rows {
        // `statuses`: `Status.with_includes.distributable_visibility.where(id:
        // status_ids)`, public and unlisted posts only.
        let mut statuses = vec![];
        if let Some(status_ids) = r.status_ids.as_ref().filter(|ids| !ids.is_empty()) {
            let found = sqlx::query_as!(
                crate::db::models::Status,
                r#"SELECT
                     id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
                     sensitive, visibility, spoiler_text, reply, language, conversation_id,
                     local, account_id, application_id, in_reply_to_account_id, poll_id,
                     deleted_at, edited_at, trendable, ordered_media_attachment_ids,
                     fetched_replies_at, quote_approval_policy
                  FROM statuses
                   WHERE id = ANY($1) AND deleted_at IS NULL AND visibility IN (0, 1)
                   ORDER BY id"#,
                status_ids,
            )
            .fetch_all(&state.db)
            .await?;
            for status in &found {
                if let Ok(entity) =
                    super::statuses::serialize_status(state, status, viewer_id).await
                {
                    statuses.push(serde_json::to_value(entity).unwrap_or_default());
                }
            }
        }
        result.push(Announcement {
            id: r.id.to_string(),
            content: crate::entities::formatting::linkify(state, &r.text).await,
            all_day: r.all_day,
            starts_at: r.starts_at.map(crate::entities::convert::mastodon_date),
            ends_at: r.ends_at.map(crate::entities::convert::mastodon_date),
            published_at: r
                .published_at
                .map(crate::entities::convert::mastodon_date)
                .unwrap_or_default(),
            updated_at: crate::entities::convert::mastodon_date(r.updated_at),
            reactions_allowed: state.instance.announcement_reactions_allowed(),
            read: if viewer_id.is_some() {
                Some(dismissed_set.contains(&r.id))
            } else {
                None
            },
            // `Announcement#reactions`: `[] unless reactions_allowed`.
            reactions: if state.instance.announcement_reactions_allowed() {
                reactions_by_ann.remove(&r.id).unwrap_or_default()
            } else {
                vec![]
            },
            statuses,
            tags: vec![],
            emojis: vec![],
            mentions: vec![],
        });
    }
    Ok(result)
}

// ── GET /api/v1/announcements ─────────────────────────────────────────────

/// `Api::V1::AnnouncementsController#index`: `Announcement.published
/// .chronological`, the expired ones left out until the scheduler unpublishes
/// them.
pub async fn get_announcements(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<Announcement>>> {
    let viewer_id = auth.map(|Extension(a)| a.account_id);
    let ids = sqlx::query_scalar!(
        r#"SELECT id FROM announcements
           WHERE published = true
             AND (ends_at IS NULL OR ends_at > now())
           ORDER BY COALESCE(starts_at, scheduled_at, published_at, created_at) ASC"#,
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(render(&state, &ids, viewer_id).await?))
}

// ── POST /api/v1/announcements/:id/dismiss ────────────────────────────────

pub async fn dismiss_announcement(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:accounts")?;

    let exists = sqlx::query_scalar!(
        "SELECT EXISTS(SELECT 1 FROM announcements WHERE id = $1 AND published = true)",
        id,
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(false);
    if !exists {
        return Err(crate::error::AppError::NotFound);
    }

    sqlx::query!(
        "INSERT INTO announcement_mutes (announcement_id, account_id, created_at, updated_at) VALUES ($1, $2, now(), now()) ON CONFLICT DO NOTHING",
        id, auth.account_id,
    )
    .execute(&state.db)
    .await?;

    // `render_empty`.
    Ok(Json(serde_json::json!({})))
}

/// `Api::V1::Announcements::ReactionsController#require_feature_enabled!`.
fn require_feature_enabled(state: &AppState) -> crate::error::AppResult<()> {
    if state.instance.announcement_reactions_allowed() {
        return Ok(());
    }
    Err(crate::error::AppError::BadRequest(
        "Emoji reactions are currently not supported on this server".into(),
    ))
}

// ── PUT /api/v1/announcements/:id/reactions/:name ─────────────────────────

pub async fn add_reaction(
    state: AppState,
    Path((id, name)): Path<(i64, String)>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:favourites")?;
    require_feature_enabled(&state)?;

    // Mastodon's set_announcement only finds published announcements (404 otherwise).
    let published = sqlx::query_scalar!(
        "SELECT EXISTS(SELECT 1 FROM announcements WHERE id = $1 AND published = true)",
        id,
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(false);
    if !published {
        return Err(crate::error::AppError::NotFound);
    }

    // AnnouncementReaction#set_custom_emoji resolves only local, enabled emoji
    // (CustomEmoji.local.enabled): remote copies must not back a reaction.
    let custom_emoji_id = sqlx::query_scalar!(
        r#"SELECT id FROM custom_emojis
           WHERE shortcode = $1
             AND domain IS NULL
             AND NOT disabled"#,
        name,
    )
    .fetch_optional(&state.db)
    .await?;

    // ReactionValidator: a name that is neither a known custom emoji nor a
    // supported unicode emoji is rejected (422).
    if custom_emoji_id.is_none() && emojis::get(&name).is_none() {
        return Err(crate::error::AppError::Unprocessable(
            "Unrecognized emoji".into(),
        ));
    }

    // ReactionValidator LIMIT = 8 distinct reaction names per announcement,
    // enforced only when introducing a brand-new reaction name.
    let name_exists = sqlx::query_scalar!(
        "SELECT EXISTS(SELECT 1 FROM announcement_reactions WHERE announcement_id = $1 AND name = $2)",
        id, name,
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(false);
    if !name_exists {
        let distinct = sqlx::query_scalar!(
            "SELECT COUNT(DISTINCT name) FROM announcement_reactions WHERE announcement_id = $1 AND name <> $2",
            id, name,
        )
        .fetch_one(&state.db)
        .await?
        .unwrap_or(0);
        if distinct >= 8 {
            return Err(crate::error::AppError::Unprocessable(
                "Reaction limit reached".into(),
            ));
        }
    }

    let inserted = sqlx::query!(
        r#"INSERT INTO announcement_reactions (announcement_id, account_id, name, custom_emoji_id, created_at, updated_at)
           VALUES ($1, $2, $3, $4, now(), now())
           ON CONFLICT (announcement_id, account_id, name) DO NOTHING"#,
        id, auth.account_id, name, custom_emoji_id,
    )
    .execute(&state.db)
    .await?;
    // `AnnouncementReaction#queue_publish`, after the reaction is saved.
    if inserted.rows_affected() > 0 {
        publish_reaction_later(&state, id, name).await;
    }

    // `render_empty`.
    Ok(Json(serde_json::json!({})))
}

// ── DELETE /api/v1/announcements/:id/reactions/:name ─────────────────────

pub async fn remove_reaction(
    state: AppState,
    Path((id, name)): Path<(i64, String)>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:favourites")?;
    require_feature_enabled(&state)?;
    let deleted = sqlx::query!(
        "DELETE FROM announcement_reactions WHERE announcement_id = $1 AND account_id = $2 AND name = $3",
        id, auth.account_id, name,
    )
    .execute(&state.db)
    .await?;
    if deleted.rows_affected() > 0 {
        publish_reaction_later(&state, id, name).await;
    }

    // `render_empty`.
    Ok(Json(serde_json::json!({})))
}

/// `PublishAnnouncementReactionWorker.perform_async`.
async fn publish_reaction_later(state: &AppState, id: i64, name: String) {
    crate::jobs::push(
        state,
        crate::announcements::PublishAnnouncementReactionWorker {
            announcement_id: id,
            name,
        },
    )
    .await;
}
