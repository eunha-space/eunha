//! The preferences Mastodon keeps only on its web settings pages, for an
//! account's own settings page: `Settings::PrivacyController`'s
//! "include profile page in search engines" (`noindex`, which the form shows
//! inverted as `indexable`) and "display from which app you sent a post"
//! (`show_application`), and from `Settings::Preferences::*` the interface
//! language and time zone, the languages to show in public timelines, how
//! media, content warnings, GIFs and the counts in feeds are shown, reduced
//! motion, contrast and the colour palette, and the notification emails eunha sends.
//!
//! What Mastodon offers through the REST API already — the posting defaults
//! (`source[privacy]`, `source[sensitive]`, `source[language]`,
//! `source[quote_policy]`; the last two can be changed here too), `discoverable`, `indexable`, `locked`, `bot` and
//! `hide_collections` — stays with `PATCH /api/v1/accounts/update_credentials`.
//!
//! Mastodon: app/controllers/settings/privacy_controller.rb
//! Mastodon: app/controllers/settings/preferences/appearance_controller.rb
//! Mastodon: app/controllers/settings/preferences/notifications_controller.rb
//! Mastodon: app/controllers/settings/preferences/other_controller.rb

use axum::{routing::get, Extension, Json, Router};
use serde::{Deserialize, Serialize};

use crate::{
    accounts::user_setting_bool,
    api::{eunha::two_factor::signed_in, mastodon::extractors::Params},
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    state::AppState,
};

pub fn routes() -> Router {
    Router::new()
        .route("/api/eunha/v1/preferences", get(show).patch(update))
        .route("/api/eunha/v1/preferences/time_zones", get(time_zones))
        .route("/api/eunha/v1/preferences/languages", get(languages))
        .route("/api/eunha/v1/preferences/push_key", get(push_key))
}

/// The `notification_emails.*` settings that are on or off: the
/// notification emails (`NotificationMailer`), then the staff mails.
const NOTIFICATION_EMAILS: &[(&str, bool)] = &[
    ("follow", true),
    ("reblog", false),
    ("favourite", false),
    ("mention", true),
    ("quote", true),
    ("follow_request", true),
    ("report", true),
    ("pending_account", true),
    ("trends", true),
    ("appeal", true),
    ("end_of_support", true),
    ("moderation_suggestions", true),
];

#[derive(Debug, Serialize)]
pub struct Preferences {
    /// Ask search engines not to index the profile (`noindex`). Defaults to
    /// `Setting.noindex`.
    pub noindex: bool,
    /// Show the app a post was sent from (`show_application`).
    pub show_application: bool,
    /// `users.chosen_languages`: only posts in these languages in public
    /// timelines, or every language when null.
    pub chosen_languages: Option<Vec<String>>,
    /// `users.locale`, the language mail is written in.
    pub locale: Option<String>,
    /// `users.time_zone`: the zone times in mail are written in, a name
    /// `ActiveSupport::TimeZone` knows, or null for UTC.
    pub time_zone: Option<String>,
    /// Mail notifications even while a client of the member's is listening
    /// (`always_send_emails`).
    pub always_send_emails: bool,
    /// Leave out of the home timeline and lists a boost of a post recently
    /// boosted or posted there (`aggregate_reblogs`).
    pub aggregate_reblogs: bool,
    /// Whether the user's own posts appear in their home feed.
    pub display_own_posts: bool,
    /// Whether the user's own boosts appear in their home feed.
    pub display_own_boosts: bool,
    /// Media marked sensitive hidden (`default`), or all media shown
    /// (`show_all`) or hidden (`hide_all`): `web.display_media`, which
    /// clients read as `reading:expand:media`.
    pub display_media: String,
    /// Posts behind a content warning expanded (`web.expand_content_warnings`,
    /// `reading:expand:spoilers`).
    pub expand_content_warnings: bool,
    /// Animated GIFs played (`web.auto_play`, `reading:autoplay:gifs`).
    pub auto_play: bool,
    /// Reply, boost and favourite counts on posts in feeds
    /// (`web.show_stats_in_feed`, the initial state's `show_stats_in_feed`).
    pub show_stats_in_feed: bool,
    /// Other servers' custom emoji reactions drawn as they are, rather than
    /// counted together under one star (`web.show_remote_reactions`, eunha's;
    /// on unless turned off).
    pub show_remote_reactions: bool,
    /// Animations and transitions cut short (`web.reduce_motion`).
    pub reduce_motion: bool,
    /// `auto`, or `high` for stronger text and borders (`web.contrast`).
    pub contrast: String,
    /// The palette the member chose (`web.theme_color`), or null to draw
    /// with the site's. A value that is not one of eunha's palettes, such as
    /// a Mastodon colour, is no choice.
    pub theme_color: Option<String>,
    pub notification_emails: NotificationEmails,
}

