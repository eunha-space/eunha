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

use std::collections::HashMap;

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
        types::{self, Status},
    },
    db::models::{vis, Account},
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    reactions::{EmojiReaction, ReactedBy},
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

/// Those of the accounts `ids` to show as having reacted, by id: not the
/// suspended, those blocked either way, or those the viewer muted, as
/// `favourited_by` leaves them out.
async fn shown_accounts(
    state: &AppState,
    ids: &[i64],
    viewer: Option<i64>,
) -> sqlx::Result<HashMap<i64, types::Account>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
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
    .bind(ids)
    .bind(viewer)
    .fetch_all(&state.db)
    .await?;
    let entities = batch_accounts_to_api(state, &accounts).await;
    Ok(accounts.iter().map(|a| a.id).zip(entities).collect())
}

/// The post's reactions, each with the accounts that made it.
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
    let accounts = shown_accounts(state, &ids, viewer).await?;
    for reaction in &mut found {
        reaction.accounts = Some(
            reaction
                .account_ids
                .iter()
                .filter_map(|id| serde_json::to_value(accounts.get(id)?).ok())
                .collect(),
        );
    }
    Ok(found)
}

/// Who reacted to each of the direct messages `ids`, first to last, a plain
/// favourite included: `reacted_by` on the status of a message, which a chat
/// draws under it. A public post only counts its reactions, since there may be
/// any number, and lists who made them when asked.
pub(crate) async fn reacted_by(
    state: &AppState,
    ids: &[i64],
    viewer: Option<i64>,
) -> HashMap<i64, Vec<ReactedBy>> {
    let found = crate::reactions::favourites_of(state, ids).await;
    let mut people: Vec<i64> = found.values().flatten().map(|(id, _)| *id).collect();
    people.sort_unstable();
    people.dedup();
    let accounts = match shown_accounts(state, &people, viewer).await {
        Ok(accounts) => accounts,
        Err(error) => {
            tracing::warn!(%error, "could not read the accounts that reacted");
            return HashMap::new();
        }
    };
    found
        .into_iter()
        .map(|(id, reactions)| {
            let shown = reactions
                .into_iter()
                .filter_map(|(account_id, emoji)| {
                    let account = accounts.get(&account_id)?.clone();
                    let (name, url, static_url) = match emoji {
                        Some(emoji) => (Some(emoji.name), emoji.url, emoji.static_url),
                        None => (None, None, None),
                    };
                    Some(ReactedBy {
                        name,
                        url,
                        static_url,
                        account,
                    })
                })
                .collect();
            (id, shown)
        })
        .collect()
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
