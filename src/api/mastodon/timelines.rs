//! Timelines: home, list, public, hashtag and link.
//!
//! Mastodon: app/controllers/api/v1/timelines/, app/models/home_feed.rb
//! Mastodon: app/models/list_feed.rb, app/models/public_feed.rb
//! Mastodon: app/models/tag_feed.rb, app/models/link_feed.rb

use crate::{
    db::models::Status as DbStatus,
    entities::{
        status_lists::build_status_list_with_filters,
        types::{PaginationParams, Status},
    },
    error::{AppError, AppResult},
    feed::{
        self,
        reach::{feed_reach, FeedKind},
    },
    http::middleware::AuthenticatedUser,
    state::AppState,
};
use axum::{
    extract::{Extension, Path, Query},
    http::{header, HeaderMap, Uri},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct PublicTimelineQuery {
    #[serde(flatten)]
    pub pagination: PaginationParams,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub local: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub remote: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub only_media: Option<bool>,
    /// Eunha's: leave out the posts of accounts the viewer follows and their
    /// own, which their home timeline has.
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub exclude_following: Option<bool>,
}

/// `to_a_paginated_by_id`: a `min_id` page is fetched oldest first, so it
/// starts just past `min_id`, and handed over newest first like any other.
pub(crate) fn newest_first<T>(min_id: Option<i64>, mut page: Vec<T>) -> Vec<T> {
    if min_id.is_some() {
        page.reverse();
    }
    page
}

// ── GET /api/v1/timelines/public ──────────────────────────────────────────

pub async fn public_timeline(
    state: AppState,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<PublicTimelineQuery>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<impl IntoResponse> {
    let limit = q.pagination.limit_clamped(20, 40);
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
    let min_id = q
        .pagination
        .min_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let reach = feed_reach(
        &state,
        auth.as_ref().map(|Extension(a)| a),
        FeedKind::Live,
        q.local.unwrap_or(false),
        q.remote.unwrap_or(false),
    )
    .await?;
    if reach.nothing {
        return Ok(with_pagination_link(&req_headers, &uri, vec![]).into_response());
    }
    let (local_only, remote_only) = (reach.local_only, reach.remote_only);
    let only_media = q.only_media.unwrap_or(false);
    let exclude_following = q.exclude_following.unwrap_or(false);
    let viewer_id: Option<i64> = auth.as_ref().map(|Extension(a)| a.account_id);

    // min_id: return oldest items just after min_id (ASC); else DESC
    let statuses = if min_id.is_some() {
        sqlx::query_as!(
            DbStatus,
            r#"SELECT
                 s.id, s.uri, s.text, s.created_at, s.updated_at, s.in_reply_to_id,
                 s.reblog_of_id, s.url, s.sensitive, s.visibility, s.spoiler_text, s.reply,
                 s.language, s.conversation_id, s.local, s.account_id, s.application_id,
                 s.in_reply_to_account_id, s.poll_id, s.deleted_at, s.edited_at, s.trendable,
                 s.ordered_media_attachment_ids, s.fetched_replies_at, s.quote_approval_policy
               FROM statuses s
               JOIN accounts a ON a.id = s.account_id
               WHERE s.visibility = 0
                 AND s.deleted_at IS NULL
                 AND s.reblog_of_id IS NULL
                 AND (NOT s.reply OR s.in_reply_to_account_id = s.account_id)
                 -- A post opening with someone else's mention (`crate::statuses::leading_mention`).
                 AND NOT (NOT s.reply AND eunha.opens_with_mention(s.text, a.domain IS NULL)
                          AND EXISTS (SELECT 1 FROM mentions om
                                      WHERE om.status_id = s.id AND NOT om.silent
                                        AND om.account_id <> s.account_id))
                 -- As `index_statuses_local_20190824` has it, so that it is used.
                 AND (NOT $1::bool OR ((s.local OR s.uri IS NULL) AND a.domain IS NULL))
                 AND (NOT $4::bool OR a.domain IS NOT NULL)
                 AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                 AND a.silenced_at IS NULL
                 AND ($6::bigint IS NULL OR a.domain IS NULL OR NOT EXISTS (
                     SELECT 1 FROM account_domain_blocks udb WHERE udb.account_id = $6 AND udb.domain = a.domain
                 ))
                 -- `language_scope`: the viewer's chosen languages, if any.
                 AND ($6::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM users vu WHERE vu.account_id = $6
                       AND cardinality(vu.chosen_languages) > 0
                       AND (s.language IS NULL OR NOT (s.language = ANY(vu.chosen_languages)))
                 ))
                 AND ($2::bigint IS NULL OR s.id > $2)
                 AND (NOT $5::bool OR EXISTS (SELECT 1 FROM media_attachments WHERE status_id = s.id))
                 AND (s.text != ''
                      OR s.poll_id IS NOT NULL
                      OR EXISTS (SELECT 1 FROM media_attachments WHERE status_id = s.id))
                 AND ($6::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM blocks b
                     WHERE (b.account_id = $6 AND b.target_account_id = s.account_id)
                        OR (b.account_id = s.account_id AND b.target_account_id = $6)
                 ))
                 AND ($6::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM mutes mu
                     WHERE mu.account_id = $6 AND mu.target_account_id = s.account_id
                 ))
                 AND (NOT $7::bool OR $6::bigint IS NULL OR (s.account_id <> $6 AND NOT EXISTS (
                     SELECT 1 FROM follows f
                     WHERE f.account_id = $6 AND f.target_account_id = s.account_id
                 )))
               ORDER BY s.id ASC
               LIMIT $3"#,
            local_only,
            min_id,
            limit,
            remote_only,
            only_media,
            viewer_id,
            exclude_following,
        )
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query_as!(
            DbStatus,
            r#"SELECT
                 s.id, s.uri, s.text, s.created_at, s.updated_at, s.in_reply_to_id,
                 s.reblog_of_id, s.url, s.sensitive, s.visibility, s.spoiler_text, s.reply,
                 s.language, s.conversation_id, s.local, s.account_id, s.application_id,
                 s.in_reply_to_account_id, s.poll_id, s.deleted_at, s.edited_at, s.trendable,
                 s.ordered_media_attachment_ids, s.fetched_replies_at, s.quote_approval_policy
               FROM statuses s
               JOIN accounts a ON a.id = s.account_id
               WHERE s.visibility = 0
                 AND s.deleted_at IS NULL
                 AND s.reblog_of_id IS NULL
                 AND (NOT s.reply OR s.in_reply_to_account_id = s.account_id)
                 -- A post opening with someone else's mention (`crate::statuses::leading_mention`).
                 AND NOT (NOT s.reply AND eunha.opens_with_mention(s.text, a.domain IS NULL)
                          AND EXISTS (SELECT 1 FROM mentions om
                                      WHERE om.status_id = s.id AND NOT om.silent
                                        AND om.account_id <> s.account_id))
                 -- As `index_statuses_local_20190824` has it, so that it is used.
                 AND (NOT $1::bool OR ((s.local OR s.uri IS NULL) AND a.domain IS NULL))
                 AND (NOT $5::bool OR a.domain IS NOT NULL)
                 AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                 AND a.silenced_at IS NULL
                 AND ($7::bigint IS NULL OR a.domain IS NULL OR NOT EXISTS (
                     SELECT 1 FROM account_domain_blocks udb WHERE udb.account_id = $7 AND udb.domain = a.domain
                 ))
                 -- `language_scope`: the viewer's chosen languages, if any.
                 AND ($7::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM users vu WHERE vu.account_id = $7
                       AND cardinality(vu.chosen_languages) > 0
                       AND (s.language IS NULL OR NOT (s.language = ANY(vu.chosen_languages)))
                 ))
                 AND ($2::bigint IS NULL OR s.id < $2)
                 AND ($4::bigint IS NULL OR s.id > $4)
                 AND (NOT $6::bool OR EXISTS (SELECT 1 FROM media_attachments WHERE status_id = s.id))
                 AND (s.text != ''
                      OR s.poll_id IS NOT NULL
                      OR EXISTS (SELECT 1 FROM media_attachments WHERE status_id = s.id))
                 AND ($7::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM blocks b
                     WHERE (b.account_id = $7 AND b.target_account_id = s.account_id)
                        OR (b.account_id = s.account_id AND b.target_account_id = $7)
                 ))
                 AND ($7::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM mutes mu
                     WHERE mu.account_id = $7 AND mu.target_account_id = s.account_id
                 ))
                 AND (NOT $8::bool OR $7::bigint IS NULL OR (s.account_id <> $7 AND NOT EXISTS (
                     SELECT 1 FROM follows f
                     WHERE f.account_id = $7 AND f.target_account_id = s.account_id
                 )))
               ORDER BY s.id DESC
               LIMIT $3"#,
            local_only,
            max_id,
            limit,
            since_id,
            remote_only,
            only_media,
            viewer_id,
            exclude_following,
        )
        .fetch_all(&state.db)
        .await?
    };

    let statuses = newest_first(min_id, statuses);
    render_timeline(&state, &req_headers, &uri, statuses, viewer_id).await
}

