//! Mastodon's `Setting`: site settings an administrator changes, kept in the
//! `settings` table as YAML, with `config/settings.yml`'s defaults for the
//! ones never set.
//!
//! eunha's instance configuration file carries some of what Mastodon keeps
//! here: the title, the descriptions, the contact address and whether
//! registrations are open. For those the configuration stands where
//! `config/settings.yml` stands in Mastodon: it is the default, and a value an
//! administrator saved in the `settings` table wins over it, as a saved value
//! wins over the YAML default upstream (docs/operating/administration.md).
//!
//! Mastodon: app/models/setting.rb, config/settings.yml

pub mod import;

use std::collections::HashMap;
use std::sync::Arc;

use serde_yaml::Value;

use crate::config::InstanceConfig;
use crate::state::AppState;

/// `config/settings.yml`'s default for `var`.
pub fn default(var: &str) -> Value {
    match var {
        "site_title" => Value::from("Mastodon"),
        "site_short_description"
        | "site_description"
        | "site_extended_description"
        | "site_terms"
        | "site_contact_username"
        | "site_contact_email"
        | "closed_registrations_message"
        | "thumbnail_description"
        | "bootstrap_timeline_accounts" => Value::from(""),
        "registrations_mode" => Value::from("none"),
        "theme" => Value::from("default"),
        "theme_color" => Value::from("indigo"),
        "postpone_confirmation_emails"
        | "welcome_email"
        | "local_suggestions_only"
        | "opt_in_server_directory"
        | "opt_in_server_recommendation" => Value::from(false),
        "show_domain_blocks" | "show_domain_blocks_rationale" => Value::from("disabled"),
        "trends"
        | "peers_api_enabled"
        | "activity_api_enabled"
        | "profile_directory"
        | "show_staff_badge" => Value::from(true),
        // eunha's own: everyday words do not trend (`generic_hashtags`).
        "skip_generic_hashtags" => Value::from(true),
        "trendable_by_default"
        | "require_invite_text"
        | "noindex"
        | "captcha_enabled"
        | "preview_sensitive_media"
        | "allow_referrer_origin" => Value::from(false),
        // eunha keeps the federated timeline from visitors unless an
        // administrator opens it (divergences.toml,
        // `federated-timeline-signed-in-by-default`).
        "remote_live_feed_access" => Value::from("authenticated"),
        "local_live_feed_access" | "local_topic_feed_access" | "remote_topic_feed_access" => {
            Value::from("public")
        }
        // Mastodon's is `trends` (divergences.toml,
        // `landing-page-local-by-default`).
        "landing_page" => Value::from("local_feed"),
        // eunha's own: how the instance's background is drawn
        // (`api::eunha::instance::BackgroundOptions`).
        "background_fit" => Value::from("cover"),
        "background_focal_point" => Value::from("50,50"),
        "background_phones" => Value::from("drawer"),
        "background_fill" => Value::from(""),
        "background_fade" | "background_blur" => Value::from(0),
        // eunha's own: the instance's look (`site_look`).
        "accent_color" | "background_color" | "background_color_dark" | "sidebar_links" => {
            Value::from("")
        }
        "font_family" => Value::from("default"),
        "backups_retention_period" => Value::from(7),
        _ => Value::Null,
    }
}

/// `background_focal_point`: `x,y`, each a percentage of the picture from
/// its left and top edge.
pub fn focal_point(value: &str) -> Option<(u8, u8)> {
    let (x, y) = value.split_once(',')?;
    let parse = |n: &str| n.trim().parse::<u8>().ok().filter(|n| *n <= 100);
    Some((parse(x)?, parse(y)?))
}

