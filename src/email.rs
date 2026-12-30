//! Sending mail: the SMTP sender, the mail queue, and the mails eunha writes.
//!
//! Mastodon: app/mailers/application_mailer.rb, app/mailers/user_mailer.rb
//! Mastodon: app/mailers/admin_mailer.rb, app/mailers/notification_mailer.rb
//! Mastodon: app/mailers/email_subscription_mailer.rb

pub mod admin_digest;
pub mod codes;
pub mod notifications;
pub mod subscriptions;
mod template;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use minijinja::{context, Value};

use template::Mail;

static CAPTURE: AtomicBool = AtomicBool::new(false);

/// Keep what every sender created from now on without SMTP would have sent,
/// instead of failing, so integration tests can read the mail an instance
/// sent with [`EmailSender::sent`]. Each sender keeps its own, so instances
/// that share a process do not see each other's.
pub fn capture_for_tests() {
    CAPTURE.store(true, Ordering::Relaxed);
}

/// A mail kept by [`capture_for_tests`].
#[derive(Debug, Clone)]
pub struct SentMail {
    pub to: String,
    pub subject: String,
    /// The `text/html` part; empty for a mail that is text alone, as an
    /// `AdminMailer` one is.
    pub html: String,
    /// The `text/plain` part.
    pub text: String,
    pub headers: Vec<(String, String)>,
}

impl SentMail {
    /// The value of header `name`, if the mail carried one.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

#[derive(Clone)]
pub struct EmailSender {
    smtp: Option<lettre::AsyncSmtpTransport<lettre::Tokio1Executor>>,
    from: String,
    /// What the members know the instance as: its title, which account and
    /// security subjects start with and the `From` header shows. Set by
    /// [`crate::state::AppState::mailer`].
    site_name: String,
    outbox: Option<Arc<Mutex<Vec<SentMail>>>>,
    /// The instance whose job queue a mail goes into instead of being sent,
    /// for a sender made by [`crate::state::AppState::mailer`].
    later: Option<Arc<crate::state::AppState>>,
}

/// `ActionMailer::MailDeliveryJob`: a mail `deliver_later` queued, as it was
/// rendered.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct MailDeliveryJob {
    pub to: String,
    pub subject: String,
    /// Empty for a mail that is text alone.
    pub html: String,
    /// The `text/plain` part; one queued before eunha wrote it has it made
    /// from the HTML when it is delivered.
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
}

impl crate::jobs::Job for MailDeliveryJob {
    const KIND: &'static str = "ActionMailer::MailDeliveryJob";
    /// Active Job's Sidekiq adapter queues mail on `mailers` with Sidekiq's
    /// default retries.
    const OPTIONS: crate::jobs::Options =
        crate::jobs::Options::DEFAULT.queue(crate::jobs::Queue::Mailers);

    async fn perform(self, state: &crate::state::AppState) -> anyhow::Result<()> {
        state
            .mailer_now()
            .await
            .deliver_now(
                &self.to,
                &self.subject,
                &self.html,
                self.text.as_deref(),
                self.headers,
            )
            .await
    }
}

impl EmailSender {
    pub fn new(config: Option<&crate::config::SmtpConfig>) -> anyhow::Result<Self> {
        let sender = Self {
            smtp: None,
            from: String::new(),
            site_name: String::new(),
            outbox: (config.is_none() && CAPTURE.load(Ordering::Relaxed))
                .then(|| Arc::new(Mutex::new(Vec::new()))),
            later: None,
        };
        match config {
            Some(config) => sender.with_smtp(config),
            None => Ok(sender),
        }
    }

