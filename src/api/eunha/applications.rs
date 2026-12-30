//! The applications a member makes for themself, to write a bot or a client
//! with: Mastodon's Development settings page, which it has only as a web
//! page.
//!
//! Mastodon: app/controllers/settings/applications_controller.rb

use axum::{
    extract::Path,
    routing::{get, post},
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;

use crate::{
    api::{
        eunha::two_factor::{signed_in_to_web_app, timestamp},
        mastodon::oauth::{application_errors, find_or_create_token, scope_set},
    },
    crypto::generate_token,
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    state::AppState,
};

pub fn routes() -> Router {
    Router::new()
        .route(
            "/api/eunha/v1/applications",
            get(list_applications).post(create_application),
        )
        .route(
            "/api/eunha/v1/applications/{id}",
            get(show_application)
                .put(update_application)
                .delete(delete_application),
        )
        .route(
            "/api/eunha/v1/applications/{id}/regenerate",
            post(regenerate_token),
        )
}

#[derive(Debug, sqlx::FromRow)]
struct Row {
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) website: Option<String>,
    pub(crate) scopes: String,
    pub(crate) redirect_uri: String,
    pub(crate) uid: String,
    pub(crate) secret: String,
    pub(crate) created_at: Option<chrono::NaiveDateTime>,
}

/// An application as the list has it, without its secrets.
#[derive(Debug, Serialize)]
pub struct Application {
    pub id: String,
    pub name: String,
    pub website: Option<String>,
    pub scopes: Vec<String>,
    pub redirect_uris: Vec<String>,
    pub created_at: Option<String>,
}

/// An application as its own page has it, with what a program signs in with.
#[derive(Debug, Serialize)]
pub struct ApplicationWithSecrets {
    #[serde(flatten)]
    pub application: Application,
    pub client_id: String,
    pub client_secret: String,
    /// The owner's own token for it (`User#token_for_app`).
    pub access_token: String,
}

impl From<&Row> for Application {
    fn from(row: &Row) -> Self {
        Self {
            id: row.id.to_string(),
            name: row.name.clone(),
            website: row.website.clone().filter(|w| !w.is_empty()),
            scopes: row.scopes.split_whitespace().map(str::to_owned).collect(),
            redirect_uris: row
                .redirect_uri
                .split_whitespace()
                .map(str::to_owned)
                .collect(),
            created_at: row.created_at.map(timestamp),
        }
    }
}

/// `application_params`. Updating, what is left out stays as it is.
#[derive(Debug, Deserialize)]
pub struct ApplicationForm {
    pub name: Option<String>,
    pub website: Option<String>,
    pub redirect_uris: Option<Vec<String>>,
    pub scopes: Option<Vec<String>>,
}

/// What a form makes of an application, validated.
struct Attributes {
    name: String,
    website: Option<String>,
    redirect_uri: String,
    scopes: String,
}

impl ApplicationForm {
    fn attributes(self, current: Option<&Row>) -> AppResult<Attributes> {
        let name = self
            .name
            .or_else(|| current.map(|c| c.name.clone()))
            .unwrap_or_default();
        let website = self
            .website
            .or_else(|| current.and_then(|c| c.website.clone()))
            .filter(|w| !w.is_empty());
        let redirect_uri = match self.redirect_uris {
            Some(uris) => uris.join("\n"),
            None => current.map(|c| c.redirect_uri.clone()).unwrap_or_default(),
        };
        let scopes = match self.scopes {
            // `Scopes#to_s`: each scope once, in the order given.
            Some(scopes) => {
                let mut once: Vec<&str> = Vec::new();
                for scope in scopes.iter().flat_map(|s| s.split_whitespace()) {
                    if !once.contains(&scope) {
                        once.push(scope);
                    }
                }
                once.join(" ")
            }
            None => current.map(|c| c.scopes.clone()).unwrap_or_default(),
        };
        let errors = application_errors(
            &name,
            &redirect_uri,
            &scopes,
            website.as_deref().unwrap_or(""),
        );
        if !errors.is_empty() {
            return Err(AppError::Unprocessable(format!(
                "Validation failed: {}",
                errors.join(", ")
            )));
        }
        Ok(Attributes {
            name,
            website,
            redirect_uri,
            scopes,
        })
    }
}