/// Whether the local timeline has any post for a visitor, by the conditions
/// [`public_timeline`] has for one. Without any, the web client shows a
/// visitor there what About says, and leaves the timeline out of the sidebar.
pub async fn local_timeline_has_posts(state: &AppState) -> bool {
    sqlx::query_scalar::<_, bool>(
        r#"SELECT EXISTS (
               SELECT 1 FROM statuses s
               JOIN accounts a ON a.id = s.account_id
               WHERE s.visibility = 0
                 AND s.deleted_at IS NULL
                 AND s.reblog_of_id IS NULL
                 AND (NOT s.reply OR s.in_reply_to_account_id = s.account_id)
                 AND NOT (NOT s.reply AND eunha.opens_with_mention(s.text, true)
                          AND EXISTS (SELECT 1 FROM mentions om
                                      WHERE om.status_id = s.id AND NOT om.silent
                                        AND om.account_id <> s.account_id))
                 -- As `index_statuses_local_20190824` has it, so that it is used.
                 AND (s.local OR s.uri IS NULL) AND a.domain IS NULL
                 AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                 AND a.silenced_at IS NULL
                 AND (s.text != ''
                      OR s.poll_id IS NOT NULL
                      OR EXISTS (SELECT 1 FROM media_attachments WHERE status_id = s.id))
           )"#,
    )
    .fetch_one(&state.db)
    .await
    // A failed query leaves the timeline in the sidebar.
    .unwrap_or(true)
}