#[derive(Debug, Serialize, Deserialize, Default)]
pub struct NotificationEmails {
    pub follow: Option<bool>,
    pub reblog: Option<bool>,
    pub favourite: Option<bool>,
    pub mention: Option<bool>,
    pub quote: Option<bool>,
    pub follow_request: Option<bool>,
    pub report: Option<bool>,
    pub pending_account: Option<bool>,
    pub trends: Option<bool>,
    pub appeal: Option<bool>,
    pub end_of_support: Option<bool>,
    pub moderation_suggestions: Option<bool>,
    /// `none`, `critical`, `patch` or `all`.
    pub software_updates: Option<String>,
}

async fn load(state: &AppState, user_id: i64) -> AppResult<Preferences> {
    let row = sqlx::query!(
        "SELECT settings, chosen_languages, locale, time_zone FROM users WHERE id = $1",
        user_id,
    )
    .fetch_one(&state.db)
    .await?;
    let settings = row.settings.as_deref();
    let site_noindex = crate::settings::boolean(state, "noindex").await;
    let bool_of = |key: &str, default: bool| Some(user_setting_bool(settings, key, default));
    let string_of = |key: &str, default: &str| {
        settings
            .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
            .and_then(|v| v.get(key).and_then(|v| v.as_str()).map(str::to_owned))
            .unwrap_or_else(|| default.into())
    };
    let software_updates = string_of("notification_emails.software_updates", "critical");
    let parsed: serde_json::Value = settings
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    Ok(Preferences {
        noindex: user_setting_bool(settings, "noindex", site_noindex),
        show_application: user_setting_bool(settings, "show_application", true),
        chosen_languages: row.chosen_languages.filter(|l| !l.is_empty()),
        locale: row.locale,
        time_zone: row.time_zone,
        always_send_emails: user_setting_bool(settings, "always_send_emails", false),
        aggregate_reblogs: crate::feed::aggregates_reblogs(settings),
        display_own_posts: crate::feed::displays_own(&parsed, false),
        display_own_boosts: crate::feed::displays_own(&parsed, true),
        display_media: string_of("web.display_media", "default"),
        expand_content_warnings: user_setting_bool(settings, "web.expand_content_warnings", false),
        auto_play: user_setting_bool(settings, "web.auto_play", false),
        show_stats_in_feed: user_setting_bool(settings, "web.show_stats_in_feed", true),
        show_remote_reactions: user_setting_bool(settings, "web.show_remote_reactions", true),
        reduce_motion: user_setting_bool(settings, "web.reduce_motion", false),
        contrast: string_of("web.contrast", "auto"),
        theme_color: crate::palettes::known(&string_of("web.theme_color", "")).map(str::to_owned),
        notification_emails: NotificationEmails {
            follow: bool_of(
                "notification_emails.follow",
                crate::notification_mail::default_for("follow"),
            ),
            reblog: bool_of(
                "notification_emails.reblog",
                crate::notification_mail::default_for("reblog"),
            ),
            favourite: bool_of(
                "notification_emails.favourite",
                crate::notification_mail::default_for("favourite"),
            ),
            mention: bool_of(
                "notification_emails.mention",
                crate::notification_mail::default_for("mention"),
            ),
            quote: bool_of(
                "notification_emails.quote",
                crate::notification_mail::default_for("quote"),
            ),
            follow_request: bool_of(
                "notification_emails.follow_request",
                crate::notification_mail::default_for("follow_request"),
            ),
            report: bool_of("notification_emails.report", true),
            pending_account: bool_of("notification_emails.pending_account", true),
            trends: bool_of(
                "notification_emails.trends",
                crate::trends::REVIEW_MAIL_DEFAULT,
            ),
            appeal: bool_of("notification_emails.appeal", true),
            end_of_support: bool_of("notification_emails.end_of_support", true),
            moderation_suggestions: bool_of("notification_emails.moderation_suggestions", true),
            software_updates: Some(software_updates),
        },
    })
}

