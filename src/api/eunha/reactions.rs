//! Emoji reactions to posts over Pleroma's API, which the clients that show
//! reactions already speak (`crate::reactions`):
//!
//!  -  `GET /api/v1/pleroma/statuses/:id/reactions`, and `…/:emoji` for one
//!     reaction: each reaction with who reacted;
//!  -  `PUT /api/v1/pleroma/statuses/:id/reactions/:emoji`: react, replacing
//!     the reaction or plain favourite the member had;
//!  -  `DELETE /api/v1/pleroma/statuses/:id/reactions/:emoji`: take it back,
//!     which takes the favourite back too.
//!
//! Mastodon: none

use axum::{
    extract::Path,
    routing::{get, put},
    Extension, Json, Router,
};

use crate::{
    api::mastodon::{
        accounts::batch_accounts_to_api,
        statuses::{
            check_status_visible, favourite, fetch_status_with_account,
            serialize_status_for_viewer, unfavourite,
        },
        types::Status,
    },
    db::models::{vis, Account},
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    reactions::EmojiReaction,
    state::AppState,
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

/// The post's reactions, each with the accounts that made it, leaving out
/// those suspended, blocked either way, or muted by the viewer, as
/// `favourited_by` leaves them out.
async fn reactions(
    state: &AppState,
    id: i64,
    viewer: Option<i64>,
) -> AppResult<Vec<EmojiReaction>> {
    let mut found = crate::reactions::for_statuses(state, &[id], viewer)
        .await
        .remove(&id)
        .unwrap_or_default();
    let ids: Vec<i64> = found.iter().flat_map(|r| r.account_ids.clone()).collect();
    let accounts: Vec<Account> = sqlx::query_as::<_, Account>(
        r#"SELECT * FROM accounts a
           WHERE a.id = ANY($1::bigint[])
             AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM blocks
                 WHERE (account_id = $2 AND target_account_id = a.id)
                    OR (account_id = a.id AND target_account_id = $2)))
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM mutes WHERE account_id = $2 AND target_account_id = a.id))"#,
    )
    .bind(&ids)
    .bind(viewer)
    .fetch_all(&state.db)
    .await?;
    let entities = batch_accounts_to_api(state, &accounts).await;
    let by_id: std::collections::HashMap<i64, serde_json::Value> = accounts
        .iter()
        .zip(entities)
        .filter_map(|(a, e)| serde_json::to_value(e).ok().map(|v| (a.id, v)))
        .collect();
    for reaction in &mut found {
        reaction.accounts = Some(
            reaction
                .account_ids
                .iter()
                .filter_map(|id| by_id.get(id).cloned())
                .collect(),
        );
    }
    Ok(found)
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
    let name = crate::reactions::shown_name(emoji.trim_matches(':'));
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
    let Some(reaction) = crate::reactions::local(&state, &emoji).await? else {
        return Err(AppError::Unprocessable("Unrecognized emoji".into()));
    };
    match crate::reactions::of(&state, auth.account_id, id).await? {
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
/// counted as one (`crate::reactions::shown_name`).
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
    let name = crate::reactions::shown_name(emoji.trim_matches(':'));
    if let Some((_, Some(current))) = crate::reactions::of(&state, auth.account_id, id).await? {
        if crate::reactions::shown_name(&current.name) == name {
            unfavourite(&state, auth.account_id, id).await?;
        }
    }
    let (status, _) = fetch_status_with_account(&state, id).await?;
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}