/// `background_fill`: `#rrggbb`.
pub fn hex_colour(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// `Setting#value` of a stored row: YAML-decoded when present, nil when
/// blank.
fn decode(var: &str, raw: Option<&str>) -> Value {
    match raw {
        Some(raw) if !raw.trim().is_empty() => {
            serde_yaml::from_str(raw).unwrap_or_else(|_| default(var))
        }
        _ => Value::Null,
    }
}

fn as_string(value: Value) -> String {
    match value {
        Value::String(s) => s,
        _ => String::new(),
    }
}

/// Ruby truthiness: nil and false are false.
fn as_boolean(value: Value) -> bool {
    match value {
        Value::Bool(b) => b,
        Value::Null => false,
        _ => true,
    }
}

/// `Setting[var]`, from the instance's cached settings.
pub async fn get(state: &AppState, var: &str) -> Value {
    Snapshot::load(state).await.get(var)
}

/// [`get`], from a pool rather than the whole state.
pub async fn get_in(db: &sqlx::PgPool, var: &str) -> Value {
    let stored: Option<Option<String>> =
        sqlx::query_scalar!("SELECT value FROM settings WHERE var = $1", var)
            .fetch_optional(db)
            .await
            .ok()
            .flatten();
    match stored {
        Some(raw) => decode(var, raw.as_deref()),
        None => default(var),
    }
}

/// [`get`] for a value already read alongside something else: `stored` is
/// `None` when the settings table has no row for `var`, as
/// `(SELECT ARRAY[value] FROM settings WHERE var = …)` answers.
pub fn from_stored(var: &str, stored: Option<Option<String>>) -> Value {
    match stored {
        Some(raw) => decode(var, raw.as_deref()),
        None => default(var),
    }
}

/// [`boolean`] for a value read as [`from_stored`] takes it.
pub fn boolean_from_stored(var: &str, stored: Option<Option<String>>) -> bool {
    as_boolean(from_stored(var, stored))
}

/// [`get`] as a string, `""` for anything else.
pub async fn string(state: &AppState, var: &str) -> String {
    as_string(get(state, var).await)
}

/// `Setting[var] = value`: stored YAML-encoded, the way `Setting#value=`
/// writes it (`--- true`).
pub async fn set(state: &AppState, var: &str, value: Value) -> anyhow::Result<()> {
    set_in(&state.db, var, value).await?;
    changed(state).await;
    Ok(())
}

/// Forget the instance's cached settings after a save, here and in every
/// other process serving it, as `Setting`'s `after_commit` rewrites the
/// shared `Rails.cache` entry. Call it once the save has committed.
pub async fn changed(state: &AppState) {
    state.caches.forget_settings();
    state
        .streaming
        .publish(
            crate::jobs::background::WAKE_CHANNEL,
            serde_json::json!({"settings": true, "from": state.queues.sender()}),
        )
        .await;
}

/// [`set`] on any executor, so several settings can be saved in one
/// transaction.
pub async fn set_in<'e>(
    db: impl sqlx::PgExecutor<'e>,
    var: &str,
    value: Value,
) -> anyhow::Result<()> {
    let yaml = format!("--- {}", serde_yaml::to_string(&value)?);
    sqlx::query!(
        r#"INSERT INTO settings (var, value, created_at, updated_at)
           VALUES ($1, $2, now(), now())
           ON CONFLICT (var) DO UPDATE SET value = EXCLUDED.value, updated_at = now()"#,
        var,
        yaml,
    )
    .execute(db)
    .await?;
    Ok(())
}

/// `AuthorizedFetchHelper#authorized_fetch_mode?`: whether ActivityPub fetches
/// must be signed. eunha has no authorized fetch mode of its own (the
/// `no-authorized-fetch` divergence): only limited federation mode, which
/// already hides everything from anyone not signed in, asks for signatures.
pub fn authorized_fetch_mode(state: &AppState) -> bool {
    state.instance.limited_federation_mode
}

/// `AuthorizedFetchHelper#actors_require_signature?`: as
/// [`authorized_fetch_mode`].
pub fn actors_require_signature(state: &AppState) -> bool {
    authorized_fetch_mode(state)
}

/// [`get`] as a boolean, Ruby-truthy: nil and false are false.
pub async fn boolean(state: &AppState, var: &str) -> bool {
    as_boolean(get(state, var).await)
}

/// `Setting.registrations_mode`, one of `Form::AdminSettings::REGISTRATION_MODES`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegistrationsMode {
    Open,
    Approved,
    None,
}

