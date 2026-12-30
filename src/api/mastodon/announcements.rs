//! Announcements: listing them, dismissing one, and reacting to one.
//!
//! Mastodon: app/controllers/api/v1/announcements_controller.rb
//! Mastodon: app/controllers/api/v1/announcements/reactions_controller.rb
//! Mastodon: app/serializers/rest/announcement_serializer.rb
//! Mastodon: app/serializers/rest/reaction_serializer.rb
//! Mastodon: app/workers/publish_announcement_reaction_worker.rb

use crate::{
    entities::{announcements::render, types::Announcement},
    error::AppResult,
    http::middleware::AuthenticatedUser,
    state::AppState,
};
use axum::{
    extract::{Extension, Path},
    Json,
};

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
        crate::site::announcements::PublishAnnouncementReactionWorker {
            announcement_id: id,
            name,
        },
    )
    .await;
}