/// GET /api/eunha/v1/preferences
pub async fn show(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Preferences>> {
    let (_, user_id) = signed_in(auth, "read:accounts")?;
    Ok(Json(load(&state, user_id).await?))
}

#[derive(Debug, Deserialize, Default)]
pub struct Update {
    pub noindex: Option<bool>,
    /// What Mastodon's privacy form posts: `noindex`, inverted.
    pub indexable: Option<bool>,
    pub show_application: Option<bool>,
    /// `source[language]` and `source[quote_policy]`, for the web composer,
    /// which keeps the ones last chosen. `update_credentials` would send the
    /// profile to every follower's server each time.
    pub default_language: Option<String>,
    pub default_quote_policy: Option<String>,
    pub always_send_emails: Option<bool>,
    pub aggregate_reblogs: Option<bool>,
    pub display_own_posts: Option<bool>,
    pub display_own_boosts: Option<bool>,
    pub display_media: Option<String>,
    pub expand_content_warnings: Option<bool>,
    pub auto_play: Option<bool>,
    pub show_stats_in_feed: Option<bool>,
    pub show_remote_reactions: Option<bool>,
    pub reduce_motion: Option<bool>,
    pub contrast: Option<String>,
    pub theme_color: Option<String>,
    /// An empty list clears it.
    pub chosen_languages: Option<Vec<String>>,
    pub locale: Option<String>,
    /// A name Rails does not know clears it, as `User` normalizes it.
    pub time_zone: Option<String>,
    #[serde(default)]
    pub notification_emails: NotificationEmails,
}

/// PATCH /api/eunha/v1/preferences
///
/// `Settings::PrivacyController#update` and
/// `Settings::Preferences::BaseController#update`, for the keys above. Only
/// what the request names changes.
pub async fn update(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(form): Params<Update>,
) -> AppResult<Json<Preferences>> {
    let (account_id, user_id) = signed_in(auth, "write:accounts")?;

    let raw = sqlx::query_scalar!("SELECT settings FROM users WHERE id = $1", user_id)
        .fetch_one(&state.db)
        .await?;
    let mut settings = raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));
    let protected = crate::protected::in_settings(&settings);
    let old_own_posts = crate::feed::displays_own(&settings, false);
    let old_own_boosts = crate::feed::displays_own(&settings, true);
    let object = settings.as_object_mut().expect("an object");
    let mut changed = false;
    let mut set = |key: &str, value: serde_json::Value| {
        object.insert(key.to_owned(), value);
        changed = true;
    };

    // `setting_inverse_alias :indexable, :noindex`.
    if let Some(noindex) = form.noindex.or(form.indexable.map(|i| !i)) {
        // A protected account's profile is kept out of search engines.
        if protected && !noindex {
            return Err(AppError::Unprocessable(
                "Validation failed: Your account is protected, so search engines are asked not \
                 to index your profile. Stop protecting your posts to change that"
                    .into(),
            ));
        }
        set("noindex", noindex.into());
    }
    if let Some(show) = form.show_application {
        set("show_application", show.into());
    }
    if let Some(language) = &form.default_language {
        if !crate::languages::valid_locale(Some(language)) {
            return Err(AppError::Unprocessable(
                "Validation failed: Default language is not included in the list".into(),
            ));
        }
        set("default_language", language.clone().into());
    }
    if let Some(policy) = &form.default_quote_policy {
        // `in: %w(public followers nobody)`.
        if !matches!(policy.as_str(), "public" | "followers" | "nobody") {
            return Err(AppError::Unprocessable(
                "Validation failed: Default quote policy is not included in the list".into(),
            ));
        }
        set("default_quote_policy", policy.clone().into());
    }
    if let Some(always) = form.always_send_emails {
        set("always_send_emails", always.into());
    }
    if let Some(aggregate) = form.aggregate_reblogs {
        set("aggregate_reblogs", aggregate.into());
    }
    if let Some(display) = form.display_own_posts {
        set("display_own_posts", display.into());
    }
    if let Some(display) = form.display_own_boosts {
        set("display_own_boosts", display.into());
    }
    if let Some(display) = &form.display_media {
        // `in: %w(hide_all default show_all)`.
        if !matches!(display.as_str(), "hide_all" | "default" | "show_all") {
            return Err(AppError::Unprocessable(
                "Validation failed: Display media is not included in the list".into(),
            ));
        }
        set("web.display_media", display.clone().into());
    }
    if let Some(expand) = form.expand_content_warnings {
        set("web.expand_content_warnings", expand.into());
    }
    if let Some(auto_play) = form.auto_play {
        set("web.auto_play", auto_play.into());
    }
    if let Some(show) = form.show_stats_in_feed {
        set("web.show_stats_in_feed", show.into());
    }
    if let Some(show) = form.show_remote_reactions {
        set("web.show_remote_reactions", show.into());
    }
    if let Some(reduce) = form.reduce_motion {
        set("web.reduce_motion", reduce.into());
    }
    if let Some(contrast) = &form.contrast {
        // `in: %w(auto high)`.
        if !matches!(contrast.as_str(), "auto" | "high") {
            return Err(AppError::Unprocessable(
                "Validation failed: Contrast is not included in the list".into(),
            ));
        }
        set("web.contrast", contrast.clone().into());
    }
    // Blank: none of the member's own, so the site's palette, its own accent
    // included (`site_look`), is drawn.
    if form.theme_color.as_deref() == Some("") {
        set("web.theme_color", "".into());
    } else if let Some(color) = &form.theme_color {
        let Some(palette) = crate::palettes::known(color) else {
            return Err(AppError::Unprocessable(
                "Validation failed: Theme color is not included in the list".into(),
            ));
        };
        set("web.theme_color", palette.into());
    }
    let emails = &form.notification_emails;
    for ((key, _), value) in NOTIFICATION_EMAILS.iter().zip([
        emails.follow,
        emails.reblog,
        emails.favourite,
        emails.mention,
        emails.quote,
        emails.follow_request,
        emails.report,
        emails.pending_account,
        emails.trends,
        emails.appeal,
        emails.end_of_support,
        emails.moderation_suggestions,
    ]) {
        if let Some(value) = value {
            set(&format!("notification_emails.{key}"), value.into());
        }
    }
    if let Some(level) = &emails.software_updates {
        // `in: %w(none critical patch all)`.
        if !matches!(level.as_str(), "none" | "critical" | "patch" | "all") {
            return Err(AppError::Unprocessable(
                "Validation failed: Software updates is not included in the list".into(),
            ));
        }
        set("notification_emails.software_updates", level.clone().into());
    }
    if changed {
        sqlx::query!(
            "UPDATE users SET settings = $1, updated_at = now() WHERE id = $2",
            settings.to_string(),
            user_id,
        )
        .execute(&state.db)
        .await?;
        // `after_commit :reload_home_feed, if: :saved_change_to_settings`.
        if crate::feed::displays_own(&settings, false) != old_own_posts
            || crate::feed::displays_own(&settings, true) != old_own_boosts
        {
            crate::home_feed::reload_own(&state, account_id, old_own_posts, old_own_boosts).await;
        }
    }

    if let Some(languages) = form.chosen_languages {
        // `normalizes :chosen_languages, with: compact_blank.presence`, of
        // the languages the form offers.
        let chosen: Vec<String> = languages
            .into_iter()
            .map(|l| l.trim().to_owned())
            .filter(|l| crate::languages::valid_locale(Some(l)))
            .collect();
        let chosen = (!chosen.is_empty()).then_some(chosen);
        sqlx::query!(
            "UPDATE users SET chosen_languages = $1, updated_at = now() WHERE id = $2",
            chosen.as_deref(),
            user_id,
        )
        .execute(&state.db)
        .await?;
    }
    if let Some(locale) = form.locale {
        // `normalizes :locale`: one Mastodon's interface is not offered in
        // is no locale.
        sqlx::query!(
            "UPDATE users SET locale = $1, updated_at = now() WHERE id = $2",
            crate::languages::user_locale(Some(&locale)),
            user_id,
        )
        .execute(&state.db)
        .await?;
    }
    if let Some(time_zone) = form.time_zone {
        sqlx::query!(
            "UPDATE users SET time_zone = $1, updated_at = now() WHERE id = $2",
            crate::time_zones::normalize(Some(time_zone.trim())),
            user_id,
        )
        .execute(&state.db)
        .await?;
    }

    Ok(Json(load(&state, user_id).await?))
}

/// GET /api/eunha/v1/preferences/time_zones
///
/// The appearance page's time zone list, `SettingsHelper#time_zone_options`:
/// every zone `ActiveSupport::TimeZone.all` offers, in its order, with the
/// value the preference takes.
pub async fn time_zones(
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<crate::time_zones::Choice>>> {
    signed_in(auth, "read:accounts")?;
    Ok(Json(crate::time_zones::choices(chrono::Utc::now())))
}

// The post language picker uses the same codes the status API accepts.
async fn languages() -> Json<&'static [(&'static str, &'static str, &'static str)]> {
    Json(crate::languages::SUPPORTED_LOCALES)
}

async fn push_key(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<serde_json::Value>> {
    signed_in(auth, "push")?;
    Ok(Json(serde_json::json!({
        "public_key": crate::push::get_vapid_public_key(&state),
    })))
}
