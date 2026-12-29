//! Grouped notifications, the v2 API.
//!
//! Mastodon: app/controllers/api/v2/notifications_controller.rb
//! Mastodon: app/controllers/api/v2/notifications/accounts_controller.rb
//! Mastodon: app/serializers/rest/notification_group_serializer.rb
//! Mastodon: app/presenters/grouped_notifications_presenter.rb

use crate::{
    api::mastodon::notifications::{
        notification_statuses, notifications_last_read_id, parse_notif_filters, UnreadCountParams,
    },
    db::{
        lookup,
        models::{Account, Notification as DbNotification},
    },
    entities::{
        accounts::batch_accounts_to_api,
        notifications::{
            collection_of, fetch_reports_map, moderation_warning_of, notification_fallback,
            severance_event_of, NOTIFICATION_TYPES,
        },
        types::{NotificationGroup, NotificationGroupsResponse, PaginationParams, PartialAccount},
    },
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    state::AppState,
};
use axum::{
    extract::{Extension, Path, Query, RawQuery},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};

// ── GET /api/v2/notifications ─────────────────────────────────────────────

/// Number of sample accounts surfaced per notification group
/// (Mastodon `NotificationGroup::SAMPLE_ACCOUNTS_SIZE`).
pub(crate) const SAMPLE_ACCOUNTS_SIZE: usize = 8;

/// Fetch the notifications that belong to a group key for an account, newest
/// first. Used by the per-group endpoints so keys returned by the list endpoint
/// resolve back to their members.
pub(crate) async fn notifications_for_group_key(
    state: &AppState,
    account_id: i64,
    group_key: &str,
) -> AppResult<Vec<DbNotification>> {
    if let Some(id_str) = group_key.strip_prefix("ungrouped-") {
        let id: i64 = id_str.parse().map_err(|_| AppError::NotFound)?;
        return Ok(
            sqlx::query_as("SELECT * FROM notifications WHERE id = $1 AND account_id = $2")
                .bind(id)
                .bind(account_id)
                .fetch_all(&state.db)
                .await?,
        );
    }
    // `by_group_key`: a stored key identifies its members directly.
    let stored: Vec<DbNotification> = sqlx::query_as(
        "SELECT * FROM notifications
         WHERE account_id = $1 AND group_key = $2 ORDER BY id DESC",
    )
    .bind(account_id)
    .bind(group_key)
    .fetch_all(&state.db)
    .await?;
    Ok(stored)
}

/// `Notification::GROUPABLE_NOTIFICATION_TYPES`.
pub(crate) const GROUPABLE_NOTIFICATION_TYPES: &[&str] =
    &["favourite", "reblog", "follow", "admin.sign_up"];

/// Every value given for `name[]`, or `name`, in the query string; `None`
/// when there is none.
pub(crate) fn query_values(qs: Option<&str>, name: &str) -> Option<Vec<String>> {
    let bracket = format!("{name}[]");
    let values: Vec<String> = url::form_urlencoded::parse(qs.unwrap_or("").as_bytes())
        .filter(|(k, _)| k == name || *k == bracket)
        .map(|(_, v)| v.into_owned())
        .collect();
    (!values.is_empty()).then_some(values)
}

/// What `Notification.browserable` keeps of an account's notifications.
pub(crate) struct Browserable {
    /// The types asked for, or `None` when that is every type.
    pub(crate) types: Option<Vec<String>>,
    pub(crate) from_account_id: Option<i64>,
    /// Whether filtered notifications are kept: when they are asked for, or
    /// when the notifications from one account are.
    pub(crate) include_filtered: bool,
}

impl Browserable {
    pub(crate) fn new(
        types: Option<Vec<String>>,
        exclude_types: Option<Vec<String>>,
        from_account_id: Option<i64>,
        include_filtered: bool,
    ) -> Self {
        // `types.map(&:to_sym) & TYPES`, less `exclude_types`.
        let requested: Vec<String> = NOTIFICATION_TYPES
            .iter()
            .map(|(t, _)| *t)
            .filter(|t| types.as_ref().is_none_or(|ts| ts.iter().any(|x| x == t)))
            .filter(|t| {
                !exclude_types
                    .as_ref()
                    .is_some_and(|ex| ex.iter().any(|x| x == t))
            })
            .map(str::to_owned)
            .collect();
        Self {
            types: (requested.len() != NOTIFICATION_TYPES.len()).then_some(requested),
            from_account_id,
            include_filtered: include_filtered || from_account_id.is_some(),
        }
    }
}