// ── GET /api/v1/timelines/home ────────────────────────────────────────────

/// `HomeFeed`'s `options`: what `Feed#from_redis` then leaves out.
#[derive(Debug, Default, Deserialize)]
pub struct HomeFeedFilters {
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    exclude_direct: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    exclude_reblogs: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    exclude_quotes: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    exclude_replies: Option<bool>,
}

impl HomeFeedFilters {
    fn any(&self) -> bool {
        [
            self.exclude_direct,
            self.exclude_reblogs,
            self.exclude_quotes,
            self.exclude_replies,
        ]
        .contains(&Some(true))
    }
}

pub async fn home_timeline(
    state: AppState,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<PaginationParams>,
    Query(filters): Query<HomeFeedFilters>,
    Query(with_above): Query<crate::entities::posts_above::WithAbove>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:statuses")?;
    let limit = q.limit_clamped(20, 40);
    let max_id = q.max_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let since_id = q.since_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let min_id = q.min_id.as_deref().and_then(|s| s.parse::<i64>().ok());

    // `HomeFeed#get`: what the feed holds, which reading never changes.
    let mut redis = state.redis.clone();
    let ids = feed::feed_get(
        &mut redis,
        &state.redis_keys,
        auth.account_id,
        max_id,
        since_id,
        min_id,
        // With a filter, the limit is what is left of what the range holds.
        if filters.any() {
            isize::MAX
        } else {
            limit as isize
        },
    )
    .await;
    let statuses = if filters.any() {
        filtered_feed_statuses(
            &state,
            &ids,
            &filters,
            auth.account_id,
            limit,
            min_id.is_some(),
        )
        .await?
    } else {
        feed_statuses(&state, &ids, auth.account_id).await?
    };

    let viewer_id = Some(auth.account_id);
    let mut statuses = build_status_list_with_filters(&state, statuses, viewer_id).await?;
    if with_above.asked() {
        crate::entities::posts_above::attach(&state, &mut statuses, viewer_id).await?;
    }
    let mut resp = timeline_response(&state, &req_headers, &uri, statuses, viewer_id).await;
    // `add_async_refresh_header(account_home_feed.async_refresh, retry_seconds:
    // 5)`, and `206` while `regenerating?`.
    let refresh = crate::feed::home::async_refresh(&state, auth.account_id).await;
    if let Some(value) = refresh.header_value(&state, crate::feed::home::RETRY_SECONDS) {
        if let Ok(value) = axum::http::HeaderValue::from_str(&value) {
            resp.headers_mut()
                .insert(crate::async_refresh::HEADER, value);
        }
    }
    if refresh.is_running() {
        *resp.status_mut() = axum::http::StatusCode::PARTIAL_CONTENT;
    }
    Ok(resp)
}

