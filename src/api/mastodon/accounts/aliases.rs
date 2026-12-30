//! Account migration over REST: moving to a new account, redirecting to one,
//! and managing the `alsoKnownAs` aliases. Mastodon serves these as web
//! settings forms; the work is [`crate::accounts::moves`], and these only translate.
//!
//! Mastodon: app/controllers/settings/aliases_controller.rb
//! Mastodon: app/controllers/settings/migrations_controller.rb
//! Mastodon: app/controllers/settings/migration/redirects_controller.rb
//! Mastodon: app/services/move_service.rb

use super::*;

// ── POST /api/v1/accounts/move ────────────────────────────────────────────

/// `Settings::MigrationsController#create`.
pub async fn move_account(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<
        crate::accounts::moves::MoveForm,
    >,
) -> AppResult<Json<crate::accounts::moves::Migration>> {
    auth.require_scope("write:accounts")?;
    crate::accounts::moves::create_migration(&state, auth.account_id, &form)
        .await
        .map(Json)
}

// ── POST/DELETE /api/v1/accounts/redirect ─────────────────────────────────

/// `Settings::Migration::RedirectsController#create`.
pub async fn create_redirect(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<
        crate::accounts::moves::MoveForm,
    >,
) -> AppResult<Json<ApiAccount>> {
    auth.require_scope("write:accounts")?;
    crate::accounts::moves::create_redirect(&state, auth.account_id, &form).await?;
    get_account(state, Path(auth.account_id)).await
}

/// `Settings::Migration::RedirectsController#destroy`.
pub async fn cancel_redirect(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<ApiAccount>> {
    auth.require_scope("write:accounts")?;
    crate::accounts::moves::cancel_redirect(&state, auth.account_id).await?;
    get_account(state, Path(auth.account_id)).await
}

// ── GET/POST/DELETE /api/v1/profile/aliases ───────────────────────────────

pub async fn list_aliases(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<crate::accounts::moves::Alias>>> {
    auth.require_scope("read:accounts")?;
    crate::accounts::moves::list_aliases(&state, auth.account_id)
        .await
        .map(Json)
}

#[derive(Debug, Deserialize)]
pub struct CreateAliasForm {
    #[serde(default, deserialize_with = "crate::http::extractors::rails::string")]
    pub acct: String,
}

pub async fn create_alias(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<CreateAliasForm>,
) -> AppResult<Json<crate::accounts::moves::Alias>> {
    auth.require_scope("write:accounts")?;
    crate::accounts::moves::create_alias(&state, auth.account_id, &form.acct)
        .await
        .map(Json)
}

pub async fn delete_alias(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:accounts")?;
    crate::accounts::moves::destroy_alias(&state, auth.account_id, id).await?;
    Ok(Json(serde_json::json!({})))
}
