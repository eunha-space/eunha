//! Domain blocks a user places: listing, blocking, unblocking, and
//! previewing what a block would sever.
//!
//! Mastodon: app/controllers/api/v1/domain_blocks_controller.rb
//! Mastodon: app/controllers/api/v1/domain_blocks/previews_controller.rb
//! Mastodon: app/serializers/rest/domain_block_preview_serializer.rb
//! Mastodon: app/services/after_block_domain_from_account_service.rb
//! Mastodon: app/workers/after_account_domain_block_worker.rb

use crate::{
    accounts::domain_blocks::block_domain_for,
    entities::types::PaginationParams,
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    state::AppState,
};
use axum::{
    extract::{Extension, Query},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

// ── GET /api/v1/domain_blocks ─────────────────────────────────────────────

pub async fn get_domain_blocks(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Query(q): Query<PaginationParams>,
    uri: Uri,
    req_headers: HeaderMap,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:blocks")?;
    let limit = q.limit_clamped(100, 200);
    let max_id = q.max_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let since_id = q.since_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let min_id = q.min_id.as_deref().and_then(|s| s.parse::<i64>().ok());

    let rows = sqlx::query!(
        r#"SELECT id, domain FROM account_domain_blocks
           WHERE account_id = $1
             AND ($2::bigint IS NULL OR id < $2)
             AND ($3::bigint IS NULL OR id > $3)
             AND ($4::bigint IS NULL OR id > $4)
           ORDER BY id DESC LIMIT $5"#,
        auth.account_id,
        max_id,
        since_id,
        min_id,
        limit,
    )
    .fetch_all(&state.db)
    .await?;

    let domains: Vec<String> = rows.iter().map(|r| r.domain.clone()).collect();

    let bounds = rows
        .first()
        .zip(rows.last())
        .map(|(n, o)| (n.id.to_string(), o.id.to_string()));
    let resp_headers = super::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );

    Ok((resp_headers, Json(domains)))
}

// ── POST /api/v1/domain_blocks ────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct DomainBlockForm {
    #[serde(default, deserialize_with = "crate::http::extractors::rails::string")]
    pub domain: String,
}

pub async fn block_domain(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<DomainBlockForm>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:blocks")?;
    // `AccountDomainBlock`: `DomainNormalizable`, then `validates :domain,
    // presence: true, domain: true` — a 422 from `find_or_create_by!`.
    use crate::federation::tag_manager::{compliant_domain, normalize_domain};
    let invalid = || AppError::Unprocessable("Validation failed: Domain is invalid".into());
    let domain = normalize_domain(&form.domain).map_err(|_| invalid())?;
    if domain.is_empty() {
        return Err(AppError::Unprocessable(
            "Validation failed: Domain can't be blank".into(),
        ));
    }
    if !compliant_domain(&domain) {
        return Err(invalid());
    }
    block_domain_for(&state, auth.account_id, &domain).await?;
    Ok(Json(serde_json::json!({})))
}

// ── GET /api/v1/domain_blocks/preview ────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct DomainPreviewQuery {
    pub domain: Option<String>,
}

pub async fn preview_domain_block(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Query(q): Query<DomainPreviewQuery>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:blocks")?;
    let domain = q.domain.as_deref().unwrap_or("").to_lowercase();

    let following_count = sqlx::query_scalar!(
        r#"SELECT COUNT(*) FROM follows f
           JOIN accounts a ON a.id = f.target_account_id
           WHERE f.account_id = $1 AND a.domain = $2"#,
        auth.account_id,
        domain,
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(0);

    let followers_count = sqlx::query_scalar!(
        r#"SELECT COUNT(*) FROM follows f
           JOIN accounts a ON a.id = f.account_id
           WHERE f.target_account_id = $1 AND a.domain = $2"#,
        auth.account_id,
        domain,
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(0);

    Ok(Json(serde_json::json!({
        "following_count": following_count,
        "followers_count": followers_count,
    })))
}

// ── DELETE /api/v1/domain_blocks ─────────────────────────────────────────

pub async fn unblock_domain(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<DomainBlockForm>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:blocks")?;
    sqlx::query!(
        "DELETE FROM account_domain_blocks WHERE account_id = $1 AND domain = $2",
        auth.account_id,
        form.domain.to_lowercase(),
    )
    .execute(&state.db)
    .await?;

    Ok(Json(serde_json::json!({})))
}
