//! `Admin::SoftwareUpdatesController`: the releases newer than the one
//! implemented, as the update check recorded them, for `view_devops`; a 404
//! when the check is off.
//!
//! Mastodon: app/controllers/admin/software_updates_controller.rb
//! Mastodon: app/models/software_update.rb
//! Mastodon: app/policies/software_update_policy.rb

use crate::software_updates::check_enabled;
use crate::software_updates::pending;
use crate::software_updates::SoftwareUpdate;

use axum::{extract::Extension, Json};
use serde::Serialize;

use crate::{
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    moderation::role::flag,
    state::AppState,
};

#[derive(Debug, Serialize)]
pub struct SoftwareUpdates {
    /// The Mastodon release eunha implements, which the updates are newer
    /// than.
    pub current_version: &'static str,
    pub updates: Vec<SoftwareUpdate>,
}

/// `GET /api/v1/admin/software_updates`.
pub async fn list_software_updates(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<SoftwareUpdates>> {
    if !check_enabled(&state) {
        return Err(AppError::NotFound);
    }
    auth.require_scope("admin:read")?;
    super::require_permission(&state, auth.account_id, flag::VIEW_DEVOPS).await?;
    Ok(Json(SoftwareUpdates {
        current_version: crate::version::MASTODON,
        updates: pending(&state).await?,
    }))
}

#[cfg(test)]
mod tests {
    use crate::software_updates::compare_versions;
    use std::cmp::Ordering;

    #[test]
    fn versions_compare_as_gem_versions_do() {
        assert_eq!(compare_versions("4.7.2", "4.7.1"), Ordering::Greater);
        assert_eq!(compare_versions("4.10.0", "4.9.9"), Ordering::Greater);
        assert_eq!(compare_versions("4.8.0-beta.1", "4.8.0"), Ordering::Less);
        assert_eq!(compare_versions("4.8.0-beta.1", "4.7.1"), Ordering::Greater);
        assert_eq!(compare_versions("4.7.1", "4.7.1"), Ordering::Equal);
    }
}
