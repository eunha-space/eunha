//! Mutes and blocks: mute/unmute (with optional notification muting and
//! duration), block/unblock (with follow teardown + federation), and the
//! `/blocks` and `/mutes` list endpoints.
//!
//! Mastodon: app/controllers/api/v1/accounts_controller.rb
//! Mastodon: app/controllers/api/v1/blocks_controller.rb
//! Mastodon: app/controllers/api/v1/mutes_controller.rb
//! Mastodon: app/services/mute_service.rb, app/services/unmute_service.rb
//! Mastodon: app/services/block_service.rb, app/services/unblock_service.rb
//! Mastodon: app/services/after_block_service.rb, app/workers/block_worker.rb
//! Mastodon: app/workers/mute_worker.rb, app/workers/delete_mute_worker.rb
//! Mastodon: app/serializers/rest/muted_account_serializer.rb

use super::*;
use crate::accounts::mutes_blocks::block;
use crate::accounts::mutes_blocks::mute;
use crate::accounts::mutes_blocks::unblock;
use crate::accounts::mutes_blocks::unmute;
use crate::db::lookup;

// ── POST /api/v1/accounts/:id/mute ────────────────────────────────────────

#[derive(Debug, Deserialize, Default)]
pub struct MuteParams {
    /// Whether to also mute notifications from this account (default true).
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    pub notifications: Option<bool>,
    /// Mute duration in seconds; 0 or absent means indefinite.
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_int")]
    pub duration: Option<i64>,
}

pub async fn mute_account(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::extractors::Params(params): crate::extractors::Params<MuteParams>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:mutes")?;
    find_visible_account(&state, target_id).await?;
    // Mastodon MuteService: muting yourself is a no-op.
    if auth.account_id == target_id {
        return build_relationship(&state, auth.account_id, target_id)
            .await
            .map(Json);
    }
    let hide_notifications = params.notifications.unwrap_or(true);
    mute(
        &state,
        auth.account_id,
        target_id,
        hide_notifications,
        params.duration.unwrap_or(0),
    )
    .await?;

    build_relationship(&state, auth.account_id, target_id)
        .await
        .map(Json)
}

// ── POST /api/v1/accounts/:id/unmute ──────────────────────────────────────

pub async fn unmute_account(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:mutes")?;
    find_visible_account(&state, target_id).await?;
    unmute(&state, auth.account_id, target_id).await?;
    build_relationship(&state, auth.account_id, target_id)
        .await
        .map(Json)
}

// ── POST /api/v1/accounts/:id/block ───────────────────────────────────────

pub async fn block_account(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:blocks")?;
    find_visible_account(&state, target_id).await?;
    block(&state, auth.account_id, target_id).await?;
    build_relationship(&state, auth.account_id, target_id)
        .await
        .map(Json)
}

// ── POST /api/v1/accounts/:id/unblock ─────────────────────────────────────

pub async fn unblock_account(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:blocks")?;
    find_visible_account(&state, target_id).await?;
    unblock(&state, auth.account_id, target_id).await?;
    build_relationship(&state, auth.account_id, target_id)
        .await
        .map(Json)
}

// ── GET /api/v1/blocks ────────────────────────────────────────────────────

pub async fn get_blocks(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<PaginationParams>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:blocks")?;
    let limit = q.limit_clamped(40, 80);
    let max_id = q.max_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let since_id = q.since_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let min_id = q.min_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    // Paginate by block.id (matching Mastodon's Block.paginate_by_max_id)
    let rows = sqlx::query!(
        r#"SELECT b.id AS block_id, b.target_account_id FROM blocks b
           JOIN accounts a ON a.id = b.target_account_id AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
           WHERE b.account_id = $1
             AND ($2::bigint IS NULL OR b.id < $2)
             AND ($3::bigint IS NULL OR b.id > $3)
             AND ($5::bigint IS NULL OR b.id > $5)
           ORDER BY b.id DESC LIMIT $4"#,
        auth.account_id,
        max_id,
        since_id,
        limit,
        min_id,
    )
    .fetch_all(&state.db)
    .await?;

    let first_block_id = rows.first().map(|r| r.block_id.to_string());
    let last_block_id = rows.last().map(|r| r.block_id.to_string());
    let target_ids: Vec<i64> = rows.iter().map(|r| r.target_account_id).collect();

    let accounts = lookup::accounts(&state.db, &target_ids).await?;
    let account_map: std::collections::HashMap<i64, Account> =
        accounts.into_iter().map(|a| (a.id, a)).collect();
    let accounts_ordered: Vec<Account> = target_ids
        .iter()
        .filter_map(|id| account_map.get(id).cloned())
        .collect();

    let api_accounts = batch_accounts_to_api(&state, &accounts_ordered).await;
    let bounds = first_block_id.zip(last_block_id);
    let resp_headers = crate::api::mastodon::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((resp_headers, Json(api_accounts)))
}

// ── GET /api/v1/mutes ─────────────────────────────────────────────────────

pub async fn get_mutes(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<PaginationParams>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:mutes")?;
    let limit = q.limit_clamped(40, 80);
    let max_id = q.max_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let since_id = q.since_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let min_id = q.min_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    // Paginate by mute.id (matching Mastodon's Mute.paginate_by_max_id)
    let rows = sqlx::query!(
        r#"SELECT m.id AS mute_id, m.target_account_id, m.expires_at FROM mutes m
           JOIN accounts a ON a.id = m.target_account_id AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
           WHERE m.account_id = $1
             AND ($2::bigint IS NULL OR m.id < $2)
             AND ($3::bigint IS NULL OR m.id > $3)
             AND ($5::bigint IS NULL OR m.id > $5)
           ORDER BY m.id DESC LIMIT $4"#,
        auth.account_id,
        max_id,
        since_id,
        limit,
        min_id,
    )
    .fetch_all(&state.db)
    .await?;

    let first_mute_id = rows.first().map(|r| r.mute_id.to_string());
    let last_mute_id = rows.last().map(|r| r.mute_id.to_string());

    let mute_expiries: std::collections::HashMap<i64, Option<chrono::NaiveDateTime>> = rows
        .iter()
        .map(|r| (r.target_account_id, r.expires_at))
        .collect();
    let target_ids: Vec<i64> = rows.iter().map(|r| r.target_account_id).collect();

    let accounts = lookup::accounts(&state.db, &target_ids).await?;
    // Restore mute-ordered sequence
    let account_map: std::collections::HashMap<i64, Account> =
        accounts.into_iter().map(|a| (a.id, a)).collect();
    let accounts_ordered: Vec<Account> = target_ids
        .iter()
        .filter_map(|id| account_map.get(id).cloned())
        .collect();

    let mute_emojis_map = batch_account_emojis(&state, &accounts_ordered).await;
    let mute_roles_map = batch_account_roles(&state, &accounts_ordered).await;
    let api_accounts: Vec<ApiAccount> = accounts_ordered
        .iter()
        .map(|a| {
            let mut api = account_from_db(&state.urls, a);
            api.emojis = mute_emojis_map.get(&a.id).cloned().unwrap_or_default();
            api.set_roles(mute_roles_map.get(&a.id).cloned().unwrap_or_default());
            if let Some(expires_at) = mute_expiries.get(&a.id).and_then(|e| *e) {
                api.mute_expires_at = Some(crate::entities::convert::mastodon_date(expires_at));
            }
            api
        })
        .collect();
    let bounds = first_mute_id.zip(last_mute_id);
    let resp_headers = crate::api::mastodon::link_headers(
        &req_headers,
        &uri,
        bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str())),
    );
    Ok((resp_headers, Json(api_accounts)))
}
