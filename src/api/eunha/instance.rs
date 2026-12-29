//! What eunha says about the instance beyond Mastodon's `/api/v2/instance`,
//! for its own web client: who hosts it, the background every page is drawn
//! over, with how to draw it, and whether relays are turned off.
//!
//! Mastodon: none

use crate::site_look::BackgroundOptions;
use axum::Json;
use serde::Serialize;

use crate::{config::HostingProvider, settings::Snapshot, state::AppState};

#[derive(Debug, Serialize)]
pub struct InstanceExtras {
    /// Who hosts the instance, if the configuration credits anyone. A `url`
    /// that is not an `http(s)` address is left out.
    pub hosting_provider: Option<HostingProvider>,
    /// The picture uploaded as the instance's background
    /// (`site_uploads::VARS`), if any.
    pub background: Option<String>,
    /// How to draw it, as the server settings' Appearance page saved it.
    /// Absent while there is no background.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_options: Option<BackgroundOptions>,
    /// `false` while the configuration keeps administrators from adding
    /// relays, and absent otherwise.
    #[serde(skip_serializing_if = "Clone::clone")]
    pub relays: bool,
}

/// GET /api/eunha/v1/instance: public, as `/api/v2/instance` is.
pub async fn show(state: AppState) -> Json<InstanceExtras> {
    let url = |var: &'static str| {
        let state = &state;
        async move {
            crate::site_uploads::find(state, var)
                .await
                .ok()
                .flatten()
                .and_then(|upload| upload.url(state, "original"))
        }
    };
    let background = url("background").await;
    let background_options = match background {
        Some(_) => Some(BackgroundOptions::read(
            &Snapshot::load(&state).await,
            url("background_dark").await,
            url("background_portrait").await,
        )),
        None => None,
    };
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
        background_options,
        relays: state.instance.relays,
    })
}
