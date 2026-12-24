//! A member's direct messages as chats: one for each set of people, whichever
//! threads the messages are in. Mastodon starts a conversation with every
//! message that answers nothing, so two people have as many conversations as
//! they have threads; `GET /api/v1/conversations` lists those, for the apps
//! that expect them, and these gather them:
//!
//!  -  `GET /api/eunha/v1/chats`: the chats, newest first, each as a
//!     `Conversation` whose `id` is that of its newest conversation.
//!     `account_ids[]` asks for the chat with exactly those people;
//!  -  `POST /api/eunha/v1/chats/:id/read` and `DELETE /api/eunha/v1/chats/:id`:
//!     every conversation of the chat that conversation is in;
//!  -  `GET /api/eunha/v1/chat_messages`: the messages of the chat with
//!     exactly `account_ids[]`, newest first.
//!
//! A group can take more people in, and goes on as one chat. Mastodon has no
//! group to add them to, only messages to more people, so a group is taken to
//! go on in another chat when that one is with everyone in it and more, and
//! they share a thread: when somebody answered it to more people. Its messages
//! from before then come with the other chat's, and it leaves the list, unless
//! something is said in it afterwards. A chat between two never goes on so:
//! telling a third person is starting a group.
//!
//! `continued=true` with `account_ids[]` asks for the chat that one goes on
//! in, itself if it does not.
//!
//! The member may be among `account_ids[]`, and makes no difference to it: a
//! chat with nobody else is their notes to themself.
//!
//! Mastodon: none

use axum::{
    extract::Path,
    http::{HeaderMap, Uri},
    response::IntoResponse,
    routing::{get, post},
    Extension, Json, Router,
};
use serde::Deserialize;

use crate::{
    api::mastodon::{
        conversations::{push_to_streaming, render_conversations, ConvRow},
        extractors::{FlexId, FlexIds, Params, RubyInt},
        feature_approval::hydrate_statuses,
        link_headers, link_headers_continuing,
        statuses::permitted_statuses,
        timelines::build_status_list_with_filters,
    },
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    state::AppState,
};

pub fn routes() -> Router {
    Router::new()
        .route("/api/eunha/v1/chats", get(index))
        .route("/api/eunha/v1/chats/{id}", axum::routing::delete(remove))
        .route("/api/eunha/v1/chats/{id}/read", post(read))
        .route("/api/eunha/v1/chat_messages", get(messages))
}

#[derive(Debug, Deserialize)]
pub struct ChatParams {
    account_ids: Option<FlexIds>,
    continued: Option<String>,
    max_id: Option<FlexId>,
    limit: Option<RubyInt>,
}

impl ChatParams {
    fn limit(&self, default: i64) -> i64 {
        self.limit.map_or(default, |l| l.0).clamp(1, 40)
    }
}