impl RegistrationsMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Approved => "approved",
            Self::None => "none",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "open" => Some(Self::Open),
            "approved" => Some(Self::Approved),
            "none" => Some(Self::None),
            _ => None,
        }
    }

    /// What the instance configuration says, standing in for
    /// `config/settings.yml`'s default.
    pub fn from_config(instance: &InstanceConfig) -> Self {
        if !instance.registrations_open {
            Self::None
        } else if instance.approval_required {
            Self::Approved
        } else {
            Self::Open
        }
    }

    /// `registrations_mode != 'none'`.
    pub fn enabled(self) -> bool {
        self != Self::None
    }

    /// `registrations_mode == 'approved'`.
    pub fn approval_required(self) -> bool {
        self == Self::Approved
    }

    /// `registrations_mode == 'open'`.
    pub fn open(self) -> bool {
        self == Self::Open
    }
}

/// Every stored setting, read in one query, for a request that reads several.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    registrations_allowed: Option<bool>,
    rows: Arc<HashMap<String, Option<String>>>,
}

impl Snapshot {
    /// The stored settings, as `Setting` reads them through `Rails.cache`:
    /// kept by the instance until a save forgets them ([`changed`]), or for
    /// [`crate::caches::SETTINGS_FRESH`] at most.
    pub async fn load(state: &AppState) -> Self {
        let rows = match state.caches.settings() {
            Some(rows) => rows,
            None => match sqlx::query!("SELECT var, value FROM settings")
                .fetch_all(&state.db)
                .await
            {
                Ok(rows) => {
                    let rows = Arc::new(rows.into_iter().map(|r| (r.var, r.value)).collect());
                    state.caches.put_settings(Arc::clone(&rows));
                    rows
                }
                // Not kept: the next read tries the database again.
                Err(_) => Arc::default(),
            },
        };
        Self {
            registrations_allowed: Some(state.growth_limits.registrations()),
            rows,
        }
    }

    /// `Setting.min_age.presence`, as [`min_age`].
    pub fn min_age(&self) -> Option<u32> {
        age(self.get("min_age"))
    }

    /// Whether an administrator has saved `var`.
    pub fn stored(&self, var: &str) -> bool {
        self.rows.contains_key(var)
    }

    /// `Setting[var]`.
    pub fn get(&self, var: &str) -> Value {
        match self.rows.get(var) {
            Some(raw) => decode(var, raw.as_deref()),
            None => default(var),
        }
    }

    pub fn string(&self, var: &str) -> String {
        as_string(self.get(var))
    }

    pub fn boolean(&self, var: &str) -> bool {
        as_boolean(self.get(var))
    }

    /// `Setting[var]` as an integer, when it is one.
    pub fn integer(&self, var: &str) -> Option<i64> {
        self.get(var).as_i64()
    }

    /// Use the web hostname until the operator saves a site title.
    pub fn site_title(&self, instance: &InstanceConfig) -> String {
        if self.rows.contains_key("site_title") {
            self.string("site_title")
        } else {
            instance.web_domain().to_owned()
        }
    }

    /// `Setting.site_short_description`, blank until saved.
    pub fn site_short_description(&self, _instance: &InstanceConfig) -> String {
        self.string("site_short_description")
    }

    /// `Setting.site_extended_description`, blank until saved.
    pub fn site_extended_description(&self, _instance: &InstanceConfig) -> String {
        self.string("site_extended_description")
    }

    /// `Setting.site_description`, the legacy text `/api/v1/instance` still
    /// serves as `description`; blank until saved.
    pub fn site_description(&self, _instance: &InstanceConfig) -> String {
        self.string("site_description")
    }

    /// `Setting.site_contact_email`, blank until saved.
    pub fn site_contact_email(&self, _instance: &InstanceConfig) -> String {
        self.string("site_contact_email")
    }

