//! A remote account's latest posts, read from its outbox when someone here
//! follows it and no one here did before (the `backfill-on-first-follow`
//! divergence), or when a member opens its profile (`backfill-on-visit`), so
//! that the profile is not empty. Mastodon reads an outbox only for its
//! `totalItems`.
//!
//! The backfill is lean on purpose. It reads at most
//! `backfill_posts` items from at most [`MAX_PAGES`] pages, takes only the
//! `Create`s of the account's own posts, and stores each as a fetched post is
//! stored, but without fetching the accounts and posts it leads to: mentioned
//! accounts not known here, the post it replies to, and its replies. Its link's
//! card is fetched, or it would be missing until a member opened the post.
//! A post older than the real-time window reaches no feed and notifies no
//! one, as any post fetched late. Only a follow or a visit sets it off, never
//! a post it stores, so one backfill cannot lead to another.
//!
//! A member who scrolls past what was read has the outbox read on, from where
//! the last read left it, which Redis remembers for a week ([`Coverage`]).
//!
//! Mastodon: none

use anyhow::Result;
use futures::FutureExt;
use serde_json::Value;

use crate::async_refresh::{increment_result_count, AsyncRefresh, FinishOnDrop};
use crate::federation::json_ld::{self, non_matching_uri_hosts, RaiseOn};
use crate::state::AppState;

/// The most pages read, the outbox itself included.
pub const MAX_PAGES: usize = 3;

/// How the backfill job is queued: on the `pull` queue, once per account
/// at a time, and retried a few times, since it is a nicety.
const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT
    .queue(crate::jobs::Queue::Pull)
    .retry(3)
    .lock(crate::jobs::Lock::UntilExecuted(
        std::time::Duration::from_secs(24 * 3600),
    ));

/// The most items read of a page an older read takes whole.
const MAX_PAGE_ITEMS: usize = 100;

/// How many posts a page names only by their IRIs are fetched at a time. Some
/// servers (Hackers' Pub) name all of them so, and one after another they take
/// a round trip each.
const FETCHES_AT_ONCE: usize = 6;

/// How many times an hour one account's older posts may be read on.
const MAX_OLDER_READS_PER_HOUR: i64 = 30;

/// How long it is remembered how far an outbox was read.
const COVERAGE_TTL_SECONDS: i64 = 7 * 24 * 3600;

/// The header that says how far down a listing of a remote account's posts
/// has them all; see [`Reading::complete_to`].
pub const COMPLETE_TO_HEADER: &str = "Eunha-Posts-Complete-To";

/// Queues the backfill of `account_id`'s outbox, unless `backfill_posts` is
/// `0`.
pub async fn backfill_later(state: &AppState, account_id: i64) {
    push(state, account_id, false).await;
}

async fn push(state: &AppState, account_id: i64, older: bool) {
    if state.instance.backfill_posts == 0 {
        return;
    }
    crate::jobs::push(state, BackfillOutboxWorker { account_id, older }).await;
}

/// The `AsyncRefresh` key of an account's backfill, or of reading on in its
/// outbox.
fn refresh_key(account_id: i64, older: bool) -> String {
    match older {
        false => format!("account:{account_id}:outbox_backfill"),
        true => format!("account:{account_id}:outbox_backfill:older"),
    }
}

/// How far down a remote account's outbox was read: its posts from the id
/// `bottom` to the id `top` are here, and `next` is the page to read on from.
/// Older posts of its may be here too, with others missing between them.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Coverage {
    top: i64,
    bottom: i64,
    next: Option<String>,
}

impl Coverage {
    fn key(state: &AppState, account_id: i64) -> String {
        state
            .redis_keys
            .key(format!("account:{account_id}:outbox_coverage"))
    }

    async fn load(state: &AppState, account_id: i64) -> Option<Self> {
        let key = Self::key(state, account_id);
        let mut redis = state.redis_coordination.clone();
        let (top, bottom, next): (Option<i64>, Option<i64>, Option<String>) = redis::pipe()
            .hget(&key, "top")
            .hget(&key, "bottom")
            .hget(&key, "next")
            .query_async(&mut redis)
            .await
            .unwrap_or_default();
        Some(Self {
            top: top?,
            bottom: bottom?,
            next: next.filter(|next| !next.is_empty()),
        })
    }

