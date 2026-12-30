//! Relationships: `/relationships`, follow/unfollow (with reblog/notify/
//! languages settings and federation), and the followers/following lists.
//!
//! Mastodon: app/controllers/api/v1/accounts_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/relationships_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/follower_accounts_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/following_accounts_controller.rb
//! Mastodon: app/services/follow_service.rb, app/services/unfollow_service.rb
//! Mastodon: app/serializers/rest/relationship_serializer.rb
//! Mastodon: app/presenters/account_relationships_presenter.rb

use super::*;
use crate::{
    accounts::relationships::{follow, unfollow, FollowOptions},
    db::lookup,
};

// ── GET /api/v1/accounts/relationships ────────────────────────────────────

pub async fn get_relationships(
    state: AppState,
    RawQuery(qs): RawQuery,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<Relationship>>> {
    auth.require_scope("read:follows")?;
    // serde_urlencoded treats id[]=v1&id[]=v2 as a duplicate field → 400.
    // Parse with form_urlencoded which correctly returns each pair separately.
    let pairs: Vec<(String, String)> =
        url::form_urlencoded::parse(qs.as_deref().unwrap_or("").as_bytes())
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();

    let with_suspended = pairs
        .iter()
        .any(|(k, v)| k == "with_suspended" && crate::http::extractors::rails::truthy(v));

    let mut ids: Vec<i64> = pairs
        .iter()
        .filter(|(k, _)| k == "id[]" || k == "id")
        .filter_map(|(_, v)| v.parse::<i64>().ok())
        .collect();

    if ids.is_empty() {
        return Ok(Json(vec![]));
    }

    // `Account.without_requested_deletion`, and `without_suspended` too
    // unless `with_suspended`.
    let available: Vec<i64> = sqlx::query_scalar!(
        "SELECT id FROM accounts WHERE id = ANY($1::bigint[]) AND (suspended_at IS NULL OR $2) AND requested_deletion_at IS NULL",
        &ids,
        with_suspended,
    )
    .fetch_all(&state.db)
    .await?;
    let allowed: std::collections::HashSet<i64> = available.into_iter().collect();
    ids.retain(|id| allowed.contains(id));

    if ids.is_empty() {
        return Ok(Json(vec![]));
    }
    let results = batch_build_relationships(&state, auth.account_id, &ids).await?;
    Ok(Json(results))
}

// ── POST /api/v1/accounts/:id/follow ──────────────────────────────────────

#[derive(Debug, Deserialize, Default)]
pub struct FollowParams {
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub reblogs: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub notify: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_strings"
    )]
    pub languages: Option<Vec<String>>,
    /// Where the follow was made from, for `FeatureUsageTracker`.
    #[serde(default, rename = "ref")]
    pub reference: Option<String>,
}

pub async fn follow_account(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(params): crate::http::extractors::Params<FollowParams>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:follows")?;
    if auth.account_id == target_id {
        return Err(AppError::Forbidden);
    }
    let requester = fetch_account(&state, auth.account_id).await?;
    let target = find_visible_account(&state, target_id).await?;
    follow(
        &state,
        &requester,
        &target,
        FollowOptions {
            reblogs: params.reblogs,
            notify: params.notify,
            languages: params.languages,
            ..Default::default()
        },
    )
    .await?;
    crate::monitoring::feature_usage::increment_follow(&state, params.reference.as_deref()).await;
    build_relationship(&state, auth.account_id, target_id)
        .await
        .map(Json)
}

// ── POST /api/v1/accounts/:id/unfollow ────────────────────────────────────

pub async fn unfollow_account(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:follows")?;
    find_visible_account(&state, target_id).await?;
    unfollow(&state, auth.account_id, target_id, false).await?;
    build_relationship(&state, auth.account_id, target_id)
        .await
        .map(Json)
}

