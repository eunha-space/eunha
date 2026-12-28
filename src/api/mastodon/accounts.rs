//! Accounts: showing, looking up and listing accounts, their posts,
//! notes, featured tags, familiar followers and the directory, and rendering
//! them as `REST::AccountSerializer` does.
//!
//! Mastodon: app/controllers/api/v1/accounts_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/lookup_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/statuses_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/notes_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/featured_tags_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/lists_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/familiar_followers_controller.rb
//! Mastodon: app/controllers/api/v1/accounts/identity_proofs_controller.rb
//! Mastodon: app/controllers/api/v1/directories_controller.rb
//! Mastodon: app/serializers/rest/account_serializer.rb
//! Mastodon: app/lib/account_statuses_filter.rb
//! Mastodon: app/services/remove_from_followers_service.rb
//! Mastodon: app/controllers/settings/deletes_controller.rb
//! Mastodon: app/services/delete_account_service.rb

use axum::{
    extract::{Extension, Path, Query, RawQuery},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

use super::status_serialize::*;
use super::{
    convert::{account_from_db, status_from_db},
    types::{Account as ApiAccount, PaginationParams, Preferences, Relationship, SuggestionV2},
};
use crate::{
    db::models::Account,
    error::{AppError, AppResult},
    feed,
    middleware::{AuthenticatedUser, ResolvedInstance},
    push,
    state::AppState,
};

mod endorsements;
pub use endorsements::{endorse_account, get_endorsements, get_my_endorsements, unendorse_account};
mod search;
pub use search::search_accounts;
mod mutes_blocks;
pub use mutes_blocks::{
    block, block_account, get_blocks, get_mutes, mute, mute_account, queue_block_worker,
    queue_expiries as queue_mute_expiries, unblock, unblock_account, unmute, unmute_account,
    BlockWorker, DeleteMuteWorker, MuteWorker,
};
mod follow_requests;
pub use follow_requests::{
    authorize, authorize_follow, authorize_follow_request, get_follow_requests,
    reject_follow_request, AuthorizeFollowWorker, Authorized,
};
mod suggestions;
pub use suggestions::{dismiss_suggestion, get_suggestions, get_suggestions_v2};
mod aliases;
pub use aliases::{
    cancel_redirect, create_alias, create_redirect, delete_alias, list_aliases, move_account,
};
mod relationships;
pub use relationships::{
    follow, follow_account, get_account_followers, get_account_following, get_relationships,
    reject_follow, send_accept_follow, send_reject_follow, unfollow, unfollow_account,
    FollowOptions, FollowOutcome, MuteReblogsWorker,
};
mod credentials;
pub use credentials::{
    delete_profile_avatar, delete_profile_header, get_preferences, get_profile, patch_profile,
    update_credentials, verify_credentials,
};

/// Fetch highlighted roles for a local account.  Returns an empty vec for
/// remote accounts (they have no row in `users`).
pub(super) async fn fetch_account_roles(
    state: &AppState,
    account_id: i64,
) -> Vec<crate::api::mastodon::types::AccountRole> {
    let row = sqlx::query!(
        // Only highlighted roles are exposed publicly, matching Mastodon's
        // AccountSerializer#roles (`filter(&:highlighted?)`).
        r#"SELECT ur.id, ur.name, ur.color
           FROM users u
           JOIN user_roles ur ON ur.id = u.role_id
           WHERE u.account_id = $1 AND ur.highlighted"#,
        account_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    match row {
        Some(r) => vec![crate::api::mastodon::types::AccountRole {
            id: r.id.to_string(),
            name: r.name,
            color: r.color,
        }],
        None => vec![],
    }
}

/// Mastodon's `UserRole::EVERYONE_ROLE_ID`: the role every account has unless
/// given another, which Mastodon creates on demand if it is missing.
pub(super) const EVERYONE_ROLE_ID: i64 = -99;

/// Fetch the current role for a local account (used in `CredentialAccount`).
///
/// Mastodon's `User#role` falls back to `UserRole.everyone` rather than
/// returning nothing, so `verify_credentials` always carries a role and a
/// client can read its permissions without special-casing its absence.
///
/// The role named is the user's own, but `permissions` is the *computed* set —
/// `RoleSerializer` emits `computed_permissions`, which unions in the everyone
/// role. Without that an admin reads as unable to invite anyone: `invite_users`
/// lives on the everyone role, and upstream's Admin role does not repeat it.
pub async fn fetch_account_role(state: &AppState, account_id: i64) -> Option<super::types::Role> {
    let row = sqlx::query!(
        r#"SELECT ur.id, ur.name, ur.color, ur.highlighted, ur.collection_limit
           FROM users u
           JOIN user_roles ur ON ur.id = COALESCE(u.role_id, $2)
           WHERE u.account_id = $1"#,
        account_id,
        EVERYONE_ROLE_ID,
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()?;

    let (_, permissions) = super::admin::computed_permissions(state, account_id)
        .await
        .ok()?;

    Some(super::types::Role {
        id: row.id.to_string(),
        name: row.name,
        color: row.color,
        permissions: permissions.to_string(),
        highlighted: row.highlighted,
        collection_limit: row.collection_limit,
    })
}

// ── GET /api/v1/accounts/lookup ───────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct LookupQuery {
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_string"
    )]
    pub acct: Option<String>,
}

