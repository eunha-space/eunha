//! Sending mail: the SMTP sender, the mail queue, and the mails eunha writes.
//!
//! Mastodon: app/mailers/application_mailer.rb, app/mailers/user_mailer.rb
//! Mastodon: app/mailers/admin_mailer.rb, app/mailers/notification_mailer.rb
//! Mastodon: app/mailers/email_subscription_mailer.rb

pub mod admin_digest;
pub mod codes;
pub mod notifications;
pub mod subscriptions;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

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
        let name = html_escape(name);
        let subject_code = code;
        let subject_domain = domain;
        let domain = html_escape(domain);
        let code = code_block(code);
        let confirm_url = html_escape(confirm_url);
        let code_url = html_escape(code_url);
        let (subject, body) = if locale.starts_with("ko") {
            (
                format!("{subject_domain} 계정의 이메일 주소를 인증해 주세요: {subject_code}"),
                format!(
                    "<p>안녕하세요 {name},</p>\
                     <p>{domain} 계정의 이메일 주소를 인증하려면 아래 코드를 입력하세요.</p>{code}\
                     <p>코드는 이틀 동안 쓸 수 있습니다. 코드를 입력할 화면을 닫았다면 \
                     <a href=\"{code_url}\">{code_url}</a>에서 입력하세요.</p>\
                     <p>또는 아래 링크를 눌러 인증하세요.</p>\
                     <p><a href=\"{confirm_url}\">{confirm_url}</a></p>"
                ),
            )
        } else {
            (
                format!("Confirm your email address for {subject_domain}: {subject_code}"),
                format!(
                    "<p>Hi {name},</p>\
                     <p>Enter this code to confirm your email address for {domain}.</p>{code}\
                     <p>The code works for two days. If you closed the page that asks for it, \
                     enter it at <a href=\"{code_url}\">{code_url}</a>.</p>\
                     <p>Or follow the link below to confirm.</p>\
                     <p><a href=\"{confirm_url}\">{confirm_url}</a></p>"
                ),
            )
        };

        self.send(to, &subject, &body).await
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
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let site = &self.site_name;
        let url = html_escape(confirm_url);
        let code_url = html_escape(code_url);
        let block = code_block(code);
        let (subject, body) = if locale.starts_with("ko") {
            (
                format!("{site}: {instance_domain} 이메일 확인: {code}"),
                format!(
                    "<h1>이메일 주소 확인</h1>\
                     <p>이메일 주소를 바꾸려면 새 이메일 주소를 확인해야 합니다. \
                     아래 코드를 입력하세요.</p>{block}\
                     <p>코드는 이틀 동안 쓸 수 있습니다. 코드를 입력할 화면을 닫았다면 \
                     <a href=\"{code_url}\">{code_url}</a>에서 입력하세요.</p>\
                     <p>또는 <a href=\"{url}\">이메일 주소 확인</a> 링크를 따라가세요.</p>\
                     <p>요청하지 않으셨다면 이 메일을 무시하세요. 코드를 입력하거나 위 링크로 \
                     들어가기 전까지 계정의 이메일 주소는 바뀌지 않습니다.</p>"
                ),
            )
        } else {
            (
                format!("{site}: Confirm email for {instance_domain}: {code}"),
                format!(
                    "<h1>Verify email address</h1>\
                     <p>Confirm the new address to change your email. Enter this code:</p>\
                     {block}\
                     <p>The code works for two days. If you closed the page that asks for it, \
                     enter it at <a href=\"{code_url}\">{code_url}</a>.</p>\
                     <p>Or <a href=\"{url}\">verify the email address</a> with this link.</p>\
                     <p>If this change wasn't initiated by you, please ignore this email. The \
                     email address for your account won't change until you enter the code or \
                     access the link above.</p>"
                ),
            )
        };
        self.send(to, &subject, &body).await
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
        let name = html_escape(name);
        let site = &self.site_name;
        let subject_code = code;
        let code = code_block(code);
        let reset_url = html_escape(reset_url);
        let code_url = html_escape(code_url);
        let (subject, body) = if locale.starts_with("ko") {
            (
                format!("{site}: 비밀번호 재설정 안내: {subject_code}"),
                format!(
                    "<h1>비밀번호 재설정</h1>\
                     <p>안녕하세요 {name},</p>\
                     <p>계정의 새 비밀번호를 요청하셨습니다. 아래 코드를 입력하세요.</p>{code}\
                     <p>코드는 6시간 동안 쓸 수 있습니다. 코드를 입력할 화면을 닫았다면 \
                     <a href=\"{code_url}\">{code_url}</a>에서 입력하세요. \
                     이 코드를 묻는 사람에게 알려 주지 마세요.</p>\
                     <p>또는 <a href=\"{reset_url}\">비밀번호 변경</a> 링크를 따라가세요.</p>\
                     <p>요청하지 않으셨다면 이 메일을 무시하세요. 코드를 입력하거나 위 링크로 \
                     들어가 새 비밀번호를 만들기 전까지 비밀번호는 바뀌지 않습니다.</p>"
                ),
            )
        } else {
            (
                format!("{site}: Reset password instructions: {subject_code}"),
                format!(
                    "<h1>Password reset</h1>\
                     <p>Hi {name},</p>\
                     <p>You requested a new password for your account. Enter this code:</p>\
                     {code}\
                     <p>The code works for six hours. If you closed the page that asks for it, \
                     enter it at <a href=\"{code_url}\">{code_url}</a>. Don't give it to \
                     anyone who asks for it.</p>\
                     <p>Or follow this link: <a href=\"{reset_url}\">Change password</a></p>\
                     <p>If you didn't request this, please ignore this email. Your password won't \
                     change until you enter the code or access the link above and create a new \
                     one.</p>"
                ),
            )
        };

        self.send(to, &subject, &body).await
    }

    /// `NotificationMailer`: `mention`, `quote`, `follow`, `favourite`,
    /// `reblog` and `follow_request`, with the list headers that let a mail
    /// client unsubscribe in one click and, for a post, the conversation
    /// headers that thread it.
    pub async fn send_notification_mail(&self, mail: &NotificationMail) -> anyhow::Result<()> {
        let ko = mail.locale.starts_with("ko");
        let name = mail.actor_acct.as_str();
        // `notification_mailer.<type>.{subject,title,body}` and the button.
        let (subject, title, body, action) = match (mail.kind, ko) {
            ("mention", false) => (
                format!("You were mentioned by {name}"),
                "New mention",
                format!("You were mentioned by {name} in:"),
                "Reply",
            ),
            ("mention", true) => (
                format!("{name} 님의 멘션"),
                "새 답글",
                format!("{name} 님이 나를 멘션했습니다:"),
                "답글",
            ),
            ("quote", false) => (
                format!("{name} quoted your post"),
                "New quote",
                format!("Your post was quoted by {name}:"),
                "Reply",
            ),
            ("quote", true) => (
                format!("{name} 님이 내 게시물을 인용했습니다"),
                "새 인용",
                format!("당신의 게시물을 {name} 님이 인용했습니다:"),
                "답글",
            ),
            ("follow", false) => (
                format!("{name} is now following you"),
                "New follower",
                format!("{name} is now following you!"),
                "View profile",
            ),
            ("follow", true) => (
                format!("{name} 님이 나를 팔로우했습니다"),
                "새 팔로워",
                format!("{name} 님이 나를 팔로우했습니다!"),
                "프로필 보기",
            ),
            ("favourite", false) => (
                format!("{name} liked your post"),
                "New like",
                format!("Your post was liked by {name}:"),
                "View post",
            ),
            ("favourite", true) => (
                format!("{name} 님이 내 게시물을 마음에 들어했습니다"),
                "새 좋아요",
                format!("당신의 게시물을 {name} 님이 마음에 들어했습니다:"),
                "게시물 보기",
            ),
            ("reblog", false) => (
                format!("{name} reposted your post"),
                "New repost",
                format!("Your post was reposted by {name}:"),
                "View post",
            ),
            ("reblog", true) => (
                format!("{name} 님이 내 게시물을 재게시했습니다"),
                "새 재게시",
                format!("당신의 게시물을 {name} 님이 재게시했습니다:"),
                "게시물 보기",
            ),
            ("follow_request", false) => (
                format!("Pending follower: {name}"),
                "New follow request",
                format!("{name} has requested to follow you"),
                "Manage follow requests",
            ),
            ("follow_request", true) => (
                format!("{name} 님이 보낸 팔로우 요청"),
                "새 팔로우 요청",
                format!("{name} 님이 내게 팔로우 요청을 보냈습니다"),
                "팔로우 요청 관리",
            ),
            _ => return Ok(()),
        };
        let card = match (&mail.status, &mail.account) {
            (Some(status), _) => mailed_status_card(status),
            (None, Some(account)) => format!(
                "<table role=\"presentation\" width=\"100%\"><tr>\
                 <td width=\"48\"><img src=\"{avatar}\" alt=\"\" width=\"48\" height=\"48\"></td>\
                 <td><strong>{name}</strong><br>@{acct}</td></tr></table>",
                avatar = html_escape(&account.avatar_url),
                name = html_escape(&account.name),
                acct = html_escape(&account.acct),
            ),
            (None, None) => String::new(),
        };
        let (preferences, unsubscribe) = if ko {
            ("이메일 설정 변경", "구독 해제")
        } else {
            ("Change email preferences", "Unsubscribe")
        };
        let html = format!(
            "<h1>{title}</h1><p>{body}</p>{card}\
             <p><a href=\"{button_url}\">{action}</a></p><hr>\
             <p><small><a href=\"{preferences_url}\">{preferences}</a> · \
             <a href=\"{unsubscribe_url}\">{unsubscribe}</a></small></p>",
            body = html_escape(&body),
            button_url = html_escape(&mail.button_url),
            preferences_url = html_escape(&mail.preferences_url),
            unsubscribe_url = html_escape(&mail.unsubscribe_url),
        );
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
        self.send_with_headers(&mail.to, &subject, &html, &headers)
            .await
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
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let listed = versions
            .iter()
            .map(|v| format!("<li>Mastodon {v}</li>"))
            .collect::<String>();

        let subject = if urgent {
            format!("[{instance_domain}] Critical Mastodon updates available")
        } else {
            format!("[{instance_domain}] Mastodon updates available")
        };

        let urgency = if urgent {
            "<p><strong>At least one of these is marked urgent.</strong></p>"
        } else {
            ""
        };

        let body = format!(
            "<p>Hi {name},</p>\
             <p>{instance_domain} runs Eunha, which implements Mastodon \
             {tracked_version}. Newer Mastodon releases are available:</p>\
             <ul>{listed}</ul>{urgency}\
             <p>Adopting one of them means a newer Eunha, not a Mastodon \
             upgrade. Nothing here updates itself.</p>"
        );

        self.send_admin(to, &subject, &body, urgent).await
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
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let (subject, urgency) = if days_remaining < 0 {
            (
                format!("[{instance_domain}] Mastodon {branch} is out of support"),
                format!(
                    "<p>Support for Mastodon {branch} ended on {end_of_support}. It no \
                     longer receives fixes, including security fixes.</p>"
                ),
            )
        } else {
            (
                format!("[{instance_domain}] Mastodon {branch} loses support soon"),
                format!(
                    "<p>Support for Mastodon {branch} ends on {end_of_support}, in \
                     {days_remaining} days.</p>"
                ),
            )
        };

        let body = format!(
            "<p>Hi {name},</p>\
             <p>{instance_domain} runs Eunha, which implements Mastodon \
             {branch}.</p>{urgency}\
             <p>An Eunha that tracks a supported Mastodon release is the way \
             out of this; see the project's release notes.</p>"
        );

        self.send_admin(to, &subject, &body, days_remaining < 0)
            .await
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
        action: &str,
        text: &str,
        reason: Option<(&str, &[String])>,
        cited_statuses: &[String],
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let subject = match action {
            "delete_statuses" => format!("Your posts on {acct} have been removed"),
            "disable" => format!("Your account {acct} has been frozen"),
            "mark_statuses_as_sensitive" => {
                format!("Your posts on {acct} have been marked as sensitive")
            }
            "sensitive" => format!("Your posts on {acct} will be marked as sensitive from now on"),
            "silence" => format!("Your account {acct} has been limited"),
            "suspend" => format!("Your account {acct} has been suspended"),
            _ => format!("Warning for {acct}"),
        };
        let explanation = match action {
            "delete_statuses" => format!(
                "Some of your posts have been found to violate one or more community \
                 guidelines and have been subsequently removed by the moderators of \
                 {instance_domain}."
            ),
            "disable" => "You can no longer use your account, but your profile and other \
                          data remains intact. You can request a backup of your data, change \
                          account settings or delete your account."
                .to_string(),
            "mark_statuses_as_sensitive" => format!(
                "Some of your posts have been marked as sensitive by the moderators of \
                 {instance_domain}. This means that people will need to tap the media in \
                 the posts before a preview is displayed. You can mark media as sensitive \
                 yourself when posting in the future."
            ),
            "sensitive" => "From now on, all your uploaded media files will be marked as \
                            sensitive and hidden behind a click-through warning."
                .to_string(),
            "silence" => "You can still use your account but only people who are already \
                          following you will see your posts on this server, and you may be \
                          excluded from various discovery features. However, others may \
                          still manually follow you."
                .to_string(),
            "suspend" => "You can no longer use your account, and your profile and other \
                          data are no longer accessible. You can still login to request a \
                          backup of your data until the data is fully removed in about 30 \
                          days, but we will retain some basic data to prevent you from \
                          evading the suspension."
                .to_string(),
            _ => String::new(),
        };
        let mut body = String::new();
        if !explanation.is_empty() {
            body.push_str(&format!("<p>{explanation}</p>"));
        }
        body.push_str(text);
        if let Some((category, rules)) = reason {
            let label = match category {
                "spam" => "Spam",
                "violation" => "Content violates the following community guidelines",
                _ => category,
            };
            body.push_str(&format!("<p><strong>Reason:</strong> {label}</p>"));
            if !rules.is_empty() {
                body.push_str("<ul>");
                for rule in rules {
                    body.push_str(&format!("<li>{}</li>", html_escape(rule)));
                }
                body.push_str("</ul>");
            }
        }
        if !cited_statuses.is_empty() {
            body.push_str("<p><strong>Posts cited:</strong></p><ul>");
            for url in cited_statuses {
                let url = html_escape(url);
                body.push_str(&format!("<li><a href=\"{url}\">{url}</a></li>"));
            }
            body.push_str("</ul>");
        }
        body.push_str(&format!(
            "<p>If you believe this is an error, you can submit an appeal to the staff \
             of {instance_domain}.</p>"
        ));
        self.send(to, &subject, &body).await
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
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let web_domain = instance.web_domain();
        let subject = format!("New report for {instance_domain} (#{report_id})");
        let line = report_line(reporter, reporter_domain, target);
        let url = format!("https://{web_domain}/admin/reports/{report_id}");
        let body = format!("<p>{line}</p><p><a href=\"{url}\">{url}</a></p>");
        self.send_admin(to, &subject, &body, false).await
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
        let subject = format!(
            "New ad report for {} ({advertiser})",
            instance.local_domain.as_str()
        );
        let body = ad_report(
            instance.web_domain(),
            reporter,
            advertiser,
            category,
            comment,
        );
        self.send_admin(to, &subject, &body, false).await
    }

    /// `AdminMailer#auto_close_registrations`.
    pub async fn send_auto_close_registrations(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let instance = html_escape(instance_domain);
        let body = format!(
            "<p>Due to a lack of recent moderator activity, registrations on {instance} have \
             been automatically switched to requiring manual review, to prevent {instance} \
             from being used as a platform for potential bad actors. You can switch it back to \
             open registrations at any time.</p>"
        );
        self.send_admin(
            to,
            &format!(
                "Registrations for {instance_domain} have been automatically switched to \
                 requiring approval"
            ),
            &body,
            false,
        )
        .await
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
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let web_domain = instance.web_domain();
        let subject = format!("New account up for review on {instance_domain} ({username})");
        let url = format!("https://{web_domain}/admin/accounts/{account_id}");
        let reason = invite_request
            .filter(|r| !r.is_empty())
            .map(|r| format!("<blockquote>{}</blockquote>", html_escape(r)))
            .unwrap_or_default();
        let body = format!(
            "<p>The details of the new account are below. You can approve or reject this \
             application.</p><p><strong>{}</strong></p>{reason}<p><a href=\"{url}\">{url}</a></p>",
            html_escape(username)
        );
        self.send_admin(to, &subject, &body, false).await
    }

    /// Mastodon's `AdminMailer#new_moderation_suggestions`.
    pub async fn send_new_moderation_suggestions(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let web_domain = instance.web_domain();
        let subject = format!("New moderation suggestions available on {instance_domain}!");
        let url = format!("https://{web_domain}/admin/moderation_suggestions");
        let body = format!(
            "<p>The moderation lists your server is subscribed to have published new \
             suggestions.</p><p><a href=\"{url}\">{url}</a></p>"
        );
        self.send_admin(to, &subject, &body, false).await
    }

    /// Mastodon's `AdminMailer#new_pending_accounts`.
    pub async fn send_new_pending_accounts(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        accounts: &[PendingAccount],
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let web_domain = instance.web_domain();
        let subject = format!("New accounts up for review on {instance_domain}");
        let mut body = format!(
            "<p>New accounts have been created on {instance_domain}. As your server is \
             configured to postpone confirmation emails after moderation approval, those \
             accounts did not have a chance to verify their email address yet. The details of \
             the new accounts are below. You can approve or reject these applications.</p>"
        );
        for account in accounts {
            let url = format!("https://{web_domain}/admin/accounts/{}", account.account_id);
            let reason = account
                .invite_request
                .as_deref()
                .filter(|reason| !reason.is_empty())
                .map(|reason| format!("<blockquote>{}</blockquote>", html_escape(reason)))
                .unwrap_or_default();
            body.push_str(&format!(
                "<p><strong>{} (@{})</strong><br>{}</p>{reason}<p><a href=\"{url}\">{url}</a></p>",
                html_escape(&account.email),
                html_escape(&account.username),
                html_escape(account.sign_up_ip.as_deref().unwrap_or("")),
            ));
        }
        self.send_admin(to, &subject, &body, false).await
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
        let instance_domain = instance.local_domain.as_str();
        let web_domain = instance.web_domain();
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
        let subject = format!("New for review on {instance_domain}: {counts}");
        let mut body = format!(
            "<p>Since the last email, these came in on {} for you to review:</p>",
            html_escape(instance_domain)
        );
        for alert in alerts {
            let entry = match alert {
                Alert::Report {
                    report_id,
                    reporter,
                    reporter_domain,
                    target,
                } => {
                    let url = format!("https://{web_domain}/admin/reports/{report_id}");
                    format!(
                        "<p>Report #{report_id}: {}<br><a href=\"{url}\">{url}</a></p>",
                        report_line(reporter.as_deref(), reporter_domain.as_deref(), target)
                    )
                }
                Alert::AdReport {
                    reporter,
                    advertiser,
                    category,
                    comment,
                } => ad_report(web_domain, reporter, advertiser, category, comment),
                Alert::Appeal {
                    strike_id,
                    target,
                    action_taken_by,
                    strike_created_at,
                    action,
                    text,
                } => {
                    let url = format!("https://{web_domain}/disputes/strikes/{strike_id}");
                    format!(
                        "<p>Appeal: {} is appealing a moderation decision by {} from {}, \
                         which was {}. They wrote:</p><blockquote>{}</blockquote>\
                         <p><a href=\"{url}\">{url}</a></p>",
                        html_escape(target),
                        html_escape(action_taken_by),
                        strike_created_at.format("%b %d, %Y, %H:%M UTC"),
                        appeal_action(action),
                        html_escape(text).replace('\n', "<br>"),
                    )
                }
                Alert::PendingAccount {
                    account_id,
                    username,
                    invite_request,
                } => {
                    let url = format!("https://{web_domain}/admin/accounts/{account_id}");
                    let reason = invite_request
                        .as_deref()
                        .filter(|r| !r.is_empty())
                        .map(|r| format!("<blockquote>{}</blockquote>", html_escape(r)))
                        .unwrap_or_default();
                    format!(
                        "<p>Account up for review: <strong>{}</strong></p>{reason}\
                         <p><a href=\"{url}\">{url}</a></p>",
                        html_escape(username)
                    )
                }
                // Gathered above, and listed after the rest.
                Alert::Trends(_) | Alert::ModerationSuggestions => continue,
            };
            body.push_str(&entry);
        }
        if !trends.is_empty() {
            body.push_str(
                "<p>These trends need a review before they can be displayed publicly:</p>",
            );
            body.push_str(&trend_sections(web_domain, &trends));
        }
        if suggestions {
            let url = format!("https://{web_domain}/admin/moderation_suggestions");
            body.push_str(&format!(
                "<p>The moderation lists your server is subscribed to have published new \
                 suggestions.<br><a href=\"{url}\">{url}</a></p>"
            ));
        }
        body.push_str(&format!(
            "<p>You get at most one email like this {}. The first new report, appeal \
             or account up for review after a quiet spell is emailed at once.</p>",
            digest_interval(instance.staff_alert_digest_minutes)
        ));
        self.send_admin(to, &subject, &body, false).await
    }

    /// `UserMailer#welcome`, in `user_mailer.welcome`'s words: the welcome
    /// checklist, accounts to follow, trending hashtags, and what the fediverse
    /// is for. It names the site, never the software, which its members need
    /// not have heard of.
    pub async fn send_welcome(&self, to: &str, mail: &WelcomeMail) -> anyhow::Result<()> {
        let domain = &mail.domain;
        let web_domain = &mail.web_domain;
        let site = html_escape(&self.site_name);
        let web = |path: &str| format!("https://{web_domain}/{path}");
        let checklist = [
            (
                mail.has_profile,
                "Personalize your profile",
                "Boost your interactions by having a comprehensive profile.".to_owned(),
                Some(("Personalize", web("start/profile"))),
            ),
            (
                mail.has_follows,
                "Personalize your home feed",
                "Follow interesting people to fill your home feed.".to_owned(),
                Some(("Follow", web("start/follows"))),
            ),
            (
                mail.has_statuses,
                "Make your first post",
                "Say hello to the world with text, photos, videos, or polls.".to_owned(),
                Some(("Compose", web(""))),
            ),
            (
                false,
                "Mastodon apps",
                format!("Download the official Mastodon apps, which work with {site}."),
                None,
            ),
        ]
        .into_iter()
        .map(|(done, title, step, action)| {
            let mark = if done { "&#9745;" } else { "&#9744;" };
            let action = match action {
                // A step already done has nothing left to press.
                Some(_) if done => String::new(),
                Some((text, url)) => format!("<p><a href=\"{url}\">{text}</a></p>"),
                None => format!(
                    "<p><a href=\"{APP_STORE_URL_IOS}\">Download on the App Store</a> · \
                     <a href=\"{APP_STORE_URL_ANDROID}\">Get it on Google Play</a></p>"
                ),
            };
            format!("<h3>{mark} {title}</h3><p>{step}</p>{action}")
        })
        .collect::<String>();
        let follows = mail
            .suggestions
            .iter()
            .map(|(name, acct)| {
                format!(
                    "<li><strong>{}</strong> @{} · <a href=\"{}\">Follow</a></li>",
                    html_escape(name),
                    html_escape(acct),
                    web(&format!("@{acct}"))
                )
            })
            .collect::<String>();
        let tags = mail
            .tags
            .iter()
            .map(|(name, people)| {
                let count = if *people == 1 {
                    "1 person in the past 2 days".to_string()
                } else {
                    format!("{people} people in the past 2 days")
                };
                format!(
                    "<li><a href=\"{}\">#{}</a> · {count}</li>",
                    crate::formatter::text::tag_url(web_domain, name),
                    html_escape(name)
                )
            })
            .collect::<String>();
        let features = [
            (
                "Stay in control of your own timeline",
                "You know best what you want to see on your home feed. No algorithms or ads to \
                 waste your time. Follow anyone across any server in the fediverse from a single account \
                 and receive their posts in chronological order, and make your corner of the \
                 internet a little more like you."
                    .to_owned(),
            ),
            (
                "Build your audience in confidence",
                format!(
                    "{site} provides you with a unique possibility of managing your audience \
                     without middlemen. You can follow and be followed from any other server \
                     in the fediverse."
                ),
            ),
            (
                "Moderating the way it should be",
                "The fediverse puts decision making back in your hands. Each server creates their own \
                 rules and regulations, which are enforced locally and not top-down like \
                 corporate social media, making it the most flexible in responding to the needs \
                 of different groups of people. Join a server with the rules you agree with, or \
                 host your own."
                    .to_owned(),
            ),
            (
                "Unparalleled creativity",
                format!(
                    "{site} supports audio, video and picture posts, accessibility \
                     descriptions, polls, content warnings, animated avatars, custom emojis, \
                     thumbnail crop control, and more, to help you express yourself online. \
                     Whether you're publishing your art, your music, or your podcast, {site} \
                     is there for you."
                ),
            ),
        ]
        .into_iter()
        .map(|(title, text)| format!("<h3>{title}</h3><p>{text}</p>"))
        .collect::<String>();
        let body = format!(
            "<h1>Welcome aboard, {username}!</h1>\
             <p>Here are some tips to get you started</p>\
             <p><strong>{domain}</strong></p>\
             <p><a href=\"{sign_in}\">Sign in</a></p>\
             <h2>Welcome Checklist</h2>\
             <p>Let's get you started on this new social frontier:</p>\
             {checklist}\
             <h2>Who to follow</h2><p>Follow well-known accounts</p><ul>{follows}</ul>\
             <p><a href=\"{more_follows}\">View more people to follow</a></p>\
             <h2>Trending hashtags</h2><p>Explore what’s trending since past 2 days</p>\
             <ul>{tags}</ul>\
             <p><a href=\"{more_tags}\">View more trending hashtags</a></p>\
             {features}",
            username = html_escape(&mail.username),
            sign_in = web("account/login"),
            more_follows = web("explore/suggestions"),
            more_tags = web("explore/tags"),
        );
        let subject = format!("Welcome to {}", self.site_name);
        self.send(to, &subject, &body).await
    }

    /// `AdminMailer#new_trends`.
    pub async fn send_new_trends(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        requested: &crate::trends::Requested,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let web_domain = instance.web_domain();
        let subject = format!("New trends up for review on {instance_domain}");
        let body = format!(
            "<p>The following items need a review before they can be displayed publicly:</p>{}",
            trend_sections(web_domain, requested),
        );
        self.send_admin(to, &subject, &body, false).await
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
        let ko = envelope.locale.starts_with("ko");
        let name = html_escape(&envelope.name);
        let subject = if ko {
            format!("이메일 주소 확인: {code}")
        } else {
            format!("Confirm your email address: {code}")
        };
        let title = if ko {
            format!("{name} 님으로부터 이메일 업데이트를 받겠습니까?")
        } else {
            format!("Get email updates from {name}?")
        };
        let action = if ko {
            "이메일 주소 확인"
        } else {
            "Confirm email address"
        };
        let confirm_url = html_escape(confirm_url);
        let code_url = html_escape(code_url);
        let acct = html_escape(acct);
        let code = code_block(code);
        let text = if ko {
            format!(
                "<p>{name}(@{acct}) 님이 새 게시물을 올리면 이메일로 받아 보시겠습니까? \
                 신청한 화면에 아래 코드를 입력하세요.</p>{code}\
                 <p>코드는 7일 동안 쓸 수 있습니다. 그 화면을 닫았다면 \
                 <a href=\"{code_url}\">{code_url}</a>에서 입력하세요.</p>\
                 <p>또는 <a href=\"{confirm_url}\">{action}</a> 링크를 따라가세요.</p>\
                 <p>왜 이 메일을 받았는지 모르겠다면 지우셔도 됩니다. 코드를 입력하거나 \
                 위 링크를 누르지 않으면 구독되지 않습니다.</p>"
            )
        } else {
            format!(
                "<p>Confirm you'd like to receive emails from {name} (@{acct}) when they \
                 publish new posts. Enter this code where you signed up:</p>{code}\
                 <p>The code works for seven days. If you closed that page, enter it at \
                 <a href=\"{code_url}\">{code_url}</a>.</p>\
                 <p>Or follow this link: <a href=\"{confirm_url}\">{action}</a></p>\
                 <p>If you're not sure why you received this email, you can delete it. You \
                 will not be subscribed if you don't enter the code or click on the link \
                 above.</p>"
            )
        };
        let body = format!(
            "<p><img src=\"{avatar}\" alt=\"\" width=\"64\" height=\"64\"></p>\
             <h1>{title}</h1>{text}{footer}",
            avatar = html_escape(avatar_url),
            footer = subscription_footer(envelope),
        );
        self.send_with_headers(&envelope.to, &subject, &body, &list_headers(envelope))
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
        let ko = envelope.locale.starts_with("ko");
        let subject = match (posts.len() == 1, ko) {
            (true, false) => format!("New post: \"{excerpt}\""),
            (true, true) => format!("새 게시물: \"{excerpt}\""),
            (false, false) => format!("New posts from {raw_name}"),
            (false, true) => format!("{raw_name}의 새 게시물"),
        };
        let mut body = String::new();
        for post in posts {
            body.push_str(&mailed_status_card(post));
            body.push_str("<hr>");
        }
        let interact = match (posts.len() == 1, ko) {
            (true, false) => "Interact with this post and discover more like it.",
            (true, true) => "이 게시물에 반응하고 비슷한 게시물을 더 찾아보세요.",
            (false, false) => "Interact with these posts and discover more.",
            (false, true) => "이 게시물들에 반응하고 더 많은 게시물을 찾아보세요.",
        };
        let create_account = if ko {
            "계정 만들기"
        } else {
            "Create an account"
        };
        body.push_str(&format!(
            "<p>{interact}</p><p><a href=\"{}\">{create_account}</a></p>{}",
            html_escape(sign_up_url),
            subscription_footer(envelope),
        ));
        self.send_with_headers(&envelope.to, &subject, &body, &list_headers(envelope))
            .await
    }

    /// `UserMailer#terms_of_service_changed`. `date` is the version's usable
    /// effective date as Rails' `l` formats it, `url` its page, and
    /// `changelog_html` its changelog already rendered from Markdown.
    pub async fn send_terms_of_service_changed(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        date: &str,
        url: &str,
        changelog_html: &str,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let domain = html_escape(instance_domain);
        let url = html_escape(url);
        let body = format!(
            "<h1>Important update</h1>\
             <p>The terms of service of {domain} are changing</p>\
             <p>You are receiving this e-mail because we're making some changes to our terms \
             of service at {domain}. These updates will take effect on <strong>{date}</strong>. \
             We encourage you to review the <a href=\"{url}\" target=\"_blank\">updated terms \
             in full here</a>.</p>\
             <p><strong>At a glance, here is what this update means for you:</strong></p>\
             {changelog_html}\
             <p>By continuing to use {domain}, you are agreeing to these terms. If you disagree \
             with the updated terms, you may terminate your agreement with {domain} at any time \
             by deleting your account.</p>\
             <p>The {domain} team</p>"
        );
        self.send(to, "Updates to our terms of service", &body)
            .await
    }

    /// `UserMailer#announcement_published`: the announcement's text, as
    /// `linkify` writes it.
    pub async fn send_announcement_published(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        text: &str,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let domain = html_escape(instance_domain);
        let body = format!(
            "<h1>{domain} service announcement</h1>\
             <p>The administrators of {domain} are making an announcement:</p>\
             {text}"
        );
        self.send(to, "Service announcement", &body).await
    }

    /// `UserMailer#appeal_approved` (`approved` true) and
    /// `UserMailer#appeal_rejected`. The dates are `l(...)` in Mastodon's
    /// `default` format in UTC for the subject and `with_time_zone` in the
    /// user's `time_zone` for the body.
    pub async fn send_appeal_decided(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        approved: bool,
        appeal_created_at: chrono::NaiveDateTime,
        strike_created_at: chrono::NaiveDateTime,
        time_zone: Option<&str>,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let web_domain = instance.web_domain();
        use crate::i18n::time_zones::format_with_time_zone;
        let date = appeal_created_at.format("%b %d, %Y, %H:%M");
        let appeal_date = format_with_time_zone(appeal_created_at.and_utc(), time_zone, "en");
        let strike_date = format_with_time_zone(strike_created_at.and_utc(), time_zone, "en");
        let (subject, title, explanation) = if approved {
            (
                format!("Your appeal from {date} has been approved"),
                "Appeal approved",
                format!(
                    "The appeal of the strike against your account on {strike_date} that you \
                     submitted on {appeal_date} has been approved. Your account is once again \
                     in good standing."
                ),
            )
        } else {
            (
                format!("Your appeal from {date} has been rejected"),
                "Appeal rejected",
                format!(
                    "The appeal of the strike against your account on {strike_date} that you \
                     submitted on {appeal_date} has been rejected."
                ),
            )
        };
        let url = format!("https://{web_domain}/");
        let body =
            format!("<h1>{title}</h1><p>{explanation}</p><p><a href=\"{url}\">{url}</a></p>");
        self.send(to, &subject, &body).await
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
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let instance_domain = instance.local_domain.as_str();
        let web_domain = instance.web_domain();
        let subject = format!("{target} is appealing a moderation decision on {instance_domain}");
        let kind = appeal_action(action);
        let date = strike_created_at.format("%b %d, %Y, %H:%M UTC");
        let url = format!("https://{web_domain}/disputes/strikes/{strike_id}");
        let body = format!(
            "<p>{} is appealing a moderation decision by {} from {date}, which was {kind}. \
             They wrote:</p><blockquote>{}</blockquote><p>You can approve the appeal to undo \
             the moderation decision, or ignore it.</p><p>View: <a href=\"{url}\">{url}</a></p>",
            html_escape(target),
            html_escape(action_taken_by),
            html_escape(text).replace('\n', "<br>"),
        );
        self.send_admin(to, &subject, &body, false).await
    }

    /// `UserMailer#two_factor_disabled`.
    pub async fn send_two_factor_disabled(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let web_domain = instance.web_domain();
        let url = format!("https://{web_domain}/settings");
        let body = format!(
            "<h1>2FA disabled</h1><p>Login is now possible using only e-mail address and \
             password.</p><p><a href=\"{url}\">{url}</a></p>"
        );
        let subject = format!("{}: Two-factor authentication disabled", self.site_name);
        self.send(to, &subject, &body).await
    }

    /// `UserMailer#backup_ready`: the archive's `download_backup_url`,
    /// `/backups/{id}/download`, which a signed-in browser follows to the
    /// file.
    pub async fn send_backup_ready(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        backup_id: i64,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let web_domain = instance.web_domain();
        let url = format!("https://{web_domain}/backups/{backup_id}/download");
        let body = format!(
            "<h1>Archive takeout</h1><p>You requested a full backup of your account.</p>\
             <p>It's now ready for download!</p>\
             <p><a href=\"{url}\">Download your archive</a></p>"
        );
        self.send(to, "Your archive is ready for download", &body)
            .await
    }

    /// One of `UserMailer`'s account-security notices: a title, the
    /// explanation under it, optionally a line of detail, and the account
    /// settings button. `notice` names the `devise.mailer.*` entry.
    pub async fn send_security_notice(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        notice: SecurityNotice<'_>,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let web_domain = instance.web_domain();
        let site = &self.site_name;
        let (subject, title, explanation, extra): (String, &str, &str, Option<String>) =
            match notice {
                SecurityNotice::TwoFactorEnabled => (
                    format!("{site}: Two-factor authentication enabled"),
                    "2FA enabled",
                    "Two-factor authentication has been enabled for your account.",
                    Some(
                        "A token generated by the paired TOTP app will be required for login."
                            .into(),
                    ),
                ),
                SecurityNotice::TwoFactorRecoveryCodesChanged => (
                    format!("{site}: Two-factor recovery codes re-generated"),
                    "2FA recovery codes changed",
                    "The previous recovery codes have been invalidated and new ones generated.",
                    None,
                ),
                SecurityNotice::WebauthnEnabled => (
                    format!("{site}: Security key authentication enabled"),
                    "Security keys enabled",
                    "Security key authentication has been enabled for your account.",
                    Some("Your security key can now be used for login.".into()),
                ),
                SecurityNotice::WebauthnDisabled => (
                    format!("{site}: Authentication with security keys disabled"),
                    "Security keys disabled",
                    "Authentication with security keys has been disabled for your account.",
                    Some(
                        "Login is now possible using only the token generated by the paired \
                         TOTP app."
                            .into(),
                    ),
                ),
                SecurityNotice::WebauthnCredentialAdded(nickname) => (
                    format!("{site}: New security key"),
                    "A new security key has been added",
                    "The following security key has been added to your account",
                    Some(format!("<strong>{}</strong>", html_escape(nickname))),
                ),
                SecurityNotice::WebauthnCredentialDeleted(nickname) => (
                    format!("{site}: Security key deleted"),
                    "One of your security keys has been deleted",
                    "The following security key has been deleted from your account",
                    Some(format!("<strong>{}</strong>", html_escape(nickname))),
                ),
                SecurityNotice::EmailChanged(new_email) => (
                    format!("{site}: Email changed"),
                    "New email address",
                    "The email address for your account is being changed to:",
                    Some(format!(
                        "<strong>{}</strong></p><p>If you did not change your email, it is \
                         likely that someone has gained access to your account. Please change \
                         your password immediately or contact the server admin if you're locked \
                         out of your account.",
                        html_escape(new_email)
                    )),
                ),
                SecurityNotice::PasswordChange => (
                    format!("{site}: Password changed"),
                    "Password changed",
                    "The password for your account has been changed.",
                    Some(
                        "If you did not change your password, it is likely that someone has \
                         gained access to your account. Please change your password immediately \
                         or contact the server admin if you're locked out of your account."
                            .into(),
                    ),
                ),
            };
        let url = format!("https://{web_domain}/settings");
        let extra = extra.map(|e| format!("<p>{e}</p>")).unwrap_or_default();
        let body = format!(
            "<h1>{title}</h1><p>{explanation}</p>{extra}\
             <p><a href=\"{url}\">Account settings</a></p>"
        );
        self.send(to, &subject, &body).await
    }

    /// `UserMailer#failed_2fa` (`suspicious` false) and
    /// `UserMailer#suspicious_sign_in`: where a sign-in came from.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_sign_in_alert(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        suspicious: bool,
        remote_ip: &str,
        browser: &str,
        timestamp: chrono::DateTime<chrono::Utc>,
        time_zone: Option<&str>,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let web_domain = instance.web_domain();
        let (subject, title, explanation, details, further) = if suspicious {
            (
                "Your account has been accessed from a new IP address",
                "A new sign-in",
                "We've detected a sign-in to your account from a new IP address.",
                "Here are details of the sign-in:",
                "immediately and enable two-factor authentication to keep your account secure.",
            )
        } else {
            (
                "Second factor authentication failure",
                "Failed second factor authentication",
                "Someone has tried to sign in to your account but provided an invalid second \
                 authentication factor.",
                "Here are details of the sign-in attempt:",
                "immediately as it may be compromised.",
            )
        };
        let url = format!("https://{web_domain}/account/password");
        let body = format!(
            "<h1>{title}</h1><p>{explanation}</p><p>{details}</p>\
             <p><strong>IP:</strong> {}<br><strong>Browser:</strong> {}<br>\
             <strong>Date:</strong> {}</p>\
             <p>If this wasn't you, we recommend that you \
             <a href=\"{url}\">change your password</a> {further}</p>",
            html_escape(remote_ip),
            html_escape(browser),
            crate::i18n::time_zones::format_with_time_zone(timestamp, time_zone, "en"),
        );
        self.send(to, subject, &body).await
    }

    /// `UserMailer.sign_in_token`.
    #[allow(clippy::too_many_arguments)]
    pub async fn send_sign_in_token(
        &self,
        to: &str,
        instance: &crate::config::InstanceConfig,
        code: &str,
        remote_ip: &str,
        browser: &str,
        timestamp: chrono::DateTime<chrono::Utc>,
        time_zone: Option<&str>,
    ) -> anyhow::Result<()> {
        // `@instance`, Mastodon's `LOCAL_DOMAIN`, names the server; its
        // links are on `WEB_DOMAIN`.
        let web_domain = instance.web_domain();
        let url = format!("https://{web_domain}/account/password");
        let body = format!(
            "<h1>Sign in attempt</h1>\
             <p>We detected an attempt to sign in to your account after a long time of \
             inactivity. If this is you, please enter the security code below on the sign in \
             challenge page:</p>\
             <p><strong>{}</strong></p>\
             <p>Here are details of the attempt:</p>\
             <p><strong>IP:</strong> {}<br><strong>Browser:</strong> {}<br>\
             <strong>Date:</strong> {}</p>\
             <p>If this wasn't you, we recommend that you \
             <a href=\"{url}\">change your password</a> immediately and enable two-factor \
             authentication to keep your account secure.</p>",
            html_escape(code),
            html_escape(remote_ip),
            html_escape(browser),
            crate::i18n::time_zones::format_with_time_zone(timestamp, time_zone, "en"),
        );
        self.send(to, "Please confirm attempted sign in", &body)
            .await
    }

    /// A `UserMailer` mail: `Devise::Mailer`'s, which does not take
    /// `ApplicationMailer`'s auto-reply headers, in HTML and text.
    async fn send(&self, to: &str, subject: &str, html: &str) -> anyhow::Result<()> {
        self.send_with_headers(to, subject, html, &[]).await
    }

    /// A mail in HTML and text, with `headers`.
    async fn send_with_headers(
        &self,
        to: &str,
        subject: &str,
        html: &str,
        headers: &[(&'static str, String)],
    ) -> anyhow::Result<()> {
        self.enqueue(to, subject, html, &html_to_text(html), headers)
            .await
    }

    /// An `AdminMailer` mail: text alone, as its templates are, with
    /// `ApplicationMailer#set_autoreply_headers!`, and, when `important`,
    /// `AdminMailer#set_important_headers!`. `html` is the body eunha writes,
    /// which the text is made from.
    async fn send_admin(
        &self,
        to: &str,
        subject: &str,
        html: &str,
        important: bool,
    ) -> anyhow::Result<()> {
        let mut headers = autoreply_headers();
        if important {
            headers.extend([
                ("Importance", "high".to_owned()),
                ("Priority", "urgent".to_owned()),
                ("X-Priority", "1".to_owned()),
            ]);
        }
        self.enqueue(to, subject, "", &html_to_text(html), &headers)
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

/// What [`EmailSender::send_welcome`] says, as `UserMailer#welcome` finds it
/// when it is sent.
#[derive(Debug, Clone, Default)]
pub struct WelcomeMail {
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
/// A code from [`crate::email::codes`], for a mail: large, bold and spaced
/// out, in a monospace face, so it reads off and types easily. The mail's
/// subject ends with it too, so it shows in a notification.
fn code_block(code: &str) -> String {
    format!(
        "<p style=\"font-size:32px;font-weight:bold;letter-spacing:8px;\
         font-family:monospace\">{}</p>",
        html_escape(code)
    )
}

pub fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `admin_mailer.new_report.body` and `body_remote`: who reported whom.
fn report_line(reporter: Option<&str>, reporter_domain: Option<&str>, target: &str) -> String {
    match (reporter, reporter_domain) {
        (Some(reporter), _) => format!(
            "{} has reported {}",
            html_escape(reporter),
            html_escape(target)
        ),
        (None, Some(domain)) => format!(
            "Someone from {} has reported {}",
            html_escape(domain),
            html_escape(target)
        ),
        (None, None) => format!("Someone has reported {}", html_escape(target)),
    }
}

/// Who reported whose ad, why, and where to look at it.
fn ad_report(
    web_domain: &str,
    reporter: &str,
    advertiser: &str,
    category: &str,
    comment: &str,
) -> String {
    let url = format!("https://{web_domain}/admin/ads/reports");
    let comment = if comment.is_empty() {
        String::new()
    } else {
        format!(
            "<blockquote>{}</blockquote>",
            html_escape(comment).replace('\n', "<br>")
        )
    };
    format!(
        "<p>{} has reported the ad from {}: {}</p>{comment}<p><a href=\"{url}\">{url}</a></p>",
        html_escape(reporter),
        html_escape(advertiser),
        crate::ads::reports::reason(category),
    )
}

/// `admin_mailer.new_appeal.actions`: what a strike's action did, for a
/// sentence about appealing it.
fn appeal_action(action: &str) -> &'static str {
    match action {
        "delete_statuses" => "to delete their posts",
        "disable" => "to freeze their account",
        "mark_statuses_as_sensitive" => "to mark their posts as sensitive",
        "sensitive" => "to mark their account as sensitive",
        "silence" => "to limit their account",
        "suspend" => "to suspend their account",
        _ => "a warning",
    }
}

/// "3 reports, 1 appeal": how many of each, the nonzero ones only.
/// `AdminMailer#new_trends`' sections, each with its admin page: links,
/// hashtags, posts, leaving out a kind with nothing in it.
fn trend_sections(web_domain: &str, requested: &crate::trends::Requested) -> String {
    let section = |title: &str, items: &[crate::trends::ReviewItem], path: &str| {
        if items.is_empty() {
            return String::new();
        }
        let list: String = items
            .iter()
            .map(|item| {
                format!(
                    "<li>{}<br>{}</li>",
                    html_escape(&item.label),
                    html_escape(&item.detail)
                )
            })
            .collect();
        let url = format!("https://{web_domain}{path}");
        format!("<h2>{title}</h2><ul>{list}</ul><p>View: <a href=\"{url}\">{url}</a></p>")
    };
    format!(
        "{}{}{}",
        section("Trending links", &requested.links, "/admin/trends/links"),
        section(
            "Trending hashtags",
            &requested.tags,
            "/admin/trends/tags?status=pending_review"
        ),
        section(
            "Trending posts",
            &requested.statuses,
            "/admin/trends/statuses"
        ),
    )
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

/// The `notification_mailer/status` partial: the author, the content warning,
/// the post, and its date linking to it.
fn mailed_status_card(post: &MailedStatus) -> String {
    let warning = if post.spoiler_text.is_empty() {
        String::new()
    } else {
        format!(
            "<p><strong>{}</strong></p>",
            html_escape(&post.spoiler_text)
        )
    };
    format!(
        "<table role=\"presentation\" width=\"100%\"><tr>\
         <td width=\"48\"><img src=\"{avatar}\" alt=\"\" width=\"48\" height=\"48\"></td>\
         <td><strong>{name}</strong><br>@{acct}</td></tr></table>\
         {warning}<div>{content}</div>\
         <p><a href=\"{url}\">{created_at}</a></p>",
        avatar = html_escape(&post.avatar_url),
        name = html_escape(&post.name),
        acct = html_escape(&post.acct),
        content = post.content,
        url = html_escape(&post.url),
        created_at = html_escape(&post.created_at),
    )
}

/// An account as `application/mailer/account` shows it.
#[derive(Debug, Clone)]
pub struct MailedAccount {
    pub name: String,
    pub acct: String,
    pub avatar_url: String,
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

/// The footer of `email_subscription_mailer/notification`, which the
/// confirmation shares.
fn subscription_footer(envelope: &SubscriptionEnvelope) -> String {
    let name = html_escape(&envelope.name);
    let unsubscribe = html_escape(&envelope.unsubscribe_url);
    let domain = html_escape(&envelope.domain);
    let privacy = html_escape(&envelope.privacy_policy_url);
    let mut footer = if envelope.locale.starts_with("ko") {
        format!(
            "<p><small>{name} 님의 이메일 업데이트를 신청하셔서 이 메일을 받으셨습니다. \
             더 받고 싶지 않다면 <a href=\"{unsubscribe}\">구독 해제</a></small></p>\
             <p><small>이메일은 {domain}에서 보냅니다. 이 사이트가 \
             개인 정보를 어떻게 처리하는지는 <a href=\"{privacy}\">개인정보처리방침</a>을 \
             참고하세요.</small></p>"
        )
    } else {
        format!(
            "<p><small>You're receiving this email because you opted into email updates \
             from {name}. Don't want to receive these emails? \
             <a href=\"{unsubscribe}\">Unsubscribe</a></small></p>\
             <p><small>Emails are sent from {domain}. To \
             understand how this site processes your personal data, refer to the \
             <a href=\"{privacy}\">Privacy Policy</a>.</small></p>"
        )
    };
    if let Some(text) = &envelope.footer_text {
        footer.push_str(&format!("<p><small>{}</small></p>", html_escape(text)));
    }
    footer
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
                .send("mail@example.com", "subject", "body")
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
        sender.send_two_factor_disabled(to, &x).await.unwrap();
        sender
            .send_security_notice(to, &x, SecurityNotice::PasswordChange)
            .await
            .unwrap();
        for mail in sender.sent() {
            assert!(mail.subject.starts_with("나루 소셜: "), "{}", mail.subject);
            assert!(!mail.html.contains("Eunha"), "{}", mail.html);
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