    async fn save(&self, state: &AppState, account_id: i64) {
        let key = Self::key(state, account_id);
        let mut redis = state.redis_coordination.clone();
        let saved: redis::RedisResult<()> = redis::pipe()
            .hset(&key, "top", self.top)
            .ignore()
            .hset(&key, "bottom", self.bottom)
            .ignore()
            .hset(&key, "next", self.next.as_deref().unwrap_or(""))
            .ignore()
            .expire(&key, COVERAGE_TTL_SECONDS)
            .ignore()
            .query_async(&mut redis)
            .await;
        if let Err(error) = saved {
            tracing::warn!(%error, account_id, "could not record how far an outbox was read");
        }
    }

    /// `self`, just read from the top, joined to what was read before when
    /// the two meet, so that a new visit does not start the way down again.
    fn joined(self, before: Option<Self>) -> Self {
        match before {
            Some(before) if self.next.is_some() && self.bottom <= before.top => Self {
                top: self.top.max(before.top),
                bottom: self.bottom.min(before.bottom),
                next: before.next,
            },
            _ => self,
        }
    }
}

/// What a listing of a remote account's posts tells a member's client.
#[derive(Debug, Default)]
pub struct Reading {
    /// `Mastodon-Async-Refresh`, while posts are being read.
    pub refresh: Option<String>,
    /// [`COMPLETE_TO_HEADER`]: below this id, posts the account's server has
    /// may be missing here.
    pub complete_to: Option<i64>,
}

/// A signed-in member is looking at the remote account `account_id`'s latest
/// posts: queues its backfill, unless one ended within the hour a finished
/// refresh lives, and says whether one is running.
pub async fn visited(state: &AppState, account_id: i64) -> Option<String> {
    if state.instance.backfill_posts == 0 {
        return None;
    }
    let key = refresh_key(account_id, false);
    let mut refresh = AsyncRefresh::new(state, &key).await;
    if refresh.status.is_none() {
        refresh = AsyncRefresh::create(state, &key, true).await;
        backfill_later(state, account_id).await;
    }
    refresh.header_value(state, 2)
}

/// A page of a remote account's posts was listed for a signed-in member, the
/// newest of them `newest`; `latest` is [`visited`]'s answer. When it has
/// nothing from as far down as the outbox was read, the outbox is read on.
pub async fn listed(
    state: &AppState,
    account_id: i64,
    newest: Option<i64>,
    latest: Option<String>,
) -> Reading {
    if state.instance.backfill_posts == 0 {
        return Reading::default();
    }
    let latest = match latest {
        Some(latest) => Some(latest),
        None => AsyncRefresh::new(state, &refresh_key(account_id, false))
            .await
            .header_value(state, 2),
    };
    if latest.is_some() {
        return Reading {
            refresh: latest,
            complete_to: None,
        };
    }
    let Some(coverage) = Coverage::load(state, account_id)
        .await
        .filter(|coverage| coverage.next.is_some())
    else {
        return Reading::default();
    };
    let mut reading = Reading {
        refresh: None,
        complete_to: Some(coverage.bottom),
    };
    if newest.is_some_and(|newest| newest >= coverage.bottom) {
        return reading;
    }
    let key = refresh_key(account_id, true);
    let mut refresh = AsyncRefresh::new(state, &key).await;
    if !refresh.is_running() {
        if !may_read_on(state, account_id).await {
            return reading;
        }
        refresh = AsyncRefresh::create(state, &key, true).await;
        push(state, account_id, true).await;
    }
    reading.refresh = refresh.header_value(state, 1);
    reading
}

/// Counts a read of older posts against [`MAX_OLDER_READS_PER_HOUR`].
async fn may_read_on(state: &AppState, account_id: i64) -> bool {
    let hour = chrono::Utc::now().timestamp() / 3600;
    let key = state
        .redis_keys
        .key(format!("account:{account_id}:outbox_reads:{hour}"));
    let mut redis = state.redis_coordination.clone();
    let reads: redis::RedisResult<(i64,)> = redis::pipe()
        .incr(&key, 1)
        .expire(&key, 3600)
        .ignore()
        .query_async(&mut redis)
        .await;
    reads.is_ok_and(|(reads,)| reads <= MAX_OLDER_READS_PER_HOUR)
}

