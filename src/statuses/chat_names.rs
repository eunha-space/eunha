//! What a group chat is called. A chat is every direct message between the
//! same people (`crate::api::eunha::chats`), so its names are kept by who
//! they are.
//!
//! The name a group is started with is everyone's: what its author called it
//! when they sent its first message ([`share_first`]). It does not change
//! after that. Anyone in it can call it something else, which only they see
//! ([`rename`]).
//!
//! Every direct message sent in the chat carries the name it was started with
//! ([`of_status`]), which other Eunha servers read ([`receive`]) and anything
//! else ignores.
//!
//! Mastodon: none

use serde_json::Value;
use sqlx::PgPool;

/// The longest name, in characters.
pub const MAX_LENGTH: usize = 50;

/// The `Note` member that carries the name.
pub const NAME_TERM: &str = "chatName";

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
/// own name for it, or else the one it was started with.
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

/// Has `viewer` call `chat`, a [`key`], `name`, or, when it is empty, what the
/// chat was started with.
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

/// The name a direct message goes out with: what its chat was started with.
pub async fn of_status(db: &PgPool, status_id: i64) -> sqlx::Result<Option<String>> {
    let chat = chat_of(db, status_id).await?;
    sqlx::query_scalar("SELECT name FROM eunha.chat_names WHERE account_ids = $1")
        .bind(chat)
        .fetch_optional(db)
        .await
}

/// The name in a remote message, as [`of_status`] has it.
fn parse(object: &Value) -> Option<String> {
    let name: String = clean(object.get(NAME_TERM)?.as_str()?)
        .chars()
        .take(MAX_LENGTH)
        .collect();
    Some(name.trim_end().to_owned()).filter(|name| !name.is_empty())
}

/// Takes the name a remote direct message between `people` carries, when it is
/// the first of the chat here. Later ones cannot change what it is called.
pub async fn receive(db: &PgPool, people: Vec<i64>, object: &Value) -> sqlx::Result<()> {
    let chat = key(people);
    match parse(object) {
        Some(name) if chat.len() > 2 => start(db, &chat, &name).await,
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
    fn a_remote_name_is_cut_and_never_empty() {
        let name = parse(&json!({"chatName": "가".repeat(80)})).unwrap();
        assert_eq!(name.chars().count(), MAX_LENGTH);
        assert!(parse(&json!({"chatName": " "})).is_none());
        assert!(parse(&json!({"chatName": 1})).is_none());
        assert!(parse(&json!({})).is_none());
    }
}