/// `paginate_groups`' `grouped_types`: the groupable types among those
/// given, sorted, or `None` when none were given — every groupable type.
pub(crate) fn normalize_grouped_types(grouped_types: Option<&[String]>) -> Option<Vec<String>> {
    grouped_types.map(|given| {
        let mut types: Vec<String> = GROUPABLE_NOTIFICATION_TYPES
            .iter()
            .filter(|t| given.iter().any(|g| g == *t))
            .map(|t| (*t).to_owned())
            .collect();
        types.sort();
        types
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum PageOrder {
    Desc,
    Asc,
}

/// `Notification.paginate_groups` over `browserable` without suspended
/// senders: up to `limit` notifications, each the first met in `order` of
/// a group not met before, with `before_id` and `after_id` as exclusive
/// bounds. A notification without a group key, or of a type not in
/// `grouped_types`, is a group of its own.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn paginate_groups(
    state: &AppState,
    account_id: i64,
    filter: &Browserable,
    limit: i64,
    order: PageOrder,
    before_id: Option<i64>,
    after_id: Option<i64>,
    grouped_types: Option<&[String]>,
) -> AppResult<Vec<DbNotification>> {
    let (dir, cmp) = match order {
        PageOrder::Desc => ("DESC", "<"),
        PageOrder::Asc => ("ASC", ">"),
    };
    let group_key = "COALESCE(CASE WHEN $8::text[] IS NULL OR n.type = ANY($8::text[]) \
                     THEN n.group_key END, 'ungrouped-' || n.id)::text";
    let from = "notifications n JOIN accounts a ON a.id = n.from_account_id \
                AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL";
    let conditions = concat!(
        "n.account_id = $1
          AND ($3::text[] IS NULL OR n.type = ANY($3::text[]))
          AND ($4::boolean OR NOT n.filtered)
          AND ($5::bigint IS NULL OR n.from_account_id = $5)
          AND ($6::bigint IS NULL OR n.id < $6)
          AND ($7::bigint IS NULL OR n.id > $7)",
        not_direct_message_reaction!(),
    );
    let sql = format!(
        "WITH RECURSIVE grouped_notifications AS (
           (SELECT n.*, ARRAY[{group_key}] AS groups
            FROM {from} WHERE {conditions}
            ORDER BY n.id {dir} LIMIT 1)
           UNION ALL
           (SELECT n.*, array_append(wt.groups, {group_key}) AS groups
            FROM (SELECT g.id, g.groups FROM grouped_notifications g
                  WHERE array_length(g.groups, 1) < $2) wt,
            LATERAL (SELECT n.* FROM {from}
                     WHERE {conditions} AND n.id {cmp} wt.id
                       AND NOT ({group_key} = ANY(wt.groups))
                     ORDER BY n.id {dir} LIMIT 1) n)
         )
         SELECT * FROM grouped_notifications ORDER BY id {dir} LIMIT $2"
    );
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(account_id)
        .bind(limit)
        .bind(filter.types.as_deref())
        .bind(filter.include_filtered)
        .bind(filter.from_account_id)
        .bind(before_id)
        .bind(after_id)
        .bind(grouped_types)
        .fetch_all(&state.db)
        .await?)
}

/// The ids a page of groups was read from: `begin..end`, or `begin...end`
/// when `exclusive`; either end may be open.
pub(crate) struct PageRange {
    begin: Option<i64>,
    end: Option<i64>,
    exclusive: bool,
}

/// What `NotificationGroup.load_groups_data` reads of one group.
pub(crate) struct GroupData {
    most_recent_id: Option<i64>,
    sample_account_ids: Vec<i64>,
    count: i64,
    page_min_id: Option<i64>,
    latest_page_notification_at: Option<chrono::NaiveDateTime>,
}

