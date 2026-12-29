//! Follow requests: list pending inbound follow requests and authorize or
//! reject them (updating relationships and notifying via federation).
//!
//! Mastodon: app/controllers/api/v1/follow_requests_controller.rb
//! Mastodon: app/services/authorize_follow_service.rb
//! Mastodon: app/services/reject_follow_service.rb
//! Mastodon: app/workers/authorize_follow_worker.rb

use super::*;
use crate::accounts::relationships::authorize_follow;
use crate::db::lookup;

// ── GET /api/v1/follow_requests ───────────────────────────────────────────

pub async fn get_follow_requests(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<PaginationParams>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:follows")?;
    let limit = q.limit_clamped(40, 80);
    let max_id = q.max_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let since_id = q.since_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let min_id = q.min_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    // Paginate by follow_request.id (matching Mastodon's FollowRequest.paginate_by_max_id)
    let rows = sqlx::query!(
        r#"SELECT f.id AS req_id, f.account_id FROM follow_requests f
           WHERE f.target_account_id = $1
             AND ($2::bigint IS NULL OR f.id < $2)
             AND ($3::bigint IS NULL OR f.id > $3)
             AND ($5::bigint IS NULL OR f.id > $5)
           ORDER BY f.id DESC LIMIT $4"#,
        auth.account_id,
        max_id,
        since_id,
        limit,
        min_id
    )
    .fetch_all(&state.db)
    .await?;

    let first_req_id = rows.first().map(|r| r.req_id.to_string());
    let last_req_id = rows.last().map(|r| r.req_id.to_string());
    let account_ids: Vec<i64> = rows.iter().map(|r| r.account_id).collect();

    let accounts = lookup::accounts(&state.db, &account_ids).await?;
    let account_map: std::collections::HashMap<i64, Account> =
        accounts.into_iter().map(|a| (a.id, a)).collect();
    let accounts_ordered: Vec<Account> = account_ids
        .iter()
        .filter_map(|id| account_map.get(id).cloned())
        .collect();

    let api_accounts = batch_accounts_to_api(&state, &accounts_ordered).await;
    let bounds = first_req_id.zip(last_req_id);
    let resp_headers = crate::api::mastodon::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((resp_headers, Json(api_accounts)))
}

// ── POST /api/v1/follow_requests/:id/authorize ────────────────────────────

/// `Api::V1::FollowRequestsController#authorize`: `AuthorizeFollowService`,
/// which answers 404 when there is no request, and a `follow` notification
/// of the new follower (`LocalNotificationWorker`).
pub async fn authorize_follow_request(
    state: AppState,
    Path(requester_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:follows")?;
    if !authorize_follow(&state, requester_id, auth.account_id).await? {
        return Err(AppError::NotFound);
    }

    fetch_account(&state, requester_id).await?;
    push::create_and_push(&state, auth.account_id, requester_id, "follow", None).await;

    build_relationship(&state, auth.account_id, requester_id)
        .await
        .map(Json)
}

// ── POST /api/v1/follow_requests/:id/reject ───────────────────────────────

/// `Api::V1::FollowRequestsController#reject`: `RejectFollowService`, which
/// answers 404 when there is no request.
pub async fn reject_follow_request(
    state: AppState,
    Path(requester_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:follows")?;
    if !crate::accounts::relationships::reject_follow(&state, requester_id, auth.account_id).await?
    {
        return Err(AppError::NotFound);
    }
    build_relationship(&state, auth.account_id, requester_id)
        .await
        .map(Json)
}
