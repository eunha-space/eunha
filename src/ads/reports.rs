//! Members' reports of the web client's ads (`crate::ads`): who reported an
//! ad and why, for administrators with `manage_settings`, who write the ads,
//! to look at and resolve.
//!
//! They are kept apart from Mastodon's `reports`, which are about an account
//! and which its API, its apps and other servers know the shape of. A member
//! has one open report of an ad at a time.
//!
//! Mastodon: none

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::FromRow;

use crate::{
    ads::{self, Ad, Event},
    error::AppResult,
    state::AppState,
};

pub const CATEGORIES: [&str; 4] = ["misleading", "inappropriate", "legal", "other"];
/// As long as a report of an account may be (`Report::COMMENT_SIZE_LIMIT`).
pub const COMMENT_LIMIT: usize = 1000;
pub const PAGE: i64 = 40;

/// A category in words, for the staff's mail.
pub fn reason(category: &str) -> &'static str {
    match category {
        "misleading" => "Misleading or a scam",
        "inappropriate" => "Offensive or inappropriate",
        "legal" => "Illegal content",
        _ => "Something else",
    }
}

/// File `account_id`'s report of `ad`, count it, and tell the staff. While
/// they have one open already, that one is changed instead.
pub async fn file(
    state: &AppState,
    account_id: i64,
    ad: &Ad,
    category: &str,
    comment: &str,
) -> AppResult<()> {
    let (id, new): (i64, bool) = sqlx::query_as(
        "INSERT INTO eunha.ad_reports (ad_id, account_id, category, comment)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (ad_id, account_id) WHERE action_taken_at IS NULL
         DO UPDATE SET category = EXCLUDED.category, comment = EXCLUDED.comment,
                       updated_at = now()
         RETURNING id, xmax = 0",
    )
    .bind(ad.id)
    .bind(account_id)
    .bind(category)
    .bind(comment)
    .fetch_one(&state.db)
    .await?;
    if new {
        ads::count(state, ad.id, Event::Reported).await?;
        if let Err(error) = notify_staff(state, id, ad, account_id, category, comment).await {
            tracing::warn!(%error, "could not tell the staff about a reported ad");
        }
    }
    Ok(())
}

/// Mail everyone who may see the report, unless they turned report emails off
/// or an earlier report of the same ad is still open, as for a report of an
/// account.
async fn notify_staff(
    state: &AppState,
    report_id: i64,
    ad: &Ad,
    account_id: i64,
    category: &str,
    comment: &str,
) -> anyhow::Result<()> {
    let siblings: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM eunha.ad_reports
                        WHERE ad_id = $1 AND id <> $2 AND action_taken_at IS NULL)",
    )
    .bind(ad.id)
    .bind(report_id)
    .fetch_one(&state.db)
    .await?;
    if siblings {
        return Ok(());
    }
    let reporter: String = sqlx::query_scalar("SELECT username FROM accounts WHERE id = $1")
        .bind(account_id)
        .fetch_one(&state.db)
        .await?;
    let staff =
        crate::push::accounts_who_can(state, &[crate::moderation::role::flag::MANAGE_SETTINGS])
            .await?;
    let recipients: Vec<(i64, String, Option<String>)> = sqlx::query_as(
        "SELECT account_id, email, settings FROM users
         WHERE account_id = ANY($1) ORDER BY account_id",
    )
    .bind(&staff)
    .fetch_all(&state.db)
    .await?;
    for (staff_id, email, settings) in recipients {
        // `allows_report_emails?`
        if !crate::accounts::user_setting_bool(
            settings.as_deref(),
            "notification_emails.report",
            true,
        ) {
            continue;
        }
        crate::email::admin_digest::alert(
            state,
            staff_id,
            &email,
            crate::email::admin_digest::Alert::AdReport {
                reporter: reporter.clone(),
                advertiser: ad.advertiser.clone(),
                category: category.to_owned(),
                comment: comment.to_owned(),
            },
        )
        .await;
    }
    Ok(())
}

/// A report as the administration lists it.
#[derive(Debug, Serialize)]
pub struct Entity {
    pub id: String,
    pub ad: AdOf,
    pub account: Person,
    pub category: String,
    pub comment: String,
    pub created_at: DateTime<Utc>,
    pub action_taken_at: Option<DateTime<Utc>>,
    /// Who resolved it, while their account is there.
    pub action_taken_by: Option<Person>,
}