/// `NotificationGroup.load_groups_data`: for each group, its newest
/// notification, up to `SAMPLE_ACCOUNTS_SIZE` senders newest first, and how
/// many notifications it has, none past the page's end; and, for a page, the
/// oldest of its notifications from the page's beginning on and when its
/// newest arrived.
pub(crate) async fn load_groups_data(
    state: &AppState,
    account_id: i64,
    group_keys: &[String],
    range: Option<&PageRange>,
) -> AppResult<std::collections::HashMap<String, GroupData>> {
    if group_keys.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let upper = "($5::bigint IS NULL OR id < $5 OR (NOT $6::boolean AND id = $5))";
    let of_group = "account_id = $1 AND group_key = groups.group_key";
    let sql = format!(
        "SELECT groups.group_key,
           (SELECT id FROM notifications WHERE {of_group} AND {upper}
            ORDER BY id DESC LIMIT 1),
           array(SELECT from_account_id FROM notifications WHERE {of_group} AND {upper}
                 ORDER BY id DESC LIMIT $2),
           (SELECT count(*) FROM notifications WHERE {of_group} AND {upper}),
           (SELECT id FROM notifications WHERE {of_group} AND id >= $4
            ORDER BY id ASC LIMIT 1),
           (SELECT created_at FROM notifications WHERE {of_group} AND {upper}
            ORDER BY id DESC LIMIT 1)
         FROM unnest($3::text[]) AS groups(group_key)"
    );
    #[allow(clippy::type_complexity)]
    let rows: Vec<(
        String,
        Option<i64>,
        Vec<i64>,
        i64,
        Option<i64>,
        Option<chrono::NaiveDateTime>,
    )> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(account_id)
        .bind(SAMPLE_ACCOUNTS_SIZE as i64)
        .bind(group_keys)
        .bind(range.and_then(|r| r.begin).unwrap_or(0))
        .bind(range.and_then(|r| r.end))
        .bind(range.is_some_and(|r| r.exclusive))
        .fetch_all(&state.db)
        .await?;
    Ok(rows
        .into_iter()
        .map(
            |(key, most_recent_id, sample_account_ids, count, min_id, latest)| {
                (
                    key,
                    GroupData {
                        most_recent_id,
                        sample_account_ids,
                        count,
                        page_min_id: range.and(min_id),
                        latest_page_notification_at: range.and(latest),
                    },
                )
            },
        )
        .collect())
}

/// `expand_accounts_param`: `full` unless `partial_avatars` is asked for.
pub(crate) fn expand_accounts_param(qs: Option<&str>) -> AppResult<bool> {
    let value = url::form_urlencoded::parse(qs.unwrap_or("").as_bytes())
        .find(|(k, _)| k == "expand_accounts")
        .map(|(_, v)| v.into_owned());
    match value.as_deref() {
        None | Some("full") => Ok(false),
        Some("partial_avatars") => Ok(true),
        Some(other) => Err(AppError::BadRequest(format!(
            "Invalid value for 'expand_accounts': '{other}', allowed values are 'full' and 'partial_avatars'"
        ))),
    }
}

