//! Who liked, reacted to and boosted a remote post, read from the collections
//! its own server lists them in: `likes`, `shares` and FEP-c0e0's
//! `emojiReactions`.
//!
//! A server is sent a like or a boost only when it is the post's own or
//! somebody on it follows the booster, so a remote post's counts, which its
//! server reports, are of people this one mostly cannot name. When a signed-in
//! member opens the thread, [`crate::federation::replies`] reads the post
//! again, and this reads the lists that document links to.
//!
//! What they say is kept in `eunha.listed_interactions`, apart from
//! `favourites` and `statuses`, so it changes no count, feed, profile or trend
//! and notifies nobody. It is the post's server's word, as its counts are,
//! except about this server's own members, whose likes and boosts are known
//! here: it is not believed about them.
//!
//! A FASP may name more boosts, by their URIs ([`keep_reposts`]). Each is
//! fetched from the booster's server, so those are the booster's own word.
//!
//! Mastodon serves only how many (`totalItems`), which costs no request here.
//!
//! Mastodon: none

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use futures::StreamExt;
use serde_json::Value;

use crate::federation::json_ld::{self, value_or_id};
use crate::state::AppState;
use crate::statuses::reactions::Reaction;

/// The most people kept from one list: as many as one page of
/// `favourited_by` or `reblogged_by` holds.
pub const MAX_LISTED: usize = 80;
/// The most pages read of one collection.
const MAX_PAGES: usize = 4;
/// How many unknown accounts are fetched at once, and how long each may take.
const FETCHES_AT_ONCE: usize = 8;
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// Reads who interacted with `status_id`, as a member opens its thread, from
/// the collections its document names. In the walk's batch, so the thread's
/// refresh waits for it, and counts one when a list changed.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct FetchInteractionsWorker {
    pub status_id: i64,
    #[serde(default)]
    pub likes: Value,
    #[serde(default)]
    pub shares: Value,
    #[serde(default)]
    pub emoji_reactions: Value,
    #[serde(default)]
    pub batch_id: Option<String>,
    #[serde(default)]
    pub jid: Option<String>,
}

impl crate::jobs::Job for FetchInteractionsWorker {
    const KIND: &'static str = "Eunha::FetchInteractionsWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT
        .queue(crate::jobs::Queue::Pull)
        .retry(3);

    fn retry_in(count: u32) -> Option<Duration> {
        crate::jobs::exponential_backoff(count)
    }

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        let membership = crate::jobs::worker_batch::Membership::new(
            state,
            self.batch_id.as_deref(),
            self.jid.as_deref(),
        );
        let changed = fetch_interactions(state, &self).await;
        if let Some(membership) = membership {
            membership.leave(matches!(changed, Ok(true))).await;
        }
        changed.map(|_| ())
    }
}

/// Queues the read of the lists `document`, the remote post `status_id` as
/// its server now has it, names.
pub async fn fetch_later(
    state: &AppState,
    status_id: i64,
    document: &Value,
    batch_id: Option<&str>,
) {
    let member = |name: &str| document.get(name).cloned().unwrap_or(Value::Null);
    let jid = batch_id.map(|_| crate::jobs::worker_batch::random_id());
    if let (Some(batch_id), Some(jid)) = (batch_id, &jid) {
        crate::jobs::worker_batch::WorkerBatch::new(Some(batch_id.to_owned()))
            .add_jobs(state, std::slice::from_ref(jid))
            .await;
    }
    crate::jobs::push(
        state,
        FetchInteractionsWorker {
            status_id,
            likes: member("likes"),
            shares: member("shares"),
            emoji_reactions: member("emojiReactions"),
            batch_id: batch_id.map(str::to_owned),
            jid,
        },
    )
    .await;
}

