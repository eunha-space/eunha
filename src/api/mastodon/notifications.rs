//! Notifications as Mastodon's first API lists them; the grouped v2 API,
//! notification requests and the policy are beneath.
//!
//! Mastodon: app/controllers/api/v1/notifications_controller.rb

/// The SQL that keeps out of `notifications n` the reactions to direct
/// messages. None is made any more (`crate::push`), so these are the ones
/// saved before, which stay in the database and are not shown (the
/// `direct-message-reactions-not-notified` divergence). 3 is `vis::DIRECT`.
macro_rules! not_direct_message_reaction {
    () => {
        " AND (CASE WHEN n.activity_type = 'Favourite' THEN
                 (SELECT ds.visibility FROM favourites df JOIN statuses ds ON ds.id = df.status_id
                  WHERE df.id = n.activity_id)
               END) IS DISTINCT FROM 3"
    };
}

/// The SQL that keeps out of `notifications n` the severed relationships of
/// who followed nobody there. None is made any more
/// (`crate::moderation::severance`), so these are the ones saved before (the
/// `severed-followers-not-notified` divergence).
macro_rules! not_severed_followers_only {
    () => {
        " AND (CASE WHEN n.activity_type = 'AccountRelationshipSeveranceEvent' THEN
                 (SELECT se.following_count FROM account_relationship_severance_events se
                  WHERE se.id = n.activity_id)
               END) IS DISTINCT FROM 0"
    };
}

/// The SQL that keeps out of `notifications n` what is saved but shown to no
/// client.
macro_rules! not_kept_from_view {
    () => {
        concat!(
            not_direct_message_reaction!(),
            not_severed_followers_only!()
        )
    };
}

pub mod grouped;
pub mod policy;
pub mod requests;

