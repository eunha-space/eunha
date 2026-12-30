//! What a group chat is called. A chat is every direct message between the
//! same people (`crate::api::eunha::chats`), so its names are kept by who
//! they are.
//!
//! The name a group is started with is everyone's: what its author called it
//! when they sent its first message ([`share_first`]). Anyone in it can rename
//! it for everyone, with a message in the chat that says so
//! ([`rename_for_everyone`]), and the newest name stands. A chat has no owner
//! to leave that to, but whoever signs a message to it is in it, which every
//! server can check. Anyone can also call it something else that only they see
//! ([`rename`]), and does not see the names given by someone they block.
//!
//! Every direct message sent in the chat carries its name ([`of_status`]),
//! which other Eunha servers read ([`receive`]) and anything else ignores. They
//! take it from the first message they have of the chat, and after that only
//! from one that renames it and whose text has the new name, so that nobody
//! renames a chat without the others seeing who did.
//!
//! Mastodon: none

use chrono::NaiveDateTime;
use serde_json::Value;
use sqlx::PgPool;

use crate::entities::formatting::html_to_plain_text;

/// The longest name, in characters.
pub const MAX_LENGTH: usize = 50;

/// Why a longer one is refused.
#[must_use]
pub fn too_long() -> String {
    format!("Name is too long (maximum is {MAX_LENGTH} characters)")
}

/// The `Note` member that carries the name.
pub const NAME_TERM: &str = "chatName";

/// The `Note` member that says the message renames the chat, and when.
pub const NAMED_AT_TERM: &str = "chatNamedAt";

/// `name` on one line, without control characters or space to spare.
#[must_use]
pub fn clean(name: &str) -> String {
    let printable: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    printable.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Everyone in a chat as `eunha.chat_names` keeps them.
#[must_use]
pub fn key(mut account_ids: Vec<i64>) -> Vec<i64> {
    account_ids.sort_unstable();
    account_ids.dedup();
    account_ids
}

/// What `viewer` calls each of `chats`, each a [`key`], in their order: their
/// own name for it, or else what somebody they do not block last renamed it to
/// for everyone, or else the one it was started with.
pub async fn names(
    db: &PgPool,
    viewer: i64,
    chats: &[Vec<i64>],
) -> sqlx::Result<Vec<Option<String>>> {
    let mut found = Vec::with_capacity(chats.len());
    // Only a group has a name, so a list of chats asks for few.
    for chat in chats {
        found.push(if chat.len() > 2 {
            sqlx::query_scalar(
                "SELECT COALESCE(
                     (SELECT name FROM eunha.own_chat_names
                      WHERE account_id = $1 AND account_ids = $2),
                     (SELECT name FROM eunha.chat_renames r
                      WHERE account_ids = $2
                        AND NOT EXISTS (SELECT 1 FROM blocks b
                                        WHERE b.account_id = $1
                                          AND b.target_account_id = r.account_id)
                      ORDER BY named_at DESC, name COLLATE \"C\" DESC, account_id
                      LIMIT 1),
                     (SELECT name FROM eunha.chat_names WHERE account_ids = $2))",
            )
            .bind(viewer)
            .bind(chat)
            .fetch_one(db)
            .await?
        } else {
            None
        });
    }
    Ok(found)
}

/// Whether what `viewer` calls `chat`, a [`key`], is a name of their own.
pub async fn has_own(db: &PgPool, viewer: i64, chat: &[i64]) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM eunha.own_chat_names
                        WHERE account_id = $1 AND account_ids = $2)",
    )
    .bind(viewer)
    .bind(chat)
    .fetch_one(db)
    .await
}

