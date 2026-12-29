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

use crate::accounts::find::fetch_account;
use crate::accounts::find::find_account;
use crate::accounts::find::find_visible_account;
use crate::accounts::preferences::user_defaults;
use crate::accounts::preferences::user_settings_json;
use crate::entities::accounts::apply_account_stats;
use crate::entities::accounts::batch_account_emojis;
use crate::entities::accounts::batch_account_roles;
use crate::entities::accounts::batch_accounts_to_api;
use crate::entities::accounts::fetch_account_emojis;
use crate::entities::accounts::fetch_account_role;
use crate::entities::accounts::fetch_account_roles;
use crate::entities::accounts::render_account;
use axum::{
    extract::{Extension, Path, Query, RawQuery},
    http::{HeaderMap, Uri},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

use crate::entities::{
    convert::account_from_db,
    types::{Account as ApiAccount, PaginationParams, Preferences, Relationship, SuggestionV2},
};
use crate::{
    db::models::Account,
    error::{AppError, AppResult},
    middleware::{AuthenticatedUser, ResolvedInstance},
    push,
    state::AppState,
};

pub(crate) mod endorsements;
pub use endorsements::{endorse_account, get_endorsements, get_my_endorsements, unendorse_account};
pub(crate) mod search;
pub use search::search_accounts;
pub(crate) mod mutes_blocks;
pub use mutes_blocks::{
    block_account, get_blocks, get_mutes, mute_account, unblock_account, unmute_account,
};
pub(crate) mod follow_requests;
pub use follow_requests::{authorize_follow_request, get_follow_requests, reject_follow_request};
pub(crate) mod suggestions;
pub use suggestions::{dismiss_suggestion, get_suggestions, get_suggestions_v2};
pub(crate) mod aliases;
pub use aliases::{
    cancel_redirect, create_alias, create_redirect, delete_alias, list_aliases, move_account,
};
pub(crate) mod relationships;
use crate::accounts::relationships::send_reject_follow;
pub use relationships::{
    follow_account, get_account_followers, get_account_following, get_relationships,
    unfollow_account,
};
pub(crate) mod credentials;
pub use credentials::{
    delete_profile_avatar, delete_profile_header, get_preferences, get_profile, patch_profile,
    update_credentials, verify_credentials,
};

// ── GET /api/v1/accounts/lookup ───────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct LookupQuery {
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_string")]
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

// ── GET /api/v1/accounts/:id ───────────────────────────────────────────────

pub async fn get_account(state: AppState, Path(id): Path<i64>) -> AppResult<Json<ApiAccount>> {
    let account = find_visible_account(&state, id).await?;
    Ok(Json(render_account(&state, &account).await))
}

// ── GET /api/v1/accounts/:id/statuses ─────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct StatusesQuery {
    #[serde(flatten)]
    pub pagination: PaginationParams,
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    pub only_media: Option<bool>,
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    pub exclude_replies: Option<bool>,
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    pub exclude_reblogs: Option<bool>,
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    pub exclude_direct: Option<bool>,
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    pub pinned: Option<bool>,
    /// Eunha's own: leaves out posts addressed to someone
    /// (`crate::leading_mention`), as `exclude_replies` does replies.
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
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
        return Ok((
            HeaderMap::new(),
            Json(Vec::<crate::entities::types::Status>::new()),
        ));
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
            return Ok((
                HeaderMap::new(),
                Json(Vec::<crate::entities::types::Status>::new()),
            ));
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

    let newest = statuses.first().map(|status| status.id);
    let result =
        crate::entities::status_lists::build_status_list_with_filters(&state, statuses, viewer_id)
            .await?;

    let bounds = result
        .first()
        .zip(result.last())
        .map(|(n, o)| (n.id.as_str(), o.id.as_str()));
    let records_continue = result.len() as i64 == limit;
    let mut resp_headers =
        super::link_headers_continuing(&req_headers, &uri, bounds, records_continue);
    if reads_outbox {
        use crate::federation::backfill;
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
    pub resolve: Option<crate::extractors::FlexBool>,
    pub following: Option<crate::extractors::FlexBool>,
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
                .map(crate::entities::convert::mastodon_date),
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
        .map(crate::entities::convert::mastodon_date);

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
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_string")]
    pub comment: Option<String>,
}

pub async fn set_account_note(
    state: AppState,
    Path(target_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::extractors::Params(form): crate::extractors::Params<NoteForm>,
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
) -> AppResult<Json<Vec<crate::entities::types::FeaturedTag>>> {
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
            crate::entities::types::FeaturedTag {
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
) -> AppResult<Json<Vec<crate::entities::types::FamiliarFollowers>>> {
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

        result.push(crate::entities::types::FamiliarFollowers {
            id: target_id.to_string(),
            accounts: batch_accounts_to_api(&state, &accounts).await,
        });
    }
    Ok(Json(result))
}

// ── GET /api/v1/directory ────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct DirectoryQuery {
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_int")]
    pub offset: Option<i64>,
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_int")]
    pub limit: Option<i64>,
    pub order: Option<String>,
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    pub local: Option<bool>,
    /// Eunha's own: only accounts with a post of their own to read
    /// (`empty-accounts-not-suggested`), and none a moderator suppressed
    /// (`suppressed-from-every-source`).
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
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
    crate::extractors::NestedParams(params): crate::extractors::NestedParams,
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
) -> AppResult<Json<Vec<crate::entities::types::List>>> {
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
        .map(|r| crate::entities::types::List {
            id: r.id.to_string(),
            title: r.title,
            replies_policy: r.replies_policy,
            exclusive: r.exclusive,
        })
        .collect();

    Ok(Json(lists))
}

// ── DELETE /api/v1/accounts ────────────────────────────────────────────────

/// Self-service account deletion, mirroring Mastodon's
/// `Settings::DeletesController#destroy`: pass the challenge, suspend the
/// account, then hand it to `DeleteAccountService` with the username reserved
/// and the user record (with the email and the rest of the PII) destroyed.
pub async fn delete_account(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::extractors::NestedParams(body): crate::extractors::NestedParams,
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