/// eunha's: [`backfill`] of one account, or with `older`, [`read_on`].
#[derive(serde::Serialize, serde::Deserialize)]
pub struct BackfillOutboxWorker {
    pub account_id: i64,
    #[serde(default)]
    pub older: bool,
}

impl crate::jobs::Job for BackfillOutboxWorker {
    const KIND: &'static str = "Eunha::BackfillOutboxWorker";
    const OPTIONS: crate::jobs::Options = OPTIONS;

    async fn perform(self, state: &AppState) -> Result<()> {
        // Finished on a failure too: a retry still stores what it finds, and
        // no client waits for it.
        let refresh = FinishOnDrop::new(state, &refresh_key(self.account_id, self.older));
        let done = match self.older {
            false => backfill(state, self.account_id).await,
            true => read_on(state, self.account_id).await,
        };
        refresh.finish().await;
        done.map(|_| ())
    }
}

/// What a [`backfill`] did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Backfilled {
    /// Pages fetched, the outbox included.
    pub pages: usize,
    /// `Create`s looked at, which `backfill_posts` bounds.
    pub items: usize,
    /// Posts stored that were not here before.
    pub stored: usize,
}

/// Reads the latest of `account_id`'s posts from its outbox and stores the
/// ones not here yet. A page that cannot be had for now is an `Err`, for the
/// job to be retried; a post that cannot be had is passed over.
pub async fn backfill(state: &AppState, account_id: i64) -> Result<Backfilled> {
    let Some(outbox) = Outbox::of(state, account_id).await? else {
        return Ok(Backfilled::default());
    };
    let mut done = Backfilled::default();
    let url = outbox.url.clone();
    let Some(collection) = outbox.page(state, &Value::String(url.clone())).await? else {
        return Ok(done);
    };
    done.pages += 1;
    let context = collection.get("@context").cloned();
    let first = collection
        .get("first")
        .filter(|first| json_ld::is_present(first))
        .cloned();
    let (page, page_url) = match first {
        Some(first) => {
            let Some(page) = outbox.page(state, &first).await? else {
                return Ok(done);
            };
            if first.is_string() {
                done.pages += 1;
            }
            let page_url = json_ld::value_or_id(&first).map(str::to_owned);
            (page, page_url)
        }
        None => (collection, Some(url)),
    };
    let (seen, next) = outbox
        .read(state, page, page_url, context, false, &mut done)
        .await?;
    // With no post of its own among the latest, nothing is covered yet.
    let (bottom, top) = seen.unwrap_or((i64::MAX, i64::MAX));
    Coverage { top, bottom, next }
        .joined(Coverage::load(state, account_id).await)
        .save(state, account_id)
        .await;
    Ok(done)
}

/// Reads on in `account_id`'s outbox from where the last read left it.
pub async fn read_on(state: &AppState, account_id: i64) -> Result<Backfilled> {
    let mut done = Backfilled::default();
    let Some(outbox) = Outbox::of(state, account_id).await? else {
        return Ok(done);
    };
    let Some(mut coverage) = Coverage::load(state, account_id).await else {
        return Ok(done);
    };
    let Some(url) = coverage.next.take() else {
        return Ok(done);
    };
    if let Some(page) = outbox.page(state, &Value::String(url.clone())).await? {
        done.pages += 1;
        let (seen, next) = outbox
            .read(state, page, Some(url.clone()), None, true, &mut done)
            .await?;
        if let Some((bottom, top)) = seen {
            if coverage.bottom == i64::MAX {
                coverage.top = top;
            }
            coverage.bottom = coverage.bottom.min(bottom);
        }
        // A page that leads back to itself leads nowhere.
        coverage.next = next.filter(|next| *next != url);
    }
    coverage.save(state, account_id).await;
    Ok(done)
}

/// A remote account's outbox, and what reading it takes.
struct Outbox {
    account_id: i64,
    actor_uri: String,
    url: String,
    on_behalf_of: Option<i64>,
    request_id: String,
}