/// Reads both lists and keeps what they say. Says whether either changed. One
/// that could not be read is left as it was.
async fn fetch_interactions(
    state: &AppState,
    job: &FetchInteractionsWorker,
) -> anyhow::Result<bool> {
    let Some(uri) = post_uri(state, job.status_id).await? else {
        return Ok(false);
    };

    let shares = async {
        let Some(shares) = read(state, &job.shares, &uri, &["Announce"]).await? else {
            return Ok(false);
        };
        store(state, job.status_id, &uri, "share", shares).await
    };
    let likes = async {
        // A reaction is a like with an emoji, so the two lists are one here.
        // The reactions come first, to be kept over the same person's plain
        // like.
        let types = ["Like", "EmojiReact"];
        let reactions = read(state, &job.emoji_reactions, &uri, &types).await?;
        let likes = read(state, &job.likes, &uri, &types).await?;
        let (Some(mut all), Some(likes)) = (reactions, likes) else {
            return Ok(false);
        };
        all.extend(likes);
        store(state, job.status_id, &uri, "like", all).await
    };
    let (shares, likes): (anyhow::Result<bool>, anyhow::Result<bool>) = tokio::join!(shares, likes);
    Ok(shares? | likes?)
}

/// The URI of a remote post that is public or unlisted.
pub async fn post_uri(state: &AppState, status_id: i64) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "SELECT uri FROM statuses
         WHERE id = $1 AND deleted_at IS NULL AND local = false AND uri IS NOT NULL
           AND visibility IN (0, 1)",
    )
    .bind(status_id)
    .fetch_optional(&state.db)
    .await
}

/// Makes the boosts at `named` the ones listed for the post `status_id`, at
/// `uri`, on a FASP's say, each once its own server has shown it. Those listed
/// already are not fetched again, and those this server has are left out. Says
/// whether that changed anything.
pub async fn keep_reposts(
    state: &AppState,
    status_id: i64,
    uri: &str,
    named: &[String],
) -> anyhow::Result<bool> {
    let known: HashSet<String> = sqlx::query_scalar(
        "SELECT uri FROM statuses WHERE uri = ANY($1)
         UNION
         SELECT uri FROM eunha.listed_interactions WHERE status_id = $2 AND uri = ANY($1)",
    )
    .bind(named)
    .bind(status_id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();
    let new: Vec<String> = named
        .iter()
        .filter(|repost| {
            !known.contains(*repost) && !crate::federation::local_uri::is_local(state, repost)
        })
        .take(MAX_LISTED)
        .cloned()
        .collect();
    let fetched: Vec<Option<(String, String)>> = futures::stream::iter(new)
        .map(|repost| async move {
            let document = json_ld::fetch_resource(state, &repost, None, json_ld::RaiseOn::None);
            let document = tokio::time::timeout(FETCH_TIMEOUT, document)
                .await
                .ok()?
                .ok()??;
            let actor = reposter(&document, &repost, uri)?.to_owned();
            // This server's members' own boosts are known here.
            (!crate::federation::local_uri::is_local(state, &actor)).then_some((repost, actor))
        })
        .buffered(FETCHES_AT_ONCE)
        .collect()
        .await;
    let fetched: Vec<(String, String)> = fetched.into_iter().flatten().collect();
    let accounts = accounts(state, fetched.iter().map(|(_, actor)| actor.clone())).await?;
    let mut seen = HashSet::new();
    let (ids, uris): (Vec<i64>, Vec<String>) = fetched
        .into_iter()
        .filter_map(|(repost, actor)| Some((*accounts.get(&actor)?, repost)))
        .filter(|(id, _)| seen.insert(*id))
        .unzip();

    let mut tx = state.db.begin().await?;
    let gone = sqlx::query(
        "DELETE FROM eunha.listed_interactions
         WHERE status_id = $1 AND kind = 'share' AND uri <> ALL($2)",
    )
    .bind(status_id)
    .bind(named)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let added = sqlx::query(
        "INSERT INTO eunha.listed_interactions (status_id, account_id, kind, uri)
         SELECT s.id, a.id, 'share', listed.uri
         FROM UNNEST($2::bigint[], $3::text[]) WITH ORDINALITY AS listed(account_id, uri, place)
         JOIN statuses s ON s.id = $1
         JOIN accounts a ON a.id = listed.account_id AND a.domain IS NOT NULL
         ORDER BY listed.place
         ON CONFLICT (status_id, kind, account_id) DO UPDATE SET uri = EXCLUDED.uri",
    )
    .bind(status_id)
    .bind(&ids)
    .bind(&uris)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(gone + added > 0)
}

/// Who boosted the post `uri`, when `document`, served at `repost`, is a
/// public boost of it by somebody on the server that serves it.
fn reposter<'a>(document: &'a Value, repost: &str, uri: &str) -> Option<&'a str> {
    let public = match document.get("to")? {
        Value::Array(to) => to.iter().filter_map(Value::as_str).any(is_public),
        to => to.as_str().is_some_and(is_public),
    };
    let actor = document.get("actor").and_then(value_or_id)?;
    let origin = |uri: &str| url::Url::parse(uri).ok().map(|url| url.origin());
    (public
        && is_interaction(document, uri, &["Announce"])
        && origin(actor).is_some_and(|theirs| origin(repost) == Some(theirs)))
    .then_some(actor)
}