/// `NotificationGroup.from_notifications` and `GroupedNotificationsPresenter`
/// under `REST::DedupNotificationGroupSerializer`: one group for each of the
/// `notifications`, the accounts and statuses they name, and, with
/// `partial_avatars`, only each group's first account in full.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn render_groups(
    state: &AppState,
    viewer: i64,
    notifications: &[DbNotification],
    range: Option<&PageRange>,
    grouped_types: Option<&[String]>,
    partial_avatars: bool,
    supported_types: Option<&[String]>,
) -> AppResult<NotificationGroupsResponse> {
    let grouped = |n: &DbNotification| {
        n.group_key.is_some()
            && n.r#type.as_deref().is_some_and(|t| match grouped_types {
                Some(types) => types.iter().any(|g| g == t),
                None => GROUPABLE_NOTIFICATION_TYPES.contains(&t),
            })
    };
    let group_keys: Vec<String> = notifications
        .iter()
        .filter(|n| grouped(n))
        .filter_map(|n| n.group_key.clone())
        .collect();
    let groups_data = match notifications.first() {
        Some(first) => load_groups_data(state, first.account_id, &group_keys, range).await?,
        None => std::collections::HashMap::new(),
    };

    let (notif_status_map, status_api_map) =
        notification_statuses(state, viewer, notifications).await?;

    // Every account a group samples.
    let mut account_ids: Vec<i64> = notifications.iter().map(|n| n.from_account_id).collect();
    account_ids.extend(
        groups_data
            .values()
            .flat_map(|g| g.sample_account_ids.iter().copied()),
    );
    account_ids.sort_unstable();
    account_ids.dedup();
    let db_accounts: Vec<Account> = lookup::accounts(&state.db, &account_ids).await?;
    let api_accounts: std::collections::HashMap<i64, crate::entities::types::Account> =
        batch_accounts_to_api(state, &db_accounts)
            .await
            .into_iter()
            .filter_map(|a| a.id.parse::<i64>().ok().map(|id| (id, a)))
            .collect();

    let report_ids: Vec<i64> = notifications
        .iter()
        .filter(|n| {
            n.r#type.as_deref() == Some("admin.report")
                && n.activity_type.as_deref() == Some("Report")
        })
        .filter_map(|n| n.activity_id)
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    let report_map = fetch_reports_map(state, &report_ids).await?;

    let mut groups = Vec::with_capacity(notifications.len());
    let mut group_samples: Vec<Vec<i64>> = Vec::with_capacity(notifications.len());
    let mut status_order: Vec<i64> = Vec::new();
    for n in notifications {
        let target_sid = notif_status_map.get(&n.id).copied();
        // A notification about a status that is gone would be a group with
        // no status, which clients cannot render; Mastodon deletes such
        // notifications with the status.
        if let Some(sid) = target_sid {
            if !status_api_map.contains_key(&sid) {
                continue;
            }
            status_order.push(sid);
        }
        let (group_key, sample_ids, count, most_recent_id, pagination) = match n
            .group_key
            .as_ref()
            .filter(|_| grouped(n))
            .and_then(|key| groups_data.get(key).map(|data| (key, data)))
        {
            Some((key, data)) => (
                key.clone(),
                data.sample_account_ids.clone(),
                data.count,
                data.most_recent_id.unwrap_or(n.id),
                range.map(|_| (data.page_min_id, data.latest_page_notification_at)),
            ),
            None => (
                format!("ungrouped-{}", n.id),
                vec![n.from_account_id],
                1,
                n.id,
                range.map(|_| (Some(n.id), Some(n.created_at))),
            ),
        };
        let sample_ids: Vec<i64> = sample_ids
            .into_iter()
            .filter(|id| api_accounts.contains_key(id))
            .collect();
        let samples: Vec<&crate::entities::types::Account> = sample_ids
            .iter()
            .filter_map(|id| api_accounts.get(id))
            .collect();
        let report = n
            .activity_id
            .filter(|_| n.activity_type.as_deref() == Some("Report"))
            .and_then(|rid| report_map.get(&rid))
            .cloned();
        let event = severance_event_of(state, n).await;
        let moderation_warning = moderation_warning_of(state, n).await;
        let collection = collection_of(state, n).await;
        let notification_type = n.r#type.clone().unwrap_or_default();
        let fallback = notification_fallback(
            state,
            &notification_type,
            supported_types,
            &samples,
            report.as_ref(),
            event.as_ref(),
            moderation_warning.as_ref(),
            collection.as_ref(),
        );
        groups.push(NotificationGroup {
            group_key,
            notifications_count: count,
            notification_type,
            most_recent_notification_id: most_recent_id,
            page_min_id: pagination
                .map(|(min_id, _)| min_id.map(|id| id.to_string()).unwrap_or_default()),
            page_max_id: pagination.map(|_| most_recent_id.to_string()),
            latest_page_notification_at: pagination
                .map(|(_, at)| at.map(crate::entities::convert::mastodon_date)),
            sample_account_ids: sample_ids.iter().map(i64::to_string).collect(),
            status_id: target_sid.map(|sid| sid.to_string()),
            report,
            event,
            moderation_warning,
            annual_report: None,
            collection,
            fallback,
        });
        group_samples.push(sample_ids);
    }

    // `GroupedNotificationsPresenter#accounts` and `#partial_accounts`.
    let mut seen = std::collections::HashSet::new();
    let full_ids: Vec<i64> = if partial_avatars {
        group_samples
            .iter()
            .filter_map(|s| s.first().copied())
            .filter(|id| seen.insert(*id))
            .collect()
    } else {
        group_samples
            .iter()
            .flatten()
            .copied()
            .filter(|id| seen.insert(*id))
            .collect()
    };
    let partial_ids: Vec<i64> = if partial_avatars {
        let mut partial_seen = std::collections::HashSet::new();
        group_samples
            .iter()
            .flat_map(|s| s.iter().skip(1).copied())
            .filter(|id| partial_seen.insert(*id) && !seen.contains(id))
            .collect()
    } else {
        Vec::new()
    };
    let accounts: Vec<crate::entities::types::Account> = full_ids
        .iter()
        .filter_map(|id| api_accounts.get(id).cloned())
        .collect();
    let partial_accounts = partial_avatars.then(|| {
        partial_ids
            .iter()
            .filter_map(|id| api_accounts.get(id))
            .map(|a| PartialAccount {
                id: a.id.clone(),
                acct: a.acct.clone(),
                locked: a.locked,
                bot: a.bot,
                url: a.url.clone(),
                avatar: a.avatar.clone(),
                avatar_static: a.avatar_static.clone(),
                avatar_description: a.avatar_description.clone(),
            })
            .collect()
    });

    let mut status_seen = std::collections::HashSet::new();
    let statuses = status_order
        .into_iter()
        .filter(|sid| status_seen.insert(*sid))
        .filter_map(|sid| status_api_map.get(&sid).cloned())
        .collect();

    Ok(NotificationGroupsResponse {
        notification_groups: groups,
        accounts,
        statuses,
        partial_accounts,
    })
}

