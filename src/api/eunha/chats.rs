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
//!  -  `POST /api/eunha/v1/chats/messages`: sends `text` to exactly
//!     `account_ids[]`, or, when it would not reach one of them, to nobody;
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
//! `account_ids[]`, what is about one chat is refused, not taken to be those, and
//! so is an id that cannot be read, which left out would make it another chat.
//!
//! A chat's `account_ids` has everyone else in it, or the member alone for
//! their notes. `accounts` can have fewer: an account since removed is not in
//! it, and the chat with the others is another chat.
//!
//! Mastodon: none

use axum::{
    http::{HeaderMap, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    api::mastodon::{link_headers, link_headers_continuing},
    entities::types::Conversation,
    entities::{feature_approval::hydrate_statuses, status_lists::build_status_list_with_filters},
    error::{AppError, AppResult},
    http::extractors::{rails, FlexId, Params, RubyInt},
    http::middleware::AuthenticatedUser,
    state::AppState,
    statuses::{
        chat_names,
        direct_conversations::{
            chat_account_ids, push_to_streaming, render_conversations, ConvRow,
        },
        post::PostStatusForm,
        visibility::permitted_statuses,
    },
};

pub fn routes() -> Router {
    Router::new()
        .route("/api/eunha/v1/chats", get(index).delete(remove))
        .route("/api/eunha/v1/chats/unread_count", get(unread_count))
        .route("/api/eunha/v1/chats/name", get(name).put(rename))
        .route("/api/eunha/v1/chats/messages", get(messages).post(send))
        .route("/api/eunha/v1/chats/read", post(read))
        // Without it, a request with no token, or one no longer taken, finds
        // no `AuthenticatedUser` to extract and fails as a server error.
        .layer(axum::middleware::from_fn(
            crate::api::mastodon::require_auth,
        ))
}

#[derive(Debug, Deserialize)]
pub struct ChatParams {
    account_ids: Option<Value>,
    max_id: Option<FlexId>,
    limit: Option<RubyInt>,
}

impl ChatParams {
    fn limit(&self, default: i64) -> i64 {
        self.limit.map_or(default, |l| l.0).clamp(1, 40)
    }

    /// The one chat asked about, as [`participants`].
    fn chat(&self, viewer: i64) -> AppResult<Vec<i64>> {
        one_chat(self.account_ids.as_ref(), viewer)
    }
}

/// The people `account_ids` names, as [`participants`]; refused without any,
/// or with one that is no id.
fn one_chat(account_ids: Option<&Value>, viewer: i64) -> AppResult<Vec<i64>> {
    let ids = match account_ids {
        None | Some(Value::Null) => &[][..],
        Some(Value::Array(ids)) => ids,
        Some(id) => std::slice::from_ref(id),
    };
    if ids.is_empty() {
        return Err(AppError::Unprocessable("account_ids is missing".into()));
    }
    let ids = ids
        .iter()
        .map(|id| match id {
            Value::Number(id) => id.as_i64(),
            Value::String(id) => id.trim().parse().ok(),
            _ => None,
        })
        .collect::<Option<Vec<i64>>>()
        .ok_or_else(|| AppError::Unprocessable("account_ids has something that is no id".into()))?;
    Ok(participants(&ids, viewer))
}

/// `ids` as `account_conversations.participant_account_ids` keeps them for
/// `viewer`: in order, each once, without the viewer.
fn participants(ids: &[i64], viewer: i64) -> Vec<i64> {
    let mut ids: Vec<i64> = ids.iter().copied().filter(|&id| id != viewer).collect();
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
        .map(|ids| one_chat(Some(ids), auth.account_id))
        .transpose()?;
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

#[derive(Debug, Deserialize)]
struct NewMessage {
    account_ids: Option<Value>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    text: Option<String>,
    /// The message it answers.
    #[serde(default, deserialize_with = "rails::opt_present")]
    in_reply_to_id: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_present_strings")]
    media_ids: Option<Vec<String>>,
    #[serde(default, deserialize_with = "rails::opt_present")]
    language: Option<String>,
    /// As in [`PostStatusForm::chat_name`].
    #[serde(default, deserialize_with = "rails::opt_present")]
    chat_name: Option<String>,
}

/// `POST /api/eunha/v1/chats/messages`: a direct message, as `POST
/// /api/v1/statuses` makes one, `Idempotency-Key` and all, but to the accounts
/// it is given rather than to those its text names. It names them before
/// `text`, for the apps that read messages as posts, and anyone `text` names is
/// only named.
async fn send(
    state: AppState,
    headers: HeaderMap,
    Extension(auth): Extension<AuthenticatedUser>,
    Params(message): Params<NewMessage>,
) -> AppResult<Response> {
    auth.require_scope("write:statuses")?;
    let to = one_chat(message.account_ids.as_ref(), auth.account_id)?;
    let handles: Vec<String> = sqlx::query_scalar(
        "SELECT '@' || username || COALESCE('@' || domain, '') FROM accounts
         WHERE id = ANY($1) AND suspended_at IS NULL ORDER BY id",
    )
    .bind(&to)
    .fetch_all(&state.db)
    .await?;
    let text = message.text.unwrap_or_default();
    // With the names before it, one that says nothing is not blank.
    if text.trim().is_empty() && message.media_ids.iter().flatten().next().is_none() {
        return Err(AppError::Unprocessable(
            "Validation failed: Text can't be blank".into(),
        ));
    }
    let form = PostStatusForm {
        status: Some(
            handles
                .into_iter()
                .chain([text])
                .collect::<Vec<_>>()
                .join(" "),
        ),
        visibility: Some("direct".into()),
        only_mention: Some(to.iter().map(i64::to_string).collect()),
        to: Some(to),
        in_reply_to_id: message.in_reply_to_id,
        media_ids: message.media_ids,
        language: message.language,
        chat_name: message.chat_name,
        ..Default::default()
    };
    let key = headers
        .get("Idempotency-Key")
        .and_then(|key| key.to_str().ok())
        .map(str::to_owned);
    crate::api::mastodon::statuses::create(state, auth, form, key).await
}

/// Everyone in `viewer`'s chat with `participants`, as its name is kept by.
fn everyone(participants: &[i64], viewer: i64) -> Vec<i64> {
    chat_names::key(participants.iter().copied().chain([viewer]).collect())
}

#[derive(Debug, Deserialize)]
struct NameParams {
    account_ids: Option<Value>,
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
    let with = one_chat(params.account_ids.as_ref(), auth.account_id)?;
    let chat = everyone(&with, auth.account_id);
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
    let with = one_chat(params.account_ids.as_ref(), auth.account_id)?;
    let chat = everyone(&with, auth.account_id);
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
        assert_eq!(participants(&[9, 1, 3, 9], 1), [3, 9]);
        assert!(participants(&[1], 1).is_empty());
    }

    #[test]
    fn an_id_that_cannot_be_read_is_not_left_out() {
        use serde_json::json;
        assert_eq!(one_chat(Some(&json!(["3", 9, "1"])), 1).unwrap(), [3, 9]);
        assert_eq!(one_chat(Some(&json!("3")), 1).unwrap(), [3]);
        assert!(one_chat(Some(&json!(["1"])), 1).unwrap().is_empty());
        for bad in [json!([]), json!([""]), json!(["3", "bob"]), json!([null])] {
            assert!(one_chat(Some(&bad), 1).is_err(), "{bad}");
        }
        assert!(one_chat(None, 1).is_err());
    }
}
