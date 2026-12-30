//! What Mastodon's admin account page shows besides `REST::Admin::Account`:
//! the app an account registered through, whether its posts may trend, and
//! whether it is kept out of follow recommendations, with the controls the
//! page offers for the last two (`Admin::Trends::ApprovalsController` and
//! `Admin::FollowRecommendations::SuppressionsController`, Mastodon #40398
//! and #40567).
//!
//! Mastodon: app/views/admin/accounts/show.html.haml
//! Mastodon: app/controllers/admin/trends/approvals_controller.rb
//! Mastodon: app/controllers/admin/follow_recommendations/suppressions_controller.rb

use axum::{
    extract::{Extension, Path},
    Json,
};
use serde::Serialize;

use crate::{
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    moderation::role::flag,
    state::AppState,
};

/// The app a user signed up through (`User#created_by_application`).
#[derive(Debug, Serialize)]
pub struct RegistrationApplication {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct AdminAccountDetails {
    /// `@account.user.created_by_application`; none for a remote account or
    /// one that did not sign up through an app.
    pub registration_application: Option<RegistrationApplication>,
    /// `Account#trendable?`: the column, else `trendable_by_default`.
    pub trendable: bool,
    /// `@account.follow_recommendation_suppression`.
    pub follow_recommendation_suppressed: bool,
}

async fn details(state: &AppState, id: i64) -> AppResult<AdminAccountDetails> {
    let row = sqlx::query!(
        r#"SELECT a.trendable,
                  EXISTS (SELECT 1 FROM follow_recommendation_suppressions s
                          WHERE s.account_id = a.id) AS "suppressed!",
                  app.id AS "app_id?", app.name AS "app_name?"
           FROM accounts a
           LEFT JOIN users u ON u.account_id = a.id
           LEFT JOIN oauth_applications app ON app.id = u.created_by_application_id
           WHERE a.id = $1"#,
        id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let trendable = match row.trendable {
        Some(trendable) => trendable,
        None => crate::settings::boolean(state, "trendable_by_default").await,
    };
    Ok(AdminAccountDetails {
        registration_application: row.app_id.zip(row.app_name).map(|(id, name)| {
            RegistrationApplication {
                id: id.to_string(),
                name,
            }
        }),
        trendable,
        follow_recommendation_suppressed: row.suppressed,
    })
}

async fn require_exists(state: &AppState, id: i64) -> AppResult<()> {
    let exists = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM accounts WHERE id = $1) AS "e!""#,
        id
    )
    .fetch_one(&state.db)
    .await?;
    if exists {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

/// `GET /api/v1/admin/accounts/:id/details`: `AccountPolicy#show?`, as the
/// page is.
pub async fn get_admin_account_details(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccountDetails>> {
    auth.require_scope("admin:read:accounts")?;
    super::require_permission(&state, auth.account_id, flag::MANAGE_USERS).await?;
    Ok(Json(details(&state, id).await?))
}

/// `Admin::Trends::ApprovalsController#create` and `#destroy`:
/// `AccountPolicy#review?`, then the account's `trendable` and `reviewed_at`.
/// Not logged, as upstream does not log it.
async fn set_trendable(
    state: &AppState,
    auth: &AuthenticatedUser,
    id: i64,
    trendable: bool,
) -> AppResult<Json<AdminAccountDetails>> {
    auth.require_scope("admin:write:accounts")?;
    super::require_permission(state, auth.account_id, flag::MANAGE_TAXONOMIES).await?;
    let updated = sqlx::query_scalar!(
        "UPDATE accounts SET trendable = $2, reviewed_at = now(), updated_at = now()
         WHERE id = $1 RETURNING id",
        id,
        trendable,
    )
    .fetch_optional(&state.db)
    .await?;
    if updated.is_none() {
        return Err(AppError::NotFound);
    }
    Ok(Json(details(state, id).await?))
}

/// `POST /api/v1/admin/accounts/:id/trends/approval`.
pub async fn approve_account_trends(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccountDetails>> {
    set_trendable(&state, &auth, id, true).await
}

/// `DELETE /api/v1/admin/accounts/:id/trends/approval`.
pub async fn disapprove_account_trends(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccountDetails>> {
    set_trendable(&state, &auth, id, false).await
}

/// `Admin::FollowRecommendations::SuppressionsController#create` and
/// `#destroy`: `FollowRecommendationPolicy#suppress?` and `#unsuppress?`, then
/// `Form::AccountBatch`'s `suppress_follow_recommendation` or
/// `unsuppress_follow_recommendation` for the one account.
async fn set_suppressed(
    state: &AppState,
    auth: &AuthenticatedUser,
    id: i64,
    suppressed: bool,
) -> AppResult<Json<AdminAccountDetails>> {
    auth.require_scope("admin:write:accounts")?;
    super::require_permission(state, auth.account_id, flag::MANAGE_TAXONOMIES).await?;
    require_exists(state, id).await?;
    if suppressed {
        sqlx::query!(
            r#"INSERT INTO follow_recommendation_suppressions (account_id, created_at, updated_at)
               VALUES ($1, now(), now())
               ON CONFLICT (account_id) DO NOTHING"#,
            id,
        )
        .execute(&state.db)
        .await?;
    } else {
        sqlx::query!(
            "DELETE FROM follow_recommendation_suppressions WHERE account_id = $1",
            id,
        )
        .execute(&state.db)
        .await?;
    }
    Ok(Json(details(state, id).await?))
}

/// `POST /api/v1/admin/accounts/:id/follow_recommendations/suppression`.
pub async fn suppress_account_follow_recommendations(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccountDetails>> {
    set_suppressed(&state, &auth, id, true).await
}

/// `DELETE /api/v1/admin/accounts/:id/follow_recommendations/suppression`.
pub async fn unsuppress_account_follow_recommendations(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<AdminAccountDetails>> {
    set_suppressed(&state, &auth, id, false).await
}
