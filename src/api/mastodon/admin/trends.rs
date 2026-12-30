//! `Api::V1::Admin::Trends::{Tags,Statuses,Links}Controller` and
//! `Links::PreviewCardProvidersController`: trends as moderators review them.
//!
//! Mastodon: app/controllers/api/v1/admin/trends/
//! Mastodon: app/serializers/rest/admin/trends/

use axum::{
    extract::{Extension, Path},
    http::{HeaderMap, Uri},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use super::super::trends::TrendParams;
use super::{perm, PageParams};
use crate::{
    db::lookup,
    error::{AppError, AppResult},
    http::extractors::Params,
    http::middleware::{AuthenticatedUser, ResolvedInstance},
    moderation::role,
    state::AppState,
};

/// `current_user&.can?(:manage_taxonomies)`: staff see every trending item,
/// awaiting review or not, and what a reviewer needs; anyone else gets the
/// public list.
async fn reviewer(state: &AppState, auth: &AuthenticatedUser) -> AppResult<bool> {
    Ok(role::acting(&state.db, auth.account_id)
        .await?
        .can(&[perm::MANAGE_TAXONOMIES]))
}

fn merge(entity: impl serde::Serialize, extra: Value) -> Value {
    let mut value = serde_json::to_value(entity).unwrap_or(Value::Null);
    if let (Value::Object(map), Value::Object(extra)) = (&mut value, extra) {
        map.extend(extra);
    }
    value
}

// ── GET /api/v1/admin/trends/tags ─────────────────────────────────────────

pub async fn admin_trending_tags(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    axum::extract::Query(params): axum::extract::Query<TrendParams>,
    headers: axum::http::HeaderMap,
) -> AppResult<Json<Vec<Value>>> {
    auth.require_scope("admin:read")?;
    let staff = reviewer(&state, &auth).await?;
    if !staff && !crate::settings::boolean(&state, "trends").await {
        return Ok(Json(vec![]));
    }
    // Staff get the whole `Trends::Query`; anyone else the public one,
    // in their languages first.
    let languages = if staff {
        vec![]
    } else {
        crate::trends::preferred_languages(&state, Some(auth.account_id), &headers).await
    };
    let limit = params.limit(super::super::trends::DEFAULT_TAGS_LIMIT);
    let offset = params.offset();
    let rows = super::super::trends::tags_query(
        &state,
        instance.web_domain(),
        limit,
        offset,
        Some(auth.account_id),
        staff,
        &languages,
    )
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|(tag, review)| {
                if staff {
                    // `REST::Admin::TagSerializer`.
                    merge(
                        tag,
                        json!({
                            "trendable": review.trendable,
                            "usable": review.usable,
                            "requires_review": review.requires_review,
                            "listable": review.listable,
                        }),
                    )
                } else {
                    merge(tag, json!({}))
                }
            })
            .collect(),
    ))
}

/// The `REST::Admin::TagSerializer` of one tag.
async fn admin_tag(state: &AppState, domain: &str, id: i64) -> AppResult<Value> {
    let policy = crate::tags::generic::Policy::load(state).await;

    #[derive(sqlx::FromRow)]
    struct Row {
        id: i64,
        name: String,
        trendable: Option<bool>,
        usable: bool,
        listable: bool,
        requires_review: bool,
    }
    let r: Row = sqlx::query_as(
        "SELECT id, name, trendable, COALESCE(usable, true) AS usable,
                COALESCE(listable, true) AS listable, (reviewed_at IS NULL) AS requires_review
         FROM tags WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&state.db)
    .await?;
    let history = super::super::tags::fetch_tags_histories(state, &[id])
        .await
        .remove(&id)
        .unwrap_or_default();
    Ok(json!({
        "id": r.id.to_string(),
        "name": r.name,
        "url": crate::formatter::text::tag_url(domain, &r.name),
        "history": history,
        "trendable": policy.trendable(&r.name, r.trendable),
        "usable": r.usable,
        "requires_review": r.requires_review,
        "listable": r.listable,
    }))
}

async fn review_tag(
    state: &AppState,
    domain: &str,
    auth: &AuthenticatedUser,
    id: i64,
    trendable: bool,
) -> AppResult<Json<Value>> {
    auth.require_scope("admin:write")?;
    // `authorize :tag, :review?`
    super::require_permission(state, auth.account_id, perm::MANAGE_TAXONOMIES).await?;
    let updated = sqlx::query!(
        "UPDATE tags SET trendable = $2, reviewed_at = now(), updated_at = now() WHERE id = $1",
        id,
        trendable
    )
    .execute(&state.db)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    // Kept from trending is not promoted.
    if !trendable {
        crate::trends::demote_tag(state, id).await?;
    }
    // `Tag`'s `update_index('tags', :self)`.
    crate::search::elasticsearch::indexing::tags(state, &[id]).await;
    Ok(Json(admin_tag(state, domain, id).await?))
}

