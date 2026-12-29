//! Trends: trending hashtags, posts and links.
//!
//! Mastodon: app/controllers/api/v1/trends/
//! Mastodon: app/serializers/rest/trends/link_serializer.rb

use axum::{
    extract::{Extension, Query},
    Json,
};
use serde::Deserialize;

use super::{
    accounts::{batch_account_emojis, batch_account_roles},
    convert::status_from_db,
    extractors::RubyInt,
    status_serialize::{
        batch_reblog_data, batch_status_emojis, batch_status_media, batch_status_parts,
        hydrate_status_stats, StatusParts,
    },
    types::{Status, Tag},
};
use crate::{
    error::AppResult,
    middleware::{AuthenticatedUser, ResolvedInstance},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct TrendParams {
    pub limit: Option<RubyInt>,
    pub offset: Option<RubyInt>,
}

/// `DEFAULT_TAGS_LIMIT`.
pub(super) const DEFAULT_TAGS_LIMIT: i64 = 10;
/// `Api::BaseController::DEFAULT_STATUSES_LIMIT`.
pub(super) const DEFAULT_STATUSES_LIMIT: i64 = 20;
/// `DEFAULT_LINKS_LIMIT`.
pub(super) const DEFAULT_LINKS_LIMIT: i64 = 10;

/// How long a local member's use keeps a trending hashtag above federated
/// ones: as long as a hashtag's peak score is kept.
const LOCAL_TAG_USE: chrono::Duration = chrono::Duration::days(2);

impl TrendParams {
    /// `limit_param(default)`: `default` without a `limit`, else its
    /// `.to_i.abs`, at most twice `default`; zero finds nothing.
    pub(super) fn limit(&self, default: i64) -> i64 {
        self.limit
            .map_or(default, |RubyInt(n)| n.saturating_abs().min(default * 2))
    }

    /// `params[:offset].to_i`, a negative one read as none.
    pub(super) fn offset(&self) -> i64 {
        self.offset.map_or(0, |RubyInt(n)| n.max(0))
    }
}

// ── GET /api/v1/trends/tags  &  GET /api/v1/trends ────────────────────────

pub async fn trending_tags(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Query(params): Query<TrendParams>,
    auth: Option<Extension<AuthenticatedUser>>,
    req_headers: axum::http::HeaderMap,
    uri: axum::http::Uri,
) -> AppResult<(axum::http::HeaderMap, Json<Vec<Tag>>)> {
    let limit = params.limit(DEFAULT_TAGS_LIMIT);
    let offset = params.offset();
    let viewer_id = auth.map(|Extension(a)| a.account_id);
    // `enabled?`: the `trends` setting.
    if !crate::settings::boolean(&state, "trends").await {
        return Ok((axum::http::HeaderMap::new(), Json(vec![])));
    }
    let languages = crate::trends::preferred_languages(&state, viewer_id, &req_headers).await;
    let tags: Vec<Tag> = tags_query(
        &state,
        instance.web_domain(),
        limit,
        offset,
        viewer_id,
        false,
        &languages,
    )
    .await?
    .into_iter()
    .map(|(tag, _)| tag)
    .collect();
    let headers = super::offset_link_headers(
        &req_headers,
        &uri,
        "/api/v1/trends/tags",
        offset,
        limit,
        tags.len(),
    );
    Ok((headers, Json(tags)))
}

/// What a moderator reviewing a trending tag sees besides the tag:
/// `REST::Admin::TagSerializer`'s extra fields.
pub struct TagReview {
    pub trendable: bool,
    pub usable: bool,
    pub listable: bool,
    pub requires_review: bool,
}

/// `Trends.tags.query`: the tags in `tag_trends`, `allowed` ones only unless
/// `staff`, who see those still awaiting review too; those local members used in
/// the last two days first (`local-trends-first`), then those in `languages`,
/// then by score. Those a moderator promoted come before all of them
/// (divergences.toml, `promoted-hashtags`).
pub(crate) async fn tags_query(
    state: &AppState,
    domain: &str,
    limit: i64,
    offset: i64,
    viewer_id: Option<i64>,
    staff: bool,
    languages: &[String],
) -> AppResult<Vec<(Tag, TagReview)>> {
    let policy = crate::generic_hashtags::Policy::load(state).await;

    #[derive(sqlx::FromRow)]
    struct Row {
        id: i64,
        name: String,
        display_name: String,
        trendable: Option<bool>,
        usable: bool,
        listable: bool,
        requires_review: bool,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT t.id, t.name, COALESCE(t.display_name, t.name) AS display_name,
                t.trendable, COALESCE(t.usable, true) AS usable,
                COALESCE(t.listable, true) AS listable, (t.reviewed_at IS NULL) AS requires_review
         FROM tags t
         JOIN tag_trends tt ON tt.tag_id = t.id
         LEFT JOIN eunha.promoted_tags p ON p.tag_id = t.id
         WHERE $3 OR tt.allowed
         ORDER BY p.tag_id IS NOT NULL DESC,
                  EXISTS (
                    SELECT 1 FROM statuses_tags lt
                    JOIN statuses ls ON ls.id = lt.status_id
                    JOIN accounts la ON la.id = ls.account_id
                    WHERE lt.tag_id = t.id AND lt.status_id >= $5
                      AND ls.deleted_at IS NULL AND ls.reblog_of_id IS NULL
                      AND ls.visibility = 0
                      AND la.domain IS NULL AND la.silenced_at IS NULL) DESC,
                  CASE WHEN tt.language = ANY($4) THEN 1 ELSE 0 END DESC, tt.score DESC,
                  p.created_at DESC, t.id
         LIMIT $1 OFFSET $2",
    )
    .bind(limit)
    .bind(offset)
    .bind(staff)
    .bind(languages)
    .bind(crate::snowflake::id_at(chrono::Utc::now() - LOCAL_TAG_USE))
    .fetch_all(&state.db)
    .await?;

    let tag_ids: Vec<i64> = rows.iter().map(|r| r.id).collect();
    let histories = super::tags::fetch_tags_histories(state, &tag_ids).await;

    let (following_set, featuring_set) =
        if let Some(vid) = viewer_id {
            let followed: std::collections::HashSet<i64> = sqlx::query_scalar!(
            "SELECT tag_id FROM tag_follows WHERE account_id = $1 AND tag_id = ANY($2::bigint[])",
            vid, &tag_ids,
        )
            .fetch_all(&state.db)
            .await
            .unwrap_or_default()
            .into_iter()
            .collect();

            let featured: std::collections::HashSet<i64> = sqlx::query_scalar!(
            "SELECT tag_id FROM featured_tags WHERE account_id = $1 AND tag_id = ANY($2::bigint[])",
            vid, &tag_ids,
        )
            .fetch_all(&state.db)
            .await
            .unwrap_or_default()
            .into_iter()
            .collect();

            (Some(followed), Some(featured))
        } else {
            (None, None)
        };

    Ok(rows
        .into_iter()
        .map(|r| {
            let following = following_set.as_ref().map(|s| s.contains(&r.id));
            let featuring = featuring_set.as_ref().map(|s| s.contains(&r.id));
            let review = TagReview {
                trendable: policy.trendable(&r.name, r.trendable),
                usable: r.usable,
                listable: r.listable,
                requires_review: r.requires_review,
            };
            let tag = Tag {
                id: r.id.to_string(),
                history: histories.get(&r.id).cloned().unwrap_or_default(),
                name: r.display_name,
                url: super::tags::tag_url(domain, &r.name),
                following,
                featuring,
            };
            (tag, review)
        })
        .collect())
}

// ── GET /api/v1/trends/statuses ───────────────────────────────────────────

pub async fn trending_statuses(
    state: AppState,
    Query(params): Query<TrendParams>,
    auth: Option<Extension<crate::middleware::AuthenticatedUser>>,
    req_headers: axum::http::HeaderMap,
    uri: axum::http::Uri,
) -> AppResult<(axum::http::HeaderMap, Json<Vec<Status>>)> {
    let limit = params.limit(DEFAULT_STATUSES_LIMIT);
    let offset = params.offset();
    let viewer_id = auth.map(|Extension(a)| a.account_id);
    if !crate::settings::boolean(&state, "trends").await {
        return Ok((axum::http::HeaderMap::new(), Json(vec![])));
    }
    let languages = crate::trends::preferred_languages(&state, viewer_id, &req_headers).await;
    let result: Vec<Status> = statuses_query(&state, limit, offset, viewer_id, false, &languages)
        .await?
        .into_iter()
        .map(|(status, _)| status)
        .collect();
    let headers = super::offset_link_headers(
        &req_headers,
        &uri,
        "/api/v1/trends/statuses",
        offset,
        limit,
        result.len(),
    );
    Ok((headers, Json(result)))
}

/// `Trends.statuses.query`: the posts in `status_trends`, those a local
/// member wrote, boosted or favourited first (divergences.toml,
/// `local-trends-first`), then those in `languages`, then by score. Unless
/// `staff`, only allowed ones, each account's best only, and none the viewer
/// has blocked, muted, or blocked the domain of (`filtered_for`); with each,
/// whether it still awaits review (`Status#requires_review?`).
pub(crate) async fn statuses_query(
    state: &AppState,
    limit: i64,
    offset: i64,
    viewer_id: Option<i64>,
    staff: bool,
    languages: &[String],
) -> AppResult<Vec<(Status, bool)>> {
    let state = state.clone();
    let viewer_id = viewer_id.filter(|_| !staff);

    let rows = sqlx::query_as!(
        crate::db::models::Status,
        r#"SELECT
             s.id, s.uri, s.text, s.created_at, s.updated_at, s.in_reply_to_id, s.reblog_of_id,
             s.url, s.sensitive, s.visibility, s.spoiler_text, s.reply, s.language,
             s.conversation_id, s.local, s.account_id, s.application_id,
             s.in_reply_to_account_id, s.poll_id, s.deleted_at, s.edited_at, s.trendable,
             s.ordered_media_attachment_ids, s.fetched_replies_at, s.quote_approval_policy
          FROM statuses s
           JOIN status_trends st ON st.status_id = s.id
           JOIN accounts a ON a.id = s.account_id
           WHERE s.deleted_at IS NULL
             -- `StatusTrend.allowed`: allowed, and its account's best.
             AND ($4 OR (st.allowed AND st.score = (
                   SELECT MAX(m.score) FROM status_trends m WHERE m.account_id = st.account_id)))
             -- `not_excluded_by_account`
             AND ($3::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM blocks b
                 WHERE (b.account_id = $3 AND b.target_account_id = s.account_id)
                    OR (b.account_id = s.account_id AND b.target_account_id = $3)
             ))
             AND ($3::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM mutes mu
                 WHERE mu.account_id = $3 AND mu.target_account_id = s.account_id
             ))
             -- `not_domain_blocked_by_account`
             AND ($3::bigint IS NULL OR a.domain IS NULL OR NOT EXISTS (
                 SELECT 1 FROM account_domain_blocks adb
                 WHERE adb.account_id = $3 AND adb.domain = a.domain
             ))
           ORDER BY ((a.domain IS NULL AND a.silenced_at IS NULL)
                     OR EXISTS (
                       SELECT 1 FROM statuses b JOIN accounts ba ON ba.id = b.account_id
                       WHERE b.reblog_of_id = s.id AND b.deleted_at IS NULL
                         AND b.visibility IN (0, 1)
                         AND ba.domain IS NULL AND ba.silenced_at IS NULL)
                     OR EXISTS (
                       SELECT 1 FROM favourites f JOIN accounts fa ON fa.id = f.account_id
                       WHERE f.status_id = s.id
                         AND fa.domain IS NULL AND fa.silenced_at IS NULL)) DESC,
                    CASE WHEN st.language = ANY($5) THEN 1 ELSE 0 END DESC, st.score DESC
           LIMIT $1 OFFSET $2"#,
        limit,
        offset,
        viewer_id,
        staff,
        languages,
    )
    .fetch_all(&state.db)
    .await?;

    if rows.is_empty() {
        return Ok(vec![]);
    }
    // `requires_review?`: unset on the post, and its account never reviewed.
    let pending: std::collections::HashSet<i64> = sqlx::query_scalar!(
        r#"SELECT s.id FROM statuses s JOIN accounts a ON a.id = s.account_id
           WHERE s.id = ANY($1) AND s.trendable IS NULL AND a.reviewed_at IS NULL"#,
        &rows.iter().map(|s| s.id).collect::<Vec<_>>(),
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    let all_ids: Vec<i64> = rows.iter().map(|s| s.id).collect();
    let media_map = batch_status_media(&state, &all_ids).await?;
    let reblog_map = batch_reblog_data(&state, &rows).await?;
    let reblog_ids: Vec<i64> = reblog_map.values().map(|(rs, _, _)| rs.id).collect();
    let mut enrich_ids = all_ids.clone();
    enrich_ids.extend_from_slice(&reblog_ids);
    let StatusParts {
        tags: tags_map,
        mentions: mentions_map,
        polls: polls_map,
        cards: cards_map,
    } = batch_status_parts(&state, &enrich_ids, viewer_id).await?;
    let all_statuses_for_emoji: Vec<crate::db::models::Status> = rows
        .iter()
        .cloned()
        .chain(reblog_map.values().map(|(rs, _, _)| rs.clone()))
        .collect();
    let emojis_map = batch_status_emojis(&state, &all_statuses_for_emoji).await?;
    let ctxs = if let Some(vid) = viewer_id {
        super::statuses::batch_viewer_contexts(&state, vid, &all_ids).await?
    } else {
        std::collections::HashMap::new()
    };

    let account_ids: Vec<i64> = rows
        .iter()
        .map(|s| s.account_id)
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    let accounts: Vec<crate::db::models::Account> = sqlx::query_as!(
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
         FROM accounts WHERE id = ANY($1::bigint[])",
        &account_ids,
    )
    .fetch_all(&state.db)
    .await?;
    let account_map: std::collections::HashMap<i64, crate::db::models::Account> =
        accounts.iter().cloned().map(|a| (a.id, a)).collect();

    // Batch-fetch profile emojis for all accounts
    let all_accounts_for_emoji: Vec<crate::db::models::Account> = {
        let mut seen = std::collections::HashSet::new();
        account_map
            .values()
            .chain(reblog_map.values().map(|(_, ra, _)| ra))
            .filter(|a| seen.insert(a.id))
            .cloned()
            .collect()
    };
    let account_emojis_map = batch_account_emojis(&state, &all_accounts_for_emoji).await;
    let account_roles_map = batch_account_roles(&state, &all_accounts_for_emoji).await;

    let mut result = Vec::with_capacity(rows.len());
    for s in &rows {
        let Some(account) = account_map.get(&s.account_id) else {
            continue;
        };
        let media = media_map.get(&s.id).cloned().unwrap_or_default();
        let reblog = reblog_map.get(&s.id).cloned();
        let mentions = mentions_map.get(&s.id).cloned().unwrap_or_default();
        let rb_mentions = reblog
            .as_ref()
            .and_then(|(rs, _, _)| mentions_map.get(&rs.id))
            .cloned()
            .unwrap_or_default();
        let ctx = ctxs.get(&s.id).cloned();
        let mut api = status_from_db(
            &state.urls,
            s,
            account,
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
            account_roles_map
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
                .set_roles(account_roles_map.get(&rb_id).cloned().unwrap_or_default());
            rb.tags = tags_map.get(&rid).cloned().unwrap_or_default();
            rb.mentions = rb_mentions;
            rb.emojis = emojis_map.get(&rid).cloned().unwrap_or_default();
            rb.poll = polls_map.get(&rid).cloned();
            rb.card = cards_map.get(&rid).cloned();
        }
        result.push(api);
    }
    hydrate_status_stats(&state, result.iter_mut(), viewer_id).await;

    Ok(result
        .into_iter()
        .map(|status| {
            let pending = status
                .id
                .parse::<i64>()
                .is_ok_and(|id| pending.contains(&id));
            (status, pending)
        })
        .collect())
}