/// Has `viewer` call `chat`, a [`key`], `name`, or, when it is empty, what it
/// is called for everyone.
pub async fn rename(db: &PgPool, viewer: i64, chat: &[i64], name: &str) -> sqlx::Result<()> {
    let query = if name.is_empty() {
        sqlx::query("DELETE FROM eunha.own_chat_names WHERE account_id = $1 AND account_ids = $2")
            .bind(viewer)
            .bind(chat)
    } else {
        sqlx::query(
            "INSERT INTO eunha.own_chat_names (account_id, account_ids, name) VALUES ($1, $2, $3)
             ON CONFLICT (account_id, account_ids) DO UPDATE SET name = EXCLUDED.name",
        )
        .bind(viewer)
        .bind(chat)
        .bind(name)
    };
    query.execute(db).await?;
    Ok(())
}

/// Everyone in the chat a direct message is in, as a [`key`].
async fn chat_of(db: &PgPool, status_id: i64) -> sqlx::Result<Vec<i64>> {
    sqlx::query_scalar(
        "SELECT account_id FROM statuses WHERE id = $1
         UNION
         SELECT account_id FROM mentions WHERE status_id = $1 AND NOT silent
         ORDER BY 1",
    )
    .bind(status_id)
    .fetch_all(db)
    .await
}

/// Gives `chat` the name it is started with, unless it has started: it has a
/// name, or a message in it that a member here was given.
async fn start(db: &PgPool, chat: &[i64], name: &str) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO eunha.chat_names (account_ids, name)
         SELECT $1, $2 WHERE NOT EXISTS (
             SELECT 1 FROM account_conversations
             WHERE account_id = ANY($1) AND participant_account_ids = array_remove($1, account_id))
         ON CONFLICT (account_ids) DO NOTHING",
    )
    .bind(chat)
    .bind(name)
    .execute(db)
    .await?;
    Ok(())
}

/// Makes what `author` calls a chat its name for everyone, when the message
/// they are sending is the first in it. Called before the message is in
/// anyone's chats, or is sent anywhere.
pub async fn share_first(db: &PgPool, author: i64, status_id: i64) -> sqlx::Result<()> {
    let chat = chat_of(db, status_id).await?;
    if let Some(name) = names(db, author, std::slice::from_ref(&chat))
        .await?
        .pop()
        .flatten()
    {
        start(db, &chat, &name).await?;
    }
    Ok(())
}

/// Whether `text` has `name` in it, however either is spaced.
#[must_use]
pub fn says(text: &str, name: &str) -> bool {
    clean(text).contains(name)
}

/// Renames the chat a direct message is in to `name` for everyone in it, as the
/// message says, unless its author renamed it since. A time still to come is
/// now, or no later name could ever stand.
async fn take(
    db: &PgPool,
    author: i64,
    chat: &[i64],
    name: &str,
    named_at: NaiveDateTime,
    status_id: i64,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO eunha.chat_renames (account_ids, account_id, name, named_at, status_id)
         VALUES ($1, $2, $3, date_trunc('milliseconds', LEAST($4, now() AT TIME ZONE 'utc')), $5)
         ON CONFLICT (account_ids, account_id) DO UPDATE
             SET name = EXCLUDED.name, named_at = EXCLUDED.named_at,
                 status_id = EXCLUDED.status_id
             WHERE EXCLUDED.named_at >= chat_renames.named_at",
    )
    .bind(chat)
    .bind(author)
    .bind(name)
    .bind(named_at)
    .bind(status_id)
    .execute(db)
    .await?;
    Ok(())
}

/// Has the direct message `author` is sending rename its chat to `name` for
/// everyone, who then see that name unless they gave it one of their own;
/// `author` no longer does. Called when [`share_first`] would be, in its place.
pub async fn rename_for_everyone(
    db: &PgPool,
    author: i64,
    status_id: i64,
    name: &str,
    named_at: NaiveDateTime,
) -> sqlx::Result<()> {
    let chat = chat_of(db, status_id).await?;
    if chat.len() < 3 {
        return Ok(());
    }
    take(db, author, &chat, name, named_at, status_id).await?;
    rename(db, author, &chat, "").await
}