    pub fn with_smtp(mut self, config: &crate::config::SmtpConfig) -> anyhow::Result<Self> {
        use lettre::{
            transport::smtp::authentication::Credentials, AsyncSmtpTransport, Tokio1Executor,
        };
        let transport = match config.port {
            465 => AsyncSmtpTransport::<Tokio1Executor>::relay(&config.host),
            587 => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&config.host),
            _ => anyhow::bail!("SMTP requires port 465 or 587"),
        }
        .map_err(|_| anyhow::anyhow!("Invalid SMTP host"))?;
        config
            .from
            .parse::<lettre::message::Mailbox>()
            .map_err(|_| anyhow::anyhow!("Invalid SMTP sender"))?;
        self.smtp = Some(
            transport
                .credentials(Credentials::new(
                    config.username.clone(),
                    config.password.clone(),
                ))
                .timeout(Some(std::time::Duration::from_secs(30)))
                .build(),
        );
        self.from = config.from.clone();
        Ok(self)
    }

    /// Devise's `confirmation_instructions`: the code to type
    /// ([`crate::email::codes`]) and the link that does the same, good for
    /// `CONFIRM_WITHIN_DAYS`. `code_url` is the page that takes the code.
    /// The subject and the first line name the server by its `domain`, as the
    /// mail may be read long after the page that asked for it.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_confirmation(
        &self,
        to: &str,
        domain: &str,
        name: &str,
        code: &str,
        confirm_url: &str,
        code_url: &str,
        locale: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "confirmation",
            locale,
            context! {
                domain,
                name,
                code,
                confirm_url,
                code_url,
            },
        )?;
        self.send(to, &mail).await
    }

    /// `UserMailer#confirmation_instructions` for a pending reconfirmation:
    /// the `reconfirmation_instructions` template, to the new address, with
    /// the code beside the link, in the user's `locale`.
    pub async fn send_reconfirmation_instructions(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        code: &str,
        confirm_url: &str,
        code_url: &str,
        locale: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "reconfirmation",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                code,
                confirm_url,
                code_url,
            },
        )?;
        self.send(to, &mail).await
    }

    /// Devise's `reset_password_instructions`, in Mastodon's words, with the
    /// code beside the link.
    pub async fn send_password_reset(
        &self,
        to: &str,
        name: &str,
        code: &str,
        reset_url: &str,
        code_url: &str,
        locale: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "password_reset",
            locale,
            context! {
                name,
                code,
                reset_url,
                code_url,
            },
        )?;
        self.send(to, &mail).await
    }

    /// `NotificationMailer`: `mention`, `quote`, `follow`, `favourite`,
    /// `reblog` and `follow_request`, with the list headers that let a mail
    /// client unsubscribe in one click and, for a post, the conversation
    /// headers that thread it.
    pub async fn send_notification_mail(&self, mail: &NotificationMail) -> anyhow::Result<()> {
        // The kinds *notification.html* has words for.
        if !matches!(
            mail.kind,
            "mention" | "quote" | "follow" | "favourite" | "reblog" | "follow_request"
        ) {
            return Ok(());
        }
        let rendered = self.render(
            "notification",
            &mail.locale,
            context! {
                kind => mail.kind,
                name => mail.actor_acct.as_str(),
                status => mail.status.as_ref(),
                account => mail.account.as_ref(),
                button_url => mail.button_url.as_str(),
                preferences_url => mail.preferences_url.as_str(),
                unsubscribe_url => mail.unsubscribe_url.as_str(),
            },
        )?;
        let mut headers = autoreply_headers();
        // `set_list_headers!`
        headers.extend([
            ("List-ID", mail.list_id.clone()),
            ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click".into()),
            ("List-Unsubscribe", format!("<{}>", mail.unsubscribe_url)),
        ]);
        // `thread_by_conversation!`
        if let Some(thread) = &mail.conversation_message_id {
            headers.push(("In-Reply-To", thread.clone()));
            headers.push(("References", thread.clone()));
        }
        self.send_with_headers(&mail.to, &rendered, &headers).await
    }

    /// Tell an administrator that newer Mastodon releases exist than the one
    /// this build implements.
    ///
    /// Mastodon's `AdminMailer#new_software_updates` and
    /// `#new_critical_software_updates`. The wording differs because the
    /// subject is not eunha's own version: eunha reproduces a Mastodon
    /// release's schema and API, and it is that release which has been
    /// superseded.
    pub async fn send_software_updates(
        &self,
        to: &str,
        name: &str,
        instance: &crate::config::InstanceConfig,
        tracked_version: &str,
        versions: &[String],
        urgent: bool,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_software_updates",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                name,
                tracked_version,
                versions => list(versions),
                urgent,
            },
        )?;
        self.send_admin(to, &mail, urgent).await
    }

    /// Tell an administrator that the Mastodon release this build implements is
    /// losing, or has lost, upstream support.
    ///
    /// Mastodon's `AdminMailer#end_of_support_*`. `days_remaining` is negative
    /// once the date has passed.
    pub async fn send_end_of_support(
        &self,
        to: &str,
        name: &str,
        instance: &crate::config::InstanceConfig,
        branch: &str,
        end_of_support: &str,
        days_remaining: i64,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_end_of_support",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                name,
                branch,
                end_of_support,
                days_remaining,
            },
        )?;
        self.send_admin(to, &mail, days_remaining < 0).await
    }

    /// Mastodon's `UserMailer#warning`: a strike, told to the account it is
    /// against. `action` is the `AccountWarning#action` key, `text` the
    /// moderator's explanation as `linkify` writes it, `reason` the report category
    /// and the rules it cited.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_warning(
        &self,
        to: &str,
        acct: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        action: &str,
        text: &str,
        reason: Option<(&str, &[String])>,
        cited_statuses: &[String],
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "warning",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                acct,
                action,
                text => Value::from_safe_string(text.to_owned()),
                category => reason.map(|(category, _)| category),
                rules => list(reason.map_or(&[][..], |(_, rules)| rules)),
                cited_statuses => list(cited_statuses),
            },
        )?;
        self.send(to, &mail).await
    }

    /// Mastodon's `AdminMailer#new_report`.
    pub async fn send_new_report(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        report_id: i64,
        reporter: Option<&str>,
        reporter_domain: Option<&str>,
        target: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_new_report",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                report_id,
                reporter,
                reporter_domain,
                target,
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// A member reported an ad (`crate::ads::reports`), sent as
    /// `AdminMailer#new_report` is.
    pub async fn send_new_ad_report(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        reporter: &str,
        advertiser: &str,
        category: &str,
        comment: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_new_ad_report",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                reporter,
                advertiser,
                reason => crate::ads::reports::reason(category),
                comment,
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// `AdminMailer#auto_close_registrations`.
    pub async fn send_auto_close_registrations(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_auto_close_registrations",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// Mastodon's `AdminMailer#new_pending_account`.
    pub async fn send_new_pending_account(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        account_id: i64,
        username: &str,
        invite_request: Option<&str>,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_new_pending_account",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                account_id,
                username,
                invite_request,
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// Mastodon's `AdminMailer#new_moderation_suggestions`.
    pub async fn send_new_moderation_suggestions(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_new_moderation_suggestions",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// Mastodon's `AdminMailer#new_pending_accounts`.
    pub async fn send_new_pending_accounts(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        accounts: &[PendingAccount],
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_new_pending_accounts",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                accounts => accounts.iter().map(Value::from).collect::<Value>(),
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// The summary of a staff member's held alerts (see
    /// [`crate::email::admin_digest`]): each report, appeal and account awaiting
    /// review in the order they came in, worded as their own mails word them,
    /// then the trends awaiting review and the moderation suggestions, if
    /// any; sent as an `AdminMailer` mail is.
    pub async fn send_admin_digest(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        alerts: &[crate::email::admin_digest::Alert],
    ) -> anyhow::Result<()> {
        use crate::email::admin_digest::Alert;
        let count = |f: fn(&Alert) -> bool| alerts.iter().filter(|a| f(a)).count();
        // Trends asked about over several rounds are one list, and moderation
        // suggestions one link, however often they came in.
        let mut trends = crate::trends::Requested::default();
        for alert in alerts {
            if let Alert::Trends(requested) = alert {
                trends.links.extend(requested.links.iter().cloned());
                trends.tags.extend(requested.tags.iter().cloned());
                trends.statuses.extend(requested.statuses.iter().cloned());
            }
        }
        let suggestions = alerts
            .iter()
            .any(|a| matches!(a, Alert::ModerationSuggestions));
        let counts = digest_counts(
            count(|a| matches!(a, Alert::Report { .. } | Alert::AdReport { .. })),
            count(|a| matches!(a, Alert::Appeal { .. })),
            count(|a| matches!(a, Alert::PendingAccount { .. })),
            trends.links.len() + trends.tags.len() + trends.statuses.len(),
            suggestions,
        );
        let mail = self.render(
            "admin_digest",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                counts,
                // Trends and suggestions are gathered above, and listed after
                // the rest.
                alerts => alerts.iter().filter_map(alert_value).collect::<Value>(),
                trends => trends_value(&trends),
                suggestions,
                interval => digest_interval(instance.staff_alert_digest_minutes),
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// `UserMailer#welcome`, in `user_mailer.welcome`'s words: the welcome
    /// checklist, accounts to follow, trending hashtags, and what the fediverse
    /// is for. It names the site, never the software, which its members need
    /// not have heard of.
    pub async fn send_welcome(&self, to: &str, mail: &WelcomeMail) -> anyhow::Result<()> {
        let tags = mail.tags.iter().map(|(name, people)| {
            let url = crate::formatter::text::tag_url(&mail.web_domain, name);
            Value::from((name.as_str(), url, *people))
        });
        let mail = self.render(
            "welcome",
            &mail.locale,
            context! {
                domain => mail.domain.as_str(),
                web_domain => mail.web_domain.as_str(),
                username => mail.username.as_str(),
                has_profile => mail.has_profile,
                has_follows => mail.has_follows,
                has_statuses => mail.has_statuses,
                ios_app_url => APP_STORE_URL_IOS,
                android_app_url => APP_STORE_URL_ANDROID,
                suggestions => mail
                    .suggestions
                    .iter()
                    .map(|(name, acct)| Value::from((name.as_str(), acct.as_str())))
                    .collect::<Value>(),
                tags => tags.collect::<Value>(),
            },
        )?;
        self.send(to, &mail).await
    }

    /// `AdminMailer#new_trends`.
    pub async fn send_new_trends(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        requested: &crate::trends::Requested,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_new_trends",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                trends => trends_value(requested),
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// The address these emails come from, which the page confirming a
    /// subscription asks the subscriber to add to their contacts.
    pub fn from_address(&self) -> &str {
        &self.from
    }

    /// `EmailSubscriptionMailer#confirmation`.
    pub async fn send_subscription_confirmation(
        &self,
        envelope: &SubscriptionEnvelope,
        acct: &str,
        avatar_url: &str,
        code: &str,
        confirm_url: &str,
        code_url: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "subscription_confirmation",
            &envelope.locale,
            context! {
                acct,
                avatar_url,
                code,
                confirm_url,
                code_url,
                ..envelope_value(envelope)
            },
        )?;
        self.send_with_headers(&envelope.to, &mail, &list_headers(envelope))
            .await
    }

    /// `EmailSubscriptionMailer#notification`: `posts`, newest first, and the
    /// invitation to an account here. `raw_name` is the account's display
    /// name as the subject uses it, blank or not; `excerpt` the newest post's
    /// text, truncated.
    pub async fn send_subscription_notification(
        &self,
        envelope: &SubscriptionEnvelope,
        raw_name: &str,
        excerpt: &str,
        posts: &[MailedStatus],
        sign_up_url: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "subscription_notification",
            &envelope.locale,
            context! {
                raw_name,
                excerpt,
                posts => posts.iter().map(Value::from).collect::<Value>(),
                sign_up_url,
                ..envelope_value(envelope)
            },
        )?;
        self.send_with_headers(&envelope.to, &mail, &list_headers(envelope))
            .await
    }

    /// `UserMailer#terms_of_service_changed`. `date` is the version's usable
    /// effective date as Rails' `l` formats it, `url` its page, and
    /// `changelog_html` its changelog already rendered from Markdown.
    pub async fn send_terms_of_service_changed(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        date: &str,
        url: &str,
        changelog_html: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "terms_of_service_changed",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                date,
                url,
                changelog => Value::from_safe_string(changelog_html.to_owned()),
            },
        )?;
        self.send(to, &mail).await
    }

    /// `UserMailer#announcement_published`: the announcement's text, as
    /// `linkify` writes it.
    pub async fn send_announcement_published(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        text: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "announcement_published",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                text => Value::from_safe_string(text.to_owned()),
            },
        )?;
        self.send(to, &mail).await
    }

    /// `UserMailer#appeal_approved` (`approved` true) and
    /// `UserMailer#appeal_rejected`. The dates are `l(...)` in Mastodon's
    /// `default` format in UTC for the subject and `with_time_zone` in the
    /// user's `time_zone` for the body.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_appeal_decided(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        approved: bool,
        appeal_created_at: chrono::NaiveDateTime,
        strike_created_at: chrono::NaiveDateTime,
        time_zone: Option<&str>,
    ) -> anyhow::Result<()> {
        use crate::i18n::time_zones::format_with_time_zone;
        let date = appeal_created_at.format(if locale.starts_with("ko") {
            "%Y-%m-%d %H:%M"
        } else {
            "%b %d, %Y, %H:%M"
        });
        let mail = self.render(
            "appeal_decided",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                approved,
                date => date.to_string(),
                appeal_date => format_with_time_zone(appeal_created_at.and_utc(), time_zone, locale),
                strike_date => format_with_time_zone(strike_created_at.and_utc(), time_zone, locale),
            },
        )?;
        self.send(to, &mail).await
    }

    /// `AdminMailer#new_appeal`. `action` is the strike's
    /// `AccountWarning#action` key.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_new_appeal(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        target: &str,
        action_taken_by: &str,
        strike_created_at: chrono::NaiveDateTime,
        action: &str,
        text: &str,
        strike_id: i64,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "admin_new_appeal",
            "en",
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                target,
                action_taken_by,
                date => strike_date(strike_created_at),
                action,
                text,
                strike_id,
            },
        )?;
        self.send_admin(to, &mail, false).await
    }

    /// `UserMailer#two_factor_disabled`.
    pub async fn send_two_factor_disabled(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "two_factor_disabled",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
            },
        )?;
        self.send(to, &mail).await
    }

    /// `UserMailer#backup_ready`: the archive's `download_backup_url`,
    /// `/backups/{id}/download`, which a signed-in browser follows to the
    /// file.
    pub async fn send_backup_ready(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        backup_id: i64,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "backup_ready",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                url => format!("https://{}/backups/{backup_id}/download", instance.web_domain()),
            },
        )?;
        self.send(to, &mail).await
    }

    /// One of `UserMailer`'s account-security notices: a title, the
    /// explanation under it, optionally a line of detail, and the account
    /// settings button. `notice` names the `devise.mailer.*` entry.
    pub async fn send_security_notice(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        notice: SecurityNotice<'_>,
    ) -> anyhow::Result<()> {
        let (kind, detail) = match notice {
            SecurityNotice::TwoFactorEnabled => ("two_factor_enabled", None),
            SecurityNotice::TwoFactorRecoveryCodesChanged => {
                ("two_factor_recovery_codes_changed", None)
            }
            SecurityNotice::WebauthnEnabled => ("webauthn_enabled", None),
            SecurityNotice::WebauthnDisabled => ("webauthn_disabled", None),
            SecurityNotice::WebauthnCredentialAdded(nickname) => {
                ("webauthn_credential_added", Some(nickname))
            }
            SecurityNotice::WebauthnCredentialDeleted(nickname) => {
                ("webauthn_credential_deleted", Some(nickname))
            }
            SecurityNotice::EmailChanged(new_email) => ("email_changed", Some(new_email)),
            SecurityNotice::PasswordChange => ("password_change", None),
        };
        let mail = self.render(
            "security_notice",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                kind,
                detail,
            },
        )?;
        self.send(to, &mail).await
    }

    /// `UserMailer#failed_2fa` (`suspicious` false) and
    /// `UserMailer#suspicious_sign_in`: where a sign-in came from.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_sign_in_alert(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        suspicious: bool,
        remote_ip: &str,
        browser: &str,
        timestamp: chrono::DateTime<chrono::Utc>,
        time_zone: Option<&str>,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "sign_in_alert",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                suspicious,
                remote_ip,
                browser,
                time => crate::i18n::time_zones::format_with_time_zone(timestamp, time_zone, locale),
                password_url => format!("https://{}/account/password", instance.web_domain()),
            },
        )?;
        self.send(to, &mail).await
    }

    /// `UserMailer.sign_in_token`.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_sign_in_token(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        locale: &str,
        code: &str,
        remote_ip: &str,
        browser: &str,
        timestamp: chrono::DateTime<chrono::Utc>,
        time_zone: Option<&str>,
    ) -> anyhow::Result<()> {
        let mail = self.render(
            "sign_in_token",
            locale,
            context! {
                domain => instance.local_domain.as_str(),
                web_domain => instance.web_domain(),
                code,
                remote_ip,
                browser,
                time => crate::i18n::time_zones::format_with_time_zone(timestamp, time_zone, locale),
                password_url => format!("https://{}/account/password", instance.web_domain()),
            },
        )?;
        self.send(to, &mail).await
    }

    /// The mail `name` writes from `ctx`, from this sender's site.
    fn render(&self, name: &str, locale: &str, ctx: Value) -> anyhow::Result<Mail> {
        template::render(name, &self.site_name, locale, ctx)
    }

    /// A `UserMailer` mail: `Devise::Mailer`'s, which does not take
    /// `ApplicationMailer`'s auto-reply headers, in HTML and text.
    async fn send(&self, to: &str, mail: &Mail) -> anyhow::Result<()> {
        self.send_with_headers(to, mail, &[]).await
    }

    /// A mail in HTML and text, with `headers`.
    async fn send_with_headers(
        &self,
        to: &str,
        mail: &Mail,
        headers: &[(&'static str, String)],
    ) -> anyhow::Result<()> {
        let text = html_to_text(&mail.html);
        self.enqueue(to, &mail.subject, &mail.html, &text, headers)
            .await
    }

    /// An `AdminMailer` mail: text alone, as its templates are, with
    /// `ApplicationMailer#set_autoreply_headers!`, and, when `important`,
    /// `AdminMailer#set_important_headers!`. The text is made from the HTML its
    /// template writes.
    async fn send_admin(&self, to: &str, mail: &Mail, important: bool) -> anyhow::Result<()> {
        let mut headers = autoreply_headers();
        if important {
            headers.extend([
                ("Importance", "high".to_owned()),
                ("Priority", "urgent".to_owned()),
                ("X-Priority", "1".to_owned()),
            ]);
        }
        self.enqueue(to, &mail.subject, "", &html_to_text(&mail.html), &headers)
            .await
    }

    async fn enqueue(
        &self,
        to: &str,
        subject: &str,
        html: &str,
        text: &str,
        headers: &[(&'static str, String)],
    ) -> anyhow::Result<()> {
        let headers = headers
            .iter()
            .map(|(n, v)| ((*n).to_owned(), v.clone()))
            .collect();
        match &self.later {
            Some(state) => {
                crate::jobs::perform_async(
                    state,
                    MailDeliveryJob {
                        to: to.to_owned(),
                        subject: subject.to_owned(),
                        html: html.to_owned(),
                        text: Some(text.to_owned()),
                        headers,
                    },
                )
                .await?;
                Ok(())
            }
            None => {
                self.deliver_now(to, subject, html, Some(text), headers)
                    .await
            }
        }
    }

    /// A sender like this one whose mail is from the site called `name`.
    pub fn named(&self, name: &str) -> Self {
        let mut sender = self.clone();
        // A title is whatever was typed; a header is one line.
        sender.site_name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        sender
    }

    /// The `From` header: the configured address under the site's name,
    /// unless the configuration gives it a name of its own.
    fn sender(&self) -> anyhow::Result<lettre::message::Mailbox> {
        let mut sender: lettre::message::Mailbox = self
            .from
            .parse()
            .map_err(|_| anyhow::anyhow!("Invalid SMTP sender"))?;
        if sender.name.is_none() && !self.site_name.is_empty() {
            sender.name = Some(self.site_name.clone());
        }
        Ok(sender)
    }

    /// A sender like this one whose mail goes into `state`'s job queue, as
    /// `deliver_later` does, rather than out at once.
    pub fn later(&self, state: &crate::state::AppState) -> Self {
        let mut sender = self.clone();
        sender.later = Some(Arc::new(state.clone()));
        sender
    }

    /// Send a mail now: `multipart/alternative` with its text and its HTML,
    /// as a mailer with both templates sends it, or `text/plain` alone when
    /// `html` is empty. `text` is made from the HTML when not given.
    pub async fn deliver_now(
        &self,
        to: &str,
        subject: &str,
        html: &str,
        text: Option<&str>,
        headers: Vec<(String, String)>,
    ) -> anyhow::Result<()> {
        let text = text.map_or_else(|| html_to_text(html), str::to_owned);
        if let Some(smtp) = &self.smtp {
            use lettre::message::header::{HeaderName, HeaderValue};
            use lettre::message::{MultiPart, SinglePart};
            use lettre::AsyncTransport;
            let mut builder = lettre::Message::builder()
                .from(self.sender()?)
                .to(to
                    .parse()
                    .map_err(|_| anyhow::anyhow!("Invalid email recipient"))?)
                .subject(subject);
            for (name, value) in &headers {
                let name = HeaderName::new_from_ascii(name.clone())
                    .map_err(|_| anyhow::anyhow!("Invalid email header"))?;
                builder = builder.raw_header(HeaderValue::new(name, value.clone()));
            }
            let message = if html.is_empty() {
                builder.singlepart(SinglePart::plain(text.clone()))
            } else {
                builder.multipart(MultiPart::alternative_plain_html(
                    text.clone(),
                    html.to_owned(),
                ))
            }
            .map_err(|_| anyhow::anyhow!("Could not build email"))?;
            smtp.send(message)
                .await
                .map_err(|_| anyhow::anyhow!("SMTP delivery failed"))?;
            return Ok(());
        }
        if let Some(outbox) = &self.outbox {
            outbox.lock().expect("outbox lock").push(SentMail {
                to: to.to_owned(),
                subject: subject.to_owned(),
                html: html.to_owned(),
                text,
                headers,
            });
            return Ok(());
        }
        anyhow::bail!("SMTP is not configured")
    }

    /// What this sender kept under [`capture_for_tests`], oldest first.
    pub fn sent(&self) -> Vec<SentMail> {
        self.outbox
            .as_ref()
            .map(|o| o.lock().expect("outbox lock").clone())
            .unwrap_or_default()
    }
}

/// `ApplicationHelper#app_store_url_ios`.
const APP_STORE_URL_IOS: &str =
    "https://apps.apple.com/app/mastodon-for-iphone-and-ipad/id1571998974";
/// `ApplicationHelper#app_store_url_android`.
const APP_STORE_URL_ANDROID: &str =
    "https://play.google.com/store/apps/details?id=org.joinmastodon.android";

/// One account in `AdminMailer#new_pending_accounts`.
pub struct PendingAccount {
    pub account_id: i64,
    pub username: String,
    pub email: String,
    pub sign_up_ip: Option<String>,
    pub invite_request: Option<String>,
}

impl From<&PendingAccount> for Value {
    fn from(account: &PendingAccount) -> Self {
        context! {
            account_id => account.account_id,
            username => account.username.as_str(),
            email => account.email.as_str(),
            sign_up_ip => account.sign_up_ip.as_deref().unwrap_or_default(),
            invite_request => account.invite_request.as_deref(),
        }
    }
}

/// What [`EmailSender::send_welcome`] says, as `UserMailer#welcome` finds it
/// when it is sent.
#[derive(Debug, Clone, Default)]
pub struct WelcomeMail {
    /// The language it is written in.
    pub locale: String,
    /// `@instance`: the local domain, the server's name.
    pub domain: String,
    /// The web domain the mail's links are on.
    pub web_domain: String,
    pub username: String,
    /// `@has_account_fields`: a display name, a note or an avatar.
    pub has_profile: bool,
    /// `@has_active_relationships`: follows someone.
    pub has_follows: bool,
    /// `@has_statuses`.
    pub has_statuses: bool,
    /// `AccountSuggestions#get(5)`: each one's name and acct.
    pub suggestions: Vec<(String, String)>,
    /// `Trends.tags.query.allowed.limit(5)`: each tag's name, and how many
    /// people used it in the past two days (`recent_tag_usage`).
    pub tags: Vec<(String, i64)>,
}

/// Escape text for an HTML email body.
pub fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `items` as a template's list.
fn list(items: &[String]) -> Value {
    items.iter().map(Value::from).collect()
}

/// When a strike was made, for the staff.
fn strike_date(at: chrono::NaiveDateTime) -> String {
    at.format("%b %d, %Y, %H:%M UTC").to_string()
}

/// What `trend_sections` lists.
fn trends_value(requested: &crate::trends::Requested) -> Value {
    let items = |items: &[crate::trends::ReviewItem]| {
        items
            .iter()
            .map(|item| context! { label => item.label.as_str(), detail => item.detail.as_str() })
            .collect::<Value>()
    };
    context! {
        links => items(&requested.links),
        tags => items(&requested.tags),
        statuses => items(&requested.statuses),
    }
}

/// An alert as *admin_digest.html* lists it; none for the kinds it gathers.
fn alert_value(alert: &admin_digest::Alert) -> Option<Value> {
    use admin_digest::Alert;
    Some(match alert {
        Alert::Report {
            report_id,
            reporter,
            reporter_domain,
            target,
        } => context! {
            kind => "report",
            report_id => *report_id,
            reporter => reporter.as_deref(),
            reporter_domain => reporter_domain.as_deref(),
            target => target.as_str(),
        },
        Alert::AdReport {
            reporter,
            advertiser,
            category,
            comment,
        } => context! {
            kind => "ad_report",
            reporter => reporter.as_str(),
            advertiser => advertiser.as_str(),
            reason => crate::ads::reports::reason(category),
            comment => comment.as_str(),
        },
        Alert::Appeal {
            strike_id,
            target,
            action_taken_by,
            strike_created_at,
            action,
            text,
        } => context! {
            kind => "appeal",
            strike_id => *strike_id,
            target => target.as_str(),
            action_taken_by => action_taken_by.as_str(),
            date => strike_date(*strike_created_at),
            action => action.as_str(),
            text => text.as_str(),
        },
        Alert::PendingAccount {
            account_id,
            username,
            invite_request,
        } => context! {
            kind => "pending_account",
            account_id => *account_id,
            username => username.as_str(),
            invite_request => invite_request.as_deref(),
        },
        Alert::Trends(_) | Alert::ModerationSuggestions => return None,
    })
}

/// How often a staff alert digest can come, in words: "an hour", "every 3
/// hours", "every 90 minutes".
fn digest_interval(minutes: u64) -> String {
    match minutes.max(1) {
        60 => "an hour".to_owned(),
        1 => "a minute".to_owned(),
        m if m % 60 == 0 => format!("every {} hours", m / 60),
        m => format!("every {m} minutes"),
    }
}

/// "3 reports, 1 appeal": how many of each, the nonzero ones only.
fn digest_counts(
    reports: usize,
    appeals: usize,
    accounts: usize,
    trends: usize,
    suggestions: bool,
) -> String {
    let plural = |n: usize, one: &str, many: &str| {
        if n == 1 {
            format!("1 {one}")
        } else {
            format!("{n} {many}")
        }
    };
    let mut parts = Vec::new();
    if reports > 0 {
        parts.push(plural(reports, "report", "reports"));
    }
    if appeals > 0 {
        parts.push(plural(appeals, "appeal", "appeals"));
    }
    if accounts > 0 {
        parts.push(plural(
            accounts,
            "account up for review",
            "accounts up for review",
        ));
    }
    if trends > 0 {
        parts.push(plural(trends, "trend", "trends"));
    }
    if suggestions {
        parts.push("moderation suggestions".to_owned());
    }
    parts.join(", ")
}

/// What every email to a subscriber carries besides its body.
#[derive(Debug, Clone)]
pub struct SubscriptionEnvelope {
    pub to: String,
    pub locale: String,
    /// The account's display name, or its username when that is blank.
    pub name: String,
    pub domain: String,
    /// `List-ID`, already in its angle brackets.
    pub list_id: String,
    pub unsubscribe_url: String,
    pub privacy_policy_url: String,
    /// `Setting.email_footer_text`, when an administrator set one.
    pub footer_text: Option<String>,
}

/// A post as `notification_mailer/status` shows it.
#[derive(Debug, Clone)]
pub struct MailedStatus {
    pub name: String,
    pub acct: String,
    pub avatar_url: String,
    pub spoiler_text: String,
    /// The post's HTML, as the API serves it.
    pub content: String,
    pub url: String,
    pub created_at: String,
}

impl From<&MailedStatus> for Value {
    fn from(post: &MailedStatus) -> Self {
        context! {
            name => post.name.as_str(),
            acct => post.acct.as_str(),
            avatar_url => post.avatar_url.as_str(),
            spoiler_text => post.spoiler_text.as_str(),
            content => Value::from_safe_string(post.content.clone()),
            url => post.url.as_str(),
            created_at => post.created_at.as_str(),
        }
    }
}

/// An account as `application/mailer/account` shows it.
#[derive(Debug, Clone)]
pub struct MailedAccount {
    pub name: String,
    pub acct: String,
    pub avatar_url: String,
}

impl From<&MailedAccount> for Value {
    fn from(account: &MailedAccount) -> Self {
        context! {
            name => account.name.as_str(),
            acct => account.acct.as_str(),
            avatar_url => account.avatar_url.as_str(),
        }
    }
}

/// One `NotificationMailer` mail, ready to render.
#[derive(Debug, Clone)]
pub struct NotificationMail {
    /// `email_address_with_name(user.email, account.username)`.
    pub to: String,
    pub locale: String,
    /// The notification type, which is the mailer action.
    pub kind: &'static str,
    /// The other account's `pretty_acct`, which the subject names.
    pub actor_acct: String,
    /// The post, for `mention`, `quote`, `favourite` and `reblog`.
    pub status: Option<MailedStatus>,
    /// The account, for `follow` and `follow_request`.
    pub account: Option<MailedAccount>,
    pub button_url: String,
    /// `settings_preferences_notifications_url`.
    pub preferences_url: String,
    pub unsubscribe_url: String,
    /// `<type.username.domain>`.
    pub list_id: String,
    /// `<conversation-id.date@domain>`, for a post in a conversation.
    pub conversation_message_id: Option<String>,
}

/// `ApplicationMailer#set_autoreply_headers!`, which every mailer but
/// `UserMailer` (a `Devise::Mailer`) runs after each mail.
fn autoreply_headers() -> Vec<(&'static str, String)> {
    vec![
        ("Auto-Submitted", "auto-generated".to_owned()),
        ("Precedence", "list".to_owned()),
        ("X-Auto-Response-Suppress", "All".to_owned()),
    ]
}

/// The `text/plain` part of a mail eunha writes in HTML: its text, a
/// paragraph, heading, list or quotation to a block of its own, a line
/// break kept, a list item marked `*`, an image left out, and a link that
/// does not read as its own address followed by the address.
#[must_use]
pub fn html_to_text(html: &str) -> String {
    use scraper::Node;

    fn walk(node: ego_tree::NodeRef<'_, Node>, out: &mut String) {
        match node.value() {
            Node::Text(text) => {
                // Whitespace runs collapse, as a browser shows them.
                let mut last_space = out.ends_with([' ', '\n']) || out.is_empty();
                for c in text.chars() {
                    if c.is_whitespace() {
                        if !last_space {
                            out.push(' ');
                            last_space = true;
                        }
                    } else {
                        out.push(c);
                        last_space = false;
                    }
                }
            }
            Node::Element(element) => {
                let name = element.name();
                let block = matches!(
                    name,
                    "p" | "div"
                        | "h1"
                        | "h2"
                        | "h3"
                        | "blockquote"
                        | "ul"
                        | "ol"
                        | "table"
                        | "tr"
                        | "hr"
                );
                match name {
                    "br" => {
                        trim_end_spaces(out);
                        out.push('\n');
                        return;
                    }
                    "img" | "style" | "script" | "head" => return,
                    "hr" => {
                        break_block(out);
                        out.push_str("---");
                        break_block(out);
                        return;
                    }
                    _ => {}
                }
                if block {
                    break_block(out);
                }
                if name == "li" {
                    trim_end_spaces(out);
                    if !out.is_empty() && !out.ends_with('\n') {
                        out.push('\n');
                    }
                    out.push_str("* ");
                }
                let start = out.len();
                for child in node.children() {
                    walk(child, out);
                }
                if name == "a" {
                    if let Some(href) = element.attr("href") {
                        let label = out[start..].trim().to_owned();
                        if label != href && !href.is_empty() {
                            if label.is_empty() {
                                out.push_str(href);
                            } else {
                                out.push_str(" (");
                                out.push_str(href);
                                out.push(')');
                            }
                        }
                    }
                }
                if block {
                    break_block(out);
                }
            }
            _ => {
                for child in node.children() {
                    walk(child, out);
                }
            }
        }
    }

    fn trim_end_spaces(out: &mut String) {
        while out.ends_with(' ') {
            out.pop();
        }
    }

    /// End the block being written with a blank line, once.
    fn break_block(out: &mut String) {
        trim_end_spaces(out);
        if out.is_empty() {
            return;
        }
        while !out.ends_with("\n\n") {
            out.push('\n');
        }
    }

    let fragment = scraper::Html::parse_fragment(html);
    let mut out = String::new();
    walk(fragment.tree.root(), &mut out);
    let mut text: String = out
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_owned();
    text.push('\n');
    text
}

/// `set_list_headers`: what lets a mail client offer to unsubscribe in one
/// click, after `ApplicationMailer`'s auto-reply headers.
fn list_headers(envelope: &SubscriptionEnvelope) -> Vec<(&'static str, String)> {
    let mut headers = autoreply_headers();
    headers.extend([
        ("List-ID", envelope.list_id.clone()),
        ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click".into()),
        (
            "List-Unsubscribe",
            format!("<{}>", envelope.unsubscribe_url),
        ),
    ]);
    headers
}

/// What `subscription_footer` says, with the name the mail's body uses too.
fn envelope_value(envelope: &SubscriptionEnvelope) -> Value {
    context! {
        name => envelope.name.as_str(),
        domain => envelope.domain.as_str(),
        unsubscribe_url => envelope.unsubscribe_url.as_str(),
        privacy_policy_url => envelope.privacy_policy_url.as_str(),
        footer_text => envelope.footer_text.as_deref(),
    }
}

/// Which of `UserMailer`'s account-security notices to send.
#[derive(Debug, Clone, Copy)]
pub enum SecurityNotice<'a> {
    TwoFactorEnabled,
    TwoFactorRecoveryCodesChanged,
    WebauthnEnabled,
    WebauthnDisabled,
    /// The new key's nickname.
    WebauthnCredentialAdded(&'a str),
    /// The deleted key's nickname.
    WebauthnCredentialDeleted(&'a str),
    PasswordChange,
    /// `email_changed`, to the address being left, with the new one.
    EmailChanged(&'a str),
}

#[cfg(test)]
mod smtp_tests {
    use super::*;

    #[tokio::test]
    async fn smtp_requires_tls_ports_and_configuration() {
        let mut config = crate::config::SmtpConfig {
            host: "smtp.example.com".into(),
            port: 587,
            username: "private-login".into(),
            password: "private-password".into(),
            from: "mail@example.com".into(),
        };
        let sender = EmailSender::new(Some(&config)).unwrap();
        assert!(sender.smtp.is_some());
        assert_eq!(sender.from, "mail@example.com");
        config.port = 465;
        assert!(EmailSender::new(Some(&config)).is_ok());
        config.port = 25;
        assert!(EmailSender::new(Some(&config)).is_err());
        let unconfigured = EmailSender::new(None).unwrap();
        assert_eq!(
            unconfigured
                .deliver_now("mail@example.com", "subject", "body", None, vec![])
                .await
                .unwrap_err()
                .to_string(),
            "SMTP is not configured"
        );
    }

    #[test]
    fn mail_is_from_the_site_by_name() {
        let mut sender = capturing();
        assert_eq!(
            sender.sender().unwrap(),
            lettre::message::Mailbox::new(
                Some("나루 소셜".into()),
                "mail@example.com".parse().unwrap()
            )
        );
        // A title cannot add a header of its own.
        let named = sender.named("Naru\r\nBcc: other@example.com");
        assert_eq!(
            named.sender().unwrap().name.as_deref(),
            Some("Naru Bcc: other@example.com")
        );
        // A name in the configuration is the operator's choice.
        sender.from = "Naru <mail@example.com>".into();
        assert_eq!(sender.sender().unwrap().name.as_deref(), Some("Naru"));
    }

    #[tokio::test]
    async fn account_mail_names_the_site_and_not_the_software() {
        let sender = capturing();
        let x = instance("domain = \"example.com\"");
        let to = "a@example.com";
        let url = "https://example.com/";
        for locale in ["en", "ko"] {
            sender
                .send_password_reset(to, "a", "123456", url, url, locale)
                .await
                .unwrap();
            sender
                .send_reconfirmation_instructions(to, &x, "123456", url, url, locale)
                .await
                .unwrap();
        }
        for locale in ["en", "ko"] {
            sender
                .send_two_factor_disabled(to, &x, locale)
                .await
                .unwrap();
            sender
                .send_security_notice(to, &x, locale, SecurityNotice::PasswordChange)
                .await
                .unwrap();
        }
        for mail in sender.sent() {
            assert!(mail.subject.starts_with("나루 소셜: "), "{}", mail.subject);
            assert!(!mail.html.contains("Eunha"), "{}", mail.html);
        }
    }

    /// Every mail a member gets about their account is in Korean for one who
    /// reads Korean, with no English left in it.
    #[tokio::test]
    async fn member_mail_is_in_korean_for_korean_members() {
        let sender = capturing();
        let x = instance("domain = \"example.com\"");
        let to = "a@example.com";
        let now = chrono::DateTime::UNIX_EPOCH;
        for notice in [
            SecurityNotice::TwoFactorEnabled,
            SecurityNotice::TwoFactorRecoveryCodesChanged,
            SecurityNotice::WebauthnEnabled,
            SecurityNotice::WebauthnDisabled,
            SecurityNotice::WebauthnCredentialAdded("키"),
            SecurityNotice::WebauthnCredentialDeleted("키"),
            SecurityNotice::PasswordChange,
            SecurityNotice::EmailChanged("b@example.com"),
        ] {
            sender
                .send_security_notice(to, &x, "ko", notice)
                .await
                .unwrap();
        }
        sender.send_two_factor_disabled(to, &x, "ko").await.unwrap();
        sender.send_backup_ready(to, &x, "ko", 7).await.unwrap();
        sender
            .send_announcement_published(to, &x, "ko", "<p>안녕하세요</p>")
            .await
            .unwrap();
        sender
            .send_terms_of_service_changed(to, &x, "ko", "2027년 1월 1일", "https://x.test/", "")
            .await
            .unwrap();
        for yes in [true, false] {
            sender
                .send_appeal_decided(to, &x, "ko", yes, now.naive_utc(), now.naive_utc(), None)
                .await
                .unwrap();
            sender
                .send_sign_in_alert(to, &x, "ko", yes, "192.0.2.1", "", now, None)
                .await
                .unwrap();
        }
        sender
            .send_sign_in_token(to, &x, "ko", "123456", "192.0.2.1", "", now, None)
            .await
            .unwrap();
        for action in [
            "delete_statuses",
            "disable",
            "mark_statuses_as_sensitive",
            "sensitive",
            "silence",
            "suspend",
            "none",
        ] {
            sender
                .send_warning(
                    to,
                    "@a@example.com",
                    &x,
                    "ko",
                    action,
                    "",
                    Some(("violation", &[])),
                    &["https://example.com/@a/1".into()],
                )
                .await
                .unwrap();
        }
        sender
            .send_welcome(
                to,
                &WelcomeMail {
                    locale: "ko".into(),
                    domain: "example.com".into(),
                    web_domain: "example.com".into(),
                    username: "a".into(),
                    has_profile: false,
                    has_follows: false,
                    has_statuses: false,
                    suggestions: vec![("나루".into(), "naru".into())],
                    tags: vec![("나루".into(), 1)],
                },
            )
            .await
            .unwrap();
        let english = [
            "you", "your", "the", "account", "sign", "follow", "posts", "reason", "date",
        ];
        let sent = sender.sent();
        assert_eq!(sent.len(), 25);
        for mail in sent {
            let hangul = |c: char| ('가'..='힣').contains(&c);
            assert!(mail.subject.contains(hangul), "{}", mail.subject);
            let words = format!("{} {}", mail.subject, mail.text);
            let left = words
                .split_whitespace()
                .find(|w| english.contains(&w.to_lowercase().trim_end_matches([':', '.', ','])));
            assert_eq!(left, None, "{words}");
        }
    }

    /// Every mail there is, in every form it takes, in both languages.
    async fn every_mail() -> Vec<SentMail> {
        use crate::email::admin_digest::Alert;
        use crate::trends::{Requested, ReviewItem};
        let sender = capturing();
        let x = instance("domain = \"example.com\"\nweb_domain = \"social.example.com\"");
        let to = "a@example.com";
        let url = "https://social.example.com/x?a=1&b=2";
        let odd = "Tom & <b>\"Ann\"</b>";
        let lines = "one < two\nthree & four";
        let at = chrono::DateTime::UNIX_EPOCH;
        let item = |label: &str| ReviewItem {
            label: label.into(),
            detail: odd.into(),
        };
        let trends = Requested {
            links: vec![item("link"), item(odd)],
            tags: vec![item("#tag")],
            statuses: vec![item("post")],
        };
        let some_trends = Requested {
            tags: vec![item("#tag")],
            ..Default::default()
        };
        let post = MailedStatus {
            name: odd.into(),
            acct: "bob@b.test".into(),
            avatar_url: url.into(),
            spoiler_text: String::new(),
            content: "<p>Hello <a href=\"https://b.test/\">there</a></p>".into(),
            url: url.into(),
            created_at: "Jan 01, 1970, 00:00 UTC".into(),
        };
        let warned = MailedStatus {
            spoiler_text: odd.into(),
            ..post.clone()
        };
        for locale in ["en", "ko"] {
            sender
                .send_confirmation(to, "example.com", odd, "123456", url, url, locale)
                .await
                .unwrap();
            sender
                .send_reconfirmation_instructions(to, &x, "123456", url, url, locale)
                .await
                .unwrap();
            sender
                .send_password_reset(to, odd, "123456", url, url, locale)
                .await
                .unwrap();
            for (kind, status, account) in [
                ("mention", Some(&post), false),
                ("quote", Some(&warned), false),
                ("favourite", Some(&post), false),
                ("reblog", Some(&post), false),
                ("follow", None, true),
                ("follow_request", None, true),
                ("follow", None, false),
            ] {
                sender
                    .send_notification_mail(&NotificationMail {
                        to: to.into(),
                        locale: locale.into(),
                        kind,
                        actor_acct: "bob@b.test".into(),
                        status: status.cloned(),
                        account: account.then(|| MailedAccount {
                            name: odd.into(),
                            acct: "bob@b.test".into(),
                            avatar_url: url.into(),
                        }),
                        button_url: url.into(),
                        preferences_url: url.into(),
                        unsubscribe_url: url.into(),
                        list_id: "<x>".into(),
                        conversation_message_id: None,
                    })
                    .await
                    .unwrap();
            }
            let rules = [odd.to_owned(), "Be kind".to_owned()];
            let cited = [url.to_owned()];
            for action in [
                "delete_statuses",
                "disable",
                "mark_statuses_as_sensitive",
                "sensitive",
                "silence",
                "suspend",
                "none",
            ] {
                sender
                    .send_warning(
                        to,
                        "@a@example.com",
                        &x,
                        locale,
                        action,
                        "<p>Please <em>stop</em></p>",
                        Some(("violation", &rules)),
                        &cited,
                    )
                    .await
                    .unwrap();
            }
            for reason in [None, Some(("spam", &[][..])), Some(("legal", &[][..]))] {
                sender
                    .send_warning(to, "@a@example.com", &x, locale, "none", "", reason, &[])
                    .await
                    .unwrap();
            }
            for (done, count) in [(false, 1), (true, 5)] {
                sender
                    .send_welcome(
                        to,
                        &WelcomeMail {
                            locale: locale.into(),
                            domain: "example.com".into(),
                            web_domain: "social.example.com".into(),
                            username: "a".into(),
                            has_profile: done,
                            has_follows: done,
                            has_statuses: done,
                            suggestions: vec![(odd.into(), "bob@b.test".into())],
                            tags: vec![("나루".into(), count)],
                        },
                    )
                    .await
                    .unwrap();
            }
            for footer_text in [None, Some(odd.to_owned())] {
                let envelope = SubscriptionEnvelope {
                    to: to.into(),
                    locale: locale.into(),
                    name: odd.into(),
                    domain: "example.com".into(),
                    list_id: "<x>".into(),
                    unsubscribe_url: url.into(),
                    privacy_policy_url: url.into(),
                    footer_text,
                };
                sender
                    .send_subscription_confirmation(&envelope, "bob", url, "123456", url, url)
                    .await
                    .unwrap();
                for posts in [vec![post.clone()], vec![post.clone(), warned.clone()]] {
                    sender
                        .send_subscription_notification(&envelope, odd, "It's \"it\"", &posts, url)
                        .await
                        .unwrap();
                }
            }
            sender
                .send_terms_of_service_changed(to, &x, locale, "a day", url, "<ul><li>1</li></ul>")
                .await
                .unwrap();
            sender
                .send_announcement_published(to, &x, locale, "<p>Hello</p>")
                .await
                .unwrap();
            for yes in [true, false] {
                sender
                    .send_appeal_decided(to, &x, locale, yes, at.naive_utc(), at.naive_utc(), None)
                    .await
                    .unwrap();
                sender
                    .send_sign_in_alert(to, &x, locale, yes, "192.0.2.1", odd, at, Some("Seoul"))
                    .await
                    .unwrap();
            }
            sender
                .send_two_factor_disabled(to, &x, locale)
                .await
                .unwrap();
            sender.send_backup_ready(to, &x, locale, 7).await.unwrap();
            for notice in [
                SecurityNotice::TwoFactorEnabled,
                SecurityNotice::TwoFactorRecoveryCodesChanged,
                SecurityNotice::WebauthnEnabled,
                SecurityNotice::WebauthnDisabled,
                SecurityNotice::WebauthnCredentialAdded(odd),
                SecurityNotice::WebauthnCredentialDeleted(odd),
                SecurityNotice::PasswordChange,
                SecurityNotice::EmailChanged("b@example.com"),
            ] {
                sender
                    .send_security_notice(to, &x, locale, notice)
                    .await
                    .unwrap();
            }
            sender
                .send_sign_in_token(to, &x, locale, "123456", "192.0.2.1", odd, at, None)
                .await
                .unwrap();
        }
        // What the staff are told, in English alone.
        for urgent in [false, true] {
            sender
                .send_software_updates(to, "a", &x, "5.0.4", &["5.0.5".into()], urgent)
                .await
                .unwrap();
        }
        for days in [14, -1] {
            sender
                .send_end_of_support(to, "a", &x, "5.0", "2027-01-01", days)
                .await
                .unwrap();
        }
        for (reporter, domain) in [(Some(odd), None), (None, Some("b.test")), (None, None)] {
            sender
                .send_new_report(to, &x, 7, reporter, domain, odd)
                .await
                .unwrap();
        }
        for comment in ["", lines] {
            sender
                .send_new_ad_report(to, &x, odd, odd, "legal", comment)
                .await
                .unwrap();
        }
        sender.send_auto_close_registrations(to, &x).await.unwrap();
        for reason in [None, Some(""), Some(odd)] {
            sender
                .send_new_pending_account(to, &x, 7, "carol", reason)
                .await
                .unwrap();
        }
        sender
            .send_new_moderation_suggestions(to, &x)
            .await
            .unwrap();
        let account = |ip: Option<&str>, reason: Option<&str>| PendingAccount {
            account_id: 7,
            username: "carol".into(),
            email: "c@example.com".into(),
            sign_up_ip: ip.map(Into::into),
            invite_request: reason.map(Into::into),
        };
        sender
            .send_new_pending_accounts(
                to,
                &x,
                &[account(None, None), account(Some("192.0.2.1"), Some(odd))],
            )
            .await
            .unwrap();
        for requested in [&trends, &some_trends] {
            sender.send_new_trends(to, &x, requested).await.unwrap();
        }
        let actions = [
            "delete_statuses",
            "disable",
            "mark_statuses_as_sensitive",
            "sensitive",
            "silence",
            "suspend",
            "none",
        ];
        for action in actions {
            sender
                .send_new_appeal(to, &x, odd, odd, at.naive_utc(), action, lines, 7)
                .await
                .unwrap();
        }
        let report = |reporter: Option<&str>, domain: Option<&str>| Alert::Report {
            report_id: 7,
            reporter: reporter.map(Into::into),
            reporter_domain: domain.map(Into::into),
            target: odd.into(),
        };
        let pending = |reason: Option<&str>| Alert::PendingAccount {
            account_id: 7,
            username: "carol".into(),
            invite_request: reason.map(Into::into),
        };
        let everything = [
            report(Some(odd), None),
            Alert::Trends(some_trends.clone()),
            report(None, Some("b.test")),
            Alert::AdReport {
                reporter: odd.into(),
                advertiser: odd.into(),
                category: "legal".into(),
                comment: lines.into(),
            },
            Alert::Appeal {
                strike_id: 7,
                target: odd.into(),
                action_taken_by: odd.into(),
                strike_created_at: at.naive_utc(),
                action: "silence".into(),
                text: lines.into(),
            },
            pending(None),
            pending(Some(odd)),
            Alert::ModerationSuggestions,
            Alert::Trends(trends.clone()),
        ];
        for alerts in [&everything[..], &everything[..1]] {
            sender.send_admin_digest(to, &x, alerts).await.unwrap();
        }
        sender.sent()
    }

    /// A template is only read when its mail is sent: one that uses a name it
    /// is not given, or a branch that says nothing, would show then.
    #[tokio::test]
    async fn every_mail_renders() {
        let sent = every_mail().await;
        for mail in &sent {
            assert!(!mail.subject.trim().is_empty(), "{}", mail.text);
            assert_eq!(mail.subject.trim(), mail.subject);
            assert!(!mail.subject.contains('\n'), "{}", mail.subject);
            // A subject is text, and the body is HTML.
            assert!(!mail.subject.contains("&amp;"), "{}", mail.subject);
            assert!(!mail.html.contains("Tom & <b>"), "{}", mail.html);
            assert!(!mail.text.trim().is_empty(), "{}", mail.subject);
        }
    }

    fn capturing() -> EmailSender {
        EmailSender {
            smtp: None,
            from: "mail@example.com".into(),
            site_name: "나루 소셜".into(),
            outbox: Some(Arc::new(Mutex::new(Vec::new()))),
            later: None,
        }
    }

    fn instance(toml: &str) -> crate::config::InstanceConfig {
        toml::from_str(&format!(
            "{toml}\nvapid_private_key = \"\"\nvapid_public_key = \"\"\n"
        ))
        .unwrap()
    }

    const AUTOREPLY: [(&str, &str); 3] = [
        ("Auto-Submitted", "auto-generated"),
        ("Precedence", "list"),
        ("X-Auto-Response-Suppress", "All"),
    ];
    const IMPORTANT: [(&str, &str); 3] = [
        ("Importance", "high"),
        ("Priority", "urgent"),
        ("X-Priority", "1"),
    ];

    /// `@instance` is the local domain, which names the server; links are on
    /// the web domain.
    #[tokio::test]
    async fn a_mail_names_the_local_domain_and_links_to_the_web_one() {
        let sender = capturing();
        let split = instance("domain = \"example.com\"\nweb_domain = \"social.example.com\"");
        sender
            .send_new_pending_account("a@example.com", &split, 7, "carol", None)
            .await
            .unwrap();
        let mail = &sender.sent()[0];
        assert_eq!(
            mail.subject,
            "New account up for review on example.com (carol)"
        );
        let body = format!("{}{}", mail.html, mail.text);
        assert!(
            body.contains("https://social.example.com/admin/accounts/7"),
            "{body}"
        );
        assert!(!body.contains("https://example.com/"), "{body}");
    }

    /// `AdminMailer` mails are text alone, with `ApplicationMailer`'s
    /// auto-reply headers, and `set_important_headers!` only on
    /// `new_critical_software_updates` and
    /// `end_of_support_out_of_support_warning`.
    #[tokio::test]
    async fn admin_mail_is_text_with_its_headers() {
        let sender = capturing();
        let x = instance(r#"domain = "x.test""#);
        for urgent in [false, true] {
            sender
                .send_software_updates("a@example.com", "a", &x, "4.7.2", &[], urgent)
                .await
                .unwrap();
        }
        for days_remaining in [14, -1] {
            sender
                .send_end_of_support(
                    "a@example.com",
                    "a",
                    &x,
                    "4.7",
                    "2027-01-01",
                    days_remaining,
                )
                .await
                .unwrap();
        }
        sender
            .send_new_report("a@example.com", &x, 7, Some("bob"), None, "eve")
            .await
            .unwrap();
        let sent = sender.sent();
        assert_eq!(sent.len(), 5);
        for (mail, important) in sent.iter().zip([false, true, false, true, false]) {
            assert!(mail.html.is_empty(), "{}", mail.subject);
            assert!(!mail.text.is_empty());
            for (name, value) in AUTOREPLY {
                assert_eq!(mail.header(name), Some(value), "{name} on {}", mail.subject);
            }
            for (name, value) in IMPORTANT {
                assert_eq!(
                    mail.header(name),
                    important.then_some(value),
                    "{name} on {}",
                    mail.subject
                );
            }
        }
        assert_eq!(
            sent[4].text,
            "bob has reported eve\n\nhttps://x.test/admin/reports/7\n"
        );
    }

    /// A `UserMailer` mail (a `Devise::Mailer`) goes as HTML and text, and
    /// without the auto-reply headers.
    #[tokio::test]
    async fn user_mail_is_html_and_text() {
        let sender = capturing();
        sender
            .send_password_reset(
                "a@example.com",
                "x.test",
                "012345",
                "https://x.test/r?t=1",
                "https://x.test/auth/password/code",
                "en",
            )
            .await
            .unwrap();
        let mail = sender.sent().pop().unwrap();
        assert!(!mail.html.is_empty());
        assert!(mail.text.contains("https://x.test/r?t=1"), "{}", mail.text);
        // The code beside the link, and in the subject, and where to type it.
        assert!(mail.text.contains("012345"), "{}", mail.text);
        assert!(mail.subject.ends_with(": 012345"), "{}", mail.subject);
        assert!(
            mail.text.contains("https://x.test/auth/password/code"),
            "{}",
            mail.text
        );
        assert_eq!(mail.header("Auto-Submitted"), None);
    }

    /// A subscriber who signed up in Korean gets the confirmation, footer
    /// included, in Korean.
    #[tokio::test]
    async fn a_subscription_confirmation_is_in_the_subscribers_language() {
        let sender = capturing();
        let envelope = SubscriptionEnvelope {
            to: "s@example.com".into(),
            locale: "ko".into(),
            name: "Alice".into(),
            domain: "x.test".into(),
            list_id: "<alice.x.test>".into(),
            unsubscribe_url: "https://x.test/unsubscribe?token=t".into(),
            privacy_policy_url: "https://x.test/privacy-policy".into(),
            footer_text: None,
        };
        sender
            .send_subscription_confirmation(
                &envelope,
                "alice",
                "https://x.test/avatar.png",
                "012345",
                "https://x.test/c?t=1",
                "https://x.test/email_subscriptions/confirmation/code?id=1",
            )
            .await
            .unwrap();
        let mail = sender.sent().pop().unwrap();
        assert_eq!(mail.subject, "이메일 주소 확인: 012345");
        for korean in [
            "Alice 님으로부터 이메일 업데이트를 받겠습니까?",
            "Alice(@alice) 님이 새 게시물을 올리면",
            "코드는 7일 동안 쓸 수 있습니다.",
            "구독 해제",
            "개인정보처리방침",
        ] {
            assert!(mail.html.contains(korean), "{korean}: {}", mail.html);
        }
        assert!(!mail.html.contains("Confirm you'd like"), "{}", mail.html);
        assert!(!mail.html.contains("Privacy Policy"), "{}", mail.html);
    }

    #[test]
    fn html_is_written_as_text() {
        assert_eq!(
            html_to_text(
                "<h1>Title</h1><p>Hi <strong>you</strong>,<br>see\n  <a href=\"https://a.test/x\">this</a>.</p>\
                 <ul><li>one</li><li>two</li></ul><blockquote>q &amp; a</blockquote>\
                 <p><img src=\"x.png\" alt=\"\"><a href=\"https://a.test/y\">https://a.test/y</a></p><hr><p>end</p>"
            ),
            "Title\n\nHi you,\nsee this (https://a.test/x).\n\n* one\n* two\n\nq & a\n\n\
             https://a.test/y\n\n---\n\nend\n"
        );
    }
}