#[derive(Debug, Serialize)]
pub struct AdOf {
    pub id: String,
    pub advertiser: String,
}

/// A member of this server.
#[derive(Debug, Serialize)]
pub struct Person {
    pub id: String,
    pub acct: String,
}

#[derive(FromRow)]
struct Row {
    pub(crate) id: i64,
    pub(crate) ad_id: i64,
    pub(crate) advertiser: String,
    pub(crate) account_id: i64,
    pub(crate) username: String,
    pub(crate) category: String,
    pub(crate) comment: String,
    pub(crate) created_at: DateTime<Utc>,
    pub(crate) action_taken_at: Option<DateTime<Utc>>,
    pub(crate) action_taken_by_account_id: Option<i64>,
    pub(crate) action_taken_by_username: Option<String>,
}

impl From<Row> for Entity {
    fn from(row: Row) -> Self {
        Entity {
            id: row.id.to_string(),
            ad: AdOf {
                id: row.ad_id.to_string(),
                advertiser: row.advertiser,
            },
            account: Person {
                id: row.account_id.to_string(),
                acct: row.username,
            },
            category: row.category,
            comment: row.comment,
            created_at: row.created_at,
            action_taken_at: row.action_taken_at,
            action_taken_by: row
                .action_taken_by_account_id
                .zip(row.action_taken_by_username)
                .map(|(id, acct)| Person {
                    id: id.to_string(),
                    acct,
                }),
        }
    }
}

/// The open reports, or the resolved ones, newest first, [`PAGE`] at a time
/// from under `max_id`; of one ad, when it is given.
pub async fn list(
    state: &AppState,
    resolved: bool,
    ad_id: Option<i64>,
    max_id: Option<i64>,
) -> AppResult<Vec<Entity>> {
    let rows = sqlx::query_as::<_, Row>(
        "SELECT r.id, r.ad_id, ad.advertiser, r.account_id, a.username, r.category, r.comment,
                r.created_at, r.action_taken_at, r.action_taken_by_account_id,
                b.username AS action_taken_by_username
         FROM eunha.ad_reports r
         JOIN eunha.ads ad ON ad.id = r.ad_id
         JOIN accounts a ON a.id = r.account_id
         LEFT JOIN accounts b ON b.id = r.action_taken_by_account_id
         WHERE (r.action_taken_at IS NOT NULL) = $1
           AND ($2::bigint IS NULL OR r.ad_id = $2)
           AND ($3::bigint IS NULL OR r.id < $3)
         ORDER BY r.id DESC LIMIT $4",
    )
    .bind(resolved)
    .bind(ad_id)
    .bind(max_id)
    .bind(PAGE)
    .fetch_all(&state.db)
    .await?;
    Ok(rows.into_iter().map(Entity::from).collect())
}

/// Resolve a report, as `by`; false for one that is not there. One already
/// resolved keeps who resolved it.
pub async fn resolve(state: &AppState, id: i64, by: i64) -> AppResult<bool> {
    let result = sqlx::query(
        "UPDATE eunha.ad_reports
         SET action_taken_by_account_id =
               CASE WHEN action_taken_at IS NULL THEN $2 ELSE action_taken_by_account_id END,
             action_taken_at = coalesce(action_taken_at, now()), updated_at = now()
         WHERE id = $1",
    )
    .bind(id)
    .bind(by)
    .execute(&state.db)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// What came of reopening a report.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reopened {
    Done,
    Missing,
    /// The member has reported the ad again since, and that report is open.
    Superseded,
}

pub async fn reopen(state: &AppState, id: i64) -> AppResult<Reopened> {
    let result = sqlx::query(
        "UPDATE eunha.ad_reports
         SET action_taken_at = NULL, action_taken_by_account_id = NULL, updated_at = now()
         WHERE id = $1",
    )
    .bind(id)
    .execute(&state.db)
    .await;
    match result {
        Ok(done) if done.rows_affected() > 0 => Ok(Reopened::Done),
        Ok(_) => Ok(Reopened::Missing),
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => Ok(Reopened::Superseded),
        Err(e) => Err(e.into()),
    }
}
