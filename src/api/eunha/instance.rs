//! What eunha says about the instance beyond Mastodon's `/api/v2/instance`,
//! for its own web client: who hosts it, and the background its advanced
//! layout is drawn over.
//!
//! Mastodon: none

use axum::Json;
use serde::Serialize;

use crate::{config::HostingProvider, state::AppState};

#[derive(Debug, Serialize)]
pub struct InstanceExtras {
    /// Who hosts the instance, if the configuration credits anyone. A `url`
    /// that is not an `http(s)` address is left out.
    pub hosting_provider: Option<HostingProvider>,
    /// The picture uploaded as the instance's background
    /// (`site_uploads::VARS`), if any.
    pub background: Option<String>,
}

/// GET /api/eunha/v1/instance: public, as `/api/v2/instance` is.
pub async fn show(state: AppState) -> Json<InstanceExtras> {
    let background = crate::site_uploads::find(&state, "background")
        .await
        .ok()
        .flatten()
        .and_then(|upload| upload.url(&state, "original"));
    let hosting_provider = state
        .instance
        .hosting_provider
        .clone()
        .filter(|p| !p.name.trim().is_empty())
        .map(|p| HostingProvider {
            url: p
                .url
                .filter(|u| u.starts_with("https://") || u.starts_with("http://")),
            ..p
        });
    Json(InstanceExtras {
        hosting_provider,
        background,
    })
}