/// `current_user.applications.find(params[:id])`, locked, so that two
/// requests at once do not each make it a token.
async fn find(conn: &mut PgConnection, id: i64, user_id: i64) -> AppResult<Row> {
    sqlx::query_as::<_, Row>(
        "SELECT id, name, website, scopes, redirect_uri, uid, secret, created_at FROM oauth_applications
         WHERE id = $1 AND owner_type = 'User' AND owner_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(conn)
    .await?
    .ok_or(AppError::NotFound)
}

/// The application with `User#token_for_app`: the owner's live token with the
/// application's scopes, or a new one.
async fn with_token(
    conn: &mut PgConnection,
    row: &Row,
    user_id: i64,
) -> AppResult<ApplicationWithSecrets> {
    let (access_token, _, _) =
        find_or_create_token(conn, row.id, Some(user_id), &row.scopes).await?;
    Ok(ApplicationWithSecrets {
        application: row.into(),
        client_id: row.uid.clone(),
        client_secret: row.secret.clone(),
        access_token,
    })
}

/// Every token the owner has for the application deleted, so that none given
/// out before still works. Their push subscriptions go with them (the foreign
/// key cascades); the caller closes their streams once this is committed.
async fn delete_own_tokens(
    conn: &mut PgConnection,
    id: i64,
    user_id: i64,
) -> sqlx::Result<Vec<i64>> {
    sqlx::query_scalar(
        "DELETE FROM oauth_access_tokens
         WHERE application_id = $1 AND resource_owner_id = $2 RETURNING id",
    )
    .bind(id)
    .bind(user_id)
    .fetch_all(conn)
    .await
}

/// GET /api/eunha/v1/applications
///
/// `Settings::ApplicationsController#index`, newest first.
pub async fn list_applications(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<Application>>> {
    let (_, user_id) = signed_in_to_web_app(&state, auth, "read:accounts").await?;
    let rows = sqlx::query_as::<_, Row>(
        "SELECT id, name, website, scopes, redirect_uri, uid, secret, created_at FROM oauth_applications
         WHERE owner_type = 'User' AND owner_id = $1 ORDER BY id DESC",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.iter().map(Application::from).collect()))
}

/// POST /api/eunha/v1/applications
///
/// `Settings::ApplicationsController#create`.
pub async fn create_application(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Json(form): Json<ApplicationForm>,
) -> AppResult<Json<ApplicationWithSecrets>> {
    let (_, user_id) = signed_in_to_web_app(&state, auth, "write:accounts").await?;
    let new = form.attributes(None)?;
    let mut tx = state.db.begin().await?;
    let row = sqlx::query_as::<_, Row>(
        "INSERT INTO oauth_applications
           (name, uid, secret, redirect_uri, scopes, website, owner_type, owner_id,
            created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'User', $7, now(), now())
         RETURNING id, name, website, scopes, redirect_uri, uid, secret, created_at",
    )
    .bind(new.name)
    .bind(generate_token(32))
    .bind(generate_token(64))
    .bind(new.redirect_uri)
    .bind(new.scopes)
    .bind(new.website)
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;
    let application = with_token(&mut tx, &row, user_id).await?;
    tx.commit().await?;
    Ok(Json(application))
}

/// GET /api/eunha/v1/applications/:id
///
/// `Settings::ApplicationsController#show`.
pub async fn show_application(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Path(id): Path<i64>,
) -> AppResult<Json<ApplicationWithSecrets>> {
    let (_, user_id) = signed_in_to_web_app(&state, auth, "read:accounts").await?;
    let mut tx = state.db.begin().await?;
    let row = find(&mut tx, id, user_id).await?;
    let application = with_token(&mut tx, &row, user_id).await?;
    tx.commit().await?;
    Ok(Json(application))
}

/// PUT /api/eunha/v1/applications/:id
///
/// `Settings::ApplicationsController#update`: other scopes make the owner's
/// token anew, as a token keeps the scopes it was made with.
pub async fn update_application(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Path(id): Path<i64>,
    Json(form): Json<ApplicationForm>,
) -> AppResult<Json<ApplicationWithSecrets>> {
    let (_, user_id) = signed_in_to_web_app(&state, auth, "write:accounts").await?;
    let mut tx = state.db.begin().await?;
    let current = find(&mut tx, id, user_id).await?;
    let new = form.attributes(Some(&current))?;
    let row = sqlx::query_as::<_, Row>(
        "UPDATE oauth_applications
         SET name = $2, redirect_uri = $3, scopes = $4, website = $5, updated_at = now()
         WHERE id = $1 RETURNING id, name, website, scopes, redirect_uri, uid, secret, created_at",
    )
    .bind(id)
    .bind(new.name)
    .bind(new.redirect_uri)
    .bind(new.scopes)
    .bind(new.website)
    .fetch_one(&mut *tx)
    .await?;
    let gone = if scope_set(&row.scopes) == scope_set(&current.scopes) {
        Vec::new()
    } else {
        delete_own_tokens(&mut tx, id, user_id).await?
    };
    let application = with_token(&mut tx, &row, user_id).await?;
    tx.commit().await?;
    crate::auth::sessions::kill_streams(&state, gone).await;
    Ok(Json(application))
}

/// DELETE /api/eunha/v1/applications/:id
///
/// `Settings::ApplicationsController#destroy`: everyone's tokens and grants
/// for it go too (the foreign keys cascade), and their streams are closed.
pub async fn delete_application(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Path(id): Path<i64>,
) -> AppResult<Json<serde_json::Value>> {
    let (_, user_id) = signed_in_to_web_app(&state, auth, "write:accounts").await?;
    let mut tx = state.db.begin().await?;
    find(&mut tx, id, user_id).await?;
    let tokens: Vec<i64> = sqlx::query_scalar(
        "DELETE FROM oauth_access_tokens WHERE application_id = $1 RETURNING id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM oauth_applications WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    crate::auth::sessions::kill_streams(&state, tokens).await;
    Ok(Json(serde_json::json!({})))
}

/// POST /api/eunha/v1/applications/:id/regenerate
///
/// `Settings::ApplicationsController#regenerate`.
pub async fn regenerate_token(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Path(id): Path<i64>,
) -> AppResult<Json<ApplicationWithSecrets>> {
    let (_, user_id) = signed_in_to_web_app(&state, auth, "write:accounts").await?;
    let mut tx = state.db.begin().await?;
    let row = find(&mut tx, id, user_id).await?;
    let gone = delete_own_tokens(&mut tx, id, user_id).await?;
    let application = with_token(&mut tx, &row, user_id).await?;
    tx.commit().await?;
    crate::auth::sessions::kill_streams(&state, gone).await;
    Ok(Json(application))
}
