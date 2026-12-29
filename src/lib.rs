//! The eunha library: its modules, and the router every instance shares.
//!
//! Mastodon: config/routes.rb, config/application.rb

pub mod account_reach_filter;
pub mod accounts;
pub mod activity_tracker;
pub mod ad_reports;
pub mod admin_digest;
pub mod ads;
pub mod announcements;
pub mod api;
pub mod async_refresh;
pub mod auto_close_registrations;
pub mod background;
pub mod browser_detection;
pub mod caches;
pub mod capacity;
pub mod collection_item_cleanup;
pub mod collections;
pub mod config;
pub mod conversation;
pub mod counterparts;
pub mod counters;
pub mod crypto;
pub mod custom_emoji;
pub mod db;
pub mod delete_account;
pub mod divergence;
pub mod email;
pub mod email_codes;
pub mod email_subscriptions;
pub mod encryption_keys;
pub mod entities;
pub mod error;
pub mod error_reporting;
pub mod extractors;
pub mod fasp;
pub mod feature_usage;
pub mod featured_tags;
pub mod federation;
pub mod feed;
pub mod formatter;
pub mod generic_hashtags;
pub mod growth_limits;
pub mod home_feed;
pub mod import;
pub mod ip_cleanup;
pub mod jobs;
pub mod language_detection;
pub mod languages;
pub mod leading_mention;
pub mod link_verification;
pub mod locale;
pub mod markdown;
pub mod media;
pub mod mentioned_posts;
pub mod middleware;
pub mod migrate;
pub mod moderation;
pub mod moves;
pub mod notification_mail;
pub mod open_files;
pub mod palettes;
pub mod portability;
pub mod preview_card;
pub mod privacy_policy;
pub mod profile_link;
pub mod protected;
pub mod push;
pub mod quotes;
pub mod rails_encryption;
pub mod rate_limit;
pub mod reactions;
pub mod redis_keys;
pub mod redis_lock;
pub mod relays;
pub mod remote_ip;
pub mod remove_status;
pub mod scheduled_tasks;
pub mod schema_check;
pub mod search;
pub mod secret_key_base;
pub mod self_destruct;
pub mod server_checks;
pub mod sessions;
pub mod settings;
pub mod settings_import;
pub mod sign_in_token;
pub mod site_look;
pub mod site_uploads;
pub mod snowflake;
pub mod software_updates;
pub mod state;
pub mod status_snapshot;
pub mod statuses;
pub mod statuses_cleanup;
pub mod streaming;
pub mod suggestions;
pub mod tags;
pub mod telemetry;
pub mod templates;
pub mod tenants;
pub mod terms_of_service;
pub mod time_zones;
pub mod tootctl;
pub mod translation;
pub mod trends;
pub mod two_factor;
pub mod upstream;
pub mod user_standing;
pub mod vacuum;
pub mod version;
pub mod web;
pub mod webauthn;
pub mod worker_batch;

use axum::{extract::Request, middleware as axum_middleware, response::IntoResponse, Router};
use tower_http::{compression::CompressionLayer, cors::CorsLayer, trace::TraceLayer};

/// Every route eunha serves, built once for the whole process. The instance a
/// request belongs to rides on the request itself, put there by the tenant
/// dispatcher, so these routes are shared by every instance the process serves.
pub fn build_app() -> Router {
    let routes = Router::new()
        .merge(api::mastodon::router())
        .merge(api::account::router())
        .merge(api::eunha::router())
        .merge(api::ap::router())
        .route_layer(axum_middleware::from_fn(middleware::record_route))
        .fallback(axum::routing::any(fallback));
    // What other servers fetch, WebFinger and NodeInfo included, is ojak's,
    // for the instance the tenant dispatcher put on the request.
    let compressed = ojak_axum::wrap(routes, api::ap::serving::federation(), |parts| {
        parts.extensions.get::<state::AppState>().cloned()
    })
    .layer(CompressionLayer::new());

    Router::new()
        .merge(compressed)
        // Streaming WebSocket must be outside CompressionLayer to avoid body wrapping.
        .merge(api::mastodon::streaming_router())
        // The FASP API signs each answer over its body's digest, which a
        // compressed body would no longer match.
        .merge(fasp::api::router())
        .route_layer(axum_middleware::from_fn(middleware::record_route))
        .layer(axum_middleware::from_fn(middleware::log_failures))
        // `Rack::Attack`, once the token a request carries is known.
        .layer(axum_middleware::from_fn(rate_limit::layer))
        // Once who is asking is known, since only a member's reading counts.
        .layer(axum_middleware::from_fn(background::mark_in_use))
        .layer(axum_middleware::from_fn(middleware::authenticate))
        .layer(axum_middleware::from_fn(telemetry::observe))
        .layer(axum_middleware::from_fn(middleware::force_default_locale))
        // `check_self_destruct!`, once the request's instance is known.
        .layer(axum_middleware::from_fn(self_destruct::gate))
        .layer(axum_middleware::from_fn(middleware::resolve_instance))
        .layer(axum_middleware::from_fn(remote_ip::deny_blocked))
        .layer(axum_middleware::from_fn(remote_ip::layer))
        .layer(CorsLayer::permissive())
        // A failed response is reported by `log_failures`, with its route and
        // tenant; here, outside both, it is only logged.
        .layer(
            TraceLayer::new_for_http()
                .on_failure(tower_http::trace::DefaultOnFailure::new().level(tracing::Level::WARN)),
        )
}

/// What no route claimed: JSON 404 under `/api/`, and the web app elsewhere.
async fn fallback(state: state::AppState, req: Request) -> axum::response::Response {
    let mut response = unrouted(state, req).await;
    response
        .extensions_mut()
        .insert(middleware::Route(middleware::Route::FALLBACK.to_owned()));
    response
}

async fn unrouted(state: state::AppState, req: Request) -> axum::response::Response {
    let uri = req.uri().clone();
    if uri.path().starts_with("/api/") {
        let mut response = (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({"error": "not found"})),
        )
            .into_response();
        response.extensions_mut().insert(rate_limit::Unrouted);
        response
    } else {
        web::serve(state, uri, req.headers()).await
    }
}
