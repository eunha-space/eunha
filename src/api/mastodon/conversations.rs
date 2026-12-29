//! Direct conversations: listing, reading and removing them, and keeping
//! them up to date as posts arrive.
//!
//! Mastodon: app/controllers/api/v1/conversations_controller.rb
//! Mastodon: app/serializers/rest/conversation_serializer.rb
//! Mastodon: app/models/account_conversation.rb
//! Mastodon: app/workers/push_conversation_worker.rb

use crate::statuses::conversations::build_conversation_response;
use crate::statuses::conversations::push_to_streaming;
use crate::statuses::conversations::render_conversations;
use crate::statuses::conversations::ConvRow;
use axum::{
    extract::{Extension, Path, Query},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};

use crate::entities::types::{Conversation, PaginationParams};
use crate::{
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    state::AppState,
};

// ── GET /api/v1/conversations ─────────────────────────────────────────────

pub async fn get_conversations(
    state: AppState,
    Query(pagination): Query<PaginationParams>,
    uri: Uri,
    req_headers: HeaderMap,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:statuses")?;
    let limit = pagination.limit_clamped(20, 40);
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

    // Mastodon paginates conversations by last_status_id
    let rows: Vec<ConvRow> = if min_id.is_some() {
        sqlx::query_as!(
            ConvRow,
            r#"SELECT ac.id, ac.unread, ac.participant_account_ids, ac.last_status_id
               FROM account_conversations ac
               WHERE ac.account_id = $1
                 AND ($2::bigint IS NULL OR ac.last_status_id > $2)
               ORDER BY ac.last_status_id ASC NULLS LAST
               LIMIT $3"#,
            auth.account_id,
            min_id,
            limit,
        )
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query_as!(
            ConvRow,
            r#"SELECT ac.id, ac.unread, ac.participant_account_ids, ac.last_status_id
               FROM account_conversations ac
               WHERE ac.account_id = $1
                 AND ($2::bigint IS NULL OR ac.last_status_id < $2)
                 AND ($4::bigint IS NULL OR ac.last_status_id > $4)
               ORDER BY ac.last_status_id DESC NULLS LAST
               LIMIT $3"#,
            auth.account_id,
            max_id,
            limit,
            since_id,
        )
        .fetch_all(&state.db)
        .await?
    };
    // A `min_id` page reads newest first too.
    let rows = crate::api::mastodon::timelines::newest_first(min_id, rows);

    if rows.is_empty() {
        return Ok((HeaderMap::new(), Json(Vec::<Conversation>::new())).into_response());
    }

    let result = render_conversations(&state, auth.account_id, &rows).await?;

    // Link header cursors use last_status_id (matching Mastodon's pagination_max_id/since_id)
    let newest_cursor = rows
        .first()
        .and_then(|r| r.last_status_id)
        .map(|id| id.to_string());
    let oldest_cursor = rows
        .last()
        .and_then(|r| r.last_status_id)
        .map(|id| id.to_string());
    let bounds = newest_cursor.zip(oldest_cursor);
    let resp_headers = super::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    let mut resp = (resp_headers, Json(result)).into_response();
    resp.extensions_mut()
        .insert(crate::entities::feature_approval::Hydrated);
    Ok(resp)
}

// ── DELETE /api/v1/conversations/:id ─────────────────────────────────────

pub async fn delete_conversation(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:conversations")?;
    let deleted = sqlx::query!(
        "DELETE FROM account_conversations WHERE id = $1 AND account_id = $2 RETURNING id",
        id,
        auth.account_id,
    )
    .fetch_optional(&state.db)
    .await?;

    if deleted.is_none() {
        return Err(AppError::NotFound);
    }

    Ok(Json(serde_json::json!({})))
}

// ── POST /api/v1/conversations/:id/unread ────────────────────────────────

pub async fn mark_conversation_unread(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Conversation>> {
    auth.require_scope("write:conversations")?;

    struct Updated {
        participant_account_ids: Vec<i64>,
        last_status_id: Option<i64>,
    }
    let updated = sqlx::query_as!(
        Updated,
        "UPDATE account_conversations SET unread = true WHERE id = $1 AND account_id = $2 RETURNING participant_account_ids, last_status_id",
        id,
        auth.account_id,
    )
    .fetch_optional(&state.db)
    .await?;

    let Some(row) = updated else {
        return Err(AppError::NotFound);
    };

    let conv = build_conversation_response(
        &state,
        auth.account_id,
        id,
        true,
        row.participant_account_ids,
        row.last_status_id,
    )
    .await?;
    push_to_streaming(&state, id).await;
    Ok(Json(conv))
}

// ── POST /api/v1/conversations/:id/read ──────────────────────────────────

pub async fn mark_conversation_read(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Conversation>> {
    auth.require_scope("write:conversations")?;

    struct Updated {
        participant_account_ids: Vec<i64>,
        last_status_id: Option<i64>,
    }
    let updated = sqlx::query_as!(
        Updated,
        "UPDATE account_conversations SET unread = false WHERE id = $1 AND account_id = $2 RETURNING participant_account_ids, last_status_id",
        id,
        auth.account_id,
    )
    .fetch_optional(&state.db)
    .await?;

    let Some(row) = updated else {
        return Err(AppError::NotFound);
    };

    let conv = build_conversation_response(
        &state,
        auth.account_id,
        id,
        false,
        row.participant_account_ids,
        row.last_status_id,
    )
    .await?;
    push_to_streaming(&state, id).await;
    Ok(Json(conv))
}
