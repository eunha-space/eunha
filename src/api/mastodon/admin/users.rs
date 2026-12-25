//! Managing a local user from its account page: `Admin::Users::RolesController`,
//! `Admin::Users::TwoFactorAuthenticationsController`,
//! `Admin::ChangeEmailsController`, `Admin::ConfirmationsController` and
//! `Admin::ResetsController`, judged by `UserPolicy`.
//!
//! Mastodon: app/controllers/admin/users/
//! Mastodon: app/controllers/admin/change_emails_controller.rb
//! Mastodon: app/controllers/admin/confirmations_controller.rb
//! Mastodon: app/controllers/admin/resets_controller.rb
//! Mastodon: app/policies/user_policy.rb

use axum::{
    extract::{Extension, Path},
    Json,
};
use serde::Deserialize;

use super::super::extractors::Params;
use super::accounts::AdminAccount;
use crate::{
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    moderation::{
        action_log::{self, Target},
        role::{self, authorize, flag, Role, EVERYONE_ROLE_ID},
    },
    state::AppState,
};

fn require_scope(auth: &AuthenticatedUser) -> AppResult<()> {
    auth.require_scope("admin:write:accounts")
}

struct UserRow {
    id: i64,
    email: String,
    confirmed: bool,
    approved: bool,
    disabled: bool,
}

/// The local user behind an account, its log target, the acting role and the
/// user's own role. `require_local_account!` refuses a remote account.
struct Subject {
    user: UserRow,
    target: Target,
    acting: Role,
    role: Option<Role>,
}