/// `ids` as `account_conversations.participant_account_ids` keeps them for
/// `viewer`: in order, each once, without the viewer.
fn participants(ids: &FlexIds, viewer: i64) -> Vec<i64> {
    let mut ids: Vec<i64> = ids.0.iter().copied().filter(|&id| id != viewer).collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

/// `GET /api/eunha/v1/chats`
async fn index(
    state: AppState,
    uri: Uri,
    headers: HeaderMap,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(params): Params<ChatParams>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:statuses")?;
    let mut with = params
        .account_ids
        .as_ref()
        .map(|ids| participants(ids, auth.account_id));
    if params.continued.as_deref() == Some("true") {
        with = match with {
            Some(people) => Some(continued(&state, auth.account_id, people).await?),
            None => None,
        };
    }
    let rows = sqlx::query_as!(
        ConvRow,
        r#"WITH chats AS (
               SELECT (array_agg(id ORDER BY last_status_id DESC NULLS LAST, id DESC))[1] AS id,
                      bool_or(unread) AS unread,
                      participant_account_ids,
                      min((SELECT min(s) FROM unnest(status_ids) AS s)) AS first_status_id,
                      max(last_status_id) AS last_status_id
               FROM account_conversations
               WHERE account_id = $1
                 AND ($2::bigint[] IS NULL OR participant_account_ids = $2)
               GROUP BY participant_account_ids
           )
           SELECT id AS "id!", unread AS "unread!",
                  participant_account_ids AS "participant_account_ids!",
                  last_status_id
           FROM chats
           WHERE ($3::bigint IS NULL OR last_status_id < $3)
             -- A group that goes on in another chat is that chat.
             AND ($2 IS NOT NULL OR NOT EXISTS (
                 SELECT 1
                 FROM account_conversations old
                 JOIN account_conversations new USING (account_id, conversation_id)
                 JOIN chats next ON next.participant_account_ids = new.participant_account_ids
                 WHERE account_id = $1
                   AND old.participant_account_ids = chats.participant_account_ids
                   AND cardinality(old.participant_account_ids) > 1
                   AND new.participant_account_ids @> old.participant_account_ids
                   AND new.participant_account_ids <> old.participant_account_ids
                   AND next.first_status_id > chats.last_status_id
             ))
           ORDER BY last_status_id DESC NULLS LAST
           LIMIT $4"#,
        auth.account_id,
        with.as_deref(),
        params.max_id.map(|id| id.0),
        params.limit(20),
    )
    .fetch_all(&state.db)
    .await?;
    let chats = render_conversations(&state, auth.account_id, &rows).await?;
    let cursor = |row: Option<&ConvRow>| row.and_then(|r| r.last_status_id).map(|i| i.to_string());
    let bounds = cursor(rows.first()).zip(cursor(rows.last()));
    let bounds = bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str()));
    Ok((link_headers(&headers, &uri, bounds), Json(chats)))
}

/// `GET /api/eunha/v1/chat_messages`. A message the member may not see any
/// more, such as one from somebody they have blocked since, is left out, so a
/// page can be short of `limit` with more to come: the `Link` header says.
async fn messages(
    state: AppState,
    uri: Uri,
    headers: HeaderMap,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(params): Params<ChatParams>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("read:statuses")?;
    let with = params
        .account_ids
        .as_ref()
        .map(|ids| participants(ids, auth.account_id))
        .unwrap_or_default();
    let limit = params.limit(40);
    let ids: Vec<i64> = sqlx::query_scalar!(
        r#"WITH RECURSIVE parts (people, before) AS (
               SELECT $2::bigint[], NULL::bigint
               UNION
               -- The groups it goes on from, until it began.
               SELECT old.participant_account_ids,
                      LEAST(parts.before, (
                          SELECT min(s)
                          FROM account_conversations c, unnest(c.status_ids) AS s
                          WHERE c.account_id = $1 AND c.participant_account_ids = parts.people
                      ))
               FROM parts
               JOIN account_conversations new
                 ON new.account_id = $1 AND new.participant_account_ids = parts.people
               JOIN account_conversations old
                 ON old.account_id = $1 AND old.conversation_id = new.conversation_id
                AND cardinality(old.participant_account_ids) > 1
                AND new.participant_account_ids @> old.participant_account_ids
                AND new.participant_account_ids <> old.participant_account_ids
           )
           SELECT DISTINCT status_id AS "status_id!"
           FROM parts
           JOIN account_conversations c
             ON c.account_id = $1 AND c.participant_account_ids = parts.people,
                unnest(c.status_ids) AS status_id
           WHERE (parts.before IS NULL OR status_id < parts.before)
             AND ($3::bigint IS NULL OR status_id < $3)
           ORDER BY 1 DESC
           LIMIT $4"#,
        auth.account_id,
        &with,
        params.max_id.map(|id| id.0),
        limit,
    )
    .fetch_all(&state.db)
    .await?;
    let found = permitted_statuses(&state, &ids, Some(auth.account_id)).await?;
    let mut statuses = build_status_list_with_filters(&state, found, Some(auth.account_id)).await?;
    hydrate_statuses(&state, auth.account_id, &mut statuses).await;
    let bounds = ids
        .first()
        .zip(ids.last())
        .map(|(n, o)| (n.to_string(), o.to_string()));
    let bounds = bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str()));
    let more = ids.len() as i64 == limit;
    let links = link_headers_continuing(&headers, &uri, bounds, more);
    Ok((links, Json(statuses)))
}