fn is_public(audience: &str) -> bool {
    [
        "https://www.w3.org/ns/activitystreams#Public",
        "as:Public",
        "Public",
    ]
    .contains(&audience)
}

/// The activities of `types` on the post `uri` in a collection of its
/// server's: none when the post names no such collection, or one that only
/// says how many. `None` when it could not be read.
async fn read(
    state: &AppState,
    collection: &Value,
    uri: &str,
    types: &[&str],
) -> anyhow::Result<Option<Vec<Value>>> {
    if collection.is_null() {
        return Ok(Some(Vec::new()));
    }
    let items = json_ld::collection_items(
        state,
        collection,
        Some(MAX_PAGES),
        Some(MAX_LISTED),
        uri,
        None,
    )
    .await?;
    Ok(items.map(|(items, _)| {
        items
            .into_iter()
            .filter(|item| is_interaction(item, uri, types))
            .take(MAX_LISTED)
            .collect()
    }))
}

/// Whether `item` is an activity of one of `types` on the post `uri`. One
/// named only by its IRI is passed over, as each would take a request to
/// somewhere else.
fn is_interaction(item: &Value, uri: &str, types: &[&str]) -> bool {
    item.get("type")
        .and_then(Value::as_str)
        .is_some_and(|kind| types.contains(&kind))
        && item.get("object").and_then(value_or_id) == Some(uri)
        && item.get("actor").and_then(value_or_id).is_some()
}

/// Makes the people who made `activities` the ones listed under `kind` for
/// the post, but for those a FASP named. Says whether that changed anything.
async fn store(
    state: &AppState,
    status_id: i64,
    uri: &str,
    kind: &str,
    activities: Vec<Value>,
) -> anyhow::Result<bool> {
    let mut seen = HashSet::new();
    let activities: Vec<(String, Value)> = activities
        .into_iter()
        .filter_map(|activity| {
            let actor = activity.get("actor").and_then(value_or_id)?.to_owned();
            // This server's members' own likes and boosts are known here.
            let foreign = !crate::federation::local_uri::is_local(state, &actor);
            (foreign && seen.insert(actor.clone())).then_some((actor, activity))
        })
        .take(MAX_LISTED)
        .collect();
    let accounts = accounts(state, activities.iter().map(|(actor, _)| actor.clone())).await?;

    let mut ids: Vec<i64> = Vec::new();
    let mut names: Vec<Option<String>> = Vec::new();
    let mut emojis: Vec<Option<i64>> = Vec::new();
    for (actor, activity) in &activities {
        let Some(id) = accounts.get(actor).filter(|id| !ids.contains(id)) else {
            continue;
        };
        let reaction = if kind == "like" {
            reaction(state, activity, actor, uri).await?
        } else {
            None
        };
        ids.push(*id);
        emojis.push(reaction.as_ref().and_then(|r| r.custom_emoji_id));
        names.push(reaction.map(|r| r.name));
    }

    let mut tx = state.db.begin().await?;
    let gone = sqlx::query(
        "DELETE FROM eunha.listed_interactions
         WHERE status_id = $1 AND kind = $2 AND account_id <> ALL($3) AND uri IS NULL",
    )
    .bind(status_id)
    .bind(kind)
    .bind(&ids)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let changed = sqlx::query(
        "INSERT INTO eunha.listed_interactions AS held
           (status_id, account_id, kind, name, custom_emoji_id)
         SELECT s.id, a.id, $2, listed.name, listed.emoji
         FROM UNNEST($3::bigint[], $4::text[], $5::bigint[])
                WITH ORDINALITY AS listed(account_id, name, emoji, place)
         JOIN statuses s ON s.id = $1
         JOIN accounts a ON a.id = listed.account_id AND a.domain IS NOT NULL
         ORDER BY listed.place
         ON CONFLICT (status_id, kind, account_id) DO UPDATE
           SET name = EXCLUDED.name, custom_emoji_id = EXCLUDED.custom_emoji_id
           WHERE (held.name, held.custom_emoji_id)
                 IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.custom_emoji_id)",
    )
    .bind(status_id)
    .bind(kind)
    .bind(&ids)
    .bind(&names)
    .bind(&emojis)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(gone + changed > 0)
}

