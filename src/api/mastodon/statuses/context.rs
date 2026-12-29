//! The reply-tree context endpoint (`GET /statuses/:id/context`):
//! ancestors and descendants, with viewer filtering.
//!
//! Mastodon: app/controllers/api/v1/statuses/contexts_controller.rb
//! Mastodon: app/serializers/rest/context_serializer.rb
//! Mastodon: app/models/concerns/status/threading_concern.rb

use super::*;
use crate::db::lookup;
use crate::entities::status_lists::build_status_list_with_filters;
use crate::statuses::visibility::permitted_statuses;

// ── GET /api/v1/statuses/:id/context ──────────────────────────────────────

pub async fn get_status_context(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<axum::response::Response> {
    let root = lookup::status(&state.db, id)
        .await?
        .ok_or(AppError::NotFound)?;

    let viewer_id = auth.map(|Extension(a)| a.account_id);

    // `set_status`: `authorize @status, :show?`.
    match viewer_id {
        Some(vid) => check_status_visible(&state, &root, vid).await?,
        None => check_status_public(&state, &root).await?,
    }

    // `CONTEXT_LIMIT` for a signed-in viewer, with no depth limit; else
    // `ANCESTORS_LIMIT`, `DESCENDANTS_LIMIT` and `DESCENDANTS_DEPTH_LIMIT`.
    let (ancestors_limit, descendants_limit, depth_limit): (i64, i64, Option<i32>) =
        if viewer_id.is_some() {
            (4096, 4096, None)
        } else {
            (40, 60, Some(20))
        };

    // `ancestor_ids`: the chain from the post replied to up to the root,
    // through posts since deleted too, ordered by path (the nearest
    // first), the nearest `limit` kept, then reversed so the root is first.
    let mut ancestor_ids: Vec<i64> = match root.in_reply_to_id {
        None => vec![],
        Some(parent) => {
            sqlx::query_scalar!(
                r#"WITH RECURSIVE search_tree(id, in_reply_to_id, path) AS (
                 SELECT id, in_reply_to_id, ARRAY[id]
                 FROM statuses
                 WHERE id = $1
               UNION ALL
                 SELECT statuses.id, statuses.in_reply_to_id, path || statuses.id
                 FROM search_tree
                 JOIN statuses ON statuses.id = search_tree.in_reply_to_id
                 WHERE NOT statuses.id = ANY(path)
               )
               SELECT id AS "id!" FROM search_tree ORDER BY path LIMIT $2"#,
                parent,
                ancestors_limit,
            )
            .fetch_all(&state.db)
            .await?
        }
    };
    ancestor_ids.reverse();

    // `descendant_ids`: the reply tree under the post, through posts since
    // deleted too, depth first (ordered by path), at most `limit` and
    // `depth` levels deep (each plus one, for the post itself).
    let descendant_ids: Vec<i64> = sqlx::query_scalar!(
        r#"WITH RECURSIVE search_tree(id, path) AS (
             SELECT id, ARRAY[id]
             FROM statuses
             WHERE id = $1
           UNION ALL
             SELECT statuses.id, path || statuses.id
             FROM search_tree
             JOIN statuses ON statuses.in_reply_to_id = search_tree.id
             WHERE COALESCE(array_length(path, 1) < $3, TRUE) AND NOT statuses.id = ANY(path)
           )
           SELECT id AS "id!" FROM search_tree ORDER BY path LIMIT $2"#,
        id,
        descendants_limit + 1,
        depth_limit.map(|depth| depth + 1),
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .filter(|descendant| *descendant != id)
    .collect();

    // `find_statuses_from_tree_path`: what the viewer may see of them, in
    // that order (`permitted_statuses_from_ids(…, stable: true)`), the
    // author's own replies to themself brought to the top of the
    // descendants (`promote: true`), keeping their order.
    let anc_owned = permitted_statuses(&state, &ancestor_ids, viewer_id).await?;
    let desc_owned: Vec<DbStatus> = {
        let permitted = permitted_statuses(&state, &descendant_ids, viewer_id).await?;
        let (self_replies, others): (Vec<DbStatus>, Vec<DbStatus>) = permitted
            .into_iter()
            .partition(|s| s.in_reply_to_account_id == Some(s.account_id));
        self_replies.into_iter().chain(others).collect()
    };
    let ancestors = build_status_list_with_filters(&state, anc_owned, viewer_id).await?;
    let descendants = build_status_list_with_filters(&state, desc_owned, viewer_id).await?;

    let refresh_header = context_refresh(&state, &root, viewer_id.is_some()).await;
    let mut response = Json(StatusContext {
        ancestors,
        descendants,
    })
    .into_response();
    if let Some(value) = refresh_header.and_then(|v| axum::http::HeaderValue::from_str(&v).ok()) {
        response
            .headers_mut()
            .insert(crate::async_refresh::HEADER, value);
    }
    Ok(response)
}

/// The context controller's async refresh: report the reply fetch already
/// running for this status, or, for a signed-in viewer of a remote status
/// whose replies are due a fetch, start one.
async fn context_refresh(state: &AppState, root: &DbStatus, signed_in: bool) -> Option<String> {
    use crate::async_refresh::AsyncRefresh;
    use crate::federation::replies;

    let key = replies::refresh_key(root.id);
    let refresh = AsyncRefresh::new(state, &key).await;
    if refresh.is_running() {
        return refresh.header_value(state, 3);
    }
    if !signed_in || !replies::should_fetch_replies(root) {
        return None;
    }
    let refresh = AsyncRefresh::create(state, &key, true).await;
    replies::fetch_all_replies(state, root.id, key).await;
    refresh.header_value(state, 3)
}