/// `Accounts::LookupController#show`: `ResolveAccountService` with
/// `skip_webfinger`, so only an account already known, never one fetched.
/// `@user` and `user@` this domain are local; an account on a domain
/// that may not federate (`domain_not_allowed?`) and one deleted are 404s.
pub async fn lookup_account(
    state: AppState,
    Query(q): Query<LookupQuery>,
) -> AppResult<Json<ApiAccount>> {
    // `process_options!`: stripped, a leading `@` removed, split on `@`.
    let acct = q.acct.unwrap_or_default();
    let acct = acct.trim();
    let acct = acct.strip_prefix('@').unwrap_or(acct);
    if acct.is_empty() {
        return Err(AppError::NotFound);
    }
    // Ruby's `split` drops the empty strings at the end.
    let mut parts: Vec<&str> = acct.split('@').collect();
    while parts.last() == Some(&"") {
        parts.pop();
    }
    let username = parts.first().copied().unwrap_or_default().to_owned();
    let domain = match parts.get(1).copied() {
        None => None,
        Some(d) if crate::search::is_local_domain(&state, d) => None,
        Some(d) => Some(
            crate::federation::tag_manager::normalize_domain(d).map_err(|_| AppError::NotFound)?,
        ),
    };
    if let Some(ref d) = domain {
        if crate::federation::moderation::domain_not_allowed(&state, d).await {
            return Err(AppError::NotFound);
        }
    }

    // `Account.find_remote(username, domain)`.
    let account = sqlx::query_as!(
        Account,
        r#"SELECT
             id, username, domain, public_key, created_at, updated_at, note, display_name, uri,
             url, avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
             header_file_name, header_content_type, header_file_size, header_updated_at,
             avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
             outbox_url, shared_inbox_url, followers_url, protocol, memorial,
             moved_to_account_id, featured_collection_url, fields, actor_type, discoverable,
             also_known_as, silenced_at, suspended_at, hide_collections,
             avatar_storage_schema_version, header_storage_schema_version, suspension_origin,
             sensitized_at, trendable, reviewed_at, requested_review_at, indexable,
             attribution_domains, following_url, id_scheme, feature_approval_policy,
             avatar_description, header_description, show_media, show_media_replies,
             show_featured, collections_url, requested_deletion_at
          FROM accounts
           WHERE lower(username) = lower($1)
             AND (CASE WHEN $2::text IS NULL THEN domain IS NULL ELSE lower(domain) = lower($2) END)
           ORDER BY id ASC
           LIMIT 1"#,
        username,
        domain,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    // `raise ActiveRecord::RecordNotFound if @account.deleted?`, the
    // instance actor aside.
    if account.is_deleted() && account.id != -99 {
        return Err(AppError::NotFound);
    }
    Ok(Json(render_account(&state, &account).await))
}

/// `REST::AccountSerializer` of one account, `moved` included.
pub(crate) async fn render_account(state: &AppState, account: &Account) -> ApiAccount {
    let mut api_account = account_from_db(&state.urls, account);
    api_account.emojis = fetch_account_emojis(state, account).await;
    api_account.set_roles(fetch_account_roles(state, account.id).await);
    apply_account_stats(state, &mut api_account, account.id).await;
    api_account.email_subscriptions = crate::email_subscriptions::serialized(state, account).await;
    if state.instance.translation.configured() {
        api_account.detected_language = crate::language_detection::of_profile(&api_account);
    }
    if let Some(moved_account_id) = account.moved_to_account_id {
        if let Ok(Some(moved)) = sqlx::query_as!(
            Account,
            "SELECT
             id, username, domain, public_key, created_at, updated_at, note, display_name, uri,
             url, avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
             header_file_name, header_content_type, header_file_size, header_updated_at,
             avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
             outbox_url, shared_inbox_url, followers_url, protocol, memorial,
             moved_to_account_id, featured_collection_url, fields, actor_type, discoverable,
             also_known_as, silenced_at, suspended_at, hide_collections,
             avatar_storage_schema_version, header_storage_schema_version, suspension_origin,
             sensitized_at, trendable, reviewed_at, requested_review_at, indexable,
             attribution_domains, following_url, id_scheme, feature_approval_policy,
             avatar_description, header_description, show_media, show_media_replies,
             show_featured, collections_url, requested_deletion_at
             FROM accounts WHERE id = $1 LIMIT 1",
            moved_account_id,
        )
        .fetch_optional(&state.db)
        .await
        {
            let mut moved_api = account_from_db(&state.urls, &moved);
            moved_api.emojis = fetch_account_emojis(state, &moved).await;
            moved_api.set_roles(fetch_account_roles(state, moved.id).await);
            apply_account_stats(state, &mut moved_api, moved.id).await;
            api_account.moved = Some(Box::new(moved_api));
        }
    }
    api_account
}

// ── GET /api/v1/accounts/:id ───────────────────────────────────────────────

pub async fn get_account(state: AppState, Path(id): Path<i64>) -> AppResult<Json<ApiAccount>> {
    let account = find_visible_account(&state, id).await?;
    Ok(Json(render_account(&state, &account).await))
}

/// `Account.without_requested_deletion.find(id)`, the `set_account` of
/// `AccountsController` and of the controllers under `Accounts::`: an
/// account whose deletion was asked for is a 404, like one that never was.
/// A suspended one is found, and is served as the blanked tombstone.
pub async fn find_account(state: &AppState, id: i64) -> AppResult<Account> {
    let account = fetch_account(state, id).await?;
    if account.is_deleted() {
        return Err(AppError::NotFound);
    }
    Ok(account)
}

/// [`find_account`], then `AccountsController`'s `check_account_approval`
/// and `check_account_confirmation`: a local account whose user is
/// unconfirmed, pending approval, or gone is a 404 too.
pub async fn find_visible_account(state: &AppState, id: i64) -> AppResult<Account> {
    let account = find_account(state, id).await?;
    if account.domain.is_none() {
        let approval_required = crate::settings::registrations_mode(state)
            .await
            .approval_required();
        let ok = sqlx::query_scalar!(
            r#"SELECT u.confirmed_at IS NOT NULL
                 AND (u.approved OR NOT $2) AS "ok!"
               FROM users u
               WHERE u.account_id = $1"#,
            account.id,
            approval_required,
        )
        .fetch_optional(&state.db)
        .await?;
        match ok {
            None | Some(false) => return Err(AppError::NotFound),
            _ => {}
        }
    }
    Ok(account)
}

// ── GET /api/v1/accounts/:id/statuses ─────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct StatusesQuery {
    #[serde(flatten)]
    pub pagination: PaginationParams,
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub only_media: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub exclude_replies: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub exclude_reblogs: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub exclude_direct: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub pinned: Option<bool>,
    /// Eunha's own: leaves out posts addressed to someone
    /// (`crate::leading_mention`), as `exclude_replies` does replies.
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub exclude_leading_mentions: Option<bool>,
    pub tagged: Option<String>,
}

