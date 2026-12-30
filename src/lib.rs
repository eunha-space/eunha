//! The eunha library: its modules, and the router every instance shares.
//!
//! Mastodon: config/routes.rb, config/application.rb

pub mod accounts;
pub mod ads;
pub mod api;
pub mod async_refresh;
pub mod auth;
pub mod caches;
pub mod collections;
pub mod config;
pub mod crypto;
pub mod custom_emoji;
pub mod db;
pub mod email;
pub mod entities;
pub mod error;
pub mod extractors;
pub mod fasp;
pub mod federation;
pub mod feed;
pub mod formatter;
pub mod i18n;
pub mod jobs;
pub mod maintenance;
pub mod markdown;
pub mod mastodon;
pub mod media;
pub mod middleware;
pub mod moderation;
pub mod monitoring;
pub mod open_files;
pub mod portability;
pub mod preview_card;
pub mod push;
pub mod rate_limit;
pub mod redis_keys;
pub mod redis_lock;
pub mod remote_ip;
pub mod ruby;
pub mod search;
pub mod settings;
pub mod site;
pub mod snowflake;
pub mod state;
pub mod statuses;
pub mod streaming;
pub mod tags;
pub mod templates;
pub mod tenants;
pub mod tootctl;
pub mod trends;
pub mod version;
pub mod web;
pub mod webauthn;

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
        .layer(axum_middleware::from_fn(
            crate::jobs::background::mark_in_use,
        ))
        .layer(axum_middleware::from_fn(middleware::authenticate))
        .layer(axum_middleware::from_fn(
            crate::monitoring::telemetry::observe,
        ))
        .layer(axum_middleware::from_fn(middleware::force_default_locale))
        // `check_self_destruct!`, once the request's instance is known.
        .layer(axum_middleware::from_fn(
            crate::maintenance::self_destruct::gate,
        ))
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
