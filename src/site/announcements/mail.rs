//! Mailing an announcement to the instance's members.
//!
//! Mastodon: app/workers/admin/distribute_announcement_notification_worker.rb

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};
use chrono::NaiveDateTime;
use serde::Serialize;

/// An announcement as the admin pages show it.
#[derive(Debug, Serialize)]
pub struct AdminAnnouncement {
    pub id: String,
    pub text: String,
    /// The text as the public API renders it.
    pub content: String,
    pub published: bool,
    pub published_at: Option<String>,
    pub scheduled_at: Option<String>,
    pub starts_at: Option<String>,
    pub ends_at: Option<String>,
    pub all_day: bool,
    pub notification_sent_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

pub(crate) struct Row {
    pub(crate) id: i64,
    pub(crate) text: String,
    pub(crate) published: bool,
    pub(crate) published_at: Option<NaiveDateTime>,
    pub(crate) scheduled_at: Option<NaiveDateTime>,
    pub(crate) starts_at: Option<NaiveDateTime>,
    pub(crate) ends_at: Option<NaiveDateTime>,
    pub(crate) all_day: bool,
    pub(crate) notification_sent_at: Option<NaiveDateTime>,
    pub(crate) created_at: NaiveDateTime,
    pub(crate) updated_at: NaiveDateTime,
}

impl Row {
    pub(crate) fn into_api(
        self,
        urls: &crate::entities::convert::InstanceUrls,
    ) -> AdminAnnouncement {
        let r = self;
        let date = crate::entities::convert::mastodon_date;
        AdminAnnouncement {
            id: r.id.to_string(),
            // `linkify`, without the database to look mentions up in.
            content: crate::formatter::text::format(&r.text, &urls.formatter_options()),
            text: r.text,
            published: r.published,
            published_at: r.published_at.map(date),
            scheduled_at: r.scheduled_at.map(date),
            starts_at: r.starts_at.map(date),
            ends_at: r.ends_at.map(date),
            all_day: r.all_day,
            notification_sent_at: r.notification_sent_at.map(date),
            created_at: date(r.created_at),
            updated_at: date(r.updated_at),
        }
    }
}

pub(crate) async fn find(state: &AppState, id: i64) -> AppResult<Row> {
    sqlx::query_as!(
        Row,
        r#"SELECT id, text, published, published_at, scheduled_at, starts_at, ends_at, all_day,
                  notification_sent_at, created_at, updated_at
           FROM announcements WHERE id = $1"#,
        id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

/// Whom an announcement is mailed to.
pub(crate) struct Recipient {
    pub(crate) email: String,
    pub(crate) locale: Option<String>,
}

/// `Announcement#scope_for_notification`: confirmed users whose account is
/// not suspended.
pub(crate) async fn recipients(state: &AppState) -> AppResult<Vec<Recipient>> {
    Ok(sqlx::query_as!(
        Recipient,
        r#"SELECT u.email, u.locale FROM users u JOIN accounts a ON a.id = u.account_id
           WHERE u.confirmed_at IS NOT NULL AND a.suspended_at IS NULL
           ORDER BY u.id"#
    )
    .fetch_all(&state.db)
    .await?)
}

pub(crate) async fn mail(state: &AppState, to: &Recipient, text: &str) {
    let locale = state.instance.mail_locale(to.locale.as_deref());
    let text = crate::entities::formatting::linkify(state, text).await;
    if let Err(error) = state
        .mailer()
        .await
        .send_announcement_published(&to.email, &state.instance, locale, &text)
        .await
    {
        tracing::warn!(%error, "could not mail an announcement");
    }
}

/// `Admin::DistributeAnnouncementNotificationWorker`: mail the announcement to
/// every user `scope_for_notification` selects.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DistributeAnnouncementNotificationWorker {
    pub announcement_id: i64,
}

impl crate::jobs::Job for DistributeAnnouncementNotificationWorker {
    const KIND: &'static str = "Admin::DistributeAnnouncementNotificationWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        let row = match find(state, self.announcement_id).await {
            Ok(row) => row,
            Err(AppError::NotFound) => return Ok(()),
            Err(error) => return Err(anyhow::anyhow!("{error:?}")),
        };
        for recipient in recipients(state)
            .await
            .map_err(|e| anyhow::anyhow!("{e:?}"))?
        {
            mail(state, &recipient, &row.text).await;
        }
        Ok(())
    }
}
