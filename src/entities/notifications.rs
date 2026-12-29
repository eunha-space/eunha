//! Notifications as the API and the streaming API show them.
//!
//! Mastodon: app/serializers/rest/notification_serializer.rb

use crate::{
    db::{
        lookup,
        models::{Account, Notification as DbNotification},
    },
    entities::{
        accounts::{
            apply_account_stats, batch_account_emojis, batch_account_roles, batch_account_stats,
            fetch_account_emojis,
        },
        convert::account_from_db,
        types::Notification,
    },
    error::AppResult,
    state::AppState,
};

pub(crate) async fn fetch_reports_map(
    state: &AppState,
    report_ids: &[i64],
) -> AppResult<std::collections::HashMap<i64, crate::entities::types::Report>> {
    let mut map = std::collections::HashMap::new();
    if report_ids.is_empty() {
        return Ok(map);
    }
    let rows = sqlx::query!(
        r#"SELECT r.id, r.comment, COALESCE(r.forwarded, false) AS "forwarded!",
                  CASE r.category WHEN 1000 THEN 'spam' WHEN 1500 THEN 'legal' WHEN 2000 THEN 'violation' ELSE 'other' END AS "category!",
                  r.action_taken_at, r.created_at, r.status_ids, r.rule_ids,
                  r.target_account_id,
                  ARRAY(SELECT cr.collection_id FROM collection_reports cr
                        WHERE cr.report_id = r.id ORDER BY cr.collection_id) AS "collection_ids!"
           FROM reports r
           WHERE r.id = ANY($1::bigint[])"#,
        report_ids,
    )
    .fetch_all(&state.db)
    .await?;

    let target_ids: Vec<i64> = rows
        .iter()
        .map(|r| r.target_account_id)
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    let target_accounts: std::collections::HashMap<i64, Account> = if !target_ids.is_empty() {
        lookup::accounts(&state.db, &target_ids)
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|a| (a.id, a))
            .collect()
    } else {
        std::collections::HashMap::new()
    };
    let ta_vec: Vec<Account> = target_accounts.values().cloned().collect();
    let ta_emojis_map = batch_account_emojis(state, &ta_vec).await;
    let ta_stats_map =
        batch_account_stats(state, &target_accounts.keys().copied().collect::<Vec<_>>()).await;
    for r in rows {
        let Some(ta) = target_accounts.get(&r.target_account_id) else {
            continue;
        };
        let mut ta_api = account_from_db(&state.urls, ta);
        ta_api.emojis = ta_emojis_map.get(&ta.id).cloned().unwrap_or_default();
        if let Some(stats) = ta_stats_map.get(&ta.id) {
            stats.apply(&mut ta_api);
        }
        map.insert(
            r.id,
            crate::entities::types::Report {
                id: r.id.to_string(),
                action_taken: r.action_taken_at.is_some(),
                action_taken_at: r
                    .action_taken_at
                    .map(crate::entities::convert::mastodon_date),
                category: r.category,
                comment: r.comment,
                forwarded: r.forwarded,
                created_at: crate::entities::convert::mastodon_date(r.created_at),
                status_ids: r.status_ids.iter().map(|i| i.to_string()).collect(),
                rule_ids: r
                    .rule_ids
                    .unwrap_or_default()
                    .iter()
                    .map(|i| i.to_string())
                    .collect(),
                collection_ids: r.collection_ids.iter().map(|i| i.to_string()).collect(),
                target_account: ta_api,
            },
        );
    }
    Ok(map)
}

/// `REST::ReportSerializer` of one report.
pub async fn report_entity(
    state: &AppState,
    report_id: i64,
) -> AppResult<Option<crate::entities::types::Report>> {
    Ok(fetch_reports_map(state, &[report_id])
        .await?
        .remove(&report_id))
}

/// The `moderation_warning` a notification carries: `REST::AccountWarningSerializer`
/// of its `AccountWarning` activity.
pub(crate) async fn moderation_warning_of(
    state: &AppState,
    n: &DbNotification,
) -> Option<serde_json::Value> {
    if n.r#type.as_deref() != Some("moderation_warning")
        || n.activity_type.as_deref() != Some("AccountWarning")
    {
        return None;
    }
    crate::moderation::warning::serialize(state, n.activity_id?).await
}

/// The `event` a `severed_relationships` notification carries:
/// `REST::AccountRelationshipSeveranceEventSerializer`.
pub(crate) async fn severance_event_of(
    state: &AppState,
    n: &DbNotification,
) -> Option<serde_json::Value> {
    if n.activity_type.as_deref() != Some("AccountRelationshipSeveranceEvent") {
        return None;
    }
    crate::moderation::severance::serialize(state, n.activity_id?).await
}

