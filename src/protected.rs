//! Protected accounts, X's word for them: only followers the member approved
//! see what they post from then on.
//!
//! Protection is one setting, `protected` in `users.settings`, that holds two
//! of Mastodon's where they have to be: the account is `locked`, and what it
//! posts or boosts is followers-only. Turning it on sets both, and neither
//! can be undone while it is on. Posts made before are left as they are:
//! other servers have them already.
//!
//! Mastodon: none

use sqlx::PgPool;

use crate::error::{AppError, AppResult};

/// The key in `users.settings`.
pub const SETTING: &str = "protected";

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