pub async fn get_account_statuses(
    state: AppState,
    Path(id): Path<i64>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<StatusesQuery>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<impl IntoResponse> {
    let account = find_account(&state, id).await?;
    if account.is_unavailable() {
        return Ok((HeaderMap::new(), Json(Vec::<super::types::Status>::new())));
    }
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);

    // `AccountStatusesFilter#initial_scope`: no statuses for a viewer the
    // account blocks (`blocked?`), rather than an error.
    if let Some(vid) = viewer_id.filter(|&vid| vid != account.id) {
        let blocked = sqlx::query_scalar!(
            "SELECT 1 FROM blocks WHERE account_id = $1 AND target_account_id = $2",
            account.id,
            vid,
        )
        .fetch_optional(&state.db)
        .await?
        .is_some();
        if blocked {
            return Ok((HeaderMap::new(), Json(Vec::<super::types::Status>::new())));
        }
    }

    let is_self = viewer_id == Some(account.id);
    let is_follower = match viewer_id {
        Some(vid) if !is_self => sqlx::query_scalar!(
            "SELECT EXISTS(SELECT 1 FROM follows WHERE account_id = $1 AND target_account_id = $2)",
            vid,
            account.id,
        )
        .fetch_one(&state.db)
        .await?
        .unwrap_or(false),
        _ => false,
    };

    let limit = q.pagination.limit_clamped(20, 40);
    let parse_id = |s: &Option<String>| s.as_deref().and_then(|s| s.parse::<i64>().ok());
    let max_id = parse_id(&q.pagination.max_id);
    let since_id = parse_id(&q.pagination.since_id);
    let min_id = parse_id(&q.pagination.min_id);

    let pinned = q.pinned.unwrap_or(false);
    let only_media = q.only_media.unwrap_or(false);
    let exclude_replies = q.exclude_replies.unwrap_or(false);
    let exclude_reblogs = q.exclude_reblogs.unwrap_or(false);
    let exclude_direct = q.exclude_direct.unwrap_or(false);
    let exclude_leading_mentions = q.exclude_leading_mentions.unwrap_or(false);
    // `tagged?` is `params[:tagged].present?`; `Tag.find_normalized` of
    // a name that is no tag finds none.
    let tagged = q
        .tagged
        .as_deref()
        .filter(|t| !t.trim().is_empty())
        .map(crate::search::tags::normalize);
    // A member opening a remote profile has its latest posts read from its
    // outbox (`backfill-on-visit`).
    let reads_outbox =
        viewer_id.is_some() && account.domain.is_some() && !pinned && since_id.or(min_id).is_none();
    let backfill = match reads_outbox && max_id.is_none() {
        true => crate::federation::backfill::visited(&state, account.id).await,
        false => None,
    };
    // `reblogs_may_occur?`, which only `filtered_scope` asks.
    let filter_reblogs =
        viewer_id.is_some() && !is_self && !exclude_reblogs && !only_media && tagged.is_none();

    // `AccountStatusesFilter#results`, paginated as
    // `to_a_paginated_by_id`: `min_id` reorders by id, ascending; otherwise
    // newest first, after the pin's time when `pinned` reorders by it.
    let statuses = sqlx::query_as!(
        crate::db::models::Status,
        r#"SELECT
             statuses.id, statuses.uri, statuses.text, statuses.created_at, statuses.updated_at,
             statuses.in_reply_to_id, statuses.reblog_of_id, statuses.url, statuses.sensitive,
             statuses.visibility, statuses.spoiler_text, statuses.reply, statuses.language,
             statuses.conversation_id, statuses.local, statuses.account_id,
             statuses.application_id, statuses.in_reply_to_account_id, statuses.poll_id,
             statuses.deleted_at, statuses.edited_at, statuses.trendable,
             statuses.ordered_media_attachment_ids, statuses.fetched_replies_at,
             statuses.quote_approval_policy
          FROM statuses
           WHERE account_id = $1
             AND deleted_at IS NULL
             AND ($2::bigint IS NULL OR id < $2)
             AND ($3::bigint IS NULL OR $4::bigint IS NOT NULL OR id > $3)
             AND ($4::bigint IS NULL OR id > $4)
             -- `initial_scope`: the visibilities the viewer may see.
             AND (
               CASE
                 WHEN $5::bigint IS NULL THEN visibility IN (0, 1)
                 WHEN $6::boolean THEN NOT $8::boolean OR visibility IN (0, 1, 2)
                 ELSE visibility IN (0, 1)
                   OR ($7::boolean AND visibility = 2)
                   OR (
                     NOT $8::boolean
                     AND visibility <> 2
                     AND EXISTS (SELECT 1 FROM mentions
                                 WHERE status_id = statuses.id AND account_id = $5)
                   )
               END
             )
             -- `pinned_scope`.
             AND (NOT $9::boolean OR EXISTS (
               SELECT 1 FROM status_pins sp
               WHERE sp.status_id = statuses.id AND sp.account_id = $1
             ))
             -- `only_media_scope`: `without_empty_attachments`, and an
             -- attachment of the account's.
             AND (NOT $10::boolean OR (
               (ordered_media_attachment_ids IS NULL OR ordered_media_attachment_ids <> '{}')
               AND EXISTS (SELECT 1 FROM media_attachments m
                           WHERE m.status_id = statuses.id AND m.account_id = statuses.account_id)
             ))
             -- `no_replies_scope`: `without_replies`.
             AND (NOT $11::boolean OR reply = false OR in_reply_to_account_id = account_id)
             -- A post opening with someone else's mention (`crate::leading_mention`).
             AND NOT ($16::boolean AND NOT reply AND reblog_of_id IS NULL
                      AND eunha.opens_with_mention(left(statuses.text, 2048), $17::boolean)
                      AND EXISTS (SELECT 1 FROM mentions om
                                  WHERE om.status_id = statuses.id AND NOT om.silent
                                    AND om.account_id <> statuses.account_id))
             -- `no_reblogs_scope`.
             AND (NOT $12::boolean OR reblog_of_id IS NULL)
             -- `hashtag_scope`.
             AND ($13::text IS NULL OR EXISTS (
               SELECT 1 FROM statuses_tags st
               JOIN tags t ON t.id = st.tag_id
               WHERE st.status_id = statuses.id AND lower(t.name) = lower($13)
             ))
             -- `filtered_reblogs_scope`: a boost of an account the viewer
             -- excludes from timelines (blocks either way, mutes) or of a
             -- domain it blocks.
             AND (NOT $14::boolean OR reblog_of_id IS NULL OR EXISTS (
               SELECT 1 FROM statuses orig
               JOIN accounts oa ON oa.id = orig.account_id
               WHERE orig.id = statuses.reblog_of_id
                 AND orig.deleted_at IS NULL
                 AND (oa.domain IS NULL OR NOT EXISTS (
                   SELECT 1 FROM account_domain_blocks adb
                   WHERE adb.account_id = $5 AND adb.domain = oa.domain
                 ))
                 AND NOT EXISTS (
                   SELECT 1 FROM blocks b
                   WHERE (b.account_id = $5 AND b.target_account_id = oa.id)
                      OR (b.account_id = oa.id AND b.target_account_id = $5)
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM mutes mu
                   WHERE mu.account_id = $5 AND mu.target_account_id = oa.id
                 )
             ))
           ORDER BY
             CASE WHEN $4::bigint IS NOT NULL THEN id END ASC,
             CASE WHEN $4::bigint IS NULL AND $9::boolean THEN (
               SELECT sp.created_at FROM status_pins sp
               WHERE sp.status_id = statuses.id AND sp.account_id = $1
             ) END DESC,
             id DESC
           LIMIT $15"#,
        account.id,
        max_id,
        since_id,
        min_id,
        viewer_id,
        is_self,
        is_follower,
        exclude_direct,
        pinned,
        only_media,
        exclude_replies,
        exclude_reblogs,
        tagged,
        filter_reblogs,
        limit,
        exclude_leading_mentions,
        account.domain.is_none(),
    )
    .fetch_all(&state.db)
    .await?;
    // A `min_id` page reads newest first too.
    let statuses = crate::api::mastodon::timelines::newest_first(min_id, statuses);

    let filter_map = if let Some(vid) = viewer_id {
        super::timelines::compute_filter_results(&state.db, vid, &statuses).await
    } else {
        std::collections::HashMap::new()
    };

    let effective_ids: Vec<i64> = statuses
        .iter()
        .map(|s| s.reblog_of_id.unwrap_or(s.id))
        .collect();
    let ctxs = if let Some(vid) = viewer_id {
        super::statuses::batch_viewer_contexts(&state, vid, &effective_ids).await?
    } else {
        std::collections::HashMap::new()
    };

    let all_status_ids: Vec<i64> = statuses.iter().map(|s| s.id).collect();
    let media_map = batch_status_media(&state, &all_status_ids).await?;
    let reblog_map = batch_reblog_data(&state, &statuses).await?;
    let reblog_ids: Vec<i64> = reblog_map.values().map(|(rs, _, _)| rs.id).collect();
    let mut enrich_ids = all_status_ids.clone();
    enrich_ids.extend_from_slice(&reblog_ids);
    let StatusParts {
        tags: tags_map,
        mentions: mentions_map,
        polls: polls_map,
        cards: cards_map,
    } = batch_status_parts(&state, &enrich_ids, viewer_id).await?;
    let all_statuses_for_emoji: Vec<crate::db::models::Status> = statuses
        .iter()
        .cloned()
        .chain(reblog_map.values().map(|(rs, _, _)| rs.clone()))
        .collect();
    let emojis_map = batch_status_emojis(&state, &all_statuses_for_emoji).await?;

    let all_accounts_for_emoji: Vec<crate::db::models::Account> = {
        let mut seen = std::collections::HashSet::new();
        std::iter::once(&account)
            .chain(reblog_map.values().map(|(_, ra, _)| ra))
            .filter(|a| seen.insert(a.id))
            .cloned()
            .collect()
    };
    let account_emojis_map = batch_account_emojis(&state, &all_accounts_for_emoji).await;
    let statuses_roles_map = batch_account_roles(&state, &all_accounts_for_emoji).await;

    let mut result = Vec::with_capacity(statuses.len());
    for s in &statuses {
        let media = media_map.get(&s.id).cloned().unwrap_or_default();
        let reblog = reblog_map.get(&s.id).cloned();
        let effective_id = s.reblog_of_id.unwrap_or(s.id);
        let ctx = ctxs.get(&effective_id).cloned();
        let mentions = mentions_map.get(&s.id).cloned().unwrap_or_default();
        let rb_mentions = reblog
            .as_ref()
            .and_then(|(rs, _, _)| mentions_map.get(&rs.id))
            .cloned()
            .unwrap_or_default();
        let mut api = status_from_db(
            &state.urls,
            s,
            &account,
            media,
            reblog,
            ctx,
            &mentions,
            &rb_mentions,
        );
        api.account.emojis = account_emojis_map
            .get(&account.id)
            .cloned()
            .unwrap_or_default();
        api.account.set_roles(
            statuses_roles_map
                .get(&account.id)
                .cloned()
                .unwrap_or_default(),
        );
        api.tags = tags_map.get(&s.id).cloned().unwrap_or_default();
        api.mentions = mentions;
        api.emojis = emojis_map.get(&s.id).cloned().unwrap_or_default();
        api.poll = polls_map.get(&s.id).cloned();
        api.card = cards_map.get(&s.id).cloned();
        if let Some(ref mut rb) = api.reblog {
            let rid: i64 = rb.id.parse().unwrap_or(0);
            let rb_id: i64 = rb.account.id.parse().unwrap_or(0);
            rb.account.emojis = account_emojis_map.get(&rb_id).cloned().unwrap_or_default();
            rb.account
                .set_roles(statuses_roles_map.get(&rb_id).cloned().unwrap_or_default());
            rb.tags = tags_map.get(&rid).cloned().unwrap_or_default();
            rb.mentions = rb_mentions;
            rb.emojis = emojis_map.get(&rid).cloned().unwrap_or_default();
            rb.poll = polls_map.get(&rid).cloned();
            rb.card = cards_map.get(&rid).cloned();
        }
        if let Some(filter_json) = filter_map.get(&s.id) {
            if let Some(arr) = filter_json.as_array() {
                if !arr.is_empty() {
                    api.filtered = Some(arr.clone());
                }
            }
        }
        result.push(api);
    }
    hydrate_status_stats(&state, result.iter_mut(), viewer_id).await;

    let bounds = result
        .first()
        .zip(result.last())
        .map(|(n, o)| (n.id.as_str(), o.id.as_str()));
    let records_continue = result.len() as i64 == limit;
    let mut resp_headers =
        super::link_headers_continuing(&req_headers, &uri, bounds, records_continue);
    if reads_outbox {
        use crate::federation::backfill;
        let newest = statuses.first().map(|status| status.id);
        let reading = backfill::listed(&state, account.id, newest, backfill).await;
        if let Some(value) = reading.refresh.and_then(|value| value.parse().ok()) {
            resp_headers.insert(crate::async_refresh::HEADER, value);
        }
        if let Some(id) = reading.complete_to {
            resp_headers.insert(backfill::COMPLETE_TO_HEADER, id.into());
        }
    }
    Ok((resp_headers, Json(result)))
}

// ── GET /api/v1/accounts/:id/followers ────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct FollowersQuery {
    #[serde(flatten)]
    pub pagination: PaginationParams,
}

// ── GET /api/v1/accounts/search ───────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct AccountSearchQuery {
    pub q: Option<String>,
    pub limit: Option<String>,
    pub offset: Option<String>,
    pub resolve: Option<super::extractors::FlexBool>,
    pub following: Option<super::extractors::FlexBool>,
}