async fn subject(
    state: &AppState,
    auth: &AuthenticatedUser,
    account_id: i64,
) -> AppResult<Subject> {
    let account = sqlx::query_as!(
        crate::db::models::Account,
        "SELECT
         id, username, domain, public_key, created_at, updated_at, note, display_name, uri, url,
         avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
         header_file_name, header_content_type, header_file_size, header_updated_at,
         avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
         outbox_url, shared_inbox_url, followers_url, protocol, memorial, moved_to_account_id,
         featured_collection_url, fields, actor_type, discoverable, also_known_as, silenced_at,
         suspended_at, hide_collections, avatar_storage_schema_version,
         header_storage_schema_version, suspension_origin, sensitized_at, trendable,
         reviewed_at, requested_review_at, indexable, attribution_domains, following_url,
         id_scheme, feature_approval_policy, avatar_description, header_description, show_media,
         show_media_replies, show_featured, collections_url, requested_deletion_at
         FROM accounts WHERE id = $1",
        account_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let user = sqlx::query_as!(
        UserRow,
        r#"SELECT id, email, (confirmed_at IS NOT NULL) AS "confirmed!", approved,
                  disabled
           FROM users WHERE account_id = $1"#,
        account_id
    )
    .fetch_optional(&state.db)
    .await?;
    let user = match user {
        Some(user) if account.is_local() => user,
        _ => return Err(AppError::Forbidden),
    };
    Ok(Subject {
        target: Target::user(user.id, account.id, account.acct()),
        acting: role::acting(&state.db, auth.account_id).await?,
        role: role::of_account(&state.db, account_id).await?,
        user,
    })
}

async fn render(state: &AppState, account_id: i64) -> AppResult<Json<AdminAccount>> {
    let account = sqlx::query_as!(
        crate::db::models::Account,
        "SELECT
         id, username, domain, public_key, created_at, updated_at, note, display_name, uri, url,
         avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
         header_file_name, header_content_type, header_file_size, header_updated_at,
         avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
         outbox_url, shared_inbox_url, followers_url, protocol, memorial, moved_to_account_id,
         featured_collection_url, fields, actor_type, discoverable, also_known_as, silenced_at,
         suspended_at, hide_collections, avatar_storage_schema_version,
         header_storage_schema_version, suspension_origin, sensitized_at, trendable,
         reviewed_at, requested_review_at, indexable, attribution_domains, following_url,
         id_scheme, feature_approval_policy, avatar_description, header_description, show_media,
         show_media_replies, show_featured, collections_url, requested_deletion_at
         FROM accounts WHERE id = $1",
        account_id
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(super::build_admin_account(state, &account).await?))
}

// ── GET /api/v1/admin/roles ───────────────────────────────────────────────

/// `UserRole.assignable`: every role but the everyone role, lowest first, as
/// the change-role form offers them and the roles page lists them above the
/// everyone role (`/api/v1/admin/roles/-99`). Asks for `manage_roles`, which
/// is `UserRolePolicy#index?` and what changing a role needs.
pub async fn list_assignable_roles(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<super::roles::AdminRole>>> {
    auth.require_scope("admin:read")?;
    let acting = role::acting(&state.db, auth.account_id).await?;
    authorize(acting.can(&[flag::MANAGE_ROLES]))?;
    Ok(Json(super::roles::assignable(&state, &acting).await?))
}

// ── PUT /api/v1/admin/accounts/:id/role ───────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct ChangeRoleForm {
    /// Empty or absent for no role.
    pub role_id: Option<serde_json::Value>,
}

/// `Admin::Users::RolesController#update`: `UserPolicy#change_role?` (a role
/// that may manage roles, over the user's current one), then
/// `validate_role_elevation`: the new role may not outrank the actor's.
pub async fn change_user_role(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
    Params(form): Params<ChangeRoleForm>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    authorize(s.acting.can(&[flag::MANAGE_ROLES]) && s.acting.overrides(s.role.as_ref()))?;
    let role_id: Option<i64> =
        match &form.role_id {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(v)) if v.trim().is_empty() => None,
            Some(serde_json::Value::String(v)) => Some(v.trim().parse().map_err(|_| {
                AppError::Unprocessable("Validation failed: Role must exist".into())
            })?),
            Some(serde_json::Value::Number(n)) => n.as_i64(),
            Some(_) => None,
        };
    // `sanitize_role`: the everyone role is no role.
    let role_id = role_id.filter(|id| *id != EVERYONE_ROLE_ID);
    if let Some(role_id) = role_id {
        let position =
            sqlx::query_scalar!("SELECT position FROM user_roles WHERE id = $1", role_id)
                .fetch_optional(&state.db)
                .await?
                .ok_or_else(|| {
                    AppError::Unprocessable("Validation failed: Role must exist".into())
                })?;
        // `role&.overrides?(@current_account&.user_role)`.
        if position > s.acting.position {
            return Err(AppError::Unprocessable(
                "Validation failed: Role cannot be higher than your current role".into(),
            ));
        }
    }
    let mut tx = state.db.begin().await?;
    sqlx::query!(
        "UPDATE users SET role_id = $2, updated_at = now() WHERE id = $1",
        s.user.id,
        role_id
    )
    .execute(&mut *tx)
    .await?;
    action_log::log(&mut *tx, auth.account_id, "change_role", &s.target).await?;
    tx.commit().await?;
    render(&state, id).await
}

// ── DELETE /api/v1/admin/accounts/:id/two_factor_authentication ───────────

/// `Admin::Users::TwoFactorAuthenticationsController#destroy`:
/// `User#disable_two_factor!`, logged, and the user told by mail.
pub async fn disable_user_two_factor(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    // `UserPolicy#disable_2fa?`
    authorize(s.acting.can(&[flag::MANAGE_USER_ACCESS]) && s.acting.overrides(s.role.as_ref()))?;
    let mut tx = state.db.begin().await?;
    crate::two_factor::disable(&mut tx, s.user.id).await?;
    action_log::log(&mut *tx, auth.account_id, "disable_2fa", &s.target).await?;
    tx.commit().await?;
    // `UserMailer.two_factor_disabled`, which `active_for_authentication?`
    // keeps from a user who cannot sign in anyway.
    if s.user.confirmed && s.user.approved && !s.user.disabled {
        let email = state.mailer();
        let to = s.user.email.clone();
        let domain = state.instance.clone();
        {
            if let Err(error) = email.send_two_factor_disabled(&to, &domain).await {
                tracing::warn!(%error, "could not send a two-factor disabled email");
            }
        }
    }
    render(&state, id).await
}

