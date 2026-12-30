//! The notification policy: which notifications are filtered into requests.
//!
//! Mastodon: app/controllers/api/v1/notifications/policies_controller.rb
//! Mastodon: app/controllers/api/v2/notifications/policies_controller.rb
//! Mastodon: app/serializers/rest/notification_policy_serializer.rb
//! Mastodon: app/serializers/rest/v1/notification_policy_serializer.rb

use crate::{
    entities::types::{NotificationPolicy, NotificationPolicySummary, NotificationPolicyV1},
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    state::AppState,
};
use axum::{extract::Extension, Json};
use serde::Deserialize;

// ── GET /api/v2/notifications/policy ─────────────────────────────────────

/// A `NotificationPolicy` row, or the column defaults (limited accounts and
/// private mentions filtered), in `[not_following, not_followers,
/// new_accounts, private_mentions, limited_accounts, bots]` order.
pub(crate) async fn load_policy(state: &AppState, account_id: i64) -> AppResult<[i32; 6]> {
    Ok(sqlx::query!(
        r#"SELECT for_not_following, for_not_followers, for_new_accounts,
                  for_private_mentions, for_limited_accounts, for_bots
           FROM notification_policies WHERE account_id = $1"#,
        account_id,
    )
    .fetch_optional(&state.db)
    .await?
    .map_or([0, 0, 0, 1, 1, 0], |p| {
        [
            p.for_not_following,
            p.for_not_followers,
            p.for_new_accounts,
            p.for_private_mentions,
            p.for_limited_accounts,
            p.for_bots,
        ]
    }))
}

/// `NotificationPolicy#summarize!`: of the first 100 requests from accounts not
/// suspended, how many there are and how many notifications they hold.
pub(crate) async fn policy_summary(
    state: &AppState,
    account_id: i64,
) -> AppResult<NotificationPolicySummary> {
    let row = sqlx::query!(
        r#"SELECT count(*) AS "requests!", COALESCE(sum(notifications_count), 0)::bigint AS "notifications!"
           FROM (SELECT r.notifications_count FROM notification_requests r
                 JOIN accounts a ON a.id = r.from_account_id
                 WHERE r.account_id = $1 AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                 LIMIT 100) r"#,
        account_id,
    )
    .fetch_one(&state.db)
    .await?;
    Ok(NotificationPolicySummary {
        pending_requests_count: row.requests,
        pending_notifications_count: row.notifications,
    })
}

/// `{ accept: 0, filter: 1, drop: 2 }`.
pub(crate) fn policy_name(v: i32) -> String {
    match v {
        1 => "filter",
        2 => "drop",
        _ => "accept",
    }
    .to_string()
}

pub(crate) fn parse_policy(s: &str) -> AppResult<i32> {
    match s {
        "accept" => Ok(0),
        "filter" => Ok(1),
        "drop" => Ok(2),
        other => Err(AppError::Unprocessable(format!(
            "'{other}' is not a valid policy"
        ))),
    }
}

pub(crate) async fn store_policy(state: &AppState, account_id: i64, p: [i32; 6]) -> AppResult<()> {
    sqlx::query!(
        r#"INSERT INTO notification_policies
             (account_id, for_not_following, for_not_followers, for_new_accounts,
              for_private_mentions, for_limited_accounts, for_bots, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
           ON CONFLICT (account_id) DO UPDATE SET
             for_not_following = $2, for_not_followers = $3, for_new_accounts = $4,
             for_private_mentions = $5, for_limited_accounts = $6, for_bots = $7,
             updated_at = now()"#,
        account_id,
        p[0],
        p[1],
        p[2],
        p[3],
        p[4],
        p[5],
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

// ── /api/v2/notifications/policy ──────────────────────────────────────────

/// `REST::NotificationPolicySerializer`.
pub async fn get_notification_policy(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<NotificationPolicy>> {
    auth.require_scope("read:notifications")?;
    let p = load_policy(&state, auth.account_id).await?;
    Ok(Json(NotificationPolicy {
        for_not_following: policy_name(p[0]),
        for_not_followers: policy_name(p[1]),
        for_new_accounts: policy_name(p[2]),
        for_private_mentions: policy_name(p[3]),
        for_limited_accounts: policy_name(p[4]),
        for_bots: policy_name(p[5]),
        summary: policy_summary(&state, auth.account_id).await?,
    }))
}

#[derive(Debug, Deserialize)]
pub struct UpdateNotificationPolicyForm {
    pub for_not_following: Option<String>,
    pub for_not_followers: Option<String>,
    pub for_new_accounts: Option<String>,
    pub for_private_mentions: Option<String>,
    pub for_limited_accounts: Option<String>,
    pub for_bots: Option<String>,
}

pub async fn update_notification_policy(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<
        UpdateNotificationPolicyForm,
    >,
) -> AppResult<Json<NotificationPolicy>> {
    auth.require_scope("write:notifications")?;
    let mut p = load_policy(&state, auth.account_id).await?;
    for (slot, value) in [
        (0, &form.for_not_following),
        (1, &form.for_not_followers),
        (2, &form.for_new_accounts),
        (3, &form.for_private_mentions),
        (4, &form.for_limited_accounts),
        (5, &form.for_bots),
    ] {
        if let Some(v) = value {
            p[slot] = parse_policy(v)?;
        }
    }
    store_policy(&state, auth.account_id, p).await?;
    get_notification_policy(state, Extension(auth)).await
}

// ── /api/v1/notifications/policy ──────────────────────────────────────────

/// `REST::V1::NotificationPolicySerializer`: anything but accept is a filter.
pub async fn get_notification_policy_v1(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<NotificationPolicyV1>> {
    auth.require_scope("read:notifications")?;
    let p = load_policy(&state, auth.account_id).await?;
    Ok(Json(NotificationPolicyV1 {
        filter_not_following: p[0] != 0,
        filter_not_followers: p[1] != 0,
        filter_new_accounts: p[2] != 0,
        filter_private_mentions: p[3] != 0,
        filter_bots: p[5] != 0,
        summary: policy_summary(&state, auth.account_id).await?,
    }))
}

#[derive(Debug, Deserialize)]
pub struct UpdateNotificationPolicyV1Form {
    pub filter_not_following: Option<crate::http::extractors::FlexBool>,
    pub filter_not_followers: Option<crate::http::extractors::FlexBool>,
    pub filter_new_accounts: Option<crate::http::extractors::FlexBool>,
    pub filter_private_mentions: Option<crate::http::extractors::FlexBool>,
    pub filter_bots: Option<crate::http::extractors::FlexBool>,
}

/// The V1 compatibility setters: true filters, false accepts.
pub async fn update_notification_policy_v1(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<
        UpdateNotificationPolicyV1Form,
    >,
) -> AppResult<Json<NotificationPolicyV1>> {
    auth.require_scope("write:notifications")?;
    let mut p = load_policy(&state, auth.account_id).await?;
    for (slot, value) in [
        (0, form.filter_not_following),
        (1, form.filter_not_followers),
        (2, form.filter_new_accounts),
        (3, form.filter_private_mentions),
        (5, form.filter_bots),
    ] {
        if let Some(v) = value {
            p[slot] = i32::from(v.0);
        }
    }
    store_policy(&state, auth.account_id, p).await?;
    get_notification_policy_v1(state, Extension(auth)).await
}
