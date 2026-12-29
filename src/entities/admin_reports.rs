//! Reports as the admin API and webhooks show them.
//!
//! Mastodon: app/serializers/rest/admin/report_serializer.rb

use crate::{
    db::{
        lookup,
        models::{self, report_category},
    },
    entities::admin_accounts::{build_admin_account, AdminAccount},
    error::{AppError, AppResult},
    state::AppState,
};
use serde::Serialize;

pub(crate) struct ReportRow {
    pub(crate) id: i64,
    pub(crate) account_id: i64,
    pub(crate) target_account_id: i64,
    pub(crate) assigned_account_id: Option<i64>,
    pub(crate) action_taken_by_account_id: Option<i64>,
    pub(crate) action_taken_at: Option<chrono::NaiveDateTime>,
    pub(crate) category: i32,
    pub(crate) comment: String,
    pub(crate) forwarded: Option<bool>,
    pub(crate) status_ids: Vec<i64>,
    pub(crate) rule_ids: Option<Vec<i64>>,
    pub(crate) created_at: chrono::NaiveDateTime,
    pub(crate) updated_at: chrono::NaiveDateTime,
}

/// `REST::Admin::ReportSerializer`.
#[derive(Debug, Serialize)]
pub struct AdminReport {
    pub id: String,
    pub action_taken: bool,
    pub action_taken_at: Option<String>,
    pub category: &'static str,
    pub comment: String,
    pub forwarded: Option<bool>,
    pub created_at: String,
    pub updated_at: String,
    pub account: Option<AdminAccount>,
    pub target_account: Option<AdminAccount>,
    pub assigned_account: Option<AdminAccount>,
    pub action_taken_by_account: Option<AdminAccount>,
    pub statuses: Vec<crate::entities::types::Status>,
    pub rules: Vec<crate::entities::types::Rule>,
}

pub(crate) async fn admin_account(
    state: &AppState,
    id: Option<i64>,
) -> AppResult<Option<AdminAccount>> {
    let Some(id) = id else {
        return Ok(None);
    };
    match lookup::account(&state.db, id).await? {
        Some(account) => Ok(Some(build_admin_account(state, &account).await?)),
        None => Ok(None),
    }
}

/// `Report#statuses`: `Status.with_discarded.where(id: status_ids)`, each
/// serialized for `viewer` — the moderator reading the report, whose
/// `favourited`, `bookmarked` and the rest `REST::StatusSerializer` fills in
/// from `current_user` — or for nobody where nobody is reading, as a webhook.
pub async fn report_statuses(
    state: &AppState,
    ids: &[i64],
    viewer: Option<i64>,
) -> AppResult<Vec<crate::entities::types::Status>> {
    use crate::entities::statuses::{build_status, fetch_reblog_data, fetch_status_media};
    let statuses = sqlx::query_as!(
        models::Status,
        "SELECT
         id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url, sensitive,
         visibility, spoiler_text, reply, language, conversation_id, local, account_id,
         application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at, trendable,
         ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         FROM statuses WHERE id = ANY($1) ORDER BY id DESC",
        ids,
    )
    .fetch_all(&state.db)
    .await?;
    let mut out = Vec::with_capacity(statuses.len());
    for s in statuses {
        let Some(author) = lookup::account(&state.db, s.account_id).await? else {
            continue;
        };
        let media = fetch_status_media(state, s.id).await?;
        let reblog = fetch_reblog_data(state, &s).await?;
        let viewer_ctx = match viewer {
            Some(v) => Some(crate::entities::statuses::build_viewer_context(state, v, s.id).await?),
            None => None,
        };
        out.push(build_status(state, &s, &author, media, reblog, viewer_ctx).await?);
    }
    Ok(out)
}

pub(crate) async fn build(
    state: &AppState,
    r: ReportRow,
    viewer: Option<i64>,
) -> AppResult<AdminReport> {
    let rules = match r.rule_ids.as_deref() {
        Some(ids) if !ids.is_empty() => {
            crate::moderation::rules::serialize(state, Some(ids)).await?
        }
        _ => vec![],
    };
    Ok(AdminReport {
        id: r.id.to_string(),
        action_taken: r.action_taken_at.is_some(),
        action_taken_at: r
            .action_taken_at
            .map(crate::entities::convert::mastodon_date),
        category: report_category::to_str(r.category),
        comment: r.comment,
        forwarded: r.forwarded,
        created_at: crate::entities::convert::mastodon_date(r.created_at),
        updated_at: crate::entities::convert::mastodon_date(r.updated_at),
        account: admin_account(state, Some(r.account_id)).await?,
        target_account: admin_account(state, Some(r.target_account_id)).await?,
        assigned_account: admin_account(state, r.assigned_account_id).await?,
        action_taken_by_account: admin_account(state, r.action_taken_by_account_id).await?,
        statuses: report_statuses(state, &r.status_ids, viewer).await?,
        rules,
    })
}

pub(crate) async fn find(state: &AppState, id: i64) -> AppResult<ReportRow> {
    sqlx::query_as!(
        ReportRow,
        r#"SELECT id, account_id, target_account_id, assigned_account_id,
                  action_taken_by_account_id, action_taken_at, category, comment, forwarded,
                  status_ids, rule_ids, created_at, updated_at
           FROM reports WHERE id = $1"#,
        id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

/// `REST::Admin::ReportSerializer` of one report, if it exists.
pub async fn admin_report_entity(state: &AppState, id: i64) -> AppResult<Option<AdminReport>> {
    match find(state, id).await {
        Ok(row) => Ok(Some(build(state, row, None).await?)),
        Err(AppError::NotFound) => Ok(None),
        Err(e) => Err(e),
    }
}