/// What a direct message says its chat is called.
pub struct Carried {
    pub name: String,
    /// When it was renamed, if this is the message that renames it.
    pub named_at: Option<NaiveDateTime>,
}

/// The name a direct message goes out with: the one it renames its chat to, or
/// else what its author sees it called for everyone.
pub async fn of_status(db: &PgPool, status_id: i64) -> sqlx::Result<Option<Carried>> {
    let renamed: Option<(String, NaiveDateTime)> =
        sqlx::query_as("SELECT name, named_at FROM eunha.chat_renames WHERE status_id = $1")
            .bind(status_id)
            .fetch_optional(db)
            .await?;
    if let Some((name, named_at)) = renamed {
        return Ok(Some(Carried {
            name,
            named_at: Some(named_at),
        }));
    }
    let chat = chat_of(db, status_id).await?;
    let name: Option<String> = sqlx::query_scalar(
        "SELECT COALESCE(
             (SELECT name FROM eunha.chat_renames r
              WHERE account_ids = $1
                AND NOT EXISTS (SELECT 1 FROM blocks b
                                JOIN statuses s ON s.account_id = b.account_id
                                WHERE s.id = $2 AND b.target_account_id = r.account_id)
              ORDER BY named_at DESC, name COLLATE \"C\" DESC, account_id
              LIMIT 1),
             (SELECT name FROM eunha.chat_names WHERE account_ids = $1))",
    )
    .bind(chat)
    .bind(status_id)
    .fetch_one(db)
    .await?;
    Ok(name.map(|name| Carried {
        name,
        named_at: None,
    }))
}

/// The name in a remote message, as [`of_status`] has it.
fn parse(object: &Value) -> Option<String> {
    let name: String = clean(object.get(NAME_TERM)?.as_str()?)
        .chars()
        .take(MAX_LENGTH)
        .collect();
    Some(name.trim_end().to_owned()).filter(|name| !name.is_empty())
}

/// Takes the name that `status_id`, a remote direct message by `author` to
/// `mentioned`, carries, when it is the first of the chat here, or renames the
/// chat and says so in its `text`, which is HTML. `author` has been checked to
/// have written it, and is in the chat by having done so.
pub async fn receive(
    db: &PgPool,
    author: i64,
    mentioned: &[i64],
    object: &Value,
    text: &str,
    status_id: i64,
) -> sqlx::Result<()> {
    let chat = key(mentioned.iter().copied().chain([author]).collect());
    let Some(name) = parse(object).filter(|_| chat.len() > 2) else {
        return Ok(());
    };
    start(db, &chat, &name).await?;
    let named_at = object
        .get(NAMED_AT_TERM)
        .and_then(Value::as_str)
        .and_then(crate::federation::date_time::to_datetime);
    match named_at {
        Some(named_at) if says(&html_to_plain_text(text), &name) => {
            take(db, author, &chat, &name, named_at, status_id).await
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_name_is_one_line() {
        assert_eq!(clean("  Weekend\n\thikers \u{0} "), "Weekend hikers");
        assert_eq!(clean(" \n "), "");
    }

    #[test]
    fn a_rename_is_said_in_its_message() {
        let html = "<p><span class=\"h-card\"><a href=\"https://a.invalid/@bob\">@<span>bob</span></a></span> \
                    Changed the group name to “Hills &amp; hikers”.</p>";
        let text = html_to_plain_text(html);
        assert!(says(&text, "Hills & hikers"), "{text}");
        assert!(!says(&text, "Walkers"));
    }

    #[test]
    fn a_remote_name_is_cut_and_never_empty() {
        let name = parse(&json!({"chatName": "가".repeat(80)})).unwrap();
        assert_eq!(name.chars().count(), MAX_LENGTH);
        assert!(parse(&json!({"chatName": " "})).is_none());
        assert!(parse(&json!({"chatName": 1})).is_none());
        assert!(parse(&json!({})).is_none());
    }
}
