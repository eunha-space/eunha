//! Protected accounts, X's word for them: only followers the member approved
//! see what they post from then on.
//!
//! Protection is one setting, `protected` in `users.settings`, that holds two
//! of Mastodon's where they have to be: the account is `locked`, and what it
//! posts or boosts is followers-only. Turning it on sets both, and neither
//! can be undone while it is on. Posts made before are left as they are:
//! other servers have them already.
//!
//! It also keeps strangers from being led to the account: it is not
//! `discoverable` or `indexable`, search engines are asked to stay away
//! (`noindex`), and its followers and follows are hidden
//! (`hide_collections`) from all but the followers it approved. These are
//! set where Mastodon reads them, so everything that honours them does, and
//! what they were is kept under [`BEFORE`] until protection is turned off.
//!
//! Mastodon: none

use serde::{Deserialize, Serialize};
use sqlx::PgPool;

use crate::db::models::Account;
use crate::error::{AppError, AppResult};

/// The key in `users.settings`.
pub const SETTING: &str = "protected";

/// The key in `users.settings` of what protection replaced ([`Before`]).
pub const BEFORE: &str = "protected_before";

/// What the settings protection decides were before it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Before {
    pub discoverable: Option<bool>,
    pub indexable: bool,
    pub hide_collections: Option<bool>,
    /// None when the member had not chosen, and followed the site's.
    pub noindex: Option<bool>,
}

impl Before {
    pub fn of(account: &Account, settings: &serde_json::Value) -> Self {
        Self {
            discoverable: account.discoverable,
            indexable: account.indexable,
            hide_collections: account.hide_collections,
            noindex: settings.get("noindex").and_then(serde_json::Value::as_bool),
        }
    }

    pub fn in_settings(settings: &serde_json::Value) -> Option<Self> {
        serde_json::from_value(settings.get(BEFORE)?.clone()).ok()
    }
}

/// Whether the settings are a protected member's.
pub fn in_settings(settings: &serde_json::Value) -> bool {
    settings
        .get(SETTING)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

/// Whether `account_id` is protected. A failure to read it is passed on, and
/// not taken for a no, which would let a post out.
pub async fn is(db: &PgPool, account_id: i64) -> AppResult<bool> {
    let settings: Option<Option<String>> =
        sqlx::query_scalar("SELECT settings FROM users WHERE account_id = $1")
            .bind(account_id)
            .fetch_optional(db)
            .await?;
    Ok(settings
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .is_some_and(|s| in_settings(&s)))
}

/// Whether `viewer` may see who `target` follows and who follows it: anyone,
/// unless it hides them; then itself, and a protected account's followers,
/// but not if it hid them from everyone before it was protected.
pub async fn shows_follows(db: &PgPool, target: &Account, viewer: Option<i64>) -> AppResult<bool> {
    if !target.hide_collections.unwrap_or(false) || viewer == Some(target.id) {
        return Ok(true);
    }
    let (Some(viewer), None) = (viewer, &target.domain) else {
        return Ok(false);
    };
    let settings: Option<Option<String>> = sqlx::query_scalar(
        "SELECT u.settings FROM users u
         JOIN follows f ON f.target_account_id = u.account_id AND f.account_id = $2
         WHERE u.account_id = $1",
    )
    .bind(target.id)
    .bind(viewer)
    .fetch_optional(db)
    .await?;
    Ok(settings
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .is_some_and(|s| {
            in_settings(&s)
                && Before::in_settings(&s).is_some_and(|b| b.hide_collections != Some(true))
        }))
}

/// Whether more than followers would see a post of this visibility.
pub fn is_wider(visibility: &str) -> bool {
    matches!(visibility, "public" | "unlisted")
}

/// Refuses a visibility a protected account may not post or boost with. It is
/// refused rather than narrowed, so that nobody is mistaken about who sees it.
pub async fn check(db: &PgPool, account_id: i64, visibility: Option<&str>) -> AppResult<()> {
    if visibility.is_some_and(is_wider) && is(db, account_id).await? {
        return Err(AppError::Unprocessable(
            "Validation failed: Your account is protected, so only your followers can see what \
             you post. Choose followers-only, or stop protecting your posts in the settings"
                .into(),
        ));
    }
    Ok(())
}