pub async fn admin_approve_trending_tag(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_tag(&state, instance.web_domain(), &auth, id, true).await
}

pub async fn admin_reject_trending_tag(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_tag(&state, instance.web_domain(), &auth, id, false).await
}

// ── GET /api/v1/admin/trends/statuses ─────────────────────────────────────

pub async fn admin_trending_statuses(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    axum::extract::Query(params): axum::extract::Query<TrendParams>,
    headers: axum::http::HeaderMap,
) -> AppResult<Json<Vec<Value>>> {
    auth.require_scope("admin:read")?;
    let staff = reviewer(&state, &auth).await?;
    if !staff && !crate::settings::boolean(&state, "trends").await {
        return Ok(Json(vec![]));
    }
    // Staff get the whole `Trends::Query`; anyone else the public one,
    // in their languages first.
    let languages = if staff {
        vec![]
    } else {
        crate::trends::preferred_languages(&state, Some(auth.account_id), &headers).await
    };
    let limit = params.limit(super::super::trends::DEFAULT_STATUSES_LIMIT);
    let offset = params.offset();
    let rows = super::super::trends::statuses_query(
        &state,
        limit,
        offset,
        Some(auth.account_id),
        staff,
        &languages,
    )
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|(status, pending)| {
                if staff {
                    // `REST::Admin::Trends::StatusSerializer`.
                    merge(status, json!({ "requires_review": pending }))
                } else {
                    merge(status, json!({}))
                }
            })
            .collect(),
    ))
}

async fn review_status(
    state: &AppState,
    auth: &AuthenticatedUser,
    id: i64,
    trendable: bool,
) -> AppResult<Json<Value>> {
    auth.require_scope("admin:write")?;
    // `authorize [:admin, :status], :review?` (`manage_taxonomies`).
    super::require_permission(state, auth.account_id, perm::MANAGE_TAXONOMIES).await?;
    let updated = sqlx::query!(
        "UPDATE statuses SET trendable = $2, updated_at = now() WHERE id = $1",
        id,
        trendable
    )
    .execute(&state.db)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    let s = lookup::status_or_discarded(&state.db, id)
        .await?
        .ok_or(sqlx::Error::RowNotFound)?;
    let account = lookup::existing_account(&state.db, s.account_id).await?;
    // Rendered for the reviewer, the controller's `current_user`.
    let status =
        crate::entities::statuses::serialize_status_for_viewer(state, &s, auth.account_id).await?;
    let pending = s.trendable.is_none() && account.reviewed_at.is_none();
    Ok(Json(merge(status, json!({ "requires_review": pending }))))
}

pub async fn admin_approve_trending_status(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_status(&state, &auth, id, true).await
}

pub async fn admin_reject_trending_status(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_status(&state, &auth, id, false).await
}

// ── GET /api/v1/admin/trends/links ────────────────────────────────────────

pub async fn admin_trending_links(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    axum::extract::Query(params): axum::extract::Query<TrendParams>,
    headers: axum::http::HeaderMap,
) -> AppResult<Json<Vec<Value>>> {
    auth.require_scope("admin:read")?;
    let staff = reviewer(&state, &auth).await?;
    if !staff && !crate::settings::boolean(&state, "trends").await {
        return Ok(Json(vec![]));
    }
    // Staff get the whole `Trends::Query`; anyone else the public one,
    // in their languages first.
    let languages = if staff {
        vec![]
    } else {
        crate::trends::preferred_languages(&state, Some(auth.account_id), &headers).await
    };
    let limit = params.limit(super::super::trends::DEFAULT_LINKS_LIMIT);
    let offset = params.offset();
    let rows = super::super::trends::links_query(
        &state,
        limit,
        offset,
        staff,
        &languages,
        Some(auth.account_id),
    )
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|(card, id, pending)| {
                if staff {
                    // `REST::Admin::Trends::LinkSerializer`, whose `id` is
                    // the card's as it is, a number.
                    merge(card, json!({ "id": id, "requires_review": pending }))
                } else {
                    merge(card, json!({}))
                }
            })
            .collect(),
    ))
}

