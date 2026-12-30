//! `Admin::WarningPresetsController`: canned warning texts the account action
//! form offers.
//!
//! Mastodon: app/controllers/admin/warning_presets_controller.rb
//! Mastodon: app/models/account_warning_preset.rb
//! Mastodon: app/policies/account_warning_preset_policy.rb

use axum::{
    extract::{Extension, Path},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, AppResult},
    http::extractors::Params,
    http::middleware::AuthenticatedUser,
    moderation::role::{self, authorize, flag},
    state::AppState,
};

/// An `account_warning_presets` row.
#[derive(Debug, Serialize)]
pub struct WarningPreset {
    pub id: String,
    pub title: String,
    pub text: String,
    pub action_category: String,
    pub created_at: String,
    pub updated_at: String,
}

struct Row {
    pub(crate) id: i64,
    pub(crate) title: String,
    pub(crate) text: String,
    pub(crate) action_category: String,
    pub(crate) created_at: chrono::NaiveDateTime,
    pub(crate) updated_at: chrono::NaiveDateTime,
}

impl From<Row> for WarningPreset {
    fn from(r: Row) -> Self {
        Self {
            id: r.id.to_string(),
            title: r.title,
            text: r.text,
            action_category: r.action_category,
            created_at: crate::entities::convert::mastodon_date(r.created_at),
            updated_at: crate::entities::convert::mastodon_date(r.updated_at),
        }
    }
}

/// `AccountWarningPresetPolicy`: every action is `manage_settings`.
async fn require_manage_settings(state: &AppState, auth: &AuthenticatedUser) -> AppResult<()> {
    super::require_permission(state, auth.account_id, flag::MANAGE_SETTINGS).await
}

async fn find(state: &AppState, id: i64) -> AppResult<Row> {
    sqlx::query_as!(
        Row,
        "SELECT id, title, text, action_category, created_at, updated_at FROM account_warning_presets WHERE id = $1",
        id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

/// `AccountWarningPreset::ACTIONS`: `Admin::AccountAction::TYPES` and
/// `all_actions`, which the column defaults to.
const ACTIONS: [&str; 6] = [
    "none",
    "disable",
    "sensitive",
    "silence",
    "suspend",
    "all_actions",
];

/// `validates :text, presence: true` and
/// `validates :action_category, inclusion: { in: ACTIONS }`.
fn validate(text: &str, action_category: &str) -> AppResult<()> {
    if text.trim().is_empty() {
        return Err(AppError::Unprocessable(
            "Validation failed: Text can't be blank".into(),
        ));
    }
    if !ACTIONS.contains(&action_category) {
        return Err(AppError::Unprocessable(
            "Validation failed: Action category is not included in the list".into(),
        ));
    }
    Ok(())
}

/// `GET /api/v1/admin/warning_presets`: `AccountWarningPreset.alphabetic`.
///
/// Mastodon's preset page asks for `manage_settings`, but its account action
/// form lists the presets to anyone who may open it, which is `manage_users`
/// (`AccountPolicy#show?`) — or `manage_reports`, for the form a report
/// leads to. Listing them is open to all three, so the form here can offer
/// them too.
pub async fn list_warning_presets(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<WarningPreset>>> {
    auth.require_scope("admin:read")?;
    let acting = role::acting(&state.db, auth.account_id).await?;
    authorize(acting.can(&[
        flag::MANAGE_SETTINGS,
        flag::MANAGE_USERS,
        flag::MANAGE_REPORTS,
    ]))?;
    let rows = sqlx::query_as!(
        Row,
        r#"SELECT id, title, text, action_category, created_at, updated_at FROM account_warning_presets
           ORDER BY title ASC, text ASC"#
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// `GET /api/v1/admin/warning_presets/:id`, what the edit page shows.
pub async fn get_warning_preset(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<WarningPreset>> {
    auth.require_scope("admin:read")?;
    let row = find(&state, id).await?;
    require_manage_settings(&state, &auth).await?;
    Ok(Json(row.into()))
}

#[derive(Debug, Deserialize)]
pub struct WarningPresetForm {
    pub title: Option<String>,
    pub text: Option<String>,
    pub action_category: Option<String>,
}

/// `POST /api/v1/admin/warning_presets`.
pub async fn create_warning_preset(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(form): Params<WarningPresetForm>,
) -> AppResult<Json<WarningPreset>> {
    auth.require_scope("admin:write")?;
    require_manage_settings(&state, &auth).await?;
    let text = form.text.unwrap_or_default();
    let action_category = form
        .action_category
        .unwrap_or_else(|| "all_actions".to_owned());
    validate(&text, &action_category)?;
    let row = sqlx::query_as!(
        Row,
        r#"INSERT INTO account_warning_presets (title, text, action_category, created_at, updated_at)
           VALUES ($1, $2, $3, now(), now())
           RETURNING id, title, text, action_category, created_at, updated_at"#,
        form.title.unwrap_or_default(),
        text,
        action_category,
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(row.into()))
}

/// `PATCH /api/v1/admin/warning_presets/:id`.
pub async fn update_warning_preset(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
    Params(form): Params<WarningPresetForm>,
) -> AppResult<Json<WarningPreset>> {
    auth.require_scope("admin:write")?;
    let current = find(&state, id).await?;
    require_manage_settings(&state, &auth).await?;
    let text = form.text.unwrap_or(current.text);
    let action_category = form.action_category.unwrap_or(current.action_category);
    validate(&text, &action_category)?;
    let row = sqlx::query_as!(
        Row,
        r#"UPDATE account_warning_presets SET title = $2, text = $3, action_category = $4, updated_at = now()
           WHERE id = $1
           RETURNING id, title, text, action_category, created_at, updated_at"#,
        id,
        form.title.unwrap_or(current.title),
        text,
        action_category,
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(row.into()))
}

/// `DELETE /api/v1/admin/warning_presets/:id`.
pub async fn delete_warning_preset(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("admin:write")?;
    find(&state, id).await?;
    require_manage_settings(&state, &auth).await?;
    sqlx::query!("DELETE FROM account_warning_presets WHERE id = $1", id)
        .execute(&state.db)
        .await?;
    Ok(Json(serde_json::json!({})))
}
