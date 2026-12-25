//! `GET /api/v2/search`: `Api::V2::SearchController` and `SearchService`.
//!
//! Mastodon: app/controllers/api/v2/search_controller.rb
//! Mastodon: app/services/search_service.rb
//! Mastodon: app/serializers/rest/search_serializer.rb

use axum::{
    extract::{Extension, Query},
    Json,
};
use serde::Deserialize;

use super::{
    accounts::batch_accounts_to_api,
    extractors::FlexBool,
    status_serialize::{build_status, fetch_reblog_data, fetch_status_media},
    timelines::{feed_reach, FeedKind},
    types::{SearchResults, Tag},
};
use crate::{
    api::mastodon::resolve_url::Resolved,
    error::{AppError, AppResult},
    fasp::QueryFasp,
    middleware::{AuthenticatedUser, ResolvedInstance},
    search::ruby_to_i,
    state::AppState,
};

/// `RESULTS_LIMIT`.
const RESULTS_LIMIT: i64 = 20;

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub q: Option<String>,
    #[serde(rename = "type")]
    pub search_type: Option<String>,
    pub limit: Option<String>,
    pub offset: Option<String>,
    pub resolve: Option<FlexBool>,
    pub following: Option<FlexBool>,
    pub account_id: Option<String>,
    pub exclude_unreviewed: Option<FlexBool>,
    pub min_id: Option<String>,
    pub max_id: Option<String>,
}

fn truthy(value: Option<FlexBool>) -> bool {
    value.is_some_and(|FlexBool(b)| b)
}

fn present(value: Option<&str>) -> Option<&str> {
    value.filter(|v| !v.trim().is_empty())
}