async fn review_link(
    state: &AppState,
    auth: &AuthenticatedUser,
    id: i64,
    trendable: bool,
) -> AppResult<Json<Value>> {
    auth.require_scope("admin:write")?;
    // `authorize :preview_card, :review?`
    super::require_permission(state, auth.account_id, perm::MANAGE_TAXONOMIES).await?;
    sqlx::query_scalar!(
        "UPDATE preview_cards SET trendable = $2, updated_at = now() WHERE id = $1 RETURNING id",
        id,
        trendable
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let mut card = crate::entities::preview_cards::by_ids(state, &[id], Some(auth.account_id))
        .await?
        .remove(&id)
        .ok_or(AppError::NotFound)?;
    card.history = Some(
        crate::moderation::history::days(state, "links", id)
            .await
            .into_iter()
            .map(|d| crate::entities::types::TagHistory {
                day: d.day.to_string(),
                uses: d.uses.to_string(),
                accounts: d.accounts.to_string(),
            })
            .collect(),
    );
    // Once a card has its own say, it no longer waits on its provider.
    Ok(Json(merge(
        card,
        json!({ "id": id, "requires_review": false }),
    )))
}

pub async fn admin_approve_trending_link(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_link(&state, &auth, id, true).await
}

pub async fn admin_reject_trending_link(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_link(&state, &auth, id, false).await
}

// ── /api/v1/admin/trends/links/publishers ─────────────────────────────────

struct ProviderRow {
    id: i64,
    domain: String,
    trendable: Option<bool>,
    reviewed_at: Option<chrono::NaiveDateTime>,
    requested_review_at: Option<chrono::NaiveDateTime>,
}

/// `REST::Admin::Trends::Links::PreviewCardProviderSerializer`.
fn provider_entity(r: ProviderRow) -> Value {
    json!({
        "id": r.id,
        "domain": r.domain,
        "trendable": r.trendable,
        "reviewed_at": r.reviewed_at.map(crate::entities::convert::mastodon_date),
        "requested_review_at": r.requested_review_at.map(crate::entities::convert::mastodon_date),
        "requires_review": r.reviewed_at.is_none(),
    })
}

pub async fn admin_list_publishers(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    uri: Uri,
    req_headers: HeaderMap,
    Params(p): Params<PageParams>,
) -> AppResult<Response> {
    auth.require_scope("admin:read")?;
    super::require_permission(&state, auth.account_id, perm::MANAGE_TAXONOMIES).await?;
    let mut rows = sqlx::query_as!(
        ProviderRow,
        r#"SELECT id, domain, trendable, reviewed_at, requested_review_at FROM preview_card_providers
           WHERE ($1::bigint IS NULL OR id < $1) AND ($2::bigint IS NULL OR id > $2)
             AND ($3::bigint IS NULL OR id > $3)
           ORDER BY CASE WHEN $3::bigint IS NULL THEN -id ELSE id END LIMIT $4"#,
        p.max_id.map(|i| i.0),
        p.since_id.map(|i| i.0),
        p.min_id.map(|i| i.0),
        p.limit(100, 200),
    )
    .fetch_all(&state.db)
    .await?;
    if p.min_id.is_some() {
        rows.reverse();
    }
    let first = rows.first().map(|r| r.id.to_string());
    let last = rows.last().map(|r| r.id.to_string());
    let headers =
        super::super::link_headers(&req_headers, &uri, first.as_deref().zip(last.as_deref()));
    let body: Vec<Value> = rows.into_iter().map(provider_entity).collect();
    Ok((headers, Json(body)).into_response())
}

async fn review_publisher(
    state: &AppState,
    auth: &AuthenticatedUser,
    id: i64,
    trendable: bool,
) -> AppResult<Json<Value>> {
    auth.require_scope("admin:write")?;
    super::require_permission(state, auth.account_id, perm::MANAGE_TAXONOMIES).await?;
    let row = sqlx::query_as!(
        ProviderRow,
        r#"UPDATE preview_card_providers SET trendable = $2, reviewed_at = now(), updated_at = now()
           WHERE id = $1
           RETURNING id, domain, trendable, reviewed_at, requested_review_at"#,
        id,
        trendable
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(Json(provider_entity(row)))
}

pub async fn admin_approve_publisher(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_publisher(&state, &auth, id, true).await
}

pub async fn admin_reject_publisher(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Value>> {
    review_publisher(&state, &auth, id, false).await
}