    /// The instance configuration with the site's identity and registrations
    /// taken from the settings, for the pages written against the
    /// configuration.
    pub fn amend(&self, instance: &InstanceConfig) -> InstanceConfig {
        let mode = self.registrations_mode(instance);
        let contact_email = self.site_contact_email(instance);
        InstanceConfig {
            title: self.site_title(instance),
            short_description: self.site_short_description(instance),
            description: self.site_extended_description(instance),
            contact_email: (!contact_email.is_empty()).then_some(contact_email),
            registrations_open: mode.enabled(),
            approval_required: mode.approval_required(),
            ..instance.clone()
        }
    }

    /// `Setting.registrations_mode`: saved, or `none`. A saved value Mastodon
    /// would not accept matches none of the modes, so it opens nothing.
    pub fn registrations_mode(&self, _instance: &InstanceConfig) -> RegistrationsMode {
        if self.registrations_allowed == Some(false) {
            return RegistrationsMode::None;
        }
        RegistrationsMode::parse(&self.string("registrations_mode"))
            .unwrap_or(RegistrationsMode::None)
    }

    /// Whether an invite brings in anyone who could not join without it: not
    /// while anyone may sign up, nor where the provider is the only way in and
    /// no one signs up here even with one.
    pub fn invites_admit(&self, instance: &InstanceConfig) -> bool {
        !instance.oidc.only() && !self.registrations_mode(instance).open()
    }
}

/// [`Snapshot::registrations_mode`] for a caller that reads nothing else.
pub async fn registrations_mode(state: &AppState) -> RegistrationsMode {
    Snapshot::load(state)
        .await
        .registrations_mode(&state.instance)
}

/// [`registrations_mode`] for a command with a database and a configuration.
pub async fn registrations_mode_in(
    db: &sqlx::PgPool,
    instance: &InstanceConfig,
) -> RegistrationsMode {
    let stored: Option<Option<String>> =
        sqlx::query_scalar!("SELECT value FROM settings WHERE var = 'registrations_mode'")
            .fetch_optional(db)
            .await
            .ok()
            .flatten();
    let snapshot = Snapshot {
        registrations_allowed: None,
        rows: Arc::new(
            stored
                .map(|raw| ("registrations_mode".to_owned(), raw))
                .into_iter()
                .collect(),
        ),
    };
    snapshot.registrations_mode(instance)
}

/// [`Snapshot::site_title`] for a caller that reads nothing else.
pub async fn site_title(state: &AppState) -> String {
    Snapshot::load(state).await.site_title(&state.instance)
}

/// [`Snapshot::site_contact_email`] for a caller that reads nothing else.
pub async fn site_contact_email(state: &AppState) -> String {
    Snapshot::load(state)
        .await
        .site_contact_email(&state.instance)
}

/// `Setting.min_age.presence`, as a number of years: the age a new account
/// must be to sign up, if the instance asks. The admin form stores it as an
/// integer; a string of digits reads the same, and anything blank is unset.
pub async fn min_age(db: &sqlx::PgPool) -> Option<u32> {
    age(get_in(db, "min_age").await)
}

fn age(value: Value) -> Option<u32> {
    match value {
        Value::Number(n) => n.as_u64().and_then(|n| u32::try_from(n).ok()),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_blank_is_nil_and_a_missing_row_the_default() {
        let snapshot = Snapshot {
            registrations_allowed: None,
            rows: Arc::new(
                [("site_title".to_owned(), Some(String::new()))]
                    .into_iter()
                    .collect(),
            ),
        };
        assert_eq!(snapshot.get("site_title"), Value::Null);
        assert_eq!(snapshot.get("theme"), Value::from("default"));
        assert!(snapshot.boolean("trends"));
    }

    #[test]
    fn values_decode_as_yaml() {
        let snapshot = Snapshot {
            registrations_allowed: None,
            rows: Arc::new(
                [
                    ("trends".to_owned(), Some("--- false\n".to_owned())),
                    (
                        "media_cache_retention_period".to_owned(),
                        Some("--- 14\n".to_owned()),
                    ),
                ]
                .into_iter()
                .collect(),
            ),
        };
        assert!(!snapshot.boolean("trends"));
        assert_eq!(snapshot.integer("media_cache_retention_period"), Some(14));
    }
}
