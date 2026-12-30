//! Promoting a hashtag or an account by hand, from its own page.
//!
//! A promoted hashtag trends whatever its score, ahead of the others
//! (`crate::trends`). A promoted account is one `bootstrap_timeline_accounts`
//! names, which is suggested to everyone who may follow it, ahead of the other
//! suggestions (`crate::accounts::suggestions`). Both ask for `manage_taxonomies`, which
//! already decides what may trend and who is kept out of recommendations.
//!
//! Mastodon: none

use axum::{extract::Path, routing::get, Extension, Json, Router};
use serde::Serialize;

use crate::{
    accounts::suggestions,
    api::mastodon::{admin, tags::set_or_create_tag},
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    state::AppState,
    trends,
};

pub fn routes() -> Router {
    Router::new()
        .route(
            "/api/eunha/v1/admin/promoted_tags/{name}",
            get(show_tag).put(promote_tag).delete(demote_tag),
        )
        .route(
            "/api/eunha/v1/admin/promoted_accounts/{id}",
            get(show_account)
                .put(promote_account)
                .delete(demote_account),
        )
}

#[derive(Debug, Serialize)]
pub struct Promotion {
    /// The hashtag's or account's; none for a hashtag nobody has used.
    pub id: Option<String>,
    pub promoted: bool,
}

fn promotion(id: Option<i64>, promoted: bool) -> Json<Promotion> {
    Json(Promotion {
        id: id.map(|id| id.to_string()),
        promoted,
    })
}

async fn authorize(state: &AppState, auth: &AuthenticatedUser, scope: &str) -> AppResult<()> {
    auth.require_scope(scope)?;
    admin::require_permission(state, auth.account_id, admin::perm::MANAGE_TAXONOMIES).await
}

/// GET /api/eunha/v1/admin/promoted_tags/:name
async fn show_tag(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(name): Path<String>,
) -> AppResult<Json<Promotion>> {
    authorize(&state, &auth, "admin:read").await?;
    let id = set_or_create_tag(&state, &name).await?.id;
    let promoted = match id {
        Some(id) => trends::tag_promoted(&state, id).await?,
        None => false,
    };
    Ok(promotion(id, promoted))
}

/// PUT /api/eunha/v1/admin/promoted_tags/:name: any hashtag, used or not.
async fn promote_tag(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(name): Path<String>,
) -> AppResult<Json<Promotion>> {
    authorize(&state, &auth, "admin:write").await?;
    let id = match set_or_create_tag(&state, &name).await?.id {
        Some(id) => id,
        None => crate::tags::find_or_create(&state.db, &name)
            .await?
            .ok_or_else(|| AppError::Unprocessable("Validation failed: Tag is invalid".into()))?,
    };
    if !trends::promote_tag(&state, id, auth.account_id).await? {
        return Err(AppError::Unprocessable(
            "This hashtag is not allowed to be used on this server".into(),
        ));
    }
    // `Tag`'s `update_index('tags', :self)`, as a review does.
    crate::search::elasticsearch::indexing::tags(&state, &[id]).await;
    Ok(promotion(Some(id), true))
}

/// DELETE /api/eunha/v1/admin/promoted_tags/:name: back to its own score. It
/// may still trend by that.
async fn demote_tag(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(name): Path<String>,
) -> AppResult<Json<Promotion>> {
    authorize(&state, &auth, "admin:write").await?;
    let id = set_or_create_tag(&state, &name).await?.id;
    if let Some(id) = id {
        trends::demote_tag(&state, id).await?;
    }
    Ok(promotion(id, false))
}

/// The account's username and domain, and whether suggestions can show it.
async fn account(state: &AppState, id: i64) -> AppResult<(String, Option<String>, bool)> {
    sqlx::query_as(
        "SELECT username, domain,
                COALESCE(discoverable, false) AND silenced_at IS NULL AND suspended_at IS NULL
                  AND requested_deletion_at IS NULL AND moved_to_account_id IS NULL
                  AND NOT memorial
         FROM accounts WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

/// GET /api/eunha/v1/admin/promoted_accounts/:id
async fn show_account(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Promotion>> {
    authorize(&state, &auth, "admin:read").await?;
    let (username, domain, _) = account(&state, id).await?;
    let promoted = suggestions::is_featured(&state, &username, domain.as_deref()).await;
    Ok(promotion(Some(id), promoted))
}

/// PUT /api/eunha/v1/admin/promoted_accounts/:id
async fn promote_account(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Promotion>> {
    authorize(&state, &auth, "admin:write").await?;
    let (username, domain, can_be_suggested) = account(&state, id).await?;
    // Promoting it would do nothing anyone could see.
    if !can_be_suggested {
        return Err(AppError::Unprocessable(
            "This account cannot be recommended: it is not discoverable, or it is limited, suspended, moved or a memorial".into(),
        ));
    }
    suggestions::set_featured(&state, &username, domain.as_deref(), true).await?;
    Ok(promotion(Some(id), true))
}

/// DELETE /api/eunha/v1/admin/promoted_accounts/:id
async fn demote_account(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Promotion>> {
    authorize(&state, &auth, "admin:write").await?;
    let (username, domain, _) = account(&state, id).await?;
    suggestions::set_featured(&state, &username, domain.as_deref(), false).await?;
    Ok(promotion(Some(id), false))
}
