//! A member's direct messages as chats: one for each set of people, whichever
//! threads the messages are in. Mastodon starts a conversation with every
//! message that answers nothing, so two people have as many conversations as
//! they have threads; `GET /api/v1/conversations` lists those, for the apps
//! that expect them, and these gather them:
//!
//!  -  `GET /api/eunha/v1/chats`: the chats, newest first, each as a
//!     `Conversation` whose `id` is that of its newest conversation, which
//!     says nothing of the chat: `account_ids` does. `account_ids[]` asks for
//!     the chat with exactly those people;
//!  -  `GET /api/eunha/v1/chats/unread_count`: `{"count": n}`, how many of the
//!     chats are unread, for a badge that asks every minute;
//!  -  `GET /api/eunha/v1/chats/messages`: the messages of the chat with
//!     exactly `account_ids[]`, newest first;
//!  -  `POST /api/eunha/v1/chats/read` and `DELETE /api/eunha/v1/chats`: every
//!     conversation of the chat with exactly `account_ids[]`;
//!  -  `GET` and `PUT /api/eunha/v1/chats/name`: what the member calls the
//!     group chat with exactly `account_ids[]`
//!     (`crate::statuses::chat_names`), whether or not there is a message in
//!     it yet, and whether that is their own name for it (`own`). A chat in the
//!     list has it as `name`. A message with `chat_name` renames the chat for
//!     everyone (`POST /api/v1/statuses`).
//!
//! The member may be among `account_ids[]`, and makes no difference to it: a
//! chat with nobody else is their notes to themself. Without any
//! `account_ids[]`, what is about one chat is refused, not taken to be those.
//!
//! A chat's `account_ids` has everyone else in it, or the member alone for
//! their notes. `accounts` can have fewer: an account since removed is not in
//! it, and the chat with the others is another chat.
//!
//! Mastodon: none

use axum::{
    http::{HeaderMap, Uri},
    response::IntoResponse,
    routing::{get, post},
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    api::mastodon::{link_headers, link_headers_continuing},
    entities::types::Conversation,
    entities::{feature_approval::hydrate_statuses, status_lists::build_status_list_with_filters},
    error::{AppError, AppResult},
    http::extractors::{FlexId, FlexIds, Params, RubyInt},
    http::middleware::AuthenticatedUser,
    state::AppState,
    statuses::{
        chat_names,
        direct_conversations::{
            chat_account_ids, push_to_streaming, render_conversations, ConvRow,
        },
        visibility::permitted_statuses,
    },
};

pub fn routes() -> Router {
    Router::new()
        .route("/api/eunha/v1/chats", get(index).delete(remove))
        .route("/api/eunha/v1/chats/unread_count", get(unread_count))
        .route("/api/eunha/v1/chats/name", get(name).put(rename))
        .route("/api/eunha/v1/chats/messages", get(messages))
        .route("/api/eunha/v1/chats/read", post(read))
        // Without it, a request with no token, or one no longer taken, finds
        // no `AuthenticatedUser` to extract and fails as a server error.
        .layer(axum::middleware::from_fn(
            crate::api::mastodon::require_auth,
        ))
}

#[derive(Debug, Deserialize)]
pub struct ChatParams {
    account_ids: Option<FlexIds>,
    max_id: Option<FlexId>,
    limit: Option<RubyInt>,
}

impl ChatParams {
    fn limit(&self, default: i64) -> i64 {
        self.limit.map_or(default, |l| l.0).clamp(1, 40)
    }

