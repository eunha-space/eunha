//! `GET /api/v1/favourites`: the viewer's favourited posts.
//!
//! Mastodon: app/controllers/api/v1/favourites_controller.rb

use axum::{
    extract::{Extension, Query},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};

use super::{timelines::build_status_list_with_filters, types::PaginationParams};
use crate::{error::AppResult, middleware::AuthenticatedUser, state::AppState};

// ── GET /api/v1/favourites ────────────────────────────────────────────────

pub async fn get_favourites(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<PaginationParams>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:favourites")?;
    let limit = q.limit_clamped(20, 40);
    let max_id = q.max_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let since_id = q.since_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let min_id = q.min_id.as_deref().and_then(|s| s.parse::<i64>().ok());

    // Fetch (sort_id, status_id) pairs ordered by favourite sort_id so that
    // pagination reflects the time the favourite was created, not the status age.
    struct FRow {
        sort_id: i64,
        status_id: i64,
    }
    let frows: Vec<FRow> = if min_id.is_some() {
        sqlx::query_as!(
            FRow,
            r#"SELECT f.id AS sort_id, f.status_id FROM favourites f
               JOIN statuses s ON s.id = f.status_id
               WHERE f.account_id = $1
                 AND s.deleted_at IS NULL
                 -- Followers-only: for those who still follow its author.
                 AND (s.visibility <> 2 OR s.account_id = $1 OR EXISTS (
                       SELECT 1 FROM follows fo WHERE fo.account_id = $1 AND fo.target_account_id = s.account_id))
                 AND ($2::bigint IS NULL OR f.id > $2)
               ORDER BY f.id ASC LIMIT $3"#,
            auth.account_id,
            min_id,
            limit
        )
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query_as!(
            FRow,
            r#"SELECT f.id AS sort_id, f.status_id FROM favourites f
               JOIN statuses s ON s.id = f.status_id
               WHERE f.account_id = $1
                 AND s.deleted_at IS NULL
                 -- Followers-only: for those who still follow its author.
                 AND (s.visibility <> 2 OR s.account_id = $1 OR EXISTS (
                       SELECT 1 FROM follows fo WHERE fo.account_id = $1 AND fo.target_account_id = s.account_id))
                 AND ($2::bigint IS NULL OR f.id < $2)
                 AND ($3::bigint IS NULL OR f.id > $3)
               ORDER BY f.id DESC LIMIT $4"#,
            auth.account_id,
            max_id,
            since_id,
            limit
        )
        .fetch_all(&state.db)
        .await?
    };
    // A `min_id` page reads newest first too.
    let frows = crate::api::mastodon::timelines::newest_first(min_id, frows);

    let sort_ids: Vec<i64> = frows.iter().map(|r| r.sort_id).collect();
    let status_id_order: Vec<i64> = frows.iter().map(|r| r.status_id).collect();

    // Fetch the actual status rows, then re-sort into favourite order.
    let mut status_map_by_id: std::collections::HashMap<i64, crate::db::models::Status> = {
        if status_id_order.is_empty() {
            std::collections::HashMap::new()
        } else {
            sqlx::query_as!(
                crate::db::models::Status,
                "SELECT
                 id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
                 sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
                 account_id, application_id, in_reply_to_account_id, poll_id, deleted_at,
                 edited_at, trendable, ordered_media_attachment_ids, fetched_replies_at,
                 quote_approval_policy
                 FROM statuses WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL",
                &status_id_order,
            )
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .map(|s| (s.id, s))
            .collect()
        }
    };

    // Rebuild in favourite sort order (drop any status deleted between queries).
    let statuses: Vec<crate::db::models::Status> = status_id_order
        .iter()
        .filter_map(|id| status_map_by_id.remove(id))
        .collect();

    if statuses.is_empty() {
        return Ok((HeaderMap::new(), Json(vec![])));
    }

    let result = build_status_list_with_filters(&state, statuses, Some(auth.account_id)).await?;

    // Link header cursors use sort_ids (favourite creation order), not status IDs.
    let bounds = sort_ids
        .first()
        .zip(sort_ids.last())
        .map(|(n, o)| (n.to_string(), o.to_string()));
    let resp_headers = super::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((resp_headers, Json(result)))
}