/// `Api::V2::NotificationsController#index`.
pub async fn get_notifications_v2(
    state: AppState,
    Query(pagination): Query<PaginationParams>,
    RawQuery(qs): RawQuery,
    uri: Uri,
    req_headers: HeaderMap,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:notifications")?;
    let partial_avatars = expand_accounts_param(qs.as_deref())?;
    let limit = pagination.limit_clamped(40, 80);
    let parse = |v: &Option<String>| v.as_deref().and_then(|s| s.parse::<i64>().ok());
    let max_id = parse(&pagination.max_id);
    let since_id = parse(&pagination.since_id);
    let min_id = parse(&pagination.min_id);

    // `browserable_account_notifications` passes no `from_account_id`.
    let (types, exclude_types, _, include_filtered) = parse_notif_filters(qs.as_deref());
    let filter = Browserable::new(types, exclude_types, None, include_filtered);
    let grouped_types = query_values(qs.as_deref(), "grouped_types");
    let normalized = normalize_grouped_types(grouped_types.as_deref());
    let supported_types = query_values(qs.as_deref(), "supported_types");

    // `to_a_grouped_paginated_by_id`.
    let notifications = if min_id.is_some() {
        let mut page = paginate_groups(
            &state,
            auth.account_id,
            &filter,
            limit,
            PageOrder::Asc,
            max_id,
            min_id,
            normalized.as_deref(),
        )
        .await?;
        page.reverse();
        page
    } else {
        paginate_groups(
            &state,
            auth.account_id,
            &filter,
            limit,
            PageOrder::Desc,
            max_id,
            since_id,
            normalized.as_deref(),
        )
        .await?
    };

    // `load_grouped_notifications`: the page's ids, or, for an incomplete
    // page — the last one — up to `max_id` going up, or from `since_id`
    // going down.
    let range = notifications
        .first()
        .zip(notifications.last())
        .map(|(first, last)| {
            if (notifications.len() as i64) >= limit {
                PageRange {
                    begin: Some(last.id),
                    end: Some(first.id),
                    exclusive: false,
                }
            } else if min_id.is_some() {
                PageRange {
                    begin: Some(last.id),
                    end: max_id,
                    exclusive: true,
                }
            } else {
                PageRange {
                    begin: since_id.map(|id| id + 1),
                    end: Some(first.id),
                    exclusive: false,
                }
            }
        });

    let body = render_groups(
        &state,
        auth.account_id,
        &notifications,
        range.as_ref(),
        grouped_types.as_deref(),
        partial_avatars,
        supported_types.as_deref(),
    )
    .await?;

    let bounds = notifications
        .first()
        .zip(notifications.last())
        .map(|(n, o)| (n.id.to_string(), o.id.to_string()));
    let headers = crate::api::mastodon::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((headers, Json(body)))
}

// ── GET /api/v2/notifications/:group_key ─────────────────────────────────

