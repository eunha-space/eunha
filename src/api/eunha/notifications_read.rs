//! How far a member has read their notifications, for a service that shows
//! them somewhere else too (the Naru app) and keeps the two in step. It is the
//! `notifications` marker of `/api/v1/markers`, under the notification scopes:
//! Mastodon's takes `write:statuses`, which also lets a token post.
//!
//! With it comes how many chats are unread: a direct message notifies as a
//! mention, but is read in its chat (`chats`), not by the marker.
//!
//! Mastodon: none

use axum::{routing::get, Extension, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    api::eunha::{chats::unread_chats, two_factor::signed_in},
    error::{AppError, AppResult},
    http::extractors::Params,
    http::middleware::AuthenticatedUser,
    state::AppState,
};

pub fn routes() -> Router {
    Router::new().route("/api/eunha/v1/notifications/read", get(show).post(update))
}

/// `GET /api/eunha/v1/notifications/read`: the last notification read, null
/// for a member who has read none.
pub async fn show(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Value>> {
    let (account_id, user_id) = signed_in(auth, "read:notifications")?;
    answer(&state, account_id, user_id).await
}

#[derive(Debug, Deserialize)]
pub struct Update {
    pub last_read_id: Value,
}

/// `POST /api/eunha/v1/notifications/read`: everything up to `last_read_id`
/// is read. Only ever forward, since the member may have read further
/// here meanwhile, and no further than their newest notification, so that none
/// still to come is read already.
pub async fn update(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(form): Params<Update>,
) -> AppResult<Json<Value>> {
    let (account_id, user_id) = signed_in(auth, "write:notifications")?;
    let id: i64 = match &form.last_read_id {
        Value::String(id) => id.trim().parse().ok(),
        id => id.as_i64(),
    }
    .filter(|id| *id > 0)
    .ok_or_else(|| AppError::Unprocessable("last_read_id is not a notification's id".into()))?;
    sqlx::query(
        "INSERT INTO markers (user_id, timeline, last_read_id, lock_version, updated_at, created_at)
         SELECT $1, 'notifications', LEAST($3, max(n.id)), 1, now(), now()
         FROM notifications n WHERE n.account_id = $2
         HAVING max(n.id) IS NOT NULL
         ON CONFLICT (user_id, timeline) DO UPDATE
           SET last_read_id = EXCLUDED.last_read_id,
               lock_version = markers.lock_version + 1,
               updated_at = now()
           WHERE markers.last_read_id < EXCLUDED.last_read_id",
    )
    .bind(user_id)
    .bind(account_id)
    .bind(id)
    .execute(&state.db)
    .await?;
    answer(&state, account_id, user_id).await
}

async fn answer(state: &AppState, account_id: i64, user_id: i64) -> AppResult<Json<Value>> {
    let last_read_id: Option<i64> = sqlx::query_scalar(
        "SELECT last_read_id FROM markers
         WHERE user_id = $1 AND timeline = 'notifications' AND last_read_id > 0",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(Json(json!({
        "last_read_id": last_read_id.map(|id| id.to_string()),
        "unread_chats": unread_chats(state, account_id).await?,
    })))
}
