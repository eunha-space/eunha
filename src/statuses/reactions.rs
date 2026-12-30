//! Emoji reactions to posts, as Misskey has them: a reaction is a favourite
//! with an emoji, one per account and post. Mastodon has no reactions to
//! posts, only to announcements; a Mastodon server sees an eunha reaction as
//! the favourite it also is.
//!
//! On the wire a reaction is a `Like` whose `content` is the emoji, with an
//! `Emoji` tag when it is a custom one, which is how Misskey sends its own
//! (with `_misskey_reaction` beside `content`). Pleroma's and Akkoma's
//! `EmojiReact` is read too. The reaction is kept in
//! `eunha.favourite_reactions` beside the favourite, so undoing the favourite
//! undoes the reaction.
//!
//! The API is Pleroma's (`/api/v1/pleroma/statuses/:id/reactions`), which
//! clients that show reactions already speak, and a status carries its
//! reactions as `pleroma.emoji_reactions`.
//!
//! Mastodon: none

use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;
use sqlx::Row;

use crate::{
    db::models::{vis, Account, Status},
    error::AppResult,
    state::AppState,
};

/// What a reaction is: a Unicode emoji, or a custom emoji's shortcode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reaction {
    /// The Unicode emoji, or the custom emoji's shortcode without colons.
    pub name: String,
    pub custom_emoji_id: Option<i64>,
}

/// `pleroma.emoji_reactions[]` on a status, and an entry of
/// `GET /api/v1/pleroma/statuses/:id/reactions`.
#[derive(Debug, Clone, Serialize)]
pub struct EmojiReaction {
    /// The Unicode emoji, or a custom emoji's shortcode, with `@domain` for
    /// another server's (Akkoma's naming).
    pub name: String,
    pub count: i64,
    /// Whether the viewer reacted with it; false signed out.
    pub me: bool,
    /// A custom emoji's image; absent for a Unicode one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub static_url: Option<String>,
    /// Who reacted, for the reactions endpoint.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accounts: Option<Vec<Value>>,
    /// The ids of who reacted, so a page can draw the reacting accounts.
    #[serde(skip)]
    pub account_ids: Vec<i64>,
}

/// One person's reaction to a direct message, `reacted_by[]` on its status
/// (`crate::entities::statuses::reacted_by`).
#[derive(Debug, Clone, Serialize)]
pub struct ReactedBy {
    /// The emoji, named as in [`EmojiReaction`]; null for a plain favourite.
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub static_url: Option<String>,
    pub account: crate::entities::types::Account,
}

/// The `pleroma` object on a status: its reactions.
#[derive(Debug, Clone, Serialize)]
pub struct StatusPleroma {
    pub emoji_reactions: Vec<EmojiReaction>,
}

/// Whether `text` is one Unicode emoji, as Mastodon's `ReactionValidator`
/// asks of an announcement reaction (`StaticEmojiData`, by way of the
/// `emojis` crate here).
fn is_unicode_emoji(text: &str) -> bool {
    emojis::get(text).is_some()
}

/// The red heart the look-alike ones are counted as.
const RED_HEART: &str = "\u{2764}\u{fe0f}";

/// The Unicode reactions that all look like a red heart: the red heart and
/// the heart suit, each with its variation selector and, as Misskey sends its
/// emoji, without.
const RED_HEARTS: [&str; 4] = [RED_HEART, "\u{2764}", "\u{2665}\u{fe0f}", "\u{2665}"];

/// The name a reaction is shown and counted under: the red heart for any that
/// looks like one, else its own. What is kept and sent is still the emoji the
/// account chose.
pub fn shown_name(name: &str) -> &str {
    if RED_HEARTS.contains(&name) {
        RED_HEART
    } else {
        name
    }
}

