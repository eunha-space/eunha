//! Emoji reactions to posts over Pleroma's API, which the clients that show
//! reactions already speak (`crate::statuses::reactions`):
//!
//!  -  `GET /api/v1/pleroma/statuses/:id/reactions`, and `…/:emoji` for one
//!     reaction: each reaction with who reacted;
//!  -  `PUT /api/v1/pleroma/statuses/:id/reactions/:emoji`: react, replacing
//!     the reaction or plain favourite the member had;
//!  -  `DELETE /api/v1/pleroma/statuses/:id/reactions/:emoji`: take it back,
//!     which takes the favourite back too.
//!
//! Mastodon: none

use crate::{
    db::models::vis,
    entities::{
        statuses::{reactions, serialize_status_for_viewer},
        types::Status,
    },
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    state::AppState,
    statuses::{
        favourites::{favourite, unfavourite},
        reactions::EmojiReaction,
        visibility::{check_status_visible, fetch_status_with_account},
    },
};

use axum::{
    extract::Path,
    routing::{get, put},
    Extension, Json, Router,
};

pub fn routes() -> Router {
    Router::new()
        .route("/api/v1/pleroma/statuses/{id}/reactions", get(index))
        .route(
            "/api/v1/pleroma/statuses/{id}/reactions/{emoji}",
            put(react).delete(unreact).get(show),
        )
}

/// The post `id`, refused as not found when `viewer` may not see it.
async fn visible(state: &AppState, id: i64, viewer: Option<i64>) -> AppResult<()> {
    let (status, _) = fetch_status_with_account(state, id).await?;
    match viewer {
        Some(viewer) => check_status_visible(state, &status, viewer).await,
        None if matches!(status.visibility, vis::PRIVATE | vis::DIRECT | vis::LIMITED) => {
            Err(AppError::NotFound)
        }
        None => Ok(()),
    }
}

/// GET /api/v1/pleroma/statuses/:id/reactions
async fn index(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<EmojiReaction>>> {
    let viewer = auth.map(|Extension(a)| a.account_id);
    visible(&state, id, viewer).await?;
    Ok(Json(reactions(&state, id, viewer).await?))
}

/// GET /api/v1/pleroma/statuses/:id/reactions/:emoji
async fn show(
    state: AppState,
    Path((id, emoji)): Path<(i64, String)>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<EmojiReaction>>> {
    let viewer = auth.map(|Extension(a)| a.account_id);
    visible(&state, id, viewer).await?;
    let name = crate::statuses::reactions::shown_name(emoji.trim_matches(':'));
    Ok(Json(
        reactions(&state, id, viewer)
            .await?
            .into_iter()
            .filter(|r| r.name == name)
            .collect(),
    ))
}

/// PUT /api/v1/pleroma/statuses/:id/reactions/:emoji
///
/// One reaction a post, as Misskey allows: a different one replaces it, as
/// an `Undo` of the old `Like` and a new one, and so does reacting to a post
/// already favourited.
async fn react(
    state: AppState,
    Path((id, emoji)): Path<(i64, String)>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Status>> {
    let Some(Extension(auth)) = auth else {
        return Err(AppError::Unauthorized);
    };
    auth.require_scope("write:favourites")?;
    visible(&state, id, Some(auth.account_id)).await?;
    let Some(reaction) = crate::statuses::reactions::local(&state, &emoji).await? else {
        return Err(AppError::Unprocessable("Unrecognized emoji".into()));
    };
    match crate::statuses::reactions::of(&state, auth.account_id, id).await? {
        Some((_, Some(current))) if current == reaction => {}
        Some(_) => {
            unfavourite(&state, auth.account_id, id).await?;
            favourite(&state, auth.account_id, id, Some(&reaction)).await?;
        }
        None => favourite(&state, auth.account_id, id, Some(&reaction)).await?,
    }
    let (status, _) = fetch_status_with_account(&state, id).await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

/// DELETE /api/v1/pleroma/statuses/:id/reactions/:emoji
///
/// The emoji is the one shown, so the red heart takes back any that is
/// counted as one (`crate::statuses::reactions::shown_name`).
async fn unreact(
    state: AppState,
    Path((id, emoji)): Path<(i64, String)>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Status>> {
    let Some(Extension(auth)) = auth else {
        return Err(AppError::Unauthorized);
    };
    auth.require_scope("write:favourites")?;
    visible(&state, id, Some(auth.account_id)).await?;
    let name = crate::statuses::reactions::shown_name(emoji.trim_matches(':'));
    if let Some((_, Some(current))) =
        crate::statuses::reactions::of(&state, auth.account_id, id).await?
    {
        if crate::statuses::reactions::shown_name(&current.name) == name {
            unfavourite(&state, auth.account_id, id).await?;
        }
    }
    let (status, _) = fetch_status_with_account(&state, id).await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}