use crate::{
    api::mastodon::notifications::grouped::{query_values, Browserable},
    db::{
        lookup,
        models::{Account, Notification as DbNotification},
    },
    entities::{
        accounts::{batch_account_emojis, batch_account_roles, batch_account_stats},
        convert::account_from_db,
        notifications::{
            batch_notification_status_ids, build_notification, collection_of, fetch_reports_map,
            moderation_warning_of, notification_fallback, severance_event_of,
        },
        types::{Notification, PaginationParams},
    },
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    state::AppState,
};
use axum::{
    extract::{Extension, Path, Query, RawQuery},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

// ── GET /api/v1/notifications ─────────────────────────────────────────────

/// Pleroma's `exclude_visibilities[]`: the visibilities whose mentions are
/// left out, so that a client with a place of its own for direct messages
/// can keep them out of the notifications (`notifications-exclude-visibilities`
/// in the divergences). `None` when none were given. Only a mention is
/// matched by its post's visibility; every other notification is kept.
fn excluded_visibilities(qs: Option<&str>) -> Option<Vec<i32>> {
    let excluded: Vec<i32> = query_values(qs, "exclude_visibilities")
        .unwrap_or_default()
        .iter()
        .filter_map(|v| match v.as_str() {
            "public" => Some(crate::db::models::vis::PUBLIC),
            "unlisted" => Some(crate::db::models::vis::UNLISTED),
            "private" => Some(crate::db::models::vis::PRIVATE),
            "direct" => Some(crate::db::models::vis::DIRECT),
            "limited" => Some(crate::db::models::vis::LIMITED),
            _ => None,
        })
        .collect();
    (!excluded.is_empty()).then_some(excluded)
}

/// The SQL that keeps a notification out under [`excluded_visibilities`],
/// bound as `$n` (`int[]`) on `notifications n`, any about a followers-only
/// post of someone the recipient does not follow, and any reaction to a
/// direct message.
///
/// The mention's visibility is looked up for each notification rather than
/// tested with `NOT EXISTS`: under the `OR`, PostgreSQL answers that from a
/// hash of every post with one of the visibilities, which it reads the whole
/// of `statuses` to make.
macro_rules! not_excluded_visibility {
    ($n:literal) => {
        concat!(
            " AND ($",
            $n,
            "::int[] IS NULL OR (CASE WHEN n.activity_type = 'Mention' THEN
                 (SELECT es.visibility FROM mentions em JOIN statuses es ON es.id = em.status_id
                  WHERE em.id = n.activity_id)
               END = ANY($",
            $n,
            "::int[])) IS NOT TRUE)
               AND NOT EXISTS (
                 SELECT 1 FROM statuses ps
                 WHERE ps.id = CASE n.activity_type
                         WHEN 'Mention' THEN (SELECT status_id FROM mentions WHERE id = n.activity_id)
                         WHEN 'Quote' THEN (SELECT status_id FROM quotes WHERE id = n.activity_id)
                         WHEN 'Poll' THEN (SELECT status_id FROM polls WHERE id = n.activity_id)
                         WHEN 'Status' THEN CASE WHEN n.type <> 'reblog' THEN n.activity_id END
                       END
                   AND ps.visibility = 2 AND ps.account_id <> n.account_id
                   AND NOT EXISTS (SELECT 1 FROM follows pf
                                   WHERE pf.account_id = n.account_id
                                     AND pf.target_account_id = ps.account_id))",
            not_kept_from_view!()
        )
    };
}

pub async fn get_notifications(
    state: AppState,
    Query(pagination): Query<PaginationParams>,
    RawQuery(qs): RawQuery,
    uri: Uri,
    req_headers: HeaderMap,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:notifications")?;
    let limit = pagination.limit_clamped(40, 80);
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

    let (types, exclude_types, account_id, include_filtered) = parse_notif_filters(qs.as_deref());
    let supported_types = query_values(qs.as_deref(), "supported_types");
    let excluded = excluded_visibilities(qs.as_deref());
    // Mastodon excludes filtered notifications by default; include all when include_filtered=true
    // or when filtering by account_id.
    let exclude_filtered = !include_filtered && account_id.is_none();

    let notifications: Vec<DbNotification> = if min_id.is_some() {
        sqlx::query_as(concat!(
            r#"SELECT n.* FROM notifications n
               JOIN accounts a ON a.id = n.from_account_id AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
               WHERE n.account_id = $1
                 AND ($2::bigint IS NULL OR n.id > $2)
                 AND ($5::text[] IS NULL OR n.type = ANY($5))
                 AND ($6::text[] IS NULL OR NOT (n.type = ANY($6)))
                 AND ($7::bigint IS NULL OR n.from_account_id = $7)
                 AND (NOT $8::boolean OR NOT n.filtered)"#,
            not_excluded_visibility!("9"),
            r#"
               ORDER BY n.id ASC
               LIMIT $4"#
            ),
        )
        .bind(auth.account_id)
        .bind(min_id)
        .bind(Option::<i64>::None)
        .bind(limit)
        .bind(types)
        .bind(exclude_types)
        .bind(account_id)
        .bind(exclude_filtered)
        .bind(excluded.as_deref())
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query_as(concat!(
            r#"SELECT n.* FROM notifications n
               JOIN accounts a ON a.id = n.from_account_id AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
               WHERE n.account_id = $1
                 AND ($2::bigint IS NULL OR n.id < $2)
                 AND ($3::bigint IS NULL OR n.id > $3)
                 AND ($5::text[] IS NULL OR n.type = ANY($5))
                 AND ($6::text[] IS NULL OR NOT (n.type = ANY($6)))
                 AND ($7::bigint IS NULL OR n.from_account_id = $7)
                 AND (NOT $8::boolean OR NOT n.filtered)"#,
            not_excluded_visibility!("9"),
            r#"
               ORDER BY n.id DESC
               LIMIT $4"#
            ),
        )
        .bind(auth.account_id)
        .bind(max_id)
        .bind(since_id)
        .bind(limit)
        .bind(types)
        .bind(exclude_types)
        .bind(account_id)
        .bind(exclude_filtered)
        .bind(excluded.as_deref())
        .fetch_all(&state.db)
        .await?
    };
    // A `min_id` page reads newest first too.
    let notifications = crate::api::mastodon::timelines::newest_first(min_id, notifications);

    if notifications.is_empty() {
        return Ok((HeaderMap::new(), Json(vec![])));
    }

    let from_account_ids: Vec<i64> = notifications
        .iter()
        .map(|n| n.from_account_id)
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    let from_accounts_vec: Vec<Account> = lookup::accounts(&state.db, &from_account_ids).await?;
    let from_account_map: std::collections::HashMap<i64, Account> =
        from_accounts_vec.into_iter().map(|a| (a.id, a)).collect();
    let (from_account_emojis_map, from_account_roles_map) = {
        let accs: Vec<Account> = from_account_map.values().cloned().collect();
        (
            batch_account_emojis(&state, &accs).await,
            batch_account_roles(&state, &accs).await,
        )
    };
    let from_account_stats_map = batch_account_stats(
        &state,
        &from_account_map.keys().copied().collect::<Vec<_>>(),
    )
    .await;

    let (notif_status_map_v1, status_api_map) =
        notification_statuses(&state, auth.account_id, &notifications).await?;

    // Batch-fetch reports for admin.report notifications (via activity_id/activity_type polymorphic association)
    let report_ids: Vec<i64> = notifications
        .iter()
        .filter_map(|n| {
            if n.r#type.as_deref() == Some("admin.report")
                && n.activity_type.as_deref() == Some("Report")
            {
                n.activity_id
            } else {
                None
            }
        })
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    let report_map = fetch_reports_map(&state, &report_ids).await?;

    let mut result = Vec::with_capacity(notifications.len());
    for n in &notifications {
        let Some(account) = from_account_map.get(&n.from_account_id) else {
            continue;
        };
        // A status-bearing notification whose target status is gone (deleted or
        // otherwise unavailable) would be an orphan: Mastodon cascade-deletes
        // such notifications when the status is removed, so they never appear.
        // Mirror that by skipping it here instead of emitting a statusless one.
        if let Some(sid) = notif_status_map_v1.get(&n.id) {
            if !status_api_map.contains_key(sid) {
                continue;
            }
        }
        let status = notif_status_map_v1
            .get(&n.id)
            .and_then(|sid| status_api_map.get(sid))
            .cloned();
        let report_id = if n.activity_type.as_deref() == Some("Report") {
            n.activity_id
        } else {
            None
        };
        let report = report_id.and_then(|rid| report_map.get(&rid)).cloned();
        let mut notif_account = account_from_db(&state.urls, account);
        notif_account.emojis = from_account_emojis_map
            .get(&account.id)
            .cloned()
            .unwrap_or_default();
        notif_account.set_roles(
            from_account_roles_map
                .get(&account.id)
                .cloned()
                .unwrap_or_default(),
        );
        if let Some(stats) = from_account_stats_map.get(&account.id) {
            stats.apply(&mut notif_account);
        }
        let notification_type = n.r#type.clone().unwrap_or_default();
        let event = severance_event_of(&state, n).await;
        let moderation_warning = moderation_warning_of(&state, n).await;
        let collection = collection_of(&state, n).await;
        let fallback = notification_fallback(
            &state,
            &notification_type,
            supported_types.as_deref(),
            &[&notif_account],
            report.as_ref(),
            event.as_ref(),
            moderation_warning.as_ref(),
            collection.as_ref(),
        );
        result.push(Notification {
            id: n.id.to_string(),
            notification_type,
            created_at: crate::entities::convert::mastodon_date(n.created_at),
            // Mastodon serializes the notification's own group key here too, so
            // a client can tell which group a single notification belongs to.
            group_key: n
                .group_key
                .clone()
                .unwrap_or_else(|| format!("ungrouped-{}", n.id)),
            account: notif_account,
            status,
            report,
            filtered: if n.filtered { Some(true) } else { None },
            event,
            moderation_warning,
            fallback,
            collection,
        });
    }

    // Base pagination on the raw page boundaries, not the filtered `result`:
    // a page made up entirely of orphaned (skipped) notifications must still
    // advance the cursor, otherwise the client would stop paginating early.
    let bounds = notifications
        .first()
        .zip(notifications.last())
        .map(|(n, o)| (n.id.to_string(), o.id.to_string()));
    let resp_headers = super::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    crate::email::subscriptions::fill(&state, result.iter_mut().map(|n| &mut n.account)).await;
    Ok((resp_headers, Json(result)))
}

// ── GET /api/v1/notifications/:id ─────────────────────────────────────────

pub async fn get_notification(
    state: AppState,
    Path(id): Path<i64>,
    RawQuery(qs): RawQuery,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Notification>> {
    auth.require_scope("read:notifications")?;
    // `without_suspended.find`
    let n: DbNotification = sqlx::query_as(concat!(
        "SELECT n.* FROM notifications n
         JOIN accounts a ON a.id = n.from_account_id
           AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
         WHERE n.id = $1 AND n.account_id = $2",
        not_kept_from_view!(),
    ))
    .bind(id)
    .bind(auth.account_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let supported_types = query_values(qs.as_deref(), "supported_types");
    build_notification(&state, &n, supported_types.as_deref())
        .await
        .map(Json)
}

// ── POST /api/v1/notifications/clear ──────────────────────────────────────

pub async fn clear_notifications(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:notifications")?;
    sqlx::query!(
        "DELETE FROM notifications WHERE account_id = $1",
        auth.account_id
    )
    .execute(&state.db)
    .await?;
    Ok(Json(serde_json::json!({})))
}

// ── POST /api/v1/notifications/:id/dismiss ────────────────────────────────

pub async fn dismiss_notification(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:notifications")?;
    let deleted = sqlx::query!(
        "DELETE FROM notifications WHERE id = $1 AND account_id = $2",
        id,
        auth.account_id,
    )
    .execute(&state.db)
    .await?;
    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(serde_json::json!({})))
}

/// `statuses` as the viewer sees them, by id.
async fn rendered_by_id(
    state: &AppState,
    statuses: Vec<crate::db::models::Status>,
    viewer: i64,
) -> AppResult<std::collections::HashMap<i64, crate::entities::types::Status>> {
    let rendered = crate::entities::status_lists::build_status_list_with_filters(
        state,
        statuses,
        Some(viewer),
    )
    .await?;
    Ok(rendered
        .into_iter()
        .filter_map(|status| Some((status.id.parse().ok()?, status)))
        .collect())
}

/// The notifications' statuses as the viewer sees them, by id, and which
/// status each notification is about.
async fn notification_statuses(
    state: &AppState,
    viewer: i64,
    notifications: &[DbNotification],
) -> AppResult<(
    std::collections::HashMap<i64, i64>,
    std::collections::HashMap<i64, crate::entities::types::Status>,
)> {
    let notif_ids: Vec<i64> = notifications.iter().map(|n| n.id).collect();
    let notif_status_map = batch_notification_status_ids(state, &notif_ids).await;
    let notif_status_ids: Vec<i64> = notif_status_map
        .values()
        .copied()
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    let status_api_map: std::collections::HashMap<i64, crate::entities::types::Status> =
        if !notif_status_ids.is_empty() {
            let statuses: Vec<crate::db::models::Status> =
                lookup::statuses(&state.db, &notif_status_ids).await?;

            rendered_by_id(state, statuses, viewer).await?
        } else {
            std::collections::HashMap::new()
        };
    Ok((notif_status_map, status_api_map))
}

// ── GET /api/v1/notifications/unread_count ───────────────────────────────

#[derive(Debug, Deserialize)]
pub struct UnreadCountParams {
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_int")]
    pub limit: Option<i64>,
}

/// The notifications marker's `last_read_id`, if the user has one.
async fn notifications_last_read_id(
    state: &AppState,
    auth: &AuthenticatedUser,
) -> AppResult<Option<i64>> {
    let Some(uid) = auth.user_id else {
        return Ok(None);
    };
    Ok(sqlx::query_scalar!(
        "SELECT NULLIF(last_read_id, 0) FROM markers WHERE user_id = $1 AND timeline = 'notifications'",
        uid,
    )
    .fetch_optional(&state.db)
    .await?
    .flatten())
}

/// `Api::V1::NotificationsController#unread_count`: the browserable
/// notifications past the marker, up to `limit`.
pub async fn get_notifications_unread_count(
    state: AppState,
    RawQuery(qs): RawQuery,
    Extension(auth): Extension<AuthenticatedUser>,
    Query(params): Query<UnreadCountParams>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("read:notifications")?;
    let limit = params.limit.unwrap_or(100).clamp(1, 1000);
    let last_read_id = notifications_last_read_id(&state, &auth).await?;
    let (types, exclude_types, account_id, include_filtered) = parse_notif_filters(qs.as_deref());
    let filter = Browserable::new(types, exclude_types, account_id, include_filtered);
    // `paginate_by_min_id(limit, last_read_id).count`
    let excluded = excluded_visibilities(qs.as_deref());
    let count: i64 = sqlx::query_scalar(concat!(
        "SELECT count(*) FROM (
           SELECT 1 FROM notifications n
           JOIN accounts a ON a.id = n.from_account_id
             AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
           WHERE n.account_id = $1
             AND ($3::text[] IS NULL OR n.type = ANY($3::text[]))
             AND ($4::boolean OR NOT n.filtered)
             AND ($5::bigint IS NULL OR n.from_account_id = $5)
             AND ($6::bigint IS NULL OR n.id > $6)",
        not_excluded_visibility!("7"),
        "
           ORDER BY n.id ASC
           LIMIT $2) page",
    ))
    .bind(auth.account_id)
    .bind(limit)
    .bind(filter.types.as_deref())
    .bind(filter.include_filtered)
    .bind(filter.from_account_id)
    .bind(last_read_id)
    .bind(excluded.as_deref())
    .fetch_one(&state.db)
    .await?;
    Ok(Json(serde_json::json!({ "count": count })))
}

/// Parse `types[]=x`, `types=x`, `exclude_types[]=x`, `exclude_types=x`,
/// `account_id=x`, and `include_filtered=true` from the raw query string.
/// Returns (types, exclude_types, account_id, include_filtered).
#[allow(clippy::type_complexity)]
fn parse_notif_filters(
    qs: Option<&str>,
) -> (Option<Vec<String>>, Option<Vec<String>>, Option<i64>, bool) {
    let pairs: Vec<(std::borrow::Cow<str>, std::borrow::Cow<str>)> =
        url::form_urlencoded::parse(qs.unwrap_or("").as_bytes()).collect();

    let collect_arr = |plain: &str, bracket: &str| -> Option<Vec<String>> {
        let v: Vec<String> = pairs
            .iter()
            .filter(|(k, _)| k == plain || k == bracket)
            .map(|(_, v)| v.to_string())
            .collect();
        if v.is_empty() {
            None
        } else {
            Some(v)
        }
    };

    let types = collect_arr("types", "types[]");
    let exclude_types = collect_arr("exclude_types", "exclude_types[]");
    let account_id = pairs
        .iter()
        .find(|(k, _)| k == "account_id")
        .and_then(|(_, v)| v.parse::<i64>().ok());
    let include_filtered = pairs
        .iter()
        .find(|(k, _)| k == "include_filtered")
        .map(|(_, v)| crate::http::extractors::rails::truthy(v))
        .unwrap_or(false);

    (types, exclude_types, account_id, include_filtered)
}