pub async fn search(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Query(q): Query<SearchQuery>,
    auth: Option<Extension<AuthenticatedUser>>,
    query_fasp: Option<Extension<QueryFasp>>,
) -> AppResult<Json<SearchResults>> {
    let query_fasp = query_fasp.map(|Extension(asks)| asks);
    // `authorize_if_got_token! :read, :'read:search'`.
    if let Some(Extension(ref auth)) = auth {
        auth.require_scope("read:search")?;
    }
    // `validate_search_params!`: `params.require(:q)`.
    let Some(raw_query) = present(q.q.as_deref()) else {
        return Err(AppError::BadRequest(
            "param is missing or the value is empty: q".into(),
        ));
    };
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);
    let resolve = truthy(q.resolve);

    // Pagination and remote resolution both need a signed-in user
    // (`query_pagination_error`, `remote_resolve_error`).
    if viewer_id.is_none() {
        if present(q.offset.as_deref()).is_some() {
            return Err(AppError::UnauthorizedMsg(
                "Search queries pagination is not supported without authentication".into(),
            ));
        }
        if resolve {
            return Err(AppError::UnauthorizedMsg(
                "Search queries that resolve remote resources are not supported without authentication".into(),
            ));
        }
    }

    // `require_valid_pagination_options!`.
    let limit_param = q.limit.as_deref().map(ruby_to_i);
    let offset_param = q.offset.as_deref().map(ruby_to_i);
    if limit_param.is_some_and(|l| l < 0) || offset_param.is_some_and(|o| o < 0) {
        return Err(AppError::BadRequest(
            "Pagination values for `offset` and `limit` must be positive".into(),
        ));
    }
    // `limit_param(RESULTS_LIMIT)`.
    let limit = limit_param.map_or(RESULTS_LIMIT, |l| l.abs().min(RESULTS_LIMIT * 2));

    // `SearchService#call`.
    let query = crate::search::normalize_query(raw_query);
    let search_type = present(q.search_type.as_deref());
    // A page past the first is only for a search of one type.
    let offset = if search_type.is_none() {
        0
    } else {
        offset_param.unwrap_or(0)
    };
    let mut results = SearchResults {
        accounts: vec![],
        statuses: vec![],
        hashtags: vec![],
        collections: vec![],
    };
    if query.is_empty() || limit == 0 {
        return Ok(Json(results));
    }

    // `url_query?`: a URL is resolved rather than searched, and only when the
    // caller asked to resolve. `ResolveURLService` fetches the URL, following
    // the `rel="alternate"` link when what answers is a page rather than an
    // object, so a server that serves its objects from a different path than
    // its pages resolves like any other.
    // The scheme is matched in any case, as `%r{\Ahttps?://}i` matches it.
    if resolve && url_query(&query) {
        if offset == 0 {
            resolve_url_into(&state, &query, viewer_id, search_type, &mut results).await?;
        }
        return Ok(Json(results));
    }

    let wants = |kind: &str| search_type.is_none_or(|t| t == kind);

    // The three searches are independent, so they run at once: a response
    // waits for the slowest (post search, without Elasticsearch) rather than
    // for all three in turn. The results are the same as running them in
    // turn, so this is not recorded as a divergence.
    let accounts = async {
        if !wants("accounts") {
            return Ok(vec![]);
        }
        if query_fasp == Some(QueryFasp::Accounts) {
            crate::fasp::query_account_search_providers(&state, &query).await;
        }
        let found = crate::search::accounts::search(
            &state,
            &query,
            viewer_id,
            &crate::search::accounts::Options {
                limit,
                offset,
                resolve,
                following: truthy(q.following),
                use_searchable_text: true,
            },
        )
        .await?;
        AppResult::Ok(batch_accounts_to_api(&state, &found).await)
    };

    // Post search requires a signed-in user; without Elasticsearch use ILIKE.
    let statuses = async {
        let Some(viewer) = viewer_id.filter(|_| wants("statuses")) else {
            return Ok(vec![]);
        };
        // A search for everything asks too, for the next one to find: its one
        // refresh header is the account search's.
        if query_fasp == Some(QueryFasp::Posts) || (query_fasp.is_some() && search_type.is_none()) {
            crate::fasp::query_post_search_providers(&state, &query).await;
        }
        let parse_id = |v: Option<&str>| present(v).map(ruby_to_i);
        // What a hashtag's timeline may show the searcher, a search for the
        // hashtag may too; nothing, when the timeline would refuse them.
        let tag_feed = feed_reach(
            &state,
            auth.as_ref().map(|Extension(a)| a),
            FeedKind::Topic,
            false,
            false,
        )
        .await
        .ok()
        .filter(|reach| !reach.nothing);
        let options = crate::search::elasticsearch::StatusOptions {
            limit,
            offset,
            account_id: parse_id(q.account_id.as_deref()),
            min_id: parse_id(q.min_id.as_deref()),
            max_id: parse_id(q.max_id.as_deref()),
            local_tag_feed: tag_feed.as_ref().is_some_and(|r| !r.remote_only),
            remote_tag_feed: tag_feed.as_ref().is_some_and(|r| !r.local_only),
        };
        use crate::search::elasticsearch::StatusSearchError;
        let ids = if state.search.is_none() {
            crate::search::statuses::search(&state, &query, viewer, &options).await?
        } else {
            match crate::search::elasticsearch::statuses(&state, &query, viewer, &options).await {
                Ok(ids) => ids,
                Err(StatusSearchError::AccountNotFound) => return Err(AppError::NotFound),
                Err(StatusSearchError::NoKeyword) => {
                    return Err(AppError::BadRequest(
                        "At least one keyword or phrase is required".into(),
                    ))
                }
                Err(StatusSearchError::InvalidDate) => {
                    return Err(AppError::Unprocessable("Invalid date supplied".into()))
                }
                Err(StatusSearchError::App(e)) => return Err(e),
            }
        };
        render_statuses(&state, &ids, viewer).await
    };

    let hashtags = async {
        if !wants("hashtags") {
            return Ok(vec![]);
        }
        let found = crate::search::tags::search(
            &state,
            &query,
            &crate::search::tags::Options {
                limit,
                offset,
                exclude_unreviewed: truthy(q.exclude_unreviewed),
            },
        )
        .await?;
        render_tags(&state, instance.web_domain(), &found, viewer_id).await
    };

    // Each runs to the end even when another fails, and the first failure in
    // Mastodon's order is the one reported, so a failed search has the same
    // side effects and the same error as `SearchService`'s, which runs them
    // in turn: a remote account WebFinger found is still stored.
    let (accounts, statuses, hashtags) = tokio::join!(accounts, statuses, hashtags);
    results.accounts = accounts?;
    results.statuses = statuses?;
    results.hashtags = hashtags?;

    Ok(Json(results))
}

/// `url_resource_results`: what the URL names, when it is of the type asked
/// for.
/// Whether `query` starts with `http://` or `https://`, in any case.
fn url_query(query: &str) -> bool {
    ["http://", "https://"].iter().any(|scheme| {
        query
            .get(..scheme.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(scheme))
    })
}