/// The accounts at `actors`, by URI: those known here, and the others fetched
/// from their servers. One that cannot be fetched is left out.
async fn accounts(
    state: &AppState,
    actors: impl Iterator<Item = String>,
) -> anyhow::Result<HashMap<String, i64>> {
    let actors: Vec<String> = actors.collect();
    let mut found: HashMap<String, i64> =
        sqlx::query_as("SELECT uri, id FROM accounts WHERE uri = ANY($1) AND domain IS NOT NULL")
            .bind(&actors)
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect();
    let unknown: Vec<String> = actors
        .into_iter()
        .filter(|actor| !found.contains_key(actor))
        .collect();
    let fetched: Vec<Option<(String, i64)>> = futures::stream::iter(unknown)
        .map(|actor| async move {
            let account = crate::federation::inbox::resolve_or_fetch_remote_account(state, &actor);
            let id = tokio::time::timeout(FETCH_TIMEOUT, account)
                .await
                .ok()?
                .ok()?;
            Some((actor, id))
        })
        .buffer_unordered(FETCHES_AT_ONCE)
        .collect()
        .await;
    found.extend(fetched.into_iter().flatten());
    Ok(found)
}

/// The emoji `activity` carries, if any. A custom one is the reactor's
/// server's when that emoji is known here. Otherwise it is kept as the post's
/// server's, whose word it is: it may not say what another server's emoji
/// look like.
async fn reaction(
    state: &AppState,
    activity: &Value,
    actor: &str,
    post_uri: &str,
) -> anyhow::Result<Option<Reaction>> {
    let host = |uri: &str| {
        url::Url::parse(uri)
            .ok()
            .and_then(|url| url.host_str().map(str::to_owned))
    };
    if let (Some(shortcode), Some(domain)) =
        (crate::statuses::reactions::shortcode(activity), host(actor))
    {
        let known: Option<i64> =
            sqlx::query_scalar("SELECT id FROM custom_emojis WHERE shortcode = $1 AND domain = $2")
                .bind(shortcode)
                .bind(domain)
                .fetch_optional(&state.db)
                .await?;
        if known.is_some() {
            return Ok(Some(Reaction {
                name: shortcode.to_owned(),
                custom_emoji_id: known,
            }));
        }
    }
    let Some(host) = host(post_uri) else {
        return Ok(None);
    };
    Ok(crate::statuses::reactions::from_activity(state, activity, Some(&host)).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_repost_is_public_and_its_servers_own() {
        let (post, repost) = ("https://a.example/notes/1", "https://b.example/r/1");
        let boost = json!({
            "id": repost, "type": "Announce", "actor": "https://b.example/u", "object": post,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
        });
        assert_eq!(reposter(&boost, repost, post), Some("https://b.example/u"));
        for (key, value) in [
            ("to", json!(["https://b.example/u/followers"])),
            ("actor", json!("https://c.example/u")),
            ("object", json!("https://a.example/notes/2")),
            ("type", json!("Like")),
        ] {
            let mut other = boost.clone();
            other[key] = value;
            assert_eq!(reposter(&other, repost, post), None, "{key}");
        }
    }

    #[test]
    fn only_an_activity_on_the_post_counts() {
        let post = "https://a.example/notes/1";
        let like = |object: Value| json!({"type": "Like", "actor": "https://b.example/u", "object": object});
        assert!(is_interaction(&like(json!(post)), post, &["Like"]));
        assert!(is_interaction(&like(json!({"id": post})), post, &["Like"]));
        assert!(!is_interaction(&like(json!(post)), post, &["Announce"]));
        assert!(!is_interaction(
            &like(json!("https://a.example/notes/2")),
            post,
            &["Like"]
        ));
        assert!(!is_interaction(
            &json!({"type": "Like", "object": post}),
            post,
            &["Like"]
        ));
        assert!(!is_interaction(
            &json!("https://b.example/likes/1"),
            post,
            &["Like"]
        ));
    }
}