/// The lowest and highest ids of the posts a read came by, and the page to
/// read on from, if there is more.
type Read = (Option<(i64, i64)>, Option<String>);

impl Outbox {
    /// `None` for an account whose outbox is not to be read.
    async fn of(state: &AppState, account_id: i64) -> Result<Option<Self>> {
        if state.instance.backfill_posts == 0 {
            return Ok(None);
        }
        let Some(account) = sqlx::query!(
            "SELECT uri, outbox_url FROM accounts
         WHERE id = $1 AND domain IS NOT NULL AND suspended_at IS NULL",
            account_id,
        )
        .fetch_optional(&state.db)
        .await?
        else {
            return Ok(None);
        };
        let actor_uri = account.uri.unwrap_or_default();
        let url = account.outbox_url;
        if actor_uri.is_empty()
            || url.trim().is_empty()
            || non_matching_uri_hosts(&actor_uri, &url)
            || crate::federation::moderation::domain_not_allowed(state, &actor_uri).await
        {
            return Ok(None);
        }
        Ok(Some(Self {
            account_id,
            actor_uri,
            url,
            on_behalf_of: json_ld::local_follower(state, account_id).await,
            request_id: format!("{}-backfill-{account_id}", chrono::Utc::now().timestamp()),
        }))
    }

    async fn page(&self, state: &AppState, value: &Value) -> Result<Option<Value>> {
        page(state, value, &self.actor_uri, self.on_behalf_of).await
    }

    /// Stores the posts of `current` and the pages after it, until there are
    /// `backfill_posts` of them or [`MAX_PAGES`] pages. The latest posts stop
    /// at the limit exactly; `older` ones at the end of a page, so that the
    /// next read starts at a page.
    async fn read(
        &self,
        state: &AppState,
        mut current: Value,
        mut current_url: Option<String>,
        mut context: Option<Value>,
        older: bool,
        done: &mut Backfilled,
    ) -> Result<Read> {
        let limit = state.instance.backfill_posts;
        let mut seen: Option<(i64, i64)> = None;
        loop {
            if let Some(own) = current.get("@context") {
                context = Some(own.clone());
            }
            let mut posts: Vec<&Value> = items(&current)
                .into_iter()
                .take(MAX_PAGE_ITEMS)
                .filter_map(|item| own_post(item, &self.actor_uri))
                .collect();
            let room = limit.saturating_sub(done.items);
            let cut = !older && posts.len() > room;
            if cut {
                posts.truncate(room);
            }
            // Found a few at a time, and stored one by one in their order. All
            // of a few are found before the first is stored: a lookup left
            // halfway meanwhile would keep the database connection it holds,
            // which storing may be waiting for.
            for few in posts.chunks(FETCHES_AT_ONCE) {
                let mut lookups = Vec::with_capacity(few.len());
                for &post in few {
                    lookups.push(find(state, post, context.as_ref(), self.on_behalf_of).boxed());
                }
                for found in futures::future::join_all(lookups).await {
                    done.items += 1;
                    let (id, new) = match found {
                        Found::Held(id) => (Some(id), false),
                        Found::Document(uri, document) => {
                            store(
                                state,
                                &uri,
                                document,
                                &self.actor_uri,
                                self.on_behalf_of,
                                &self.request_id,
                            )
                            .await
                        }
                        Found::Nothing => (None, false),
                    };
                    if let Some(id) = id {
                        let (low, high) = seen.unwrap_or((id, id));
                        seen = Some((low.min(id), high.max(id)));
                    }
                    if new {
                        done.stored += 1;
                        let key = refresh_key(self.account_id, older);
                        increment_result_count(state, &key, 1).await;
                    }
                }
            }
            if cut {
                return Ok((seen, current_url));
            }
            let Some(next) = current
                .get("next")
                .filter(|next| json_ld::is_present(next))
                .cloned()
            else {
                return Ok((seen, None));
            };
            let next_url = json_ld::value_or_id(&next).map(str::to_owned);
            if done.items >= limit || done.pages >= MAX_PAGES {
                return Ok((seen, next_url));
            }
            let Some(page) = self.page(state, &next).await? else {
                return Ok((seen, None));
            };
            if next.is_string() {
                done.pages += 1;
            }
            current = page;
            current_url = next_url;
        }
    }
}