async fn resolve_url_into(
    state: &AppState,
    query: &str,
    viewer_id: Option<i64>,
    search_type: Option<&str>,
    results: &mut SearchResults,
) -> AppResult<()> {
    match crate::api::mastodon::resolve_url::resolve_url(state, query, viewer_id).await? {
        Some(Resolved::Status(id)) if search_type.is_none_or(|t| t == "statuses") => {
            let s = sqlx::query_as!(
                crate::db::models::Status,
                "SELECT
                 id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
                 sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
                 account_id, application_id, in_reply_to_account_id, poll_id, deleted_at,
                 edited_at, trendable, ordered_media_attachment_ids, fetched_replies_at,
                 quote_approval_policy
                 FROM statuses WHERE id = $1 AND deleted_at IS NULL",
                id,
            )
            .fetch_one(&state.db)
            .await?;
            let account = sqlx::query_as!(
                crate::db::models::Account,
                "SELECT
                 id, username, domain, public_key, created_at, updated_at, note, display_name,
                 uri, url, avatar_file_name, avatar_content_type, avatar_file_size,
                 avatar_updated_at, header_file_name, header_content_type, header_file_size,
                 header_updated_at, avatar_remote_url, locked, header_remote_url,
                 last_webfingered_at, inbox_url, outbox_url, shared_inbox_url, followers_url,
                 protocol, memorial, moved_to_account_id, featured_collection_url, fields,
                 actor_type, discoverable, also_known_as, silenced_at, suspended_at,
                 hide_collections, avatar_storage_schema_version, header_storage_schema_version,
                 suspension_origin, sensitized_at, trendable, reviewed_at, requested_review_at,
                 indexable, attribution_domains, following_url, id_scheme,
                 feature_approval_policy, avatar_description, header_description, show_media,
                 show_media_replies, show_featured, collections_url, requested_deletion_at
                 FROM accounts WHERE id = $1",
                s.account_id
            )
            .fetch_one(&state.db)
            .await?;
            let media = fetch_status_media(state, s.id).await?;
            let reblog = fetch_reblog_data(state, &s).await?;
            // The viewer's context, so that quote_approval and the interaction
            // flags describe the requester rather than defaulting to unknown.
            let ctx = if let Some(vid) = viewer_id {
                super::statuses::batch_viewer_contexts(state, vid, &[s.id])
                    .await?
                    .remove(&s.id)
            } else {
                None
            };
            results.statuses = vec![build_status(state, &s, &account, media, reblog, ctx).await?];
        }
        Some(Resolved::Account(id)) if search_type.is_none_or(|t| t == "accounts") => {
            let account = sqlx::query_as!(
                crate::db::models::Account,
                "SELECT
                 id, username, domain, public_key, created_at, updated_at, note, display_name,
                 uri, url, avatar_file_name, avatar_content_type, avatar_file_size,
                 avatar_updated_at, header_file_name, header_content_type, header_file_size,
                 header_updated_at, avatar_remote_url, locked, header_remote_url,
                 last_webfingered_at, inbox_url, outbox_url, shared_inbox_url, followers_url,
                 protocol, memorial, moved_to_account_id, featured_collection_url, fields,
                 actor_type, discoverable, also_known_as, silenced_at, suspended_at,
                 hide_collections, avatar_storage_schema_version, header_storage_schema_version,
                 suspension_origin, sensitized_at, trendable, reviewed_at, requested_review_at,
                 indexable, attribution_domains, following_url, id_scheme,
                 feature_approval_policy, avatar_description, header_description, show_media,
                 show_media_replies, show_featured, collections_url, requested_deletion_at
                 FROM accounts WHERE id = $1",
                id,
            )
            .fetch_one(&state.db)
            .await?;
            results.accounts = batch_accounts_to_api(state, &[account]).await;
        }
        _ => {}
    }
    Ok(())
}

/// The posts found, rendered in the order found.
async fn render_statuses(
    state: &AppState,
    ids: &[i64],
    viewer: i64,
) -> AppResult<Vec<super::types::Status>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let rows = sqlx::query_as::<_, crate::db::models::Status>(
        "SELECT * FROM statuses WHERE id = ANY($1) AND deleted_at IS NULL",
    )
    .bind(ids)
    .fetch_all(&state.db)
    .await?;
    let mut by_id: std::collections::HashMap<i64, crate::db::models::Status> =
        rows.into_iter().map(|s| (s.id, s)).collect();
    let ordered: Vec<crate::db::models::Status> =
        ids.iter().filter_map(|id| by_id.remove(id)).collect();
    super::timelines::build_status_list_with_filters(state, ordered, Some(viewer)).await
}

/// `REST::TagSerializer` for each hashtag found: its history, and for a
/// signed-in user whether they follow and feature it.
async fn render_tags(
    state: &AppState,
    domain: &str,
    found: &[crate::search::tags::FoundTag],
    viewer_id: Option<i64>,
) -> AppResult<Vec<Tag>> {
    let ids: Vec<i64> = found.iter().map(|t| t.id).collect();
    let histories = super::tags::fetch_tags_histories(state, &ids).await;
    let (followed, featured): (Vec<i64>, Vec<i64>) = match viewer_id {
        Some(viewer) => (
            sqlx::query_scalar!(
                "SELECT tag_id FROM tag_follows WHERE account_id = $1 AND tag_id = ANY($2)",
                viewer,
                &ids,
            )
            .fetch_all(&state.db)
            .await?,
            sqlx::query_scalar!(
                "SELECT tag_id FROM featured_tags WHERE account_id = $1 AND tag_id = ANY($2)",
                viewer,
                &ids,
            )
            .fetch_all(&state.db)
            .await?,
        ),
        None => (vec![], vec![]),
    };
    Ok(found
        .iter()
        .map(|t| Tag {
            id: t.id.to_string(),
            name: t.display_name.clone(),
            url: crate::formatter::text::tag_url(domain, &t.name),
            history: histories.get(&t.id).cloned().unwrap_or_default(),
            following: viewer_id.map(|_| followed.contains(&t.id)),
            featuring: viewer_id.map(|_| featured.contains(&t.id)),
        })
        .collect())
}