/// The reaction a member asks for by `name`: a Unicode emoji, or the
/// shortcode of one of this server's enabled custom emoji, with or without
/// its colons. Another server's emoji cannot be reacted with, as Misskey
/// refuses them.
pub async fn local(state: &AppState, name: &str) -> AppResult<Option<Reaction>> {
    let name = name.trim();
    let shortcode = name.trim_matches(':');
    if !shortcode.is_empty() && shortcode != name || !is_unicode_emoji(name) {
        let custom = sqlx::query_scalar::<_, i64>(
            "SELECT id FROM custom_emojis WHERE shortcode = $1 AND domain IS NULL AND NOT disabled",
        )
        .bind(shortcode)
        .fetch_optional(&state.db)
        .await?;
        if let Some(id) = custom {
            return Ok(Some(Reaction {
                name: shortcode.to_owned(),
                custom_emoji_id: Some(id),
            }));
        }
    }
    Ok(is_unicode_emoji(name).then(|| Reaction {
        name: name.to_owned(),
        custom_emoji_id: None,
    }))
}

/// The emoji an inbound `Like` or `EmojiReact` carries, as it is written.
fn text_of(activity: &Value) -> Option<&str> {
    ["_misskey_reaction", "content"]
        .iter()
        .find_map(|key| activity.get(key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

/// The custom emoji's shortcode in a `:shortcode:`, and without the `@host`
/// Misskey names an emoji another server made with.
fn custom_shortcode(text: &str) -> Option<(&str, &str)> {
    if text.len() <= 2 || !text.starts_with(':') || !text.ends_with(':') {
        return None;
    }
    let shortcode = text.trim_matches(':');
    Some((shortcode, shortcode.split('@').next().unwrap_or(shortcode)))
}

/// The shortcode of the custom emoji an inbound reaction carries, if it is one.
pub fn shortcode(activity: &Value) -> Option<&str> {
    custom_shortcode(text_of(activity)?).map(|(_, bare)| bare)
}

/// The reaction an inbound `Like` or `EmojiReact` carries, if any: its
/// `_misskey_reaction`, else its `content`, a Unicode emoji or a custom
/// emoji's `:shortcode:` that one of its `Emoji` tags draws. A custom emoji
/// is kept as the reacting server's (`domain`), as a post's emoji are kept
/// as its author's. A `Like` without one is a plain favourite.
pub async fn from_activity(
    state: &AppState,
    activity: &Value,
    domain: Option<&str>,
) -> AppResult<Option<Reaction>> {
    let Some(text) = text_of(activity) else {
        return Ok(None);
    };
    if let Some((shortcode, bare)) = custom_shortcode(text) {
        // The image is in the tag whichever way it is named.
        let tags = match activity.get("tag") {
            Some(Value::Array(tags)) => tags.clone(),
            Some(tag @ Value::Object(_)) => vec![tag.clone()],
            _ => Vec::new(),
        };
        let Some(icon) = tags.iter().find_map(|tag| {
            let is_emoji = tag.get("type").and_then(Value::as_str) == Some("Emoji");
            let name = tag.get("name").and_then(Value::as_str)?.trim_matches(':');
            let named = name == shortcode || name == bare;
            let url = tag
                .get("icon")
                .and_then(|i| i.get("url"))
                .and_then(Value::as_str)?;
            (is_emoji && named && url.starts_with("https://")).then_some((tag, url))
        }) else {
            return Ok(None);
        };
        let (tag, url) = icon;
        if bare.is_empty()
            || bare.len() > 64
            || !bare.chars().all(|c| c.is_alphanumeric() || c == '_')
        {
            return Ok(None);
        }
        let uri = tag.get("id").and_then(Value::as_str);
        let id = sqlx::query_scalar::<_, i64>(
            r#"INSERT INTO custom_emojis
                 (id, shortcode, domain, image_remote_url, uri, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, now(), now())
               ON CONFLICT (shortcode, domain)
               DO UPDATE SET image_remote_url = EXCLUDED.image_remote_url, updated_at = now()
               RETURNING id"#,
        )
        .bind(crate::db::snowflake::next_id())
        .bind(bare)
        .bind(domain)
        .bind(url)
        .bind(uri)
        .fetch_one(&state.db)
        .await?;
        return Ok(Some(Reaction {
            name: bare.to_owned(),
            custom_emoji_id: Some(id),
        }));
    }
    Ok(is_unicode_emoji(text).then(|| Reaction {
        name: text.to_owned(),
        custom_emoji_id: None,
    }))
}

/// Records `reaction` on the favourite `favourite_id`, replacing any it had.
pub async fn attach(
    state: &AppState,
    favourite_id: i64,
    reaction: &Reaction,
    uri: Option<&str>,
    from_emoji_react: bool,
) -> AppResult<()> {
    sqlx::query(
        r#"INSERT INTO eunha.favourite_reactions
             (favourite_id, name, custom_emoji_id, uri, from_emoji_react)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (favourite_id) DO UPDATE
             SET name = EXCLUDED.name, custom_emoji_id = EXCLUDED.custom_emoji_id,
                 uri = EXCLUDED.uri, from_emoji_react = EXCLUDED.from_emoji_react"#,
    )
    .bind(favourite_id)
    .bind(&reaction.name)
    .bind(reaction.custom_emoji_id)
    .bind(uri)
    .bind(from_emoji_react)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Marks the favourite `favourite_id` as a `Like`'s, so that undoing the
/// `EmojiReact` that made it leaves it.
pub async fn keep_favourite(state: &AppState, favourite_id: i64) -> AppResult<()> {
    sqlx::query(
        "UPDATE eunha.favourite_reactions SET from_emoji_react = false WHERE favourite_id = $1",
    )
    .bind(favourite_id)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// The reaction `account_id`'s favourite of `status_id` carries, with the
/// favourite's id, or the favourite alone, or nothing.
pub async fn of(
    state: &AppState,
    account_id: i64,
    status_id: i64,
) -> AppResult<Option<(i64, Option<Reaction>)>> {
    let row = sqlx::query(
        r#"SELECT f.id, r.name, r.custom_emoji_id
           FROM favourites f
           LEFT JOIN eunha.favourite_reactions r ON r.favourite_id = f.id
           WHERE f.account_id = $1 AND f.status_id = $2"#,
    )
    .bind(account_id)
    .bind(status_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(row.map(|row| {
        let name: Option<String> = row.get("name");
        (
            row.get("id"),
            name.map(|name| Reaction {
                name,
                custom_emoji_id: row.get("custom_emoji_id"),
            }),
        )
    }))
}

/// What a remote reaction's `Undo` names: the reaction that `uri` brought
/// from `account_id`, taken off its favourite. Says whether there was one,
/// and whether its favourite came with it and should go too.
pub async fn undo(state: &AppState, account_id: i64, uri: &str) -> AppResult<Option<(i64, bool)>> {
    let row = sqlx::query(
        r#"DELETE FROM eunha.favourite_reactions r USING favourites f
           WHERE r.favourite_id = f.id AND f.account_id = $1 AND r.uri = $2
           RETURNING f.status_id, r.from_emoji_react"#,
    )
    .bind(account_id)
    .bind(uri)
    .fetch_optional(&state.db)
    .await?;
    Ok(row.map(|row| (row.get("status_id"), row.get("from_emoji_react"))))
}

/// Whether `uri`, the `Like` an `Undo` names, brought a reaction that another
/// has since taken the place of. A reaction moved to another emoji is an
/// `Undo` and a new `Like`, and the two may arrive the other way round: that
/// `Undo` must not take the new reaction away. What is left is the reaction's
/// own, whatever made the favourite, so that its `Undo` takes both.
pub async fn replaced(
    state: &AppState,
    account_id: i64,
    status_id: i64,
    uri: &str,
) -> AppResult<bool> {
    Ok(sqlx::query(
        r#"UPDATE eunha.favourite_reactions r SET from_emoji_react = true
           FROM favourites f
           WHERE r.favourite_id = f.id AND f.account_id = $1 AND f.status_id = $2
             AND r.uri <> $3"#,
    )
    .bind(account_id)
    .bind(status_id)
    .bind(uri)
    .execute(&state.db)
    .await?
    .rows_affected()
        > 0)
}

/// Whether a reaction from another server, by the account whose URI is
/// `actor`, to the status is one to keep: one to a local account's post, as
/// Mastodon keeps favourites (`ActivityPub::Activity::Like`), and one to a
/// direct message, whoever wrote it, by somebody it is between.
pub async fn accepts(state: &AppState, status_id: i64, actor: &str) -> AppResult<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        r#"SELECT CASE WHEN s.visibility = $3
                    THEN a.uri = $2 OR EXISTS (
                        SELECT 1 FROM mentions m JOIN accounts p ON p.id = m.account_id
                        WHERE m.status_id = s.id AND NOT m.silent
                          AND p.domain IS NOT NULL AND p.uri = $2)
                    ELSE a.domain IS NULL END
           FROM statuses s JOIN accounts a ON a.id = s.account_id
           WHERE s.id = $1"#,
    )
    .bind(status_id)
    .bind(actor)
    .bind(vis::DIRECT)
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(false))
}

/// The inboxes a member's favourite of `status`, by `author`, goes to, with
/// an emoji or without, and its `Undo`: a remote author's own, as
/// `FavouriteService` has it, and for a direct message also those of everyone
/// else it is between, so that each server in a chat shows the same
/// reactions, as Misskey sends its own. The author's server is not sent it
/// twice.
///
/// Not to somebody the member blocked or is blocked by, save an `Undo`, since
/// they may have been sent the favourite before the block.
pub async fn inboxes(
    state: &AppState,
    status: &Status,
    author: &Account,
    account_id: i64,
    undo: bool,
) -> AppResult<Vec<String>> {
    let mut inboxes = Vec::new();
    if author.domain.is_some() && author.is_activitypub() {
        inboxes.push(author.inbox_url.clone());
    }
    if status.visibility == vis::DIRECT {
        inboxes.extend(
            sqlx::query_scalar::<_, String>(
                r#"SELECT DISTINCT COALESCE(NULLIF(a.shared_inbox_url, ''), a.inbox_url)
                   FROM mentions m JOIN accounts a ON a.id = m.account_id
                   WHERE m.status_id = $1 AND NOT m.silent
                     AND a.domain IS NOT NULL AND a.domain IS DISTINCT FROM $2
                     AND a.protocol = 1
                     AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                     AND ($4 OR NOT EXISTS (
                         SELECT 1 FROM blocks b
                         WHERE (b.account_id = $3 AND b.target_account_id = a.id)
                            OR (b.account_id = a.id AND b.target_account_id = $3)))"#,
            )
            .bind(status.id)
            .bind(author.domain.as_deref())
            .bind(account_id)
            .bind(undo)
            .fetch_all(&state.db)
            .await?,
        );
    }
    Ok(inboxes)
}

/// The `content` and `tag` a reaction's `Like` carries: the emoji, and for a
/// custom one its `Emoji` tag, as Mastodon tags a post's emoji.
pub async fn activity_fields(
    state: &AppState,
    reaction: &Reaction,
) -> AppResult<(String, Option<Value>)> {
    let Some(id) = reaction.custom_emoji_id else {
        return Ok((reaction.name.clone(), None));
    };
    let row = sqlx::query(
        r#"SELECT id, shortcode, domain, image_file_name, image_remote_url,
                  image_storage_schema_version, image_content_type, updated_at, uri
           FROM custom_emojis WHERE id = $1"#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?;
    let content = format!(":{}:", reaction.name);
    let Some(row) = row else {
        return Ok((content, None));
    };
    let domain: Option<String> = row.get("domain");
    let file_name: Option<String> = row.get("image_file_name");
    let remote_url: Option<String> = row.get("image_remote_url");
    let image = crate::custom_emoji::ImageRef {
        id,
        domain: domain.as_deref(),
        image_file_name: file_name.as_deref(),
        image_remote_url: remote_url.as_deref(),
        image_storage_schema_version: row.get("image_storage_schema_version"),
    };
    let web_domain = state.instance.web_domain();
    let url = image.url(&state.storage, web_domain, "original");
    let media_type: Option<String> = row.get("image_content_type");
    let updated_at: chrono::NaiveDateTime = row.get("updated_at");
    // `ActivityPub::TagManager#uri_for(emoji)` for a local one.
    let uri: Option<String> = row.get("uri");
    let emoji_uri = uri.unwrap_or_else(|| format!("https://{web_domain}/emojis/{id}"));
    let tag = serde_json::json!({
        "id": emoji_uri,
        "type": "Emoji",
        "name": content,
        "updated": format!("{}Z", updated_at.format("%Y-%m-%dT%H:%M:%S")),
        "icon": {
            "type": "Image",
            "mediaType": media_type.unwrap_or_else(|| "image/png".into()),
            "url": url,
        },
    });
    Ok((content, Some(tag)))
}

/// Each status's reactions, most first and then first made first, with
/// whether `viewer` made each. Red hearts that look alike are one reaction
/// ([`shown_name`]). `account_ids` is left empty: [`with_accounts`] fills it.
pub async fn for_statuses(
    state: &AppState,
    status_ids: &[i64],
    viewer: Option<i64>,
) -> HashMap<i64, Vec<EmojiReaction>> {
    read(state, status_ids, viewer, false).await
}

/// [`for_statuses`] for one status, with who made each reaction.
pub async fn with_accounts(
    state: &AppState,
    status_id: i64,
    viewer: Option<i64>,
) -> Vec<EmojiReaction> {
    read(state, &[status_id], viewer, true)
        .await
        .remove(&status_id)
        .unwrap_or_default()
}

async fn read(
    state: &AppState,
    status_ids: &[i64],
    viewer: Option<i64>,
    accounts: bool,
) -> HashMap<i64, Vec<EmojiReaction>> {
    if status_ids.is_empty() {
        return HashMap::new();
    }
    let rows = sqlx::query(
        r#"SELECT f.status_id, shown.name, ce.id AS emoji_id, ce.domain,
                  ce.image_file_name, ce.image_remote_url, ce.image_storage_schema_version,
                  COUNT(*) AS count,
                  BOOL_OR(f.account_id = $2) AS me,
                  COALESCE(ARRAY_AGG(f.account_id ORDER BY f.listed, f.id)
                               FILTER (WHERE $5), '{}') AS account_ids
           FROM (
               SELECT f.status_id, f.account_id, f.id, false AS listed,
                      r.name, r.custom_emoji_id
               FROM eunha.favourite_reactions r
               JOIN favourites f ON f.id = r.favourite_id
               WHERE f.status_id = ANY($1::bigint[])
                 -- `crate::statuses::protected_interactions`
                 AND NOT EXISTS (
                     SELECT 1 FROM eunha.protected_favourites p
                     WHERE p.favourite_id = f.id AND f.account_id IS DISTINCT FROM $2
                       AND NOT EXISTS (SELECT 1 FROM follows
                                       WHERE account_id = $2 AND target_account_id = f.account_id)
                 )
               UNION ALL
               -- Those a remote post's server lists, after those known here.
               SELECT l.status_id, l.account_id, l.id, true, l.name, l.custom_emoji_id
               FROM eunha.listed_interactions l
               WHERE l.status_id = ANY($1::bigint[]) AND l.kind = 'like' AND l.name IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM favourites known
                                 WHERE known.status_id = l.status_id
                                   AND known.account_id = l.account_id)
           ) f
           LEFT JOIN custom_emojis ce ON ce.id = f.custom_emoji_id
           CROSS JOIN LATERAL (
               SELECT CASE WHEN f.name = ANY($3::text[]) THEN $4::text ELSE f.name END AS name
           ) shown
           GROUP BY f.status_id, shown.name, ce.id
           ORDER BY f.status_id, COUNT(*) DESC, BOOL_AND(f.listed), MIN(f.id)"#,
    )
    .bind(status_ids)
    .bind(viewer)
    .bind(&RED_HEARTS[..])
    .bind(RED_HEART)
    .bind(accounts)
    .fetch_all(&state.db)
    .await;
    let rows = match rows {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(%error, "could not read reactions");
            return HashMap::new();
        }
    };
    let mut by_status: HashMap<i64, Vec<EmojiReaction>> = HashMap::new();
    for row in rows {
        let Some(emoji) = shown_emoji(state, &row) else {
            continue;
        };
        by_status
            .entry(row.get("status_id"))
            .or_default()
            .push(EmojiReaction {
                name: emoji.name,
                count: row.get("count"),
                me: row.get::<Option<bool>, _>("me").unwrap_or(false),
                url: emoji.url,
                static_url: emoji.static_url,
                accounts: None,
                account_ids: row.get("account_ids"),
            });
    }
    by_status
}

/// A reaction's emoji as a status shows it.
#[derive(Debug, Clone)]
pub struct ShownEmoji {
    pub name: String,
    pub url: Option<String>,
    pub static_url: Option<String>,
}

/// The emoji of a row with a reaction's `name` and its `custom_emojis`
/// columns, the id as `emoji_id`; `None` for a favourite without one.
fn shown_emoji(state: &AppState, row: &sqlx::postgres::PgRow) -> Option<ShownEmoji> {
    let name: String = row.get::<Option<String>, _>("name")?;
    let emoji_id: Option<i64> = row.get("emoji_id");
    let Some(id) = emoji_id else {
        return Some(ShownEmoji {
            name,
            url: None,
            static_url: None,
        });
    };
    let domain: Option<String> = row.get("domain");
    let file_name: Option<String> = row.get("image_file_name");
    let remote_url: Option<String> = row.get("image_remote_url");
    let image = crate::custom_emoji::ImageRef {
        id,
        domain: domain.as_deref(),
        image_file_name: file_name.as_deref(),
        image_remote_url: remote_url.as_deref(),
        image_storage_schema_version: row.get("image_storage_schema_version"),
    };
    let web_domain = state.instance.web_domain();
    Some(ShownEmoji {
        name: match &domain {
            Some(domain) => format!("{name}@{domain}"),
            None => name,
        },
        url: Some(image.url(&state.storage, web_domain, "original")),
        static_url: Some(image.url(&state.storage, web_domain, "static")),
    })
}

/// A favourite: whose it is, and its emoji when it is a reaction.
pub type Favourite = (i64, Option<ShownEmoji>);

/// Everyone who favourited each status, first to last.
pub async fn favourites_of(state: &AppState, status_ids: &[i64]) -> HashMap<i64, Vec<Favourite>> {
    if status_ids.is_empty() {
        return HashMap::new();
    }
    let rows = sqlx::query(
        r#"SELECT f.status_id, f.account_id, ce.id AS emoji_id, ce.domain,
                  ce.image_file_name, ce.image_remote_url, ce.image_storage_schema_version,
                  CASE WHEN r.name = ANY($2::text[]) THEN $3::text ELSE r.name END AS name
           FROM favourites f
           LEFT JOIN eunha.favourite_reactions r ON r.favourite_id = f.id
           LEFT JOIN custom_emojis ce ON ce.id = r.custom_emoji_id
           WHERE f.status_id = ANY($1::bigint[])
           ORDER BY f.status_id, f.id"#,
    )
    .bind(status_ids)
    .bind(&RED_HEARTS[..])
    .bind(RED_HEART)
    .fetch_all(&state.db)
    .await;
    let rows = match rows {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(%error, "could not read who reacted");
            return HashMap::new();
        }
    };
    let mut by_status: HashMap<i64, Vec<Favourite>> = HashMap::new();
    for row in rows {
        by_status
            .entry(row.get("status_id"))
            .or_default()
            .push((row.get("account_id"), shown_emoji(state, &row)));
    }
    by_status
}

#[cfg(test)]
mod tests {
    use crate::statuses::reactions::{is_unicode_emoji, shown_name, RED_HEART, RED_HEARTS};

    #[test]
    fn red_hearts_that_look_alike_are_one_reaction() {
        for heart in RED_HEARTS {
            assert!(is_unicode_emoji(heart));
            assert_eq!(shown_name(heart), RED_HEART);
        }
        for other in ["💗", "💙", "❣️", "💔", "❤️‍🔥", "👍", "heart"] {
            assert_eq!(shown_name(other), other);
        }
    }

    #[test]
    fn only_an_emoji_is_a_unicode_reaction() {
        assert!(is_unicode_emoji("👍"));
        assert!(is_unicode_emoji("❤️"));
        assert!(!is_unicode_emoji("like"));
        assert!(!is_unicode_emoji(":blobcat:"));
        assert!(!is_unicode_emoji("👍👍"));
    }
}