pub async fn get_account_followers(
    state: AppState,
    Path(id): Path<i64>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<FollowersQuery>,
    viewer: Option<Extension<AuthenticatedUser>>,
) -> AppResult<impl IntoResponse> {
    let target = find_account(&state, id).await?;
    if target.is_unavailable() {
        return Ok((HeaderMap::new(), Json(Vec::<ApiAccount>::new())));
    }
    let viewer_id = viewer.map(|Extension(a)| a.account_id);
    // `hide_collections`, but from the account itself and, while it is
    // protected, its followers.
    if !crate::accounts::protected::shows_follows(&state.db, &target, viewer_id).await? {
        return Ok((HeaderMap::new(), Json(Vec::<ApiAccount>::new())));
    }
    // If target has blocked the viewer, return empty list
    if let Some(vid) = viewer_id {
        if vid != id {
            let blocked = sqlx::query_scalar!(
                "SELECT 1 FROM blocks WHERE account_id = $1 AND target_account_id = $2",
                id,
                vid,
            )
            .fetch_optional(&state.db)
            .await?
            .is_some();
            if blocked {
                return Ok((HeaderMap::new(), Json(Vec::<ApiAccount>::new())));
            }
        }
    }

    let limit = q.pagination.limit_clamped(40, 80);
    let max_id = q
        .pagination
        .max_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let since_id = q
        .pagination
        .since_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());

    // `Follow.paginate_by_max_id`: `max_id` and `since_id`, no `min_id`.
    let follow_rows = sqlx::query!(
        r#"SELECT f.id as follow_id, f.account_id FROM follows f
           JOIN accounts a ON a.id = f.account_id
           WHERE f.target_account_id = $1
             AND ($2::bigint IS NULL OR f.id < $2)
             AND ($3::bigint IS NULL OR f.id > $3)
             -- `not_excluded_by_account`, for a viewer other than the
             -- account itself.
             AND ($4::bigint IS NULL OR $4 = $1 OR NOT (
                 EXISTS (SELECT 1 FROM blocks b
                         WHERE (b.account_id = $4 AND b.target_account_id = a.id)
                            OR (b.account_id = a.id AND b.target_account_id = $4))
                 OR EXISTS (SELECT 1 FROM mutes
                            WHERE account_id = $4 AND target_account_id = a.id)
             ))
           ORDER BY f.id DESC LIMIT $5"#,
        id,
        max_id,
        since_id,
        viewer_id,
        limit,
    )
    .fetch_all(&state.db)
    .await?;

    let first_follow_id = follow_rows.first().map(|r| r.follow_id.to_string());
    let last_follow_id = follow_rows.last().map(|r| r.follow_id.to_string());
    let account_ids: Vec<i64> = follow_rows.iter().map(|r| r.account_id).collect();
    let account_map: std::collections::HashMap<i64, Account> = if account_ids.is_empty() {
        std::collections::HashMap::new()
    } else {
        lookup::accounts(&state.db, &account_ids)
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect()
    };
    // Preserve follow-id ordering
    let accounts: Vec<Account> = follow_rows
        .iter()
        .filter_map(|r| account_map.get(&r.account_id).cloned())
        .collect();

    let records_continue = follow_rows.len() as i64 == limit;
    let api_accounts = batch_accounts_to_api(&state, &accounts).await;
    let bounds = first_follow_id.zip(last_follow_id);
    let resp_headers = crate::api::mastodon::link_headers_continuing(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
        records_continue,
    );
    Ok((resp_headers, Json(api_accounts)))
}

// ── GET /api/v1/accounts/:id/following ────────────────────────────────────

pub async fn get_account_following(
    state: AppState,
    Path(id): Path<i64>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<FollowersQuery>,
    viewer: Option<Extension<AuthenticatedUser>>,
) -> AppResult<impl IntoResponse> {
    let target = find_account(&state, id).await?;
    if target.is_unavailable() {
        return Ok((HeaderMap::new(), Json(Vec::<ApiAccount>::new())));
    }
    let viewer_id = viewer.map(|Extension(a)| a.account_id);
    // `hide_collections`, but from the account itself and, while it is
    // protected, its followers.
    if !crate::accounts::protected::shows_follows(&state.db, &target, viewer_id).await? {
        return Ok((HeaderMap::new(), Json(Vec::<ApiAccount>::new())));
    }
    // If target has blocked the viewer, return empty list
    if let Some(vid) = viewer_id {
        if vid != id {
            let blocked = sqlx::query_scalar!(
                "SELECT 1 FROM blocks WHERE account_id = $1 AND target_account_id = $2",
                id,
                vid,
            )
            .fetch_optional(&state.db)
            .await?
            .is_some();
            if blocked {
                return Ok((HeaderMap::new(), Json(Vec::<ApiAccount>::new())));
            }
        }
    }

    let limit = q.pagination.limit_clamped(40, 80);
    let max_id = q
        .pagination
        .max_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let since_id = q
        .pagination
        .since_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());

    // `Follow.paginate_by_max_id`: `max_id` and `since_id`, no `min_id`.
    let follow_rows = sqlx::query!(
        r#"SELECT f.id as follow_id, f.target_account_id FROM follows f
           JOIN accounts a ON a.id = f.target_account_id
           WHERE f.account_id = $1
             AND ($2::bigint IS NULL OR f.id < $2)
             AND ($3::bigint IS NULL OR f.id > $3)
             -- `not_excluded_by_account`, for a viewer other than the
             -- account itself.
             AND ($4::bigint IS NULL OR $4 = $1 OR NOT (
                 EXISTS (SELECT 1 FROM blocks b
                         WHERE (b.account_id = $4 AND b.target_account_id = a.id)
                            OR (b.account_id = a.id AND b.target_account_id = $4))
                 OR EXISTS (SELECT 1 FROM mutes
                            WHERE account_id = $4 AND target_account_id = a.id)
             ))
           ORDER BY f.id DESC LIMIT $5"#,
        id,
        max_id,
        since_id,
        viewer_id,
        limit,
    )
    .fetch_all(&state.db)
    .await?;

    let first_follow_id = follow_rows.first().map(|r| r.follow_id.to_string());
    let last_follow_id = follow_rows.last().map(|r| r.follow_id.to_string());
    let account_ids: Vec<i64> = follow_rows.iter().map(|r| r.target_account_id).collect();
    let account_map: std::collections::HashMap<i64, Account> = if account_ids.is_empty() {
        std::collections::HashMap::new()
    } else {
        lookup::accounts(&state.db, &account_ids)
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect()
    };
    // Preserve follow-id ordering
    let accounts: Vec<Account> = follow_rows
        .iter()
        .filter_map(|r| account_map.get(&r.target_account_id).cloned())
        .collect();

    let records_continue = follow_rows.len() as i64 == limit;
    let api_accounts = batch_accounts_to_api(&state, &accounts).await;
    let bounds = first_follow_id.zip(last_follow_id);
    let resp_headers = crate::api::mastodon::link_headers_continuing(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
        records_continue,
    );
    Ok((resp_headers, Json(api_accounts)))
}