// ── Helpers ────────────────────────────────────────────────────────────────

pub async fn fetch_account(state: &AppState, id: i64) -> AppResult<Account> {
    sqlx::query_as!(
        Account,
        "SELECT
                              id, username, domain, public_key, created_at, updated_at, note,
                              display_name, uri, url, avatar_file_name, avatar_content_type,
                              avatar_file_size, avatar_updated_at, header_file_name,
                              header_content_type, header_file_size, header_updated_at,
                              avatar_remote_url, locked, header_remote_url, last_webfingered_at,
                              inbox_url, outbox_url, shared_inbox_url, followers_url, protocol,
                              memorial, moved_to_account_id, featured_collection_url, fields,
                              actor_type, discoverable, also_known_as, silenced_at,
                              suspended_at, hide_collections, avatar_storage_schema_version,
                              header_storage_schema_version, suspension_origin, sensitized_at,
                              trendable, reviewed_at, requested_review_at, indexable,
                              attribution_domains, following_url, id_scheme,
                              feature_approval_policy, avatar_description, header_description,
                              show_media, show_media_replies, show_featured, collections_url,
                              requested_deletion_at
                              FROM accounts WHERE id = $1",
        id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

async fn batch_build_relationships(
    state: &AppState,
    source_id: i64,
    target_ids: &[i64],
) -> AppResult<Vec<Relationship>> {
    struct FollowRow {
        show_reblogs: bool,
        notify: bool,
        languages: Option<Vec<String>>,
    }
    struct MuteRow {
        hide_notifications: bool,
        expires_at: Option<chrono::NaiveDateTime>,
    }

    // Accepted follows (outgoing)
    let follows_out = sqlx::query!(
        "SELECT target_account_id, show_reblogs, notify, languages FROM follows WHERE account_id = $1 AND target_account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?;
    let follows_out_map: std::collections::HashMap<i64, _> = follows_out
        .into_iter()
        .map(|r| {
            (
                r.target_account_id,
                FollowRow {
                    show_reblogs: r.show_reblogs,
                    notify: r.notify,
                    languages: r.languages.filter(|l| !l.is_empty()),
                },
            )
        })
        .collect();

    // Pending follow requests (outgoing)
    let follow_requests_out: std::collections::HashSet<i64> = sqlx::query_scalar!(
        "SELECT target_account_id FROM follow_requests WHERE account_id = $1 AND target_account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    // Accepted follows (incoming)
    let followed_by_set: std::collections::HashSet<i64> = sqlx::query_scalar!(
        "SELECT account_id FROM follows WHERE target_account_id = $1 AND account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    // Pending follow requests (incoming)
    let requested_by_set: std::collections::HashSet<i64> = sqlx::query_scalar!(
        "SELECT account_id FROM follow_requests WHERE target_account_id = $1 AND account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    let blocks_out: std::collections::HashSet<i64> = sqlx::query_scalar!(
        "SELECT target_account_id FROM blocks WHERE account_id = $1 AND target_account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    let blocks_in: std::collections::HashSet<i64> = sqlx::query_scalar!(
        "SELECT account_id FROM blocks WHERE target_account_id = $1 AND account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    let mutes = sqlx::query!(
        "SELECT target_account_id, hide_notifications, expires_at FROM mutes WHERE account_id = $1 AND target_account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?;
    let mutes_map: std::collections::HashMap<i64, MuteRow> = mutes
        .into_iter()
        .map(|r| {
            (
                r.target_account_id,
                MuteRow {
                    hide_notifications: r.hide_notifications,
                    expires_at: r.expires_at,
                },
            )
        })
        .collect();

    let target_domains: std::collections::HashMap<i64, Option<String>> = sqlx::query!(
        "SELECT id, domain FROM accounts WHERE id = ANY($1::bigint[])",
        target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|r| (r.id, r.domain))
    .collect();

    let domains_to_check: Vec<String> = target_domains.values().filter_map(|d| d.clone()).collect();
    let domain_blocked_set: std::collections::HashSet<String> = if domains_to_check.is_empty() {
        Default::default()
    } else {
        sqlx::query_scalar!(
            "SELECT domain FROM account_domain_blocks WHERE account_id = $1 AND domain = ANY($2)",
            source_id,
            &domains_to_check,
        )
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .collect()
    };

    let notes: std::collections::HashMap<i64, String> = sqlx::query!(
        "SELECT target_account_id, comment FROM account_notes WHERE account_id = $1 AND target_account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|r| (r.target_account_id, r.comment))
    .collect();

    let endorsed_set: std::collections::HashSet<i64> = sqlx::query_scalar!(
        "SELECT target_account_id FROM account_pins WHERE account_id = $1 AND target_account_id = ANY($2::bigint[])",
        source_id, target_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    let mut results = Vec::with_capacity(target_ids.len());
    for &target_id in target_ids {
        let follow = follows_out_map.get(&target_id);
        let mute = mutes_map.get(&target_id);
        let domain = target_domains.get(&target_id).and_then(|d| d.clone());
        let domain_blocking = domain.is_some_and(|d| domain_blocked_set.contains(&d));
        results.push(Relationship {
            id: target_id.to_string(),
            following: follow.is_some(),
            showing_reblogs: follow.is_some_and(|f| f.show_reblogs),
            notifying: follow.is_some_and(|f| f.notify),
            languages: follow.and_then(|f| f.languages.clone()),
            followed_by: followed_by_set.contains(&target_id),
            blocking: blocks_out.contains(&target_id),
            blocked_by: blocks_in.contains(&target_id),
            muting: mute.is_some(),
            muting_notifications: follow.is_none() && mute.is_some_and(|m| m.hide_notifications),
            muting_expires_at: mute
                .and_then(|m| m.expires_at)
                .map(super::convert::mastodon_date),
            requested: follow_requests_out.contains(&target_id),
            requested_by: requested_by_set.contains(&target_id),
            domain_blocking,
            endorsed: endorsed_set.contains(&target_id),
            note: notes.get(&target_id).cloned().unwrap_or_default(),
        });
    }
    Ok(results)
}

pub(super) async fn build_relationship(
    state: &AppState,
    source_id: i64,
    target_id: i64,
) -> AppResult<Relationship> {
    // Check accepted follow (source → target)
    let follow = sqlx::query!(
        "SELECT show_reblogs, notify, languages FROM follows WHERE account_id = $1 AND target_account_id = $2",
        source_id, target_id
    )
    .fetch_optional(&state.db)
    .await?;

    // Check pending follow request (source → target)
    let requested = sqlx::query!(
        "SELECT 1 as exists FROM follow_requests WHERE account_id = $1 AND target_account_id = $2",
        source_id,
        target_id
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();

    let followed_by = sqlx::query!(
        "SELECT 1 as exists FROM follows WHERE account_id = $1 AND target_account_id = $2",
        target_id,
        source_id
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();

    let blocking = sqlx::query!(
        "SELECT 1 as exists FROM blocks WHERE account_id = $1 AND target_account_id = $2",
        source_id,
        target_id
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();

    let blocked_by = sqlx::query!(
        "SELECT 1 as exists FROM blocks WHERE account_id = $1 AND target_account_id = $2",
        target_id,
        source_id
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();

    let requested_by = sqlx::query!(
        "SELECT 1 as exists FROM follow_requests WHERE account_id = $1 AND target_account_id = $2",
        target_id,
        source_id
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();

    let muting = sqlx::query!(
        "SELECT hide_notifications, expires_at FROM mutes WHERE account_id = $1 AND target_account_id = $2",
        source_id, target_id
    )
    .fetch_optional(&state.db)
    .await?;

    // Check if source has domain-blocked target's domain
    let target_domain = sqlx::query_scalar!("SELECT domain FROM accounts WHERE id = $1", target_id)
        .fetch_optional(&state.db)
        .await?
        .flatten();

    let domain_blocking = if let Some(domain) = target_domain {
        sqlx::query!(
            "SELECT 1 as exists FROM account_domain_blocks WHERE account_id = $1 AND domain = $2",
            source_id,
            domain
        )
        .fetch_optional(&state.db)
        .await?
        .is_some()
    } else {
        false
    };

    let note = sqlx::query_scalar!(
        "SELECT comment FROM account_notes WHERE account_id = $1 AND target_account_id = $2",
        source_id,
        target_id
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or_default();

    let showing_reblogs = follow.as_ref().is_some_and(|f| f.show_reblogs);
    let notifying = follow.as_ref().is_some_and(|f| f.notify);
    let languages = follow
        .as_ref()
        .and_then(|f| f.languages.clone().filter(|l| !l.is_empty()));
    let muting_expires_at = muting
        .as_ref()
        .and_then(|m| m.expires_at)
        .map(super::convert::mastodon_date);

    Ok(Relationship {
        id: target_id.to_string(),
        following: follow.is_some(),
        showing_reblogs,
        notifying,
        languages,
        followed_by,
        blocking,
        blocked_by,
        muting: muting.is_some(),
        muting_notifications: follow.is_none() && muting.is_some_and(|m| m.hide_notifications),
        muting_expires_at,
        requested,
        requested_by,
        domain_blocking,
        endorsed: sqlx::query!(
            "SELECT 1 AS e FROM account_pins WHERE account_id = $1 AND target_account_id = $2",
            source_id,
            target_id
        )
        .fetch_optional(&state.db)
        .await?
        .is_some(),
        note,
    })
}

#[derive(Debug, Deserialize)]
pub struct NoteForm {
    #[serde(default, deserialize_with = "super::extractors::rails::opt_string")]
    pub comment: Option<String>,
}

pub async fn set_account_note(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    super::extractors::Params(form): super::extractors::Params<NoteForm>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:accounts")?;
    find_account(&state, target_id).await?;
    let comment = form.comment.unwrap_or_default();
    // Mastodon AccountNote::COMMENT_SIZE_LIMIT.
    if comment.chars().count() > 2_000 {
        return Err(AppError::Unprocessable(
            "Validation failed: Comment is too long (maximum is 2000 characters)".into(),
        ));
    }
    if comment.trim().is_empty() {
        sqlx::query!(
            "DELETE FROM account_notes WHERE account_id = $1 AND target_account_id = $2",
            auth.account_id,
            target_id,
        )
        .execute(&state.db)
        .await?;
    } else {
        sqlx::query!(
            r#"INSERT INTO account_notes (account_id, target_account_id, comment, created_at, updated_at)
               VALUES ($1, $2, $3, now(), now())
               ON CONFLICT (account_id, target_account_id)
               DO UPDATE SET comment = EXCLUDED.comment, updated_at = now()"#,
            auth.account_id, target_id, comment,
        )
        .execute(&state.db)
        .await?;
    }

    build_relationship(&state, auth.account_id, target_id)
        .await
        .map(Json)
}

// ── POST /api/v1/accounts/:id/remove_from_followers ───────────────────────

/// `RemoveFromFollowersService`: the follow goes, with its notification,
/// and a remote follower is sent the `RejectFollowSerializer` of it.
pub async fn remove_from_followers(
    state: AppState,
    Path(requester_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Relationship>> {
    auth.require_scope("write:follows")?;
    find_visible_account(&state, requester_id).await?;
    let deleted = sqlx::query!(
        "DELETE FROM follows WHERE account_id = $1 AND target_account_id = $2 RETURNING id, uri",
        requester_id,
        auth.account_id,
    )
    .fetch_optional(&state.db)
    .await?;

    if let Some(follow) = deleted {
        // `has_one :notification, dependent: :destroy`.
        sqlx::query!(
            "DELETE FROM notifications WHERE activity_type = 'Follow' AND activity_id = $1",
            follow.id,
        )
        .execute(&state.db)
        .await?;
        // `AccountStat`'s `update_index('accounts', :account)`.
        crate::search::elasticsearch::indexing::accounts(&state, &[requester_id, auth.account_id])
            .await;
        crate::counters::on_follow_removed(&state, requester_id, auth.account_id).await?;

        let follower = fetch_account(&state, requester_id).await?;
        if follower.domain.is_some() && follower.is_activitypub() {
            let remover = fetch_account(&state, auth.account_id).await?;
            send_reject_follow(
                &state,
                &remover,
                &follower,
                Some(follow.id),
                follow.uri.as_deref(),
            )
            .await;
        }
    }

    build_relationship(&state, auth.account_id, requester_id)
        .await
        .map(Json)
}

// ── GET /api/v1/accounts/:id/featured_tags ───────────────────────────────

pub async fn get_account_featured_tags(
    state: AppState,
    Extension(crate::middleware::ResolvedInstance(instance)): Extension<
        crate::middleware::ResolvedInstance,
    >,
    Path(id): Path<i64>,
) -> AppResult<Json<Vec<super::types::FeaturedTag>>> {
    // `@account.unavailable? ? [] : @account.featured_tags`.
    if find_account(&state, id).await?.is_unavailable() {
        return Ok(Json(vec![]));
    }
    let domain = &instance.web_domain();
    let rows = sqlx::query!(
        r#"SELECT ft.id, t.name, ft.statuses_count, ft.last_status_at,
                  -- `FeaturedTag#display_name`
                  COALESCE(ft.name, t.display_name, t.name) AS "display_name!", a.username
           FROM featured_tags ft
           JOIN tags t ON t.id = ft.tag_id
           JOIN accounts a ON a.id = ft.account_id
           WHERE ft.account_id = $1
           ORDER BY ft.id"#,
        id,
    )
    .fetch_all(&state.db)
    .await?;
    let tags = rows
        .into_iter()
        .map(|r| {
            // `account_with_domain_url(object.account, "tagged/…")`, whose
            // `username_with_domain` is the account's `to_param`: its
            // username alone, a remote account's too.
            let url = crate::formatter::text::short_account_tag_url(domain, &r.username, &r.name);
            super::types::FeaturedTag {
                id: r.id.to_string(),
                name: r.display_name,
                url,
                statuses_count: r.statuses_count.to_string(),
                last_status_at: r.last_status_at.map(|t| t.format("%Y-%m-%d").to_string()),
            }
        })
        .collect();
    Ok(Json(tags))
}

// ── GET /api/v1/accounts/familiar_followers ──────────────────────────────

/// `FamiliarFollowersController#index`: for each of the accounts asked
/// about that exists and is not suspended (`Account.without_suspended`),
/// the accounts the viewer follows that follow it, unless it is a member here
/// who hides their collections. A remote account that hides its own is
/// answered for, unlike Mastodon's (`remote-familiar-followers` in
/// *divergences.toml*). An account the viewer follows that hides its own
/// collections is no intermediary (`FamiliarFollowersPresenter`).
pub async fn get_familiar_followers(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    RawQuery(qs): RawQuery,
) -> AppResult<Json<Vec<super::types::FamiliarFollowers>>> {
    auth.require_scope("read:follows")?;
    // `Array(params[:id]).map(&:to_i)`.
    let mut seen = std::collections::HashSet::new();
    let ids: Vec<i64> = url::form_urlencoded::parse(qs.as_deref().unwrap_or("").as_bytes())
        .filter(|(k, _)| k == "id[]" || k == "id")
        .map(|(_, v)| crate::search::ruby_to_i(&v))
        .filter(|id| seen.insert(*id))
        .collect();

    let targets = sqlx::query!(
        r#"SELECT id, (domain IS NULL AND COALESCE(hide_collections, false)) AS "hides!"
           FROM accounts
           WHERE id = ANY($1) AND suspended_at IS NULL AND requested_deletion_at IS NULL"#,
        &ids,
    )
    .fetch_all(&state.db)
    .await?;
    let targets: std::collections::HashMap<i64, bool> =
        targets.into_iter().map(|t| (t.id, t.hides)).collect();

    let mut result = Vec::with_capacity(targets.len());
    for target_id in ids.iter().filter(|id| targets.contains_key(id)) {
        let accounts = if targets[target_id] {
            Vec::new()
        } else {
            sqlx::query_as!(
                crate::db::models::Account,
                r#"SELECT
                     a.id, a.username, a.domain, a.public_key, a.created_at, a.updated_at,
                     a.note, a.display_name, a.uri, a.url, a.avatar_file_name,
                     a.avatar_content_type, a.avatar_file_size, a.avatar_updated_at,
                     a.header_file_name, a.header_content_type, a.header_file_size,
                     a.header_updated_at, a.avatar_remote_url, a.locked, a.header_remote_url,
                     a.last_webfingered_at, a.inbox_url, a.outbox_url, a.shared_inbox_url,
                     a.followers_url, a.protocol, a.memorial, a.moved_to_account_id,
                     a.featured_collection_url, a.fields, a.actor_type, a.discoverable,
                     a.also_known_as, a.silenced_at, a.suspended_at, a.hide_collections,
                     a.avatar_storage_schema_version, a.header_storage_schema_version,
                     a.suspension_origin, a.sensitized_at, a.trendable, a.reviewed_at,
                     a.requested_review_at, a.indexable, a.attribution_domains, a.following_url,
                     a.id_scheme, a.feature_approval_policy, a.avatar_description,
                     a.header_description, a.show_media, a.show_media_replies, a.show_featured,
                     a.collections_url, a.requested_deletion_at
                  FROM accounts a
                   JOIN follows f1 ON f1.account_id = a.id AND f1.target_account_id = $1
                   JOIN follows f2 ON f2.account_id = $2 AND f2.target_account_id = a.id
                   WHERE a.hide_collections IS NOT TRUE
                   ORDER BY f1.id"#,
                target_id,
                auth.account_id,
            )
            .fetch_all(&state.db)
            .await?
        };

        result.push(super::types::FamiliarFollowers {
            id: target_id.to_string(),
            accounts: batch_accounts_to_api(&state, &accounts).await,
        });
    }
    Ok(Json(result))
}

// ── GET /api/v1/directory ────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct DirectoryQuery {
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_int"
    )]
    pub offset: Option<i64>,
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_int"
    )]
    pub limit: Option<i64>,
    pub order: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub local: Option<bool>,
    /// Eunha's own: only accounts with a post of their own to read
    /// (`empty-accounts-not-suggested`), and none a moderator suppressed
    /// (`suppressed-from-every-source`).
    #[serde(
        default,
        deserialize_with = "crate::api::mastodon::extractors::rails::opt_bool"
    )]
    pub has_posts: Option<bool>,
}

/// `Api::V1::DirectoriesController#show`: `Account.discoverable` (local
/// accounts approved and confirmed, none suspended, silenced, moved or
/// undiscoverable), the most recently posting first or, with
/// `order=new`, the newest. `local` is false unless given, as
/// `truthy_param?` reads it. A signed-in viewer is not shown the accounts
/// it blocks, is blocked by or mutes, nor, beyond the local directory,
/// those of domains it blocks. With Eunha's `has_posts`, which the web client
/// asks with where it shows these people as suggestions, an account needs a
/// post of its own and not to be suppressed, as [`crate::suggestions`] has it.
pub async fn get_directory(
    state: AppState,
    Query(q): Query<DirectoryQuery>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<ApiAccount>>> {
    // `Api::V1::DirectoriesController#require_enabled!`.
    if !crate::settings::boolean(&state, "profile_directory").await {
        return Err(AppError::NotFound);
    }
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);
    // `limit_param(DEFAULT_ACCOUNTS_LIMIT)`.
    let limit = q.limit.map_or(40, |l| l.abs().min(80));
    let offset = q.offset.unwrap_or(0).max(0);
    let local_only = q.local.unwrap_or(false);
    let has_posts = q.has_posts.unwrap_or(false);
    // `account_order_scope`: `new`, or `active` (and absent); any other
    // order leaves the scope unordered.
    let order = match q.order.as_deref() {
        None | Some("active") => "active",
        Some("new") => "new",
        Some(_) => "",
    };

    let accounts = sqlx::query_as!(
        Account,
        r#"SELECT
             a.id, a.username, a.domain, a.public_key, a.created_at, a.updated_at, a.note,
             a.display_name, a.uri, a.url, a.avatar_file_name, a.avatar_content_type,
             a.avatar_file_size, a.avatar_updated_at, a.header_file_name, a.header_content_type,
             a.header_file_size, a.header_updated_at, a.avatar_remote_url, a.locked,
             a.header_remote_url, a.last_webfingered_at, a.inbox_url, a.outbox_url,
             a.shared_inbox_url, a.followers_url, a.protocol, a.memorial, a.moved_to_account_id,
             a.featured_collection_url, a.fields, a.actor_type, a.discoverable, a.also_known_as,
             a.silenced_at, a.suspended_at, a.hide_collections, a.avatar_storage_schema_version,
             a.header_storage_schema_version, a.suspension_origin, a.sensitized_at, a.trendable,
             a.reviewed_at, a.requested_review_at, a.indexable, a.attribution_domains,
             a.following_url, a.id_scheme, a.feature_approval_policy, a.avatar_description,
             a.header_description, a.show_media, a.show_media_replies, a.show_featured,
             a.collections_url, a.requested_deletion_at
          FROM accounts a
           JOIN account_stats st ON st.account_id = a.id
           LEFT JOIN users u ON u.account_id = a.id
           WHERE a.discoverable = true
             -- `without_unapproved`.
             AND (a.domain IS NOT NULL
                  OR (u.approved = true AND u.confirmed_at IS NOT NULL))
             -- `without_suspended`, `without_silenced`, unmoved.
             AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
             AND a.silenced_at IS NULL
             AND a.moved_to_account_id IS NULL
             AND (NOT $1::bool OR a.domain IS NULL)
             -- `not_excluded_by_account`.
             AND ($4::bigint IS NULL OR NOT (
               EXISTS (SELECT 1 FROM blocks b
                       WHERE (b.account_id = $4 AND b.target_account_id = a.id)
                          OR (b.account_id = a.id AND b.target_account_id = $4))
               OR EXISTS (SELECT 1 FROM mutes m
                          WHERE m.account_id = $4 AND m.target_account_id = a.id)
             ))
             -- `not_domain_blocked_by_account`, beyond the local directory.
             AND ($4::bigint IS NULL OR $1::bool OR a.domain IS NULL OR NOT EXISTS (
               SELECT 1 FROM account_domain_blocks adb
               WHERE adb.account_id = $4 AND adb.domain = a.domain
             ))
             -- `has_posts`: `crate::suggestions`'s, of the posts here.
             AND (NOT $6::bool OR EXISTS (
               SELECT 1 FROM statuses p
               WHERE p.account_id = a.id AND p.deleted_at IS NULL
                 AND p.visibility IN (0, 1) AND p.reblog_of_id IS NULL
                 AND NOT p.reply
                 AND NOT (eunha.opens_with_mention(left(p.text, 2048), a.domain IS NULL)
                          AND EXISTS (SELECT 1 FROM mentions pm
                                      WHERE pm.status_id = p.id AND NOT pm.silent
                                        AND pm.account_id <> a.id))
             ))
             -- With it, those a moderator suppressed are left out as well.
             AND (NOT $6::bool OR NOT EXISTS (
               SELECT 1 FROM follow_recommendation_suppressions x
               WHERE x.account_id = a.id
             ))
           ORDER BY
             CASE WHEN $5::text = 'active' THEN st.last_status_at END DESC NULLS LAST,
             CASE WHEN $5::text = 'new' THEN a.id END DESC
           LIMIT $2 OFFSET $3"#,
        local_only,
        limit,
        offset,
        viewer_id,
        order,
        has_posts,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(Json(batch_accounts_to_api(&state, &accounts).await))
}

/// Whether the web client's directory has anyone in it: the directory is on
/// and some local account [`get_directory`] would list has posted. The web
/// client leaves out those who never have, and offers Explore's People tab
/// its Directory only then (the `people-for-visitors` divergence).
pub async fn local_directory_has_people(state: &AppState) -> bool {
    if !crate::settings::boolean(state, "profile_directory").await {
        return false;
    }
    sqlx::query_scalar::<_, bool>(
        r#"SELECT EXISTS (
               SELECT 1 FROM accounts a
               JOIN account_stats st ON st.account_id = a.id
               JOIN users u ON u.account_id = a.id
               WHERE a.discoverable = true AND a.domain IS NULL
                 AND u.approved = true AND u.confirmed_at IS NOT NULL
                 AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                 AND a.silenced_at IS NULL
                 AND a.moved_to_account_id IS NULL
                 AND st.last_status_at IS NOT NULL
           )"#,
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(false)
}

/// Whether a visitor's web client is offered the local directory, given
/// whether [`local_directory_has_people`]: only when the instance also lets
/// visitors call the API that lists them (not in limited federation mode or
/// with `disallow_unauthenticated_api_access`).
pub fn local_directory_for_visitors(state: &AppState, has_people: bool) -> bool {
    has_people && !state.instance.disallows_unauthenticated_api_access()
}

// ── GET /api/v1/accounts (batch lookup) ──────────────────────────────────

/// `AccountsController#index`: the accounts of `id[]` (`params.permit(id:
/// [])`, so a lone `id` is none), no more than 40 distinct ones
/// (`check_accounts_limit`, a `Mastodon::ValidationError`), leaving out
/// local accounts not approved and confirmed (`without_unapproved`) and
/// those whose deletion was asked for.
pub async fn get_accounts_batch(
    state: AppState,
    super::extractors::NestedParams(params): super::extractors::NestedParams,
) -> AppResult<Json<Vec<ApiAccount>>> {
    // `Array(accounts_params[:id]).uniq.map(&:to_i)`.
    let mut given: Vec<String> = match params.get("id") {
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|v| match v {
                serde_json::Value::String(s) => Some(s.clone()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .collect(),
        _ => vec![],
    };
    let mut seen = std::collections::HashSet::new();
    given.retain(|id| seen.insert(id.clone()));
    if given.len() > 40 {
        return Err(AppError::Unprocessable("Mastodon::ValidationError".into()));
    }
    let ids: Vec<i64> = given
        .iter()
        .map(|id| crate::search::ruby_to_i(id))
        .collect();
    if ids.is_empty() {
        return Ok(Json(vec![]));
    }
    let accounts = sqlx::query_as!(
        crate::db::models::Account,
        r#"SELECT
             a.id, a.username, a.domain, a.public_key, a.created_at, a.updated_at, a.note,
             a.display_name, a.uri, a.url, a.avatar_file_name, a.avatar_content_type,
             a.avatar_file_size, a.avatar_updated_at, a.header_file_name, a.header_content_type,
             a.header_file_size, a.header_updated_at, a.avatar_remote_url, a.locked,
             a.header_remote_url, a.last_webfingered_at, a.inbox_url, a.outbox_url,
             a.shared_inbox_url, a.followers_url, a.protocol, a.memorial, a.moved_to_account_id,
             a.featured_collection_url, a.fields, a.actor_type, a.discoverable, a.also_known_as,
             a.silenced_at, a.suspended_at, a.hide_collections, a.avatar_storage_schema_version,
             a.header_storage_schema_version, a.suspension_origin, a.sensitized_at, a.trendable,
             a.reviewed_at, a.requested_review_at, a.indexable, a.attribution_domains,
             a.following_url, a.id_scheme, a.feature_approval_policy, a.avatar_description,
             a.header_description, a.show_media, a.show_media_replies, a.show_featured,
             a.collections_url, a.requested_deletion_at
          FROM accounts a
           LEFT JOIN users u ON u.account_id = a.id
           WHERE a.id = ANY($1::bigint[])
             AND (a.domain IS NOT NULL OR (u.approved = true AND u.confirmed_at IS NOT NULL))
             AND a.requested_deletion_at IS NULL
           ORDER BY a.id"#,
        &ids,
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(batch_accounts_to_api(&state, &accounts).await))
}

// ── GET /api/v1/accounts/:id/lists ───────────────────────────────────────

pub async fn get_account_lists(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<super::types::List>>> {
    auth.require_scope("read:lists")?;
    // `@account.suspended? ? [] : …`.
    if find_account(&state, target_id)
        .await?
        .suspended_at
        .is_some()
    {
        return Ok(Json(vec![]));
    }
    let rows = sqlx::query!(
        r#"SELECT l.id, l.title, l.exclusive,
                  CASE l.replies_policy WHEN 0 THEN 'list' WHEN 1 THEN 'followed' WHEN 2 THEN 'none' ELSE 'list' END AS "replies_policy!"
           FROM lists l
           JOIN list_accounts la ON la.list_id = l.id
           WHERE l.account_id = $1 AND la.account_id = $2
           ORDER BY l.id"#,
        auth.account_id,
        target_id,
    )
    .fetch_all(&state.db)
    .await?;

    let lists = rows
        .into_iter()
        .map(|r| super::types::List {
            id: r.id.to_string(),
            title: r.title,
            replies_policy: r.replies_policy,
            exclusive: r.exclusive,
        })
        .collect();

    Ok(Json(lists))
}

// ── Tag / mention fetchers ─────────────────────────────────────────────────

/// `Account#emojifiable_text`: the note, the display name, and each field's
/// name and value.
fn emojifiable_text(a: &Account) -> String {
    let mut parts = vec![a.note.clone(), a.display_name.clone()];
    if let Some(fields) = a.fields.as_ref().and_then(|f| f.as_array()) {
        parts.extend(
            fields
                .iter()
                .filter_map(|f| f["name"].as_str().map(str::to_owned)),
        );
        parts.extend(
            fields
                .iter()
                .filter_map(|f| f["value"].as_str().map(str::to_owned)),
        );
    }
    parts.join(" ")
}

/// `Account#emojis`: `CustomEmoji.from_text(emojifiable_text, domain)`.
pub async fn fetch_account_emojis(state: &AppState, a: &Account) -> Vec<super::types::CustomEmoji> {
    batch_account_emojis(state, std::slice::from_ref(a))
        .await
        .remove(&a.id)
        .unwrap_or_default()
}

/// [`fetch_account_emojis`] for many accounts in one query.
pub async fn batch_account_emojis(
    state: &AppState,
    accounts: &[Account],
) -> std::collections::HashMap<i64, Vec<super::types::CustomEmoji>> {
    let texts: Vec<(i64, Option<String>, String)> = accounts
        .iter()
        .map(|a| (a.id, a.domain.clone(), emojifiable_text(a)))
        .collect();
    super::convert::emojis_from_texts(state, &texts).await
}

/// Batch-fetch role badges for a set of accounts. Only local accounts (domain IS NULL)
/// can have roles. Returns a map of account_id → role list (empty for non-admin/moderator).
pub async fn batch_account_roles(
    state: &AppState,
    accounts: &[Account],
) -> std::collections::HashMap<i64, Vec<super::types::AccountRole>> {
    let local_ids: Vec<i64> = accounts
        .iter()
        .filter(|a| a.domain.is_none())
        .map(|a| a.id)
        .collect();
    if local_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    sqlx::query!(
        // Only highlighted roles are exposed publicly, matching Mastodon's
        // AccountSerializer#roles (`filter(&:highlighted?)`).
        r#"SELECT u.account_id, ur.id AS "role_id!", ur.name AS "role_name!", ur.color AS "role_color!"
           FROM users u
           JOIN user_roles ur ON ur.id = u.role_id
           WHERE u.account_id = ANY($1::bigint[]) AND ur.highlighted"#,
        &local_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        let roles = vec![super::types::AccountRole {
            id: r.role_id.to_string(),
            name: r.role_name,
            color: r.role_color,
        }];
        (r.account_id, roles)
    })
    .collect()
}

/// An account's `account_stats` row, as `REST::AccountSerializer` gives it.
#[derive(Debug, Clone, Copy)]
pub struct AccountStats {
    pub statuses_count: i64,
    pub following_count: i64,
    pub followers_count: i64,
    /// When it last posted anything but a direct message; `None` if never.
    pub last_status_at: Option<chrono::NaiveDateTime>,
}

impl AccountStats {
    /// Put these on an account entity. `last_status_at` is a date alone, as
    /// `AccountSerializer#last_status_at` writes it.
    pub fn apply(&self, api: &mut super::types::Account) {
        api.statuses_count = self.statuses_count;
        api.following_count = self.following_count;
        api.followers_count = self.followers_count;
        api.last_status_at = self
            .last_status_at
            .map(|at| at.format("%Y-%m-%d").to_string());
    }
}

/// Batch-fetch `account_stats` for the given account ids, by account id.
/// Accounts with no stats row are absent from the map: their counts are 0
/// and they have never posted.
pub async fn batch_account_stats(
    state: &AppState,
    account_ids: &[i64],
) -> std::collections::HashMap<i64, AccountStats> {
    if account_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    sqlx::query!(
        "SELECT account_id, statuses_count, following_count, followers_count, last_status_at
         FROM account_stats WHERE account_id = ANY($1::bigint[])",
        account_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        (
            r.account_id,
            AccountStats {
                statuses_count: r.statuses_count,
                following_count: r.following_count,
                followers_count: r.followers_count,
                last_status_at: r.last_status_at,
            },
        )
    })
    .collect()
}

/// [`batch_account_stats`] and [`batch_noindex`] in one query, for what
/// renders many accounts.
pub async fn batch_account_extras(
    state: &AppState,
    account_ids: &[i64],
) -> (
    std::collections::HashMap<i64, AccountStats>,
    std::collections::HashMap<i64, bool>,
) {
    let mut stats = std::collections::HashMap::new();
    let mut noindex = std::collections::HashMap::new();
    if account_ids.is_empty() {
        return (stats, noindex);
    }
    let rows = sqlx::query!(
        r#"SELECT ids.id AS "id!", st.id IS NOT NULL AS "counted!",
                  COALESCE(st.statuses_count, 0) AS "statuses_count!",
                  COALESCE(st.following_count, 0) AS "following_count!",
                  COALESCE(st.followers_count, 0) AS "followers_count!",
                  st.last_status_at AS "last_status_at?",
                  u.id IS NOT NULL AS "member!", u.settings AS "settings?"
           FROM (SELECT DISTINCT unnest($1::bigint[]) AS id) ids
           LEFT JOIN account_stats st ON st.account_id = ids.id
           LEFT JOIN users u ON u.account_id = ids.id"#,
        account_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    // `Setting.noindex`, which only a member's own setting falls back on.
    let site_default =
        rows.iter().any(|r| r.member) && crate::settings::boolean(state, "noindex").await;
    for r in rows {
        if r.member {
            noindex.insert(
                r.id,
                crate::accounts::user_setting_bool(r.settings.as_deref(), "noindex", site_default),
            );
        }
        if r.counted {
            stats.insert(
                r.id,
                AccountStats {
                    statuses_count: r.statuses_count,
                    following_count: r.following_count,
                    followers_count: r.followers_count,
                    last_status_at: r.last_status_at,
                },
            );
        }
    }
    (stats, noindex)
}

/// `Account#user_prefers_noindex?` for each local account among `account_ids`:
/// the user's `noindex` setting, or `Setting.noindex` when they never chose.
pub async fn batch_noindex(
    state: &AppState,
    account_ids: &[i64],
) -> std::collections::HashMap<i64, bool> {
    if account_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    // `Setting.noindex` comes along with the users, as an array so that a
    // missing row (the default) and a stored null can be told apart.
    let rows = sqlx::query!(
        r#"SELECT u.account_id, u.settings,
                  (SELECT ARRAY[s.value] FROM settings s WHERE s.var = 'noindex') AS "site_noindex: Vec<Option<String>>"
           FROM users u WHERE u.account_id = ANY($1::bigint[])"#,
        account_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let Some(first) = rows.first() else {
        return std::collections::HashMap::new();
    };
    let stored = first
        .site_noindex
        .as_ref()
        .map(|values| values.first().cloned().flatten());
    let site_default = crate::settings::boolean_from_stored("noindex", stored);
    rows.into_iter()
        .map(|r| {
            (
                r.account_id,
                crate::accounts::user_setting_bool(r.settings.as_deref(), "noindex", site_default),
            )
        })
        .collect()
}

/// Convert a slice of DB accounts to API accounts with profile emojis and roles populated.
/// [`batch_accounts_to_api`] for one account.
pub async fn account_to_api(state: &AppState, account: &Account) -> super::types::Account {
    batch_accounts_to_api(state, std::slice::from_ref(account))
        .await
        .pop()
        .unwrap_or_else(|| super::convert::account_from_db(&state.urls, account))
}

pub async fn batch_accounts_to_api(
    state: &AppState,
    accounts: &[Account],
) -> Vec<super::types::Account> {
    let emojis_map = batch_account_emojis(state, accounts).await;
    let roles_map = batch_account_roles(state, accounts).await;
    let ids: Vec<i64> = accounts.iter().map(|a| a.id).collect();
    let (stats_map, noindex_map) = batch_account_extras(state, &ids).await;
    // `AccountSerializer#email_subscriptions`, while the feature is enabled.
    let email_subscriptions = if crate::email_subscriptions::enabled(state).await {
        let local: Vec<i64> = accounts
            .iter()
            .filter(|a| a.domain.is_none())
            .map(|a| a.id)
            .collect();
        Some(crate::email_subscriptions::offering(state, &local).await)
    } else {
        None
    };
    let mut api_accounts: Vec<super::types::Account> = accounts
        .iter()
        .map(|a| {
            let mut api = super::convert::account_from_db(&state.urls, a);
            api.emojis = emojis_map.get(&a.id).cloned().unwrap_or_default();
            api.set_roles(roles_map.get(&a.id).cloned().unwrap_or_default());
            api.email_subscriptions = email_subscriptions
                .as_ref()
                .map(|offering| offering.contains(&a.id));
            if let Some(&noindex) = noindex_map.get(&a.id) {
                api.noindex = Some(noindex);
            }
            if let Some(stats) = stats_map.get(&a.id) {
                stats.apply(&mut api);
            }
            api
        })
        .collect();
    super::formatting::link_profile_mentions(state, api_accounts.iter_mut()).await;
    api_accounts
}

/// Read a user's stored preferences from `users.settings` (a JSON object).
pub async fn user_settings_json(state: &AppState, account_id: i64) -> serde_json::Value {
    let raw = sqlx::query!(
        "SELECT settings FROM users WHERE account_id = $1",
        account_id
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .and_then(|r| r.settings);
    raw.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// A user's default posting preferences, read from `users.settings`.
pub struct UserDefaults {
    pub privacy: String,
    pub sensitive: bool,
    pub language: Option<String>,
    pub quote_policy: String,
    /// `crate::protected`, which holds `privacy` at followers-only.
    pub protected: bool,
}

/// `setting_default_privacy`, `setting_default_sensitive`,
/// `setting_default_language` and `setting_default_quote_policy`, under
/// Mastodon's keys. eunha once wrote them as `privacy`, `sensitive` (later
/// `web.default_sensitive`), `language` and `quote_policy`, and still reads
/// those when Mastodon's key is missing, so that what a member chose then is
/// not lost; Mastodon never writes them.
pub async fn user_defaults(state: &AppState, account_id: i64) -> UserDefaults {
    let s = user_settings_json(state, account_id).await;
    let locked = sqlx::query_scalar::<_, bool>("SELECT locked FROM accounts WHERE id = $1")
        .bind(account_id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten()
        .unwrap_or(false);
    let protected = crate::protected::in_settings(&s);
    UserDefaults {
        protected,
        privacy: s
            .get("default_privacy")
            .or_else(|| s.get("privacy"))
            .and_then(|v| v.as_str())
            .filter(|_| !protected)
            .unwrap_or(if locked || protected {
                "private"
            } else {
                "public"
            })
            .to_string(),
        sensitive: s
            .get("default_sensitive")
            .or_else(|| s.get("web.default_sensitive"))
            .or_else(|| s.get("sensitive"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        language: s
            .get("default_language")
            .or_else(|| s.get("language"))
            .and_then(|v| v.as_str())
            .map(String::from),
        quote_policy: s
            .get("default_quote_policy")
            .or_else(|| s.get("quote_policy"))
            .and_then(|v| v.as_str())
            .unwrap_or("public")
            .to_string(),
    }
}

/// Populate an account entity's counts and `last_status_at` from the
/// `account_stats` table.
pub async fn apply_account_stats(
    state: &AppState,
    api: &mut super::types::Account,
    account_id: i64,
) {
    if let Some(stats) = batch_account_stats(state, &[account_id])
        .await
        .get(&account_id)
    {
        stats.apply(api);
    }
    if let Some(&noindex) = batch_noindex(state, &[account_id]).await.get(&account_id) {
        api.noindex = Some(noindex);
    }
    super::formatting::link_profile_mentions(state, std::iter::once(api)).await;
}

// ── DELETE /api/v1/accounts ────────────────────────────────────────────────

/// Self-service account deletion, mirroring Mastodon's
/// `Settings::DeletesController#destroy`: pass the challenge, suspend the
/// account, then hand it to `DeleteAccountService` with the username reserved
/// and the user record (with the email and the rest of the PII) destroyed.
pub async fn delete_account(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    super::extractors::NestedParams(body): super::extractors::NestedParams,
) -> AppResult<axum::http::StatusCode> {
    auth.require_scope("write:accounts")?;
    let field = |name: &str| -> String {
        body.get(name)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    };

    let user = sqlx::query!(
        r#"SELECT u.encrypted_password, a.username, a.suspended_at, a.requested_deletion_at
           FROM users u JOIN accounts a ON a.id = u.account_id
           WHERE u.account_id = $1"#,
        auth.account_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)?;

    // `require_not_suspended!`
    if user.suspended_at.is_some() || user.requested_deletion_at.is_some() {
        return Err(AppError::Forbidden);
    }

    // `challenge_passed?`: the username, and the password for an account
    // that has one.
    if !crate::delete_account::challenge_passed(
        &user.username,
        &state.instance.local_domain,
        &user.encrypted_password,
        &field("username"),
        &field("password"),
    )
    .await
    {
        return Err(AppError::Unauthorized);
    }

    // `Account#mark_deleted!`.
    crate::delete_account::mark_deleted(&state, auth.account_id).await?;

    // `AccountDeletionWorker`, run in place under the tests'
    // synchronous-fanout switch.
    let account_id = auth.account_id;
    let options = crate::delete_account::Options::self_service();
    if crate::feed::sync_fanout() {
        crate::delete_account::call(&state, account_id, options).await?;
    } else {
        crate::delete_account::call_later(&state, account_id, options).await;
    }

    Ok(axum::http::StatusCode::OK)
}

// ── GET /api/v1/accounts/:id/identity_proofs ─────────────────────────────

pub async fn get_account_identity_proofs(Path(_id): Path<i64>) -> Json<Vec<serde_json::Value>> {
    Json(vec![])
}