/// `Status.where(id: unhydrated)`, as `Feed#from_redis` hands a feed's ids
/// over, and as the home and list timelines then render them: what is kept
/// (`Status.kept`), newest first (`recent`), with no filter of its own — what
/// a feed may hold was decided as it was written.
async fn feed_statuses(state: &AppState, ids: &[i64], viewer_id: i64) -> AppResult<Vec<DbStatus>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    Ok(sqlx::query_as!(
        DbStatus,
        "SELECT
         id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url, sensitive,
         visibility, spoiler_text, reply, language, conversation_id, local, account_id,
         application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at, trendable,
         ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         FROM statuses WHERE id = ANY($1) AND deleted_at IS NULL
           -- A feed may still hold what its owner no longer follows.
           AND (visibility <> 2 OR account_id = $2 OR EXISTS (
                 SELECT 1 FROM follows fo
                 WHERE fo.account_id = $2 AND fo.target_account_id = statuses.account_id))
         ORDER BY id DESC",
        ids,
        viewer_id,
    )
    .fetch_all(&state.db)
    .await?)
}

/// `Feed#from_redis` with a filter: of the feed's `ids`, those left, as many
/// as asked for from the newest down, or with `min_id` from the oldest up.
/// `in_reply_to_id: @id` compares a status with the feed's account id, as
/// upstream does, whose comment says to beware of it.
async fn filtered_feed_statuses(
    state: &AppState,
    ids: &[i64],
    filters: &HomeFeedFilters,
    account_id: i64,
    limit: i64,
    from_oldest: bool,
) -> AppResult<Vec<DbStatus>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    Ok(sqlx::query_as!(
        DbStatus,
        r#"SELECT
             id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
             sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
             account_id, application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at,
             trendable, ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
          FROM (
             SELECT * FROM statuses s
             WHERE s.id = ANY($1) AND s.deleted_at IS NULL
               AND (NOT $2 OR s.visibility <> 3)
               AND (s.visibility <> 2 OR s.account_id = $6 OR EXISTS (
                     SELECT 1 FROM follows fo
                     WHERE fo.account_id = $6 AND fo.target_account_id = s.account_id))
               AND (NOT $3 OR s.reblog_of_id IS NULL)
               AND (NOT $4 OR NOT EXISTS (SELECT 1 FROM quotes q WHERE q.status_id = s.id))
               AND (NOT $5 OR s.in_reply_to_id IS NULL OR s.in_reply_to_id = $6)
             ORDER BY CASE WHEN $8 THEN s.id END ASC, s.id DESC
             LIMIT $7
           ) left_over ORDER BY id DESC"#,
        ids,
        filters.exclude_direct.unwrap_or(false),
        filters.exclude_reblogs.unwrap_or(false),
        filters.exclude_quotes.unwrap_or(false),
        filters.exclude_replies.unwrap_or(false),
        account_id,
        limit,
        from_oldest,
    )
    .fetch_all(&state.db)
    .await?)
}

// ── GET /api/v1/timelines/list/:id ───────────────────────────────────────

