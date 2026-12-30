//! Notification requests: who sent notifications the policy filtered.
//!
//! Mastodon: app/controllers/api/v1/notifications/requests_controller.rb
//! Mastodon: app/serializers/rest/notification_request_serializer.rb

use crate::{
    api::mastodon::notifications::rendered_by_id,
    db::{lookup, models::Account},
    entities::{
        accounts::{
            apply_account_stats, batch_account_emojis, batch_account_roles, batch_account_stats,
            fetch_account_emojis,
        },
        types::{NotificationPagination, NotificationRequest},
    },
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    push::requests::{accept_request, dismiss_request, unfilter_jobs_key},
    state::AppState,
};
use axum::{
    extract::{Extension, Path, Query},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

// ── GET /api/v1/notifications/requests ───────────────────────────────────

pub async fn get_notification_requests(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Query(pagination): Query<NotificationPagination>,
    uri: Uri,
    req_headers: HeaderMap,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:notifications")?;
    let limit = pagination.limit.unwrap_or(40).clamp(1, 80);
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

    let rows = sqlx::query!(
        r#"SELECT nr.id, nr.from_account_id, nr.last_status_id, nr.notifications_count, nr.created_at, nr.updated_at
           FROM notification_requests nr
           -- `without_suspended`: none from a suspended or deleting account.
           JOIN accounts a ON a.id = nr.from_account_id
             AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
           WHERE nr.account_id = $1
             AND ($3::bigint IS NULL OR nr.id < $3)
             AND ($4::bigint IS NULL OR nr.id > $4)
             AND ($5::bigint IS NULL OR nr.id > $5)
           ORDER BY CASE WHEN $5::bigint IS NULL THEN -nr.id ELSE nr.id END
           LIMIT $2"#,
        auth.account_id, limit, max_id, since_id, min_id,
    )
    .fetch_all(&state.db)
    .await?;
    let rows = crate::api::mastodon::timelines::newest_first(min_id, rows);

    // Batch-fetch and enrich all last statuses up front
    let last_status_ids: Vec<i64> = rows
        .iter()
        .filter_map(|r| r.last_status_id)
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();

    let mut last_status_map: std::collections::HashMap<i64, crate::entities::types::Status> =
        std::collections::HashMap::new();

    if !last_status_ids.is_empty() {
        let ls_statuses: Vec<crate::db::models::Status> = sqlx::query_as!(
            crate::db::models::Status,
            "SELECT
             id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
             sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
             account_id, application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at,
             trendable, ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
             FROM statuses WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL
               AND (visibility <> 2 OR account_id = $2 OR EXISTS (
                     SELECT 1 FROM follows f
                     WHERE f.account_id = $2 AND f.target_account_id = statuses.account_id))",
            &last_status_ids,
            auth.account_id,
        )
        .fetch_all(&state.db)
        .await?;

        last_status_map = rendered_by_id(&state, ls_statuses, auth.account_id).await?;
    }

    // Batch-fetch account emojis/roles for notification request senders
    let req_account_ids: Vec<i64> = rows.iter().map(|r| r.from_account_id).collect();
    let req_db_accounts: Vec<Account> = if !req_account_ids.is_empty() {
        lookup::accounts(&state.db, &req_account_ids)
            .await
            .unwrap_or_default()
    } else {
        vec![]
    };
    let req_acc_emojis_map = batch_account_emojis(&state, &req_db_accounts).await;
    let req_acc_roles_map = batch_account_roles(&state, &req_db_accounts).await;
    let req_acc_stats_map = batch_account_stats(
        &state,
        &req_db_accounts.iter().map(|a| a.id).collect::<Vec<_>>(),
    )
    .await;
    let req_acc_map: std::collections::HashMap<i64, Account> =
        req_db_accounts.into_iter().map(|a| (a.id, a)).collect();

    let mut result: Vec<NotificationRequest> = Vec::with_capacity(rows.len());
    for r in rows {
        let Some(acc) = req_acc_map.get(&r.from_account_id) else {
            continue;
        };
        let last_status = r.last_status_id.and_then(|id| last_status_map.remove(&id));
        let mut api_account = crate::entities::convert::account_from_db(&state.urls, acc);
        api_account.emojis = req_acc_emojis_map.get(&acc.id).cloned().unwrap_or_default();
        api_account.set_roles(req_acc_roles_map.get(&acc.id).cloned().unwrap_or_default());
        if let Some(stats) = req_acc_stats_map.get(&acc.id) {
            stats.apply(&mut api_account);
        }
        result.push(NotificationRequest {
            id: r.id.to_string(),
            created_at: crate::entities::convert::mastodon_date(r.created_at),
            updated_at: crate::entities::convert::mastodon_date(r.updated_at),
            notifications_count: r.notifications_count.to_string(),
            last_status,
            account: api_account,
        });
    }

    let bounds = result
        .first()
        .zip(result.last())
        .map(|(n, o)| (n.id.as_str(), o.id.as_str()));
    let resp_headers = crate::api::mastodon::link_headers(&req_headers, &uri, bounds);
    crate::email::subscriptions::fill(&state, result.iter_mut().map(|n| &mut n.account)).await;
    Ok((resp_headers, Json(result)))
}

pub(crate) async fn request_sender(state: &AppState, account_id: i64, id: i64) -> AppResult<i64> {
    sqlx::query_scalar!(
        "SELECT from_account_id FROM notification_requests WHERE id = $1 AND account_id = $2",
        id,
        account_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

// ── POST /api/v1/notifications/requests/:id/accept ───────────────────────

pub async fn accept_notification_request(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:notifications")?;
    let from = request_sender(&state, auth.account_id, id).await?;
    accept_request(&state, auth.account_id, from).await?;
    Ok(Json(serde_json::json!({})))
}

// ── POST /api/v1/notifications/requests/:id/dismiss ──────────────────────

pub async fn dismiss_notification_request(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:notifications")?;
    let from = request_sender(&state, auth.account_id, id).await?;
    dismiss_request(&state, auth.account_id, from).await?;
    Ok(Json(serde_json::json!({})))
}

#[derive(Debug, Deserialize)]
pub struct BulkRequestsForm {
    #[serde(default)]
    pub id: crate::http::extractors::FlexIds,
}

/// `set_requests`: the caller's requests among the `id[]` given.
pub(crate) async fn bulk_senders(
    state: &AppState,
    account_id: i64,
    ids: &[i64],
) -> AppResult<Vec<i64>> {
    Ok(sqlx::query_scalar!(
        "SELECT from_account_id FROM notification_requests WHERE account_id = $1 AND id = ANY($2)",
        account_id,
        ids,
    )
    .fetch_all(&state.db)
    .await?)
}

// ── POST /api/v1/notifications/requests/accept_all ───────────────────────

/// `accept_bulk`.
pub async fn accept_all_notification_requests(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<BulkRequestsForm>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:notifications")?;
    for from in bulk_senders(&state, auth.account_id, &form.id.0).await? {
        accept_request(&state, auth.account_id, from).await?;
    }
    Ok(Json(serde_json::json!({})))
}

// ── POST /api/v1/notifications/requests/dismiss_all ──────────────────────

/// `dismiss_bulk`.
pub async fn dismiss_all_notification_requests(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<BulkRequestsForm>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:notifications")?;
    for from in bulk_senders(&state, auth.account_id, &form.id.0).await? {
        dismiss_request(&state, auth.account_id, from).await?;
    }
    Ok(Json(serde_json::json!({})))
}

// ── GET /api/v1/notifications/requests/merged ────────────────────────────

/// `merged?`: whether every `UnfilterNotificationsWorker` queued for the
/// account has finished.
pub async fn get_notification_requests_merged(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("read:notifications")?;
    let mut redis = state.redis_coordination.clone();
    let pending: Option<i64> = redis::cmd("GET")
        .arg(unfilter_jobs_key(&state, auth.account_id))
        .query_async(&mut redis)
        .await
        .map_err(anyhow::Error::from)?;
    Ok(Json(
        serde_json::json!({ "merged": pending.unwrap_or(0) <= 0 }),
    ))
}

// ── GET /api/v1/notifications/requests/:id ───────────────────────────────

pub async fn get_notification_request(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<NotificationRequest>> {
    auth.require_scope("read:notifications")?;
    let r = sqlx::query!(
        r#"SELECT nr.id, nr.from_account_id, nr.last_status_id, nr.notifications_count, nr.created_at, nr.updated_at
           FROM notification_requests nr
           WHERE nr.id = $1 AND nr.account_id = $2"#,
        id, auth.account_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let acc = lookup::existing_account(&state.db, r.from_account_id).await?;

    let last_status = fetch_last_status(&state, r.last_status_id, auth.account_id).await;
    let mut api_account = crate::entities::convert::account_from_db(&state.urls, &acc);
    api_account.emojis = fetch_account_emojis(&state, &acc).await;
    api_account.set_roles({
        let m = batch_account_roles(&state, std::slice::from_ref(&acc)).await;
        m.get(&acc.id).cloned().unwrap_or_default()
    });
    apply_account_stats(&state, &mut api_account, acc.id).await;
    crate::email::subscriptions::fill(&state, std::iter::once(&mut api_account)).await;
    Ok(Json(NotificationRequest {
        id: r.id.to_string(),
        created_at: crate::entities::convert::mastodon_date(r.created_at),
        updated_at: crate::entities::convert::mastodon_date(r.updated_at),
        notifications_count: r.notifications_count.to_string(),
        last_status,
        account: api_account,
    }))
}

// ── Helpers ────────────────────────────────────────────────────────────────

/// `NotificationRequestSerializer#last_status`, rendered for `viewer_id`,
/// the request's recipient.
pub(crate) async fn fetch_last_status(
    state: &AppState,
    last_status_id: Option<i64>,
    viewer_id: i64,
) -> Option<crate::entities::types::Status> {
    let status_id = last_status_id?;
    let s = sqlx::query_as!(
        crate::db::models::Status,
        "SELECT
         id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url, sensitive,
         visibility, spoiler_text, reply, language, conversation_id, local, account_id,
         application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at, trendable,
         ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         FROM statuses WHERE id = $1 AND deleted_at IS NULL
               AND (visibility <> 2 OR account_id = $2 OR EXISTS (
                     SELECT 1 FROM follows f
                     WHERE f.account_id = $2 AND f.target_account_id = statuses.account_id))",
        status_id,
        viewer_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()??;
    crate::entities::statuses::serialize_status_for_viewer(state, &s, viewer_id)
        .await
        .ok()
}
