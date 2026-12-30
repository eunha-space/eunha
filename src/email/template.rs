//! The mails' templates, compiled once: each mail is one file in *templates/*,
//! with a `subject` block and a `body` block, in English and, for the ones a
//! member gets, in Korean (`ko`).
//!
//! They are apart from the pages' templates ([`crate::templates`]): a mail has
//! no layout, and is not drawn in the instance's look.
//!
//! Mastodon: none

use minijinja::{context, AutoEscape, Environment, UndefinedBehavior, Value};
use std::sync::LazyLock;

macro_rules! templates {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_str!(concat!("templates/", $name, ".html")))),*]
    };
}

const TEMPLATES: &[(&str, &str)] = templates![
    "_macros",
    "admin_auto_close_registrations",
    "admin_digest",
    "admin_end_of_support",
    "admin_new_ad_report",
    "admin_new_appeal",
    "admin_new_moderation_suggestions",
    "admin_new_pending_account",
    "admin_new_pending_accounts",
    "admin_new_report",
    "admin_new_trends",
    "admin_software_updates",
    "announcement_published",
    "appeal_decided",
    "backup_ready",
    "confirmation",
    "notification",
    "password_reset",
    "reconfirmation",
    "security_notice",
    "sign_in_alert",
    "sign_in_token",
    "subscription_confirmation",
    "subscription_notification",
    "terms_of_service_changed",
    "two_factor_disabled",
    "warning",
    "welcome",
];

static ENV: LazyLock<Environment<'static>> = LazyLock::new(|| {
    let mut env = Environment::new();
    // A name a mail is not given is a mistake, and not to be left blank.
    env.set_undefined_behavior(UndefinedBehavior::Strict);
    env.set_auto_escape_callback(|name| {
        if name.ends_with(".html") {
            AutoEscape::Html
        } else {
            AutoEscape::None
        }
    });
    // Escaped as [`super::html_escape`] does: minijinja's own writes the `/`s
    // of an address as `&#x2f;` too, which not every mail program that looks
    // for links in a mail reads.
    env.set_formatter(|out, state, value| match value.as_str() {
        Some(text) if !value.is_safe() && matches!(state.auto_escape(), AutoEscape::Html) => {
            out.write_str(&super::html_escape(text))?;
            Ok(())
        }
        _ => minijinja::escape_formatter(out, state, value),
    });
    // `text|line_breaks`: escaped, with its line breaks kept.
    env.add_filter("line_breaks", |text: &str| {
        Value::from_safe_string(super::html_escape(text).replace('\n', "<br>"))
    });
    for (name, source) in TEMPLATES {
        // Twice: a subject is text, and what it says is not to be escaped.
        for name in [format!("{name}.html"), format!("{name}.subject")] {
            env.add_template_owned(name.clone(), *source)
                .unwrap_or_else(|e| panic!("mail template {name} is invalid: {e}"));
        }
    }
    env
});

/// A mail as its template writes it.
pub(super) struct Mail {
    pub(super) subject: String,
    pub(super) html: String,
}

/// The mail `name`, from the site called `site`, in `locale`: in Korean for
/// `ko`, and in English for every other.
pub(super) fn render(name: &str, site: &str, locale: &str, ctx: Value) -> anyhow::Result<Mail> {
    let ctx = context! { site, ko => locale.starts_with("ko"), ..ctx };
    let block = |file: String, block: &str| {
        ENV.get_template(&file)?
            .render_captured(ctx.clone())?
            .with_state_mut(|state| state.render_block(block))
    };
    let subject = block(format!("{name}.subject"), "subject")?;
    Ok(Mail {
        // A header is one line.
        subject: subject.split_whitespace().collect::<Vec<_>>().join(" "),
        html: block(format!("{name}.html"), "body")?.trim().to_owned(),
    })
}