// ── /api/v1/admin/accounts/:id/sign_in_token_authentication ─────────────

/// `Admin::Users::SignInTokenAuthenticationsController#create`: the security
/// code challenge back on.
pub async fn enable_user_sign_in_token(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    // `UserPolicy#enable_sign_in_token?`
    authorize(s.acting.can(&[flag::MANAGE_USER_ACCESS]) && s.acting.overrides(s.role.as_ref()))?;
    crate::sign_in_token::enable(&state, s.user.id).await?;
    action_log::log(
        &state.db,
        auth.account_id,
        "enable_sign_in_token",
        &s.target,
    )
    .await?;
    render(&state, id).await
}

/// `Admin::Users::SignInTokenAuthenticationsController#destroy`: no security
/// code challenge for a while.
pub async fn disable_user_sign_in_token(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    // `UserPolicy#disable_sign_in_token?`
    authorize(s.acting.can(&[flag::MANAGE_USER_ACCESS]) && s.acting.overrides(s.role.as_ref()))?;
    crate::sign_in_token::disable(&state, s.user.id).await?;
    action_log::log(
        &state.db,
        auth.account_id,
        "disable_sign_in_token",
        &s.target,
    )
    .await?;
    render(&state, id).await
}

// ── POST /api/v1/admin/accounts/:id/change_email ──────────────────────────

#[derive(Debug, Deserialize)]
pub struct ChangeEmailForm {
    pub unconfirmed_email: Option<String>,
}

/// `Admin::ChangeEmailsController#update`: a different address waits in
/// `unconfirmed_email` until the user follows the link mailed to it.
pub async fn change_user_email(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
    Params(form): Params<ChangeEmailForm>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    // `UserPolicy#change_email?`
    authorize(s.acting.can(&[flag::MANAGE_USER_ACCESS]) && s.acting.overrides(s.role.as_ref()))?;
    // `resource_params.fetch(:unconfirmed_email)`.
    let new_email = form
        .unconfirmed_email
        .filter(|e| !e.trim().is_empty())
        .ok_or_else(|| {
            AppError::BadRequest("param is missing or the value is empty: unconfirmed_email".into())
        })?;
    if new_email != s.user.email {
        let mut tx = state.db.begin().await?;
        crate::accounts::set_unconfirmed_email(&mut *tx, s.user.id, &new_email).await?;
        action_log::log(&mut *tx, auth.account_id, "change_email", &s.target).await?;
        tx.commit().await?;
        crate::accounts::send_confirmation_instructions(&state, s.user.id).await?;
    }
    render(&state, id).await
}

// ── PUT /api/v1/admin/accounts/:id/username ───────────────────────────────

#[derive(Debug, Deserialize)]
pub struct ChangeUsernameForm {
    pub username: Option<String>,
    /// Check the name without changing anything: whether the account could
    /// be renamed to it.
    #[serde(default)]
    pub dry_run: Option<super::super::extractors::FlexBool>,
}