/// `belongs_to :target_collection, key: :collection, if: :collection_type?`:
/// for `added_to_collection` the collection the item is in, for
/// `collection_update` the collection, as the recipient sees it; `null` when
/// it is gone, and absent for any other type.
pub(crate) async fn collection_of(
    state: &AppState,
    n: &DbNotification,
) -> Option<serde_json::Value> {
    let collection_id = match (n.r#type.as_deref(), n.activity_type.as_deref()) {
        (Some("added_to_collection"), Some("CollectionItem")) => sqlx::query_scalar!(
            "SELECT collection_id FROM collection_items WHERE id = $1",
            n.activity_id?,
        )
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten(),
        (Some("collection_update"), Some("Collection")) => n.activity_id,
        (Some("added_to_collection" | "collection_update"), _) => None,
        _ => return None,
    };
    let rendered = match collection_id {
        Some(id) => crate::entities::collections::render(state, id, Some(n.account_id))
            .await
            .ok()
            .flatten(),
        None => None,
    };
    Some(rendered.unwrap_or(serde_json::Value::Null))
}

/// One notification as `GET /api/v1/notifications/:id` renders it, as the
/// streaming API sends it.
pub async fn render_notification(state: &AppState, notification_id: i64) -> Option<String> {
    let n = sqlx::query_as!(
        DbNotification,
        r#"SELECT
         id, activity_id, activity_type, created_at, updated_at, account_id, from_account_id,
         "type", filtered, group_key
         FROM notifications WHERE id = $1"#,
        notification_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()?;
    let notification = build_notification(state, &n, None).await.ok()?;
    serde_json::to_string(&notification).ok()
}

/// Resolve status_id for a batch of notifications from their activity columns.
/// Returns a map of notification_id → status_id.
///
/// Each activity is looked up by its id rather than joined: PostgreSQL may
/// answer the joins by reading all of `mentions` and `favourites`.
pub(crate) async fn batch_notification_status_ids(
    state: &AppState,
    notification_ids: &[i64],
) -> std::collections::HashMap<i64, i64> {
    if notification_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    sqlx::query!(
        r#"SELECT n.id AS "id!", about.status_id AS "status_id: i64"
           FROM notifications n
           CROSS JOIN LATERAL (
               SELECT CASE n.activity_type
                   -- `status&.reblog` for a boost, the boost being the activity.
                   WHEN 'Status'    THEN CASE WHEN n."type" = 'reblog'
                       THEN (SELECT reblog_of_id FROM statuses WHERE id = n.activity_id)
                       ELSE n.activity_id END
                   WHEN 'Mention'   THEN (SELECT status_id FROM mentions   WHERE id = n.activity_id)
                   WHEN 'Favourite' THEN (SELECT status_id FROM favourites WHERE id = n.activity_id)
                   WHEN 'Poll'      THEN (SELECT status_id FROM polls      WHERE id = n.activity_id)
                   WHEN 'Quote'     THEN (SELECT status_id FROM quotes     WHERE id = n.activity_id)
               END AS status_id
           ) about
           WHERE n.id = ANY($1::bigint[])
             AND n.activity_id IS NOT NULL
             -- Nothing of a followers-only post to who does not follow its author.
             AND NOT EXISTS (
               SELECT 1 FROM statuses ps
               WHERE ps.id = about.status_id
                 AND ps.visibility = 2 AND ps.account_id <> n.account_id
                 AND NOT EXISTS (SELECT 1 FROM follows pf
                                 WHERE pf.account_id = n.account_id
                                   AND pf.target_account_id = ps.account_id))"#,
        notification_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|r| r.status_id.map(|sid| (r.id, sid)))
    .collect()
}

/// `Notification::TYPES`, each with whether it is `baseline`: a type every
/// client is taken to understand, so that it is never given a `fallback`.
pub(crate) const NOTIFICATION_TYPES: &[(&str, bool)] = &[
    ("mention", true),
    ("status", true),
    ("reblog", true),
    ("follow", true),
    ("follow_request", true),
    ("favourite", true),
    ("poll", true),
    ("update", true),
    ("severed_relationships", false),
    ("moderation_warning", false),
    ("annual_report", true),
    ("admin.sign_up", false),
    ("admin.report", false),
    ("quote", true),
    ("quoted_update", true),
    ("added_to_collection", false),
    ("collection_update", false),
];

/// `NotificationFallbackConcern`: the `fallback` a client that did not list
/// the notification's type among its `supported_types` is given, or `None`
/// when it needs none. `accounts` are the group's sample accounts, the
/// sender first.
#[allow(clippy::too_many_arguments)]
pub(crate) fn notification_fallback(
    state: &AppState,
    notification_type: &str,
    supported_types: Option<&[String]>,
    accounts: &[&crate::entities::types::Account],
    report: Option<&crate::entities::types::Report>,
    event: Option<&serde_json::Value>,
    moderation_warning: Option<&serde_json::Value>,
    collection: Option<&serde_json::Value>,
) -> Option<serde_json::Value> {
    use crate::formatter::text::{link_to_mention, MentionTarget};
    fn present(v: Option<&serde_json::Value>) -> Option<&serde_json::Value> {
        v.filter(|v| !v.is_null())
    }
    let supported = supported_types?;
    let baseline = NOTIFICATION_TYPES
        .iter()
        .any(|(t, baseline)| *t == notification_type && *baseline);
    if baseline || supported.iter().any(|t| t == notification_type) {
        return None;
    }
    let h = crate::i18n::translation::html_escape;
    let mention = |account: &crate::entities::types::Account| {
        let domain = account.acct.split_once('@').map(|(_, d)| d.to_owned());
        link_to_mention(
            &MentionTarget {
                username: account.username.clone(),
                domain,
                url: account.url.clone(),
            },
            false,
        )
    };
    let base = format!("https://{}", state.urls.web_domain);
    let sign_in = |url: &str| {
        format!(
            r#"<a href="{}">Sign in to the Mastodon web app</a>"#,
            h(url)
        )
    };
    let generic = || {
        format!(
            "You're on an app that does not support the most recent version of Mastodon. {} for full functionality.",
            sign_in(&format!("{base}/"))
        )
    };
    let account = accounts.first().copied();
    let (title, summary) = match notification_type {
        "severed_relationships" => {
            let event = present(event)?;
            let target = event["target_name"].as_str().unwrap_or_default();
            (
                format!("Lost connections with {target}"),
                format!(
                    "An admin from {} has suspended {}, which means you can no longer receive updates from them or interact with them. {} to retrieve a list of the lost relationships.",
                    h(&state.urls.web_domain),
                    h(target),
                    sign_in(&format!("{base}/severed_relationships")),
                ),
            )
        }
        "moderation_warning" => {
            let id = present(moderation_warning)?["id"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            (
                "You have received a moderation warning.".to_owned(),
                format!(
                    "You're on an app that does not support the most recent version of Mastodon. {}.",
                    sign_in(&format!("{base}/disputes/strikes/{id}"))
                ),
            )
        }
        "admin.sign_up" => {
            let name = mention(account?);
            let title = match accounts.len() {
                0 | 1 => format!("{name} signed up"),
                2 => format!("{name} and one other signed up"),
                n => format!("{name} and {} others signed up", n - 1),
            };
            (title, generic())
        }
        "admin.report" => {
            let report = report?;
            let account = account?;
            let name = match account.acct.split_once('@') {
                Some((_, domain)) => h(domain),
                None => mention(account),
            };
            (
                format!("{name} reported {}", mention(&report.target_account)),
                generic(),
            )
        }
        "added_to_collection" => {
            present(collection)?;
            (
                format!("{} added you to a collection", mention(account?)),
                generic(),
            )
        }
        "collection_update" => {
            present(collection)?;
            (
                format!("{} updated a collection you are in", mention(account?)),
                generic(),
            )
        }
        _ => return None,
    };
    Some(serde_json::json!({
        "title": title,
        "summary": summary,
        "description": null,
    }))
}

pub(crate) async fn build_notification(
    state: &AppState,
    n: &DbNotification,
    supported_types: Option<&[String]>,
) -> AppResult<Notification> {
    let from_account = lookup::existing_account(&state.db, n.from_account_id).await?;

    let resolved_status_id = batch_notification_status_ids(state, &[n.id]).await;
    let status = if let Some(status_id) = resolved_status_id.get(&n.id).copied() {
        let s = lookup::status(&state.db, status_id).await?;

        if let Some(s) = s {
            // For the recipient: the `current_user` of
            // `NotificationsController#show`, and the account
            // `NotifyService#push_to_streaming_api!` renders it for.
            Some(
                crate::entities::statuses::serialize_status_for_viewer(state, &s, n.account_id)
                    .await?,
            )
        } else {
            None
        }
    } else {
        None
    };

    let report = match (
        n.r#type.as_deref(),
        n.activity_type.as_deref(),
        n.activity_id,
    ) {
        (Some("admin.report"), Some("Report"), Some(rid)) => {
            fetch_reports_map(state, &[rid]).await?.remove(&rid)
        }
        _ => None,
    };

    let mut notif_account = account_from_db(&state.urls, &from_account);
    notif_account.emojis = fetch_account_emojis(state, &from_account).await;
    notif_account.set_roles({
        let m = batch_account_roles(state, std::slice::from_ref(&from_account)).await;
        m.get(&from_account.id).cloned().unwrap_or_default()
    });
    apply_account_stats(state, &mut notif_account, from_account.id).await;
    crate::email::subscriptions::fill(state, std::iter::once(&mut notif_account)).await;
    let notification_type = n.r#type.clone().unwrap_or_default();
    let event = severance_event_of(state, n).await;
    let moderation_warning = moderation_warning_of(state, n).await;
    let collection = collection_of(state, n).await;
    let fallback = notification_fallback(
        state,
        &notification_type,
        supported_types,
        &[&notif_account],
        report.as_ref(),
        event.as_ref(),
        moderation_warning.as_ref(),
        collection.as_ref(),
    );
    Ok(Notification {
        id: n.id.to_string(),
        notification_type,
        created_at: crate::entities::convert::mastodon_date(n.created_at),
        group_key: n
            .group_key
            .clone()
            .unwrap_or_else(|| format!("ungrouped-{}", n.id)),
        account: notif_account,
        status,
        report,
        filtered: n.filtered.then_some(true),
        event,
        moderation_warning,
        fallback,
        collection,
    })
}