    /// The one chat asked about, as [`participants`].
    fn chat(&self, viewer: i64) -> AppResult<Vec<i64>> {
        match &self.account_ids {
            Some(ids) if !ids.0.is_empty() => Ok(participants(ids, viewer)),
            _ => Err(AppError::Unprocessable("account_ids is missing".into())),
        }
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

/// A chat as the list has it: a `Conversation`, whom it is with, and what the
/// member calls it.
#[derive(Serialize)]
struct Chat {
    #[serde(flatten)]
    conversation: Conversation,
    account_ids: Vec<String>,
    name: Option<String>,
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
    let with = params
        .account_ids
        .as_ref()
        .map(|ids| participants(ids, auth.account_id));
    let rows = sqlx::query_as!(
        ConvRow,
        r#"SELECT (array_agg(id ORDER BY last_status_id DESC NULLS LAST, id DESC))[1] AS "id!",
                  bool_or(unread) AS "unread!",
                  participant_account_ids,
                  max(last_status_id) AS last_status_id
           FROM account_conversations
           WHERE account_id = $1
             AND ($2::bigint[] IS NULL OR participant_account_ids = $2)
           GROUP BY participant_account_ids
           HAVING $3::bigint IS NULL OR max(last_status_id) < $3
           ORDER BY max(last_status_id) DESC NULLS LAST
           LIMIT $4"#,
        auth.account_id,
        with.as_deref(),
        params.max_id.map(|id| id.0),
        params.limit(20),
    )
    .fetch_all(&state.db)
    .await?;
    let people: Vec<Vec<i64>> = rows
        .iter()
        .map(|row| everyone(&row.participant_account_ids, auth.account_id))
        .collect();
    let names = chat_names::names(&state.db, auth.account_id, &people).await?;
    let chats: Vec<Chat> = render_conversations(&state, auth.account_id, &rows)
        .await?
        .into_iter()
        .zip(&rows)
        .zip(names)
        .map(|((conversation, row), name)| Chat {
            conversation,
            account_ids: chat_account_ids(&row.participant_account_ids, auth.account_id),
            name,
        })
        .collect();
    let cursor = |row: Option<&ConvRow>| row.and_then(|r| r.last_status_id).map(|i| i.to_string());
    let bounds = cursor(rows.first()).zip(cursor(rows.last()));
    let bounds = bounds.as_ref().map(|(n, o)| (n.as_str(), o.as_str()));
    Ok((link_headers(&headers, &uri, bounds), Json(chats)))
}

/// `GET /api/eunha/v1/chats/unread_count`
async fn unread_count(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("read:statuses")?;
    let count = unread_chats(&state, auth.account_id).await?;
    Ok(Json(serde_json::json!({ "count": count })))
}

/// How many of the member's chats are unread.
pub(super) async fn unread_chats(state: &AppState, account_id: i64) -> AppResult<i64> {
    Ok(sqlx::query_scalar(
        "SELECT count(DISTINCT participant_account_ids) FROM account_conversations
         WHERE account_id = $1 AND unread",
    )
    .bind(account_id)
    .fetch_one(&state.db)
    .await?)
}

/// `GET /api/eunha/v1/chats/messages`. A message the member may not see any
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
    let with = params.chat(auth.account_id)?;
    let limit = params.limit(40);
    let ids: Vec<i64> = sqlx::query_scalar!(
        r#"SELECT DISTINCT status_id AS "status_id!"
           FROM account_conversations, unnest(status_ids) AS status_id
           WHERE account_id = $1 AND participant_account_ids = $2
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

/// Everyone in `viewer`'s chat with `participants`, as its name is kept by.
fn everyone(participants: &[i64], viewer: i64) -> Vec<i64> {
    chat_names::key(participants.iter().copied().chain([viewer]).collect())
}

#[derive(Debug, Deserialize)]
struct NameParams {
    account_ids: Option<FlexIds>,
    name: Option<String>,
}

#[derive(Serialize)]
struct ChatName {
    name: Option<String>,
    /// Whether only the member sees it.
    own: bool,
}

async fn chat_name(state: &AppState, viewer: i64, chat: Vec<i64>) -> AppResult<ChatName> {
    let own = chat_names::has_own(&state.db, viewer, &chat).await?;
    let name = chat_names::names(&state.db, viewer, &[chat])
        .await?
        .pop()
        .flatten();
    Ok(ChatName { name, own })
}

/// `GET /api/eunha/v1/chats/name`
async fn name(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(params): Params<NameParams>,
) -> AppResult<Json<ChatName>> {
    auth.require_scope("read:statuses")?;
    let ids = params.account_ids.unwrap_or(FlexIds(vec![]));
    let chat = everyone(&ids.0, auth.account_id);
    Ok(Json(chat_name(&state, auth.account_id, chat).await?))
}

/// `PUT /api/eunha/v1/chats/name`: for the member alone, unless they go on to
/// send the chat's first message, which gives it to everyone. A blank `name`
/// goes back to the one it has for everyone.
async fn rename(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(params): Params<NameParams>,
) -> AppResult<Json<ChatName>> {
    auth.require_scope("write:conversations")?;
    let ids = params.account_ids.unwrap_or(FlexIds(vec![]));
    let chat = everyone(&ids.0, auth.account_id);
    if chat.len() < 3 {
        return Err(AppError::Unprocessable(
            "Only a chat with two or more other people has a name".into(),
        ));
    }
    // As many as a message may mention, and its author.
    if chat.len() > crate::federation::MAX_MENTIONS + 1 {
        return Err(AppError::Unprocessable("Too many people".into()));
    }
    let name = chat_names::clean(params.name.as_deref().unwrap_or_default());
    if name.chars().count() > chat_names::MAX_LENGTH {
        return Err(AppError::Unprocessable(chat_names::too_long()));
    }
    let known: i64 = sqlx::query_scalar("SELECT count(*) FROM accounts WHERE id = ANY($1)")
        .bind(&chat)
        .fetch_one(&state.db)
        .await?;
    if known != chat.len() as i64 {
        return Err(AppError::NotFound);
    }
    chat_names::rename(&state.db, auth.account_id, &chat, &name).await?;
    // The member's other windows show it at once.
    let row: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM account_conversations
         WHERE account_id = $1 AND participant_account_ids = array_remove($2, $1)
         ORDER BY last_status_id DESC NULLS LAST LIMIT 1",
    )
    .bind(auth.account_id)
    .bind(&chat)
    .fetch_optional(&state.db)
    .await?;
    if let Some(row) = row {
        push_to_streaming(&state, row).await;
    }
    Ok(Json(chat_name(&state, auth.account_id, chat).await?))
}

/// `POST /api/eunha/v1/chats/read`
async fn read(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(params): Params<ChatParams>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:conversations")?;
    let with = params.chat(auth.account_id)?;
    let known: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM account_conversations
                        WHERE account_id = $1 AND participant_account_ids = $2)",
    )
    .bind(auth.account_id)
    .bind(&with)
    .fetch_one(&state.db)
    .await?;
    if !known {
        return Err(AppError::NotFound);
    }
    let read = sqlx::query_scalar!(
        "UPDATE account_conversations SET unread = false
         WHERE account_id = $1 AND participant_account_ids = $2 AND unread
         RETURNING id",
        auth.account_id,
        &with,
    )
    .fetch_all(&state.db)
    .await?;
    for row in read {
        push_to_streaming(&state, row).await;
    }
    Ok(Json(serde_json::json!({})))
}

/// `DELETE /api/eunha/v1/chats`: takes the chat off the member's list, as
/// `DELETE /api/v1/conversations/:id` takes one conversation. The posts stay.
async fn remove(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(params): Params<ChatParams>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:conversations")?;
    let with = params.chat(auth.account_id)?;
    let removed = sqlx::query!(
        "DELETE FROM account_conversations
         WHERE account_id = $1 AND participant_account_ids = $2",
        auth.account_id,
        &with,
    )
    .execute(&state.db)
    .await?
    .rows_affected();
    if removed == 0 {
        return Err(AppError::NotFound);
    }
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