/// Rename a local account, an eunha addition (`admin-account-renames` in
/// divergences.toml): for a single sign-on provider whose usernames change.
/// The account's actor id is numeric, so only its handle changes, and an
/// `Update` tells the servers that know it (`accounts::rename_local`). An
/// account linked to the OpenID Connect provider takes a name up to 63
/// characters, as `username_claim` does; any other, up to 30.
pub async fn change_user_username(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
    Params(form): Params<ChangeUsernameForm>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    authorize(s.acting.can(&[flag::MANAGE_USERS]) && s.acting.overrides(s.role.as_ref()))?;
    let username = form
        .username
        .map(|u| u.trim().to_owned())
        .filter(|u| !u.is_empty())
        .ok_or_else(|| {
            AppError::BadRequest("param is missing or the value is empty: username".into())
        })?;
    let single_sign_on = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM identities WHERE user_id = $1 AND provider = $2)
           AS "linked!""#,
        s.user.id,
        crate::api::account::oidc::PROVIDER,
    )
    .fetch_one(&state.db)
    .await?;
    let limit = if single_sign_on {
        crate::api::account::oidc::USERNAME_LENGTH_LIMIT
    } else {
        crate::accounts::USERNAME_LENGTH_LIMIT
    };
    let invalid = |message: String| {
        AppError::Invalid(serde_json::json!({
            "error": format!("Validation failed: Username {message}"),
            "details": { "username": [{ "error": "ERR_INVALID", "description": message }] },
        }))
    };
    if !crate::accounts::valid_local_username(&username) {
        return Err(invalid(crate::accounts::INVALID_USERNAME_MESSAGE.into()));
    }
    if username.chars().count() > limit {
        return Err(invalid(format!(
            "is too long (maximum is {limit} characters)"
        )));
    }
    let current = sqlx::query_scalar!(
        "SELECT username FROM accounts WHERE id = $1 AND id_scheme = $2",
        id,
        crate::federation::tag::NUMERIC_AP_ID,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| {
        AppError::Unprocessable("Only an account with a numeric actor ID can be renamed".into())
    })?;
    let taken = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM accounts
             WHERE replace(lower(username), '-', '_') = replace(lower($1), '-', '_')
               AND domain IS NULL AND id <> $2) AS "taken!""#,
        username,
        id,
    )
    .fetch_one(&state.db)
    .await?;
    if taken {
        return Err(AppError::Invalid(serde_json::json!({
            "error": "Validation failed: Username has already been taken",
            "details": { "username": [{ "error": "ERR_TAKEN", "description": "has already been taken" }] },
        })));
    }
    let dry_run = form.dry_run.is_some_and(|d| d.0);
    if !dry_run && current != username {
        crate::accounts::rename_local(&state, id, &username, limit)
            .await
            .map_err(|error| AppError::Unprocessable(error.to_string()))?;
        action_log::log(&state.db, auth.account_id, "change_username", &s.target).await?;
    }
    render(&state, id).await
}

// ── PUT /api/v1/admin/accounts/:id/translation_grant ──────────────────────

#[derive(Debug, Deserialize)]
pub struct TranslationGrantForm {
    pub allowed: Option<super::super::extractors::FlexBool>,
    /// When the grant ends; without one it lasts until taken back.
    #[serde(default)]
    pub expires_at: Option<String>,
}

/// Say whether a member may have posts translated anew where that is
/// restricted, an eunha addition (`restricted-translation` in
/// divergences.toml): for a service that sells it to the people it signs in.
/// It takes nothing from anyone, so a user of the same rank may be given one,
/// as the administrator whose token the service holds may be.
pub async fn set_translation_grant(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
    Params(form): Params<TranslationGrantForm>,
) -> AppResult<Json<serde_json::Value>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    authorize(s.acting.can(&[flag::MANAGE_USERS]))?;
    let allowed = form
        .allowed
        .ok_or_else(|| {
            AppError::BadRequest("param is missing or the value is empty: allowed".into())
        })?
        .0;
    let expires_at = form
        .expires_at
        .filter(|at| allowed && !at.trim().is_empty())
        .map(|at| {
            chrono::DateTime::parse_from_rfc3339(at.trim())
                .map(|at| at.with_timezone(&chrono::Utc))
                .map_err(|_| AppError::Unprocessable("expires_at is not an ISO 8601 time".into()))
        })
        .transpose()?;
    crate::translation::set_grant(&state.db, s.user.id, allowed, expires_at).await?;
    Ok(Json(serde_json::json!({
        "allowed": allowed,
        "expires_at": expires_at.map(|at| at.to_rfc3339()),
    })))
}

// ── PUT /api/v1/admin/accounts/:id/profile_link ───────────────────────────