/// `Api::V2::NotificationsController#show`: a notification of the group,
/// from an account not suspended, as a group of its own page.
pub async fn get_notification_group(
    state: AppState,
    Path(group_key): Path<String>,
    RawQuery(qs): RawQuery,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<NotificationGroupsResponse>> {
    auth.require_scope("read:notifications")?;
    // `without_suspended.by_group_key(...).take!`
    let ungrouped_id = match group_key.strip_prefix("ungrouped-") {
        Some(id) => Some(id.parse::<i64>().map_err(|_| AppError::NotFound)?),
        None => None,
    };
    let notification: DbNotification = sqlx::query_as(concat!(
        "SELECT n.* FROM notifications n
         JOIN accounts a ON a.id = n.from_account_id
           AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
         WHERE n.account_id = $1
           AND CASE WHEN $2::bigint IS NULL THEN n.group_key = $3 ELSE n.id = $2 END",
        not_direct_message_reaction!(),
        " ORDER BY n.id DESC LIMIT 1",
    ))
    .bind(auth.account_id)
    .bind(ungrouped_id)
    .bind(&group_key)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let supported_types = query_values(qs.as_deref(), "supported_types");
    Ok(Json(
        render_groups(
            &state,
            auth.account_id,
            std::slice::from_ref(&notification),
            None,
            None,
            false,
            supported_types.as_deref(),
        )
        .await?,
    ))
}

// ── POST /api/v2/notifications/:group_key/dismiss ─────────────────────────

pub async fn dismiss_notification_group(
    state: AppState,
    Path(group_key): Path<String>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:notifications")?;
    let notifs = notifications_for_group_key(&state, auth.account_id, &group_key).await?;
    let ids: Vec<i64> = notifs.iter().map(|n| n.id).collect();
    if !ids.is_empty() {
        sqlx::query!(
            "DELETE FROM notifications WHERE account_id = $1 AND id = ANY($2::bigint[])",
            auth.account_id,
            &ids,
        )
        .execute(&state.db)
        .await?;
    }

    Ok(Json(serde_json::json!({})))
}

// ── GET /api/v2/notifications/:group_key/accounts ────────────────────────

/// `Api::V2::Notifications::AccountsController#index`: the sender of each of
/// the group's notifications from an account not suspended, newest first,
/// 40 to a page by `max_id` and `since_id`. Only a stored key names a group
/// here, so an `ungrouped-<id>` key has none.
pub async fn get_notification_group_accounts(
    state: AppState,
    Path(group_key): Path<String>,
    Query(pagination): Query<PaginationParams>,
    uri: Uri,
    req_headers: HeaderMap,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:notifications")?;
    let limit = pagination.limit_clamped(40, 80);
    let parse = |v: &Option<String>| v.as_deref().and_then(|s| s.parse::<i64>().ok());
    let rows: Vec<(i64, i64)> = sqlx::query_as(concat!(
        "SELECT n.id, n.from_account_id FROM notifications n
         JOIN accounts a ON a.id = n.from_account_id
           AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
         WHERE n.account_id = $1 AND n.group_key = $2
           AND ($3::bigint IS NULL OR n.id < $3)
           AND ($4::bigint IS NULL OR n.id > $4)",
        not_direct_message_reaction!(),
        " ORDER BY n.id DESC LIMIT $5",
    ))
    .bind(auth.account_id)
    .bind(&group_key)
    .bind(parse(&pagination.max_id))
    .bind(parse(&pagination.since_id))
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    let mut ids: Vec<i64> = rows.iter().map(|(_, from)| *from).collect();
    ids.sort_unstable();
    ids.dedup();
    let accounts: Vec<Account> = lookup::accounts(&state.db, &ids).await?;
    let rendered: std::collections::HashMap<String, crate::entities::types::Account> =
        batch_accounts_to_api(&state, &accounts)
            .await
            .into_iter()
            .map(|a| (a.id.clone(), a))
            .collect();
    // `@paginated_notifications.map(&:from_account)`: one for each.
    let result: Vec<crate::entities::types::Account> = rows
        .iter()
        .filter_map(|(_, from)| rendered.get(&from.to_string()).cloned())
        .collect();

    let bounds = rows
        .first()
        .zip(rows.last())
        .map(|(n, o)| (n.0.to_string(), o.0.to_string()));
    let headers = crate::api::mastodon::link_headers_continuing(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
        rows.len() as i64 == limit,
    );
    Ok((headers, Json(result)))
}

/// `Api::V2::NotificationsController#unread_count`: the groups past the
/// marker, up to `limit`, as `paginate_groups_by_min_id` pages them.
pub async fn get_notifications_unread_count_v2(
    state: AppState,
    RawQuery(qs): RawQuery,
    Extension(auth): Extension<AuthenticatedUser>,
    Query(params): Query<UnreadCountParams>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("read:notifications")?;
    let limit = params.limit.unwrap_or(100).clamp(1, 1000);
    let last_read_id = notifications_last_read_id(&state, &auth).await?;
    let (types, exclude_types, _, include_filtered) = parse_notif_filters(qs.as_deref());
    let filter = Browserable::new(types, exclude_types, None, include_filtered);
    let grouped_types =
        normalize_grouped_types(query_values(qs.as_deref(), "grouped_types").as_deref());
    let groups = paginate_groups(
        &state,
        auth.account_id,
        &filter,
        limit,
        PageOrder::Asc,
        None,
        last_read_id,
        grouped_types.as_deref(),
    )
    .await?;
    Ok(Json(serde_json::json!({ "count": groups.len() })))
}