/// A page as it is embedded, or fetched from the account's host.
async fn page(
    state: &AppState,
    page: &Value,
    actor_uri: &str,
    on_behalf_of: Option<i64>,
) -> Result<Option<Value>> {
    match page {
        Value::Object(_) => Ok(Some(page.clone())),
        Value::String(uri) if !non_matching_uri_hosts(actor_uri, uri) => {
            Ok(json_ld::fetch_resource_without_id_validation(
                state,
                uri,
                on_behalf_of,
                RaiseOn::Temporary,
            )
            .await?
            .filter(Value::is_object))
        }
        _ => Ok(None),
    }
}

/// A page's `orderedItems`, or its `items`.
fn items(page: &Value) -> Vec<&Value> {
    match page.get("orderedItems").or_else(|| page.get("items")) {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(item @ Value::Object(_)) => vec![item],
        _ => Vec::new(),
    }
}

/// The post a `Create` by `actor_uri` carries, embedded or by its IRI, when
/// its IRI is on the actor's origin. Anything else (a boost, a post on
/// another server, an activity named only by its IRI) is passed over.
fn own_post<'a>(item: &'a Value, actor_uri: &str) -> Option<&'a Value> {
    if item.get("type").and_then(Value::as_str) != Some("Create") {
        return None;
    }
    if item.get("actor").and_then(json_ld::value_or_id) != Some(actor_uri) {
        return None;
    }
    let object = item.get("object")?;
    let uri = json_ld::value_or_id(object)?;
    ojak::origin::same_origin(uri, actor_uri).then_some(object)
}

/// What there is of a post an outbox lists.
enum Found {
    /// It is here already, by this id.
    Held(i64),
    /// Its IRI and its document, to be stored.
    Document(String, Value),
    /// It could not be had.
    Nothing,
}

/// Finds `post` here, as its page has it, or at its IRI.
async fn find(
    state: &AppState,
    post: &Value,
    context: Option<&Value>,
    on_behalf_of: Option<i64>,
) -> Found {
    let Some(uri) = json_ld::value_or_id(post) else {
        return Found::Nothing;
    };
    match sqlx::query_scalar!("SELECT id FROM statuses WHERE uri = $1", uri)
        .fetch_optional(&state.db)
        .await
    {
        Ok(None) => {}
        Ok(Some(id)) => return Found::Held(id),
        Err(_) => return Found::Nothing,
    }
    if post.is_object() {
        // Taken as the page has it, with the page's `@context`, which the
        // post itself does not repeat.
        let mut document = post.clone();
        if let Some(context) = context {
            document["@context"] = context.clone();
        }
        return Found::Document(uri.to_owned(), document);
    }
    match crate::federation::inbox::fetch_status(state, uri, on_behalf_of).await {
        Ok(Some(document)) => Found::Document(uri.to_owned(), document),
        Ok(None) => Found::Nothing,
        Err(error) => {
            tracing::debug!(uri, ?error, "backfilled post not fetched");
            Found::Nothing
        }
    }
}

/// Stores the post `document` as a fetched post, without the accounts and
/// posts it leads to.
/// Gives its id, if it is here now, and whether it is new.
async fn store(
    state: &AppState,
    uri: &str,
    document: Value,
    actor_uri: &str,
    on_behalf_of: Option<i64>,
    request_id: &str,
) -> (Option<i64>, bool) {
    let fetched = crate::federation::inbox::fetch_remote_status_with(
        state,
        uri,
        crate::federation::inbox::FetchOptions {
            prefetched_body: Some(document),
            on_behalf_of,
            expected_actor_uri: Some(actor_uri.to_owned()),
            request_id: Some(request_id.to_owned()),
            backfill: true,
            ..Default::default()
        },
    )
    .await;
    match fetched {
        Ok(Some((id, new))) => (Some(id), new),
        Ok(None) => (None, false),
        Err(error) => {
            tracing::debug!(uri, ?error, "backfilled post not stored");
            (None, false)
        }
    }
}