pub async fn list_timeline(
    state: AppState,
    Path(list_id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<PaginationParams>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:statuses")?;
    sqlx::query_scalar!(
        "SELECT id FROM lists WHERE id = $1 AND account_id = $2",
        list_id,
        auth.account_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let limit = q.limit_clamped(20, 40);
    let max_id = q.max_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let since_id = q.since_id.as_deref().and_then(|s| s.parse::<i64>().ok());
    let min_id = q.min_id.as_deref().and_then(|s| s.parse::<i64>().ok());

    // `ListFeed#get`: what the feed holds, which reading never changes.
    let mut redis = state.redis.clone();
    let ids = feed::list_feed_get(
        &mut redis,
        &state.redis_keys,
        list_id,
        max_id,
        since_id,
        min_id,
        limit as isize,
    )
    .await;
    let statuses = feed_statuses(&state, &ids, auth.account_id).await?;

    render_timeline(&state, &req_headers, &uri, statuses, Some(auth.account_id)).await
}

// ── GET /api/v1/timelines/tag/:hashtag ───────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct TagTimelineQuery {
    #[serde(flatten)]
    pub pagination: PaginationParams,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub local: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub remote: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub only_media: Option<bool>,
}

pub async fn tag_timeline(
    state: AppState,
    Path(hashtag): Path<String>,
    uri: Uri,
    req_headers: HeaderMap,
    Query(q): Query<TagTimelineQuery>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<impl IntoResponse> {
    // `api_v1_timelines_tag_url params[:id], …`: the links' path written
    // from the tag again, escaped as Rails escapes a path segment, rather
    // than as the request spelled it.
    let path = format!(
        "/api/v1/timelines/tag/{}",
        crate::formatter::text::escape_segment(&hashtag)
    );
    let uri = match uri.query() {
        Some(query) => format!("{path}?{query}"),
        None => path,
    }
    .parse::<Uri>()
    .unwrap_or(uri);
    let limit = q.pagination.limit_clamped(20, 40);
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
    let min_id = q
        .pagination
        .min_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let reach = feed_reach(
        &state,
        auth.as_ref().map(|Extension(a)| a),
        FeedKind::Topic,
        q.local.unwrap_or(false),
        q.remote.unwrap_or(false),
    )
    .await?;
    if reach.nothing {
        return Ok(with_pagination_link(&req_headers, &uri, vec![]).into_response());
    }
    let (local_only, remote_only) = (reach.local_only, reach.remote_only);
    let only_media = q.only_media.unwrap_or(false);
    let tag_name = hashtag.to_lowercase();

    let collect_tag_filter = |key_plain: &str, key_bracket: &str| -> Option<Vec<String>> {
        let v: Vec<String> = url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
            .filter(|(k, _)| k == key_plain || k == key_bracket)
            .map(|(_, v)| v.to_lowercase())
            .collect();
        if v.is_empty() {
            None
        } else {
            Some(v)
        }
    };
    let any_tags = collect_tag_filter("any", "any[]");
    let all_tags = collect_tag_filter("all", "all[]");
    let none_tags = collect_tag_filter("none", "none[]");

    // $1=tag_name $2=max_id $3=since_id $4=any $5=all $6=none $7=local_only
    // $8=only_media $9=viewer_id $10=limit $11=remote_only $12=min_id
    let base_conditions = r#"
               JOIN accounts a ON a.id = s.account_id
               WHERE lower(t.name) = $1
                 AND s.visibility = 0
                 AND s.deleted_at IS NULL
                 AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                 AND a.silenced_at IS NULL
                 AND (NOT $7::bool OR a.domain IS NULL)
                 AND (NOT $11::bool OR a.domain IS NOT NULL)
                 AND (NOT $8::bool OR EXISTS (
                     SELECT 1 FROM media_attachments WHERE status_id = s.id
                 ))
                 AND ($4::text[] IS NULL OR EXISTS (
                     SELECT 1 FROM statuses_tags st2
                     JOIN tags t2 ON t2.id = st2.tag_id
                     WHERE st2.status_id = s.id AND lower(t2.name) = ANY($4)
                 ))
                 AND ($5::text[] IS NULL OR (
                     SELECT COUNT(DISTINCT lower(t2.name))
                     FROM statuses_tags st2 JOIN tags t2 ON t2.id = st2.tag_id
                     WHERE st2.status_id = s.id AND lower(t2.name) = ANY($5)
                 ) = array_length($5, 1))
                 AND ($6::text[] IS NULL OR NOT EXISTS (
                     SELECT 1 FROM statuses_tags st2
                     JOIN tags t2 ON t2.id = st2.tag_id
                     WHERE st2.status_id = s.id AND lower(t2.name) = ANY($6)
                 ))
                 AND ($9::bigint IS NULL OR a.domain IS NULL OR NOT EXISTS (
                     SELECT 1 FROM account_domain_blocks udb
                     WHERE udb.account_id = $9 AND udb.domain = a.domain
                 ))
                 AND ($9::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM blocks b
                     WHERE (b.account_id = $9 AND b.target_account_id = s.account_id)
                        OR (b.account_id = s.account_id AND b.target_account_id = $9)
                 ))
                 AND ($9::bigint IS NULL OR NOT EXISTS (
                     SELECT 1 FROM mutes mu
                     WHERE mu.account_id = $9 AND mu.target_account_id = s.account_id
                 ))"#;

    let viewer_id: Option<i64> = auth.as_ref().map(|Extension(a)| a.account_id);

    // With `min_id`, the page just after it, oldest first, as
    // `paginate_by_min_id` takes it.
    let order = if min_id.is_some() { "ASC" } else { "DESC" };
    let sql = format!(
        r#"SELECT s.* FROM statuses s
           JOIN statuses_tags st ON st.status_id = s.id
           JOIN tags t ON t.id = st.tag_id
           {base_conditions}
             AND ($2::bigint IS NULL OR s.id < $2)
             AND ($3::bigint IS NULL OR s.id > $3)
             AND ($12::bigint IS NULL OR s.id > $12)
           ORDER BY s.id {order}
           LIMIT $10"#
    );
    let statuses: Vec<DbStatus> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(&tag_name)
        .bind(max_id)
        .bind(since_id)
        .bind(&any_tags)
        .bind(&all_tags)
        .bind(&none_tags)
        .bind(local_only)
        .bind(only_media)
        .bind(viewer_id)
        .bind(limit)
        .bind(remote_only)
        .bind(min_id)
        .fetch_all(&state.db)
        .await?;
    let statuses = newest_first(min_id, statuses);
    render_timeline(&state, &req_headers, &uri, statuses, viewer_id).await
}

/// A page of a timeline as the API answers it: rendered for `viewer_id`,
/// with the viewer's filter matches and `feature_approval.current_user` set
/// as it is rendered, so the response is not read back to set it, and the
/// pagination `Link`.
async fn render_timeline(
    state: &AppState,
    req_headers: &HeaderMap,
    uri: &Uri,
    statuses: Vec<DbStatus>,
    viewer_id: Option<i64>,
) -> AppResult<Response> {
    let result = build_status_list_with_filters(state, statuses, viewer_id).await?;
    Ok(timeline_response(state, req_headers, uri, result, viewer_id).await)
}

/// [`render_timeline`] once its statuses are built.
async fn timeline_response(
    state: &AppState,
    req_headers: &HeaderMap,
    uri: &Uri,
    mut result: Vec<Status>,
    viewer_id: Option<i64>,
) -> Response {
    let hydrated = match viewer_id {
        Some(viewer) => {
            crate::entities::feature_approval::hydrate_statuses(state, viewer, &mut result).await;
            true
        }
        None => false,
    };
    let mut resp = with_pagination_link(req_headers, uri, result).into_response();
    if hydrated {
        resp.extensions_mut()
            .insert(crate::entities::feature_approval::Hydrated);
    }
    resp
}

fn with_pagination_link(
    req_headers: &HeaderMap,
    uri: &Uri,
    statuses: Vec<Status>,
) -> impl IntoResponse {
    let link = statuses
        .first()
        .zip(statuses.last())
        .map(|(newest, oldest)| {
            let extra = super::non_pagination_query(uri.query());
            super::link_header(req_headers, uri.path(), &extra, &newest.id, &oldest.id)
        });
    let mut headers = HeaderMap::new();
    if let Some(v) = link {
        if let Ok(val) = v.parse() {
            headers.insert(header::LINK, val);
        }
    }
    (headers, Json(statuses))
}

// ── GET /api/v1/timelines/link ────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct LinkTimelineQuery {
    pub url: Option<String>,
    #[serde(flatten)]
    pub pagination: PaginationParams,
}