/// Whom the chat with `people` is with now: they, or everyone in the chat it
/// goes on in.
async fn continued(state: &AppState, viewer: i64, mut people: Vec<i64>) -> AppResult<Vec<i64>> {
    // Each has more people in it than the one before, so this ends.
    while let Some(next) = sqlx::query_scalar!(
        r#"SELECT new.participant_account_ids
           FROM account_conversations old
           JOIN account_conversations new USING (account_id, conversation_id)
           WHERE account_id = $1
             AND old.participant_account_ids = $2
             AND cardinality(old.participant_account_ids) > 1
             AND new.participant_account_ids @> old.participant_account_ids
             AND new.participant_account_ids <> old.participant_account_ids
             AND (SELECT min(s) FROM account_conversations c, unnest(c.status_ids) AS s
                  WHERE c.account_id = $1
                    AND c.participant_account_ids = new.participant_account_ids)
               > (SELECT max(last_status_id) FROM account_conversations c
                  WHERE c.account_id = $1 AND c.participant_account_ids = $2)
           ORDER BY new.last_status_id DESC NULLS LAST
           LIMIT 1"#,
        viewer,
        &people,
    )
    .fetch_optional(&state.db)
    .await?
    {
        people = next;
    }
    Ok(people)
}

/// The member's conversations in the chat that their conversation `id` is in,
/// with those of the groups it goes on from, which are not on the list.
async fn conversations_of(state: &AppState, id: i64, viewer: i64) -> AppResult<Vec<i64>> {
    let rows = sqlx::query_scalar!(
        r#"WITH RECURSIVE parts (people) AS (
               SELECT participant_account_ids FROM account_conversations
               WHERE id = $1 AND account_id = $2
               UNION
               SELECT old.participant_account_ids
               FROM parts
               JOIN account_conversations new
                 ON new.account_id = $2 AND new.participant_account_ids = parts.people
               JOIN account_conversations old
                 ON old.account_id = $2 AND old.conversation_id = new.conversation_id
                AND cardinality(old.participant_account_ids) > 1
                AND new.participant_account_ids @> old.participant_account_ids
                AND new.participant_account_ids <> old.participant_account_ids
               WHERE (SELECT min(s) FROM account_conversations c, unnest(c.status_ids) AS s
                      WHERE c.account_id = $2 AND c.participant_account_ids = parts.people)
                   > (SELECT max(last_status_id) FROM account_conversations c
                      WHERE c.account_id = $2
                        AND c.participant_account_ids = old.participant_account_ids)
           )
           SELECT c.id FROM parts
           JOIN account_conversations c
             ON c.account_id = $2 AND c.participant_account_ids = parts.people"#,
        id,
        viewer,
    )
    .fetch_all(&state.db)
    .await?;
    if rows.is_empty() {
        return Err(AppError::NotFound);
    }
    Ok(rows)
}

/// `POST /api/eunha/v1/chats/:id/read`
async fn read(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:conversations")?;
    let rows = conversations_of(&state, id, auth.account_id).await?;
    let read = sqlx::query_scalar!(
        "UPDATE account_conversations SET unread = false
         WHERE id = ANY($1) AND unread
         RETURNING id",
        &rows,
    )
    .fetch_all(&state.db)
    .await?;
    for row in read {
        push_to_streaming(&state, row).await;
    }
    Ok(Json(serde_json::json!({})))
}

/// `DELETE /api/eunha/v1/chats/:id`: takes the chat off the member's list, as
/// `DELETE /api/v1/conversations/:id` takes one conversation. The posts stay.
async fn remove(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:conversations")?;
    let rows = conversations_of(&state, id, auth.account_id).await?;
    sqlx::query!(
        "DELETE FROM account_conversations WHERE id = ANY($1)",
        &rows
    )
    .execute(&state.db)
    .await?;
    Ok(Json(serde_json::json!({})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_is_named_by_everyone_but_the_viewer() {
        assert_eq!(participants(&FlexIds(vec![9, 1, 3, 9]), 1), [3, 9]);
        assert!(participants(&FlexIds(vec![1]), 1).is_empty());
    }
}
