//! eunha-specific HTTP APIs that have no Mastodon C2S equivalent. Kept separate
//! from `api::mastodon` so the Mastodon-compatible surface stays clean.
//!
//! Mastodon: none
use axum::{routing::get, Router};

pub mod account_email;
pub mod ads;
pub mod applications;
pub mod chats;
pub mod drafts;
pub mod email_subscriptions;
pub mod health;
pub mod instance;
pub mod invite_grants;
pub mod invite_tree;
pub mod link_card;
pub mod notifications_read;
pub mod portability;
pub mod preferences;
pub mod profile_translation;
pub mod promotions;
pub mod reactions;
pub mod relay_preferences;
pub mod sessions;
pub mod statuses_cleanup;
pub mod terms_of_service;
pub mod two_factor;
pub mod web_app;

/// Where a control plane asks whether an instance answers ([`health`]).
pub const HEALTH_PATH: &str = "/api/eunha/v1/health";

pub fn router() -> Router {
    Router::new()
        .route(HEALTH_PATH, get(health::health))
        .route("/api/eunha/v1/instance", get(instance::show))
        .route(
            "/api/eunha/v1/invite",
            get(crate::api::mastodon::signup::invite_lookup),
        )
        .route("/api/eunha/v1/invite_tree", get(invite_tree::invite_tree))
        .route("/api/eunha/v1/web_app", get(web_app::show))
        .route("/api/eunha/v1/web_app/session", get(web_app::session))
        .route(
            "/api/eunha/v1/terms_of_service/interstitial",
            get(terms_of_service::show).delete(terms_of_service::dismiss),
        )
        .merge(invite_grants::routes())
        .merge(email_subscriptions::routes())
        .merge(notifications_read::routes())
        .merge(portability::routes())
        .merge(two_factor::routes())
        .merge(sessions::routes())
        .merge(applications::routes())
        .merge(preferences::routes())
        .merge(relay_preferences::routes())
        .merge(statuses_cleanup::routes())
        .merge(account_email::routes())
        .merge(link_card::routes())
        .merge(profile_translation::routes())
        .merge(promotions::routes())
        .merge(reactions::routes())
        .merge(chats::routes())
        .merge(ads::routes())
        .merge(drafts::routes())
}
