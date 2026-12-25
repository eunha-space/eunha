//! What eunha says about the instance beyond Mastodon's `/api/v2/instance`,
//! for its own web client: who hosts it, the background every page is drawn
//! over, with how to draw it, and whether relays are turned off.
//!
//! Mastodon: none

use axum::Json;
use serde::Serialize;

use crate::{
    config::HostingProvider,
    settings::{focal_point, hex_colour, Snapshot},
    state::AppState,
};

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

/// The `background_*` settings, read for the web client.
#[derive(Debug, Serialize)]
pub struct BackgroundOptions {
    /// `cover`, `contain`, `tile`, `stretch` or `original`.
    pub fit: String,
    /// The point of the picture kept in view, in percent from its left and
    /// top edges.
    pub focal_point: [u8; 2],
    /// A tile's width in CSS pixels; its own width when absent.
    pub tile_width: Option<i64>,
    /// `#rrggbb` behind the picture; the page's own colour when absent.
    pub fill: Option<String>,
    /// How far the picture is faded into the page's colour, in percent.
    pub fade: i64,
    /// The same in the dark theme.
    pub dark_fade: i64,
    /// Its blur, in CSS pixels.
    pub blur: i64,
    /// The picture for the dark theme, if one was uploaded.
    pub dark: Option<String>,
    /// The picture for a window taller than it is wide, if one was uploaded.
    pub portrait: Option<String>,
    /// `none`, or `drawer`: behind the navigation drawer on a phone, where
    /// the reading column hides the page's own background.
    pub phones: String,
}

impl BackgroundOptions {
    pub(crate) fn read(
        snapshot: &Snapshot,
        dark: Option<String>,
        portrait: Option<String>,
    ) -> Self {
        let pick = |key: &str, allowed: &[&str], fallback: &str| {
            let value = snapshot.string(key);
            if allowed.contains(&value.as_str()) {
                value
            } else {
                fallback.to_owned()
            }
        };
        let fade = snapshot
            .integer("background_fade")
            .unwrap_or(0)
            .clamp(0, 90);
        Self {
            fit: pick(
                "background_fit",
                &["cover", "contain", "tile", "stretch", "original"],
                "cover",
            ),
            focal_point: focal_point(&snapshot.string("background_focal_point"))
                .map_or([50, 50], |(x, y)| [x, y]),
            tile_width: snapshot
                .integer("background_tile_width")
                .map(|w| w.clamp(16, 4000)),
            fill: Some(snapshot.string("background_fill"))
                .map(|f| f.trim().to_owned())
                .filter(|f| hex_colour(f)),
            fade,
            dark_fade: snapshot
                .integer("background_dark_fade")
                .map_or(fade, |f| f.clamp(0, 90)),
            blur: snapshot
                .integer("background_blur")
                .unwrap_or(0)
                .clamp(0, 20),
            dark,
            portrait,
            phones: pick("background_phones", &["none", "drawer"], "drawer"),
        }
    }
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