/// `Api::V1::Timelines::LinkController` and `LinkFeed`: public posts by
/// discoverable accounts that carry a trending, allowed link.
pub async fn link_timeline(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    headers: HeaderMap,
    uri: Uri,
    Query(params): Query<LinkTimelineQuery>,
) -> AppResult<impl IntoResponse> {
    let reach = feed_reach(
        &state,
        auth.as_ref().map(|Extension(a)| a),
        FeedKind::Topic,
        false,
        false,
    )
    .await?;

    // `PreviewCard.joins(:trend).merge(PreviewCardTrend.allowed).find_by!(url:)`
    let card_id: i64 = sqlx::query_scalar!(
        r#"SELECT pc.id FROM preview_cards pc
           JOIN preview_card_trends t ON t.preview_card_id = pc.id
           WHERE pc.url = $1 AND t.allowed"#,
        params.url.unwrap_or_default(),
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    if reach.nothing {
        return Ok(with_pagination_link(&headers, &uri, vec![]).into_response());
    }

    let viewer_id = auth.map(|Extension(u)| u.account_id);
    // `limit_param(DEFAULT_STATUSES_LIMIT)`
    let limit = params.pagination.limit_clamped(20, 40);
    let max_id: Option<i64> = params
        .pagination
        .max_id
        .as_deref()
        .and_then(|s| s.parse().ok());
    let since_id: Option<i64> = params
        .pagination
        .since_id
        .as_deref()
        .and_then(|s| s.parse().ok());
    let min_id: Option<i64> = params
        .pagination
        .min_id
        .as_deref()
        .and_then(|s| s.parse().ok());

    let mut statuses = sqlx::query_as!(
        crate::db::models::Status,
        r#"SELECT
             s.id, s.uri, s.text, s.created_at, s.updated_at, s.in_reply_to_id, s.reblog_of_id,
             s.url, s.sensitive, s.visibility, s.spoiler_text, s.reply, s.language,
             s.conversation_id, s.local, s.account_id, s.application_id,
             s.in_reply_to_account_id, s.poll_id, s.deleted_at, s.edited_at, s.trendable,
             s.ordered_media_attachment_ids, s.fetched_replies_at, s.quote_approval_policy
          FROM statuses s
           JOIN preview_cards_statuses spc ON spc.status_id = s.id
           JOIN accounts a ON a.id = s.account_id
           LEFT JOIN users au ON au.account_id = a.id
           WHERE spc.preview_card_id = $1
             AND s.visibility = 0
             AND s.deleted_at IS NULL
             -- `public_scope` and `Account.discoverable`.
             AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
             AND a.silenced_at IS NULL AND a.moved_to_account_id IS NULL
             AND a.discoverable IS TRUE
             AND (a.domain IS NOT NULL OR (au.approved AND au.confirmed_at IS NOT NULL))
             AND EXISTS (SELECT 1 FROM account_stats ast WHERE ast.account_id = a.id)
             AND (NOT $6::bool OR a.domain IS NULL)
             AND (NOT $7::bool OR a.domain IS NOT NULL)
             -- `account_filters_scope`
             AND ($8::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM blocks b
                 WHERE (b.account_id = $8 AND b.target_account_id = s.account_id)
                    OR (b.account_id = s.account_id AND b.target_account_id = $8)
             ))
             AND ($8::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM mutes mu
                 WHERE mu.account_id = $8 AND mu.target_account_id = s.account_id
             ))
             AND ($8::bigint IS NULL OR $6 OR a.domain IS NULL OR NOT EXISTS (
                 SELECT 1 FROM account_domain_blocks udb
                 WHERE udb.account_id = $8 AND udb.domain = a.domain
             ))
             -- `language_scope`
             AND ($8::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM users vu WHERE vu.account_id = $8
                   AND cardinality(vu.chosen_languages) > 0
                   AND (s.language IS NULL OR NOT (s.language = ANY(vu.chosen_languages)))
             ))
             AND ($2::bigint IS NULL OR s.id < $2)
             AND ($3::bigint IS NULL OR s.id > $3)
             AND ($4::bigint IS NULL OR s.id > $4)
           ORDER BY CASE WHEN $4::bigint IS NULL THEN -s.id ELSE s.id END
           LIMIT $5"#,
        card_id,
        max_id,
        since_id,
        min_id,
        limit,
        reach.local_only,
        reach.remote_only,
        viewer_id,
    )
    .fetch_all(&state.db)
    .await?;
    // `to_a_paginated_by_id`: a `min_id` page is taken oldest first, then
    // turned around.
    if min_id.is_some() {
        statuses.reverse();
    }

    render_timeline(&state, &headers, &uri, statuses, viewer_id).await
}