// ── GET /api/v1/trends/links ──────────────────────────────────────────────

pub async fn trending_links(
    state: AppState,
    Query(params): Query<TrendParams>,
    auth: Option<Extension<AuthenticatedUser>>,
    req_headers: axum::http::HeaderMap,
    uri: axum::http::Uri,
) -> AppResult<(axum::http::HeaderMap, Json<Vec<super::types::PreviewCard>>)> {
    let limit = params.limit(DEFAULT_LINKS_LIMIT);
    let offset = params.offset();
    if !crate::settings::boolean(&state, "trends").await {
        return Ok((axum::http::HeaderMap::new(), Json(vec![])));
    }
    let viewer_id = auth.map(|Extension(a)| a.account_id);
    let languages = crate::trends::preferred_languages(&state, viewer_id, &req_headers).await;
    let cards: Vec<super::types::PreviewCard> =
        links_query(&state, limit, offset, false, &languages, viewer_id)
            .await?
            .into_iter()
            .map(|(card, _, _)| card)
            .collect();
    let headers = super::offset_link_headers(
        &req_headers,
        &uri,
        "/api/v1/trends/links",
        offset,
        limit,
        cards.len(),
    );
    Ok((headers, Json(cards)))
}

/// `Trends.links.query`: the preview cards in `preview_card_trends`,
/// allowed ones only unless `staff`, those in `languages` first, then by
/// score; with each, its id and whether it awaits review.
pub(crate) async fn links_query(
    state: &AppState,
    limit: i64,
    offset: i64,
    staff: bool,
    languages: &[String],
    viewer_id: Option<i64>,
) -> AppResult<Vec<(super::types::PreviewCard, i64, bool)>> {
    let rows = sqlx::query!(
        r#"SELECT pc.id,
                  -- `PreviewCard#requires_review?`
                  (pc.trendable IS NULL AND NOT EXISTS (
                     SELECT 1 FROM preview_card_providers p
                     WHERE (lower(substring(pc.url from '^[a-zA-Z]+://([^/:?#]+)')) = p.domain
                            OR lower(substring(pc.url from '^[a-zA-Z]+://([^/:?#]+)')) LIKE '%.' || p.domain)
                       AND p.reviewed_at IS NOT NULL
                       AND char_length(p.domain) = (
                         SELECT max(char_length(p2.domain)) FROM preview_card_providers p2
                         WHERE lower(substring(pc.url from '^[a-zA-Z]+://([^/:?#]+)')) = p2.domain
                            OR lower(substring(pc.url from '^[a-zA-Z]+://([^/:?#]+)')) LIKE '%.' || p2.domain)
                  )) AS "requires_review!"
           FROM preview_cards pc
           JOIN preview_card_trends t ON t.preview_card_id = pc.id
           WHERE $3 OR t.allowed
           ORDER BY CASE WHEN t.language = ANY($4) THEN 1 ELSE 0 END DESC, t.score DESC
           LIMIT $1 OFFSET $2"#,
        limit, offset, staff, languages,
    )
    .fetch_all(&state.db)
    .await?;

    let ids: Vec<i64> = rows.iter().map(|r| r.id).collect();
    let mut by_id = super::preview_cards::by_ids(state, &ids, viewer_id).await?;
    let mut cards = Vec::with_capacity(rows.len());
    for r in rows {
        let Some(mut card) = by_id.remove(&r.id) else {
            continue;
        };
        // `REST::Trends::LinkSerializer#history`.
        card.history = Some(
            crate::moderation::history::days(state, "links", r.id)
                .await
                .into_iter()
                .map(|d| super::types::TagHistory {
                    day: d.day.to_string(),
                    uses: d.uses.to_string(),
                    accounts: d.accounts.to_string(),
                })
                .collect(),
        );
        cards.push((card, r.id, r.requires_review));
    }
    Ok(cards)
}

#[cfg(test)]
mod limit_tests {
    use super::{RubyInt, TrendParams};

    fn limit(given: Option<i64>, default: i64) -> i64 {
        TrendParams {
            limit: given.map(RubyInt),
            offset: None,
        }
        .limit(default)
    }

    #[test]
    fn limit_param_semantics() {
        assert_eq!(limit(None, 10), 10);
        assert_eq!(limit(Some(0), 10), 0);
        assert_eq!(limit(Some(-5), 10), 5);
        assert_eq!(limit(Some(15), 10), 15);
        assert_eq!(limit(Some(50), 10), 20);
        assert_eq!(limit(Some(50), 20), 40);
    }
}