#[derive(Debug, Deserialize)]
pub struct ProfileLinkForm {
    pub name: Option<String>,
    pub url: Option<String>,
    /// The `url` last given for the account, when there was one.
    #[serde(default)]
    pub previous_url: Option<String>,
}

/// Put a link to the member's page at the service that signs them in among
/// their profile fields, an eunha addition (`admin-profile-links` in
/// divergences.toml, [`crate::profile_link`]). The administrator whose token
/// the service holds may be one of those members, so it takes an account of
/// lower rank or one's own.
pub async fn set_profile_link(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
    Params(form): Params<ProfileLinkForm>,
) -> AppResult<Json<serde_json::Value>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    authorize(
        s.acting.can(&[flag::MANAGE_USERS])
            && (id == auth.account_id || s.acting.overrides(s.role.as_ref())),
    )?;
    let given = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    let missing = |param: &str| {
        AppError::BadRequest(format!("param is missing or the value is empty: {param}"))
    };
    let name = given(&form.name).ok_or_else(|| missing("name"))?;
    let url = given(&form.url).ok_or_else(|| missing("url"))?;
    // `Account::Field::MAX_CHARACTERS_LOCAL`: what is longer is cut when read.
    if name.chars().count() > 255 || url.chars().count() > 255 {
        return Err(AppError::Unprocessable(
            "name and url take up to 255 characters".into(),
        ));
    }
    if !url::Url::parse(&url).is_ok_and(|url| matches!(url.scheme(), "http" | "https")) {
        return Err(AppError::Unprocessable("url is not a web address".into()));
    }
    let changed = crate::profile_link::set(
        &state,
        id,
        &crate::profile_link::ProfileLink {
            name: &name,
            url: &url,
            previous_url: given(&form.previous_url).as_deref(),
        },
    )
    .await?;
    Ok(Json(serde_json::json!({ "changed": changed })))
}

// ── POST /api/v1/admin/accounts/:id/confirmation ──────────────────────────

/// `Admin::ConfirmationsController#create`: `UserPolicy#confirm?` (only an
/// unconfirmed user), then `mark_email_as_confirmed!`.
pub async fn confirm_user(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    authorize(s.acting.can(&[flag::MANAGE_USER_ACCESS]) && !s.user.confirmed)?;
    crate::accounts::confirm_user(&state, s.user.id, false).await?;
    action_log::log(&state.db, auth.account_id, "confirm", &s.target).await?;
    render(&state, id).await
}

// ── POST /api/v1/admin/accounts/:id/confirmation/resend ───────────────────

/// `Admin::ConfirmationsController#resend`: an unconfirmed user is mailed the
/// confirmation link again.
pub async fn resend_user_confirmation(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    // `redirect_confirmed_user`, before the policy is asked.
    if s.user.confirmed {
        return Err(AppError::Unprocessable(
            "This user is already confirmed".into(),
        ));
    }
    authorize(s.acting.can(&[flag::MANAGE_USER_ACCESS]))?;
    crate::accounts::send_confirmation_instructions(&state, s.user.id).await?;
    action_log::log(&state.db, auth.account_id, "resend", &s.target).await?;
    render(&state, id).await
}

// ── POST /api/v1/admin/accounts/:id/reset ─────────────────────────────────

/// `Admin::ResetsController#create`: `User#reset_password!` signs the user
/// out everywhere with a random password, then mails a reset link.
pub async fn reset_user_password(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccount>> {
    require_scope(&auth)?;
    let s = subject(&state, &auth, id).await?;
    // `UserPolicy#reset_password?`
    authorize(s.acting.can(&[flag::MANAGE_USER_ACCESS]) && s.acting.overrides(s.role.as_ref()))?;
    crate::accounts::change_password(&state, s.user.id).await?;
    crate::accounts::send_reset_password_instructions(&state, s.user.id).await?;
    action_log::log(&state.db, auth.account_id, "reset_password", &s.target).await?;
    render(&state, id).await
}
