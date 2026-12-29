//! What a member's settings say about posting and reading.
//!
//! Mastodon: app/models/user_settings.rb

use crate::state::AppState;

/// Read a user's stored preferences from `users.settings` (a JSON object).
pub async fn user_settings_json(state: &AppState, account_id: i64) -> serde_json::Value {
    let raw = sqlx::query!(
        "SELECT settings FROM users WHERE account_id = $1",
        account_id
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .and_then(|r| r.settings);
    raw.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// A user's default posting preferences, read from `users.settings`.
pub struct UserDefaults {
    pub privacy: String,
    pub sensitive: bool,
    pub language: Option<String>,
    pub quote_policy: String,
    /// `crate::accounts::protected`, which holds `privacy` at followers-only.
    pub protected: bool,
}

/// `setting_default_privacy`, `setting_default_sensitive`,
/// `setting_default_language` and `setting_default_quote_policy`, under
/// Mastodon's keys. eunha once wrote them as `privacy`, `sensitive` (later
/// `web.default_sensitive`), `language` and `quote_policy`, and still reads
/// those when Mastodon's key is missing, so that what a member chose then is
/// not lost; Mastodon never writes them.
pub async fn user_defaults(state: &AppState, account_id: i64) -> UserDefaults {
    let s = user_settings_json(state, account_id).await;
    let locked = sqlx::query_scalar::<_, bool>("SELECT locked FROM accounts WHERE id = $1")
        .bind(account_id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .unwrap_or(false);
    let protected = crate::accounts::protected::in_settings(&s);
    UserDefaults {
        protected,
        privacy: s
            .get("default_privacy")
            .or_else(|| s.get("privacy"))
            .and_then(|v| v.as_str())
            .filter(|_| !protected)
            .unwrap_or(if locked || protected {
                "private"
            } else {
                "public"
            })
            .to_string(),
        sensitive: s
            .get("default_sensitive")
            .or_else(|| s.get("web.default_sensitive"))
            .or_else(|| s.get("sensitive"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        language: s
            .get("default_language")
            .or_else(|| s.get("language"))
            .and_then(|v| v.as_str())
            .map(String::from),
        quote_policy: s
            .get("default_quote_policy")
            .or_else(|| s.get("quote_policy"))
            .and_then(|v| v.as_str())
            .unwrap_or("public")
            .to_string(),
    }
}
