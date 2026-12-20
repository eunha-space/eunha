//! A remote account's latest posts, read from its outbox when someone here
//! follows it and no one here did before, so that its profile does not start
//! out empty. Mastodon reads an outbox only for its `totalItems`; this is the
//! `backfill-on-first-follow` divergence.
//!
//! The backfill is lean on purpose. It reads at most
//! `backfill_posts` items from at most [`MAX_PAGES`] pages, takes only the
//! `Create`s of the account's own posts, and stores each as a fetched post is
//! stored, but without fetching what it leads to: mentioned accounts not
//! known here, the post it replies to, its replies, and its link's card.
//! A post older than the real-time window reaches no feed and notifies no
//! one, as any post fetched late. Only a follow sets it off, never a post
//! it stores, so one backfill cannot lead to another.
//!
//! Mastodon: none

use anyhow::Result;
use serde_json::Value;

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

/// Queues the backfill of `account_id`'s outbox, unless `backfill_posts` is
/// `0`.
pub async fn backfill_later(state: &AppState, account_id: i64) {
    if state.instance.backfill_posts == 0 {
        return;
    }
    crate::jobs::push(state, BackfillOutboxWorker { account_id }).await;
}

/// eunha's: [`backfill`] of one account.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct BackfillOutboxWorker {
    pub account_id: i64,
}

impl crate::jobs::Job for BackfillOutboxWorker {
    const KIND: &'static str = "Eunha::BackfillOutboxWorker";
    const OPTIONS: crate::jobs::Options = OPTIONS;

    async fn perform(self, state: &AppState) -> Result<()> {
        backfill(state, self.account_id).await.map(|_| ())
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
    let mut done = Backfilled::default();
    let limit = state.instance.backfill_posts;
    if limit == 0 {
        return Ok(done);
    }
    let Some(account) = sqlx::query!(
        "SELECT uri, outbox_url FROM accounts
         WHERE id = $1 AND domain IS NOT NULL AND suspended_at IS NULL",
        account_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(done);
    };
    let actor_uri = account.uri.unwrap_or_default();
    let outbox_url = account.outbox_url;
    if actor_uri.is_empty()
        || outbox_url.trim().is_empty()
        || non_matching_uri_hosts(&actor_uri, &outbox_url)
        || crate::federation::moderation::domain_not_allowed(state, &actor_uri).await
    {
        return Ok(done);
    }
    let on_behalf_of = json_ld::local_follower(state, account_id).await;
    let request_id = format!("{}-backfill-{account_id}", chrono::Utc::now().timestamp());

    let Some(outbox) = page(state, &Value::String(outbox_url), &actor_uri, on_behalf_of).await?
    else {
        return Ok(done);
    };
    done.pages += 1;
    let mut context = outbox.get("@context").cloned();
    let mut current = match outbox
        .get("first")
        .filter(|first| json_ld::is_present(first))
    {
        Some(first) => {
            let fetched = first.is_string();
            let Some(first) = page(state, first, &actor_uri, on_behalf_of).await? else {
                return Ok(done);
            };
            if fetched {
                done.pages += 1;
            }
            first
        }
        None => outbox,
    };

    loop {
        if let Some(own) = current.get("@context") {
            context = Some(own.clone());
        }
        for item in items(&current) {
            if done.items >= limit {
                return Ok(done);
            }
            let Some(post) = own_post(item, &actor_uri) else {
                continue;
            };
            done.items += 1;
            if store(
                state,
                post,
                context.as_ref(),
                &actor_uri,
                on_behalf_of,
                &request_id,
            )
            .await
            {
                done.stored += 1;
            }
        }
        if done.items >= limit || done.pages >= MAX_PAGES {
            return Ok(done);
        }
        let Some(next) = current.get("next").filter(|next| json_ld::is_present(next)) else {
            return Ok(done);
        };
        let fetched = next.is_string();
        let Some(next) = page(state, next, &actor_uri, on_behalf_of).await? else {
            return Ok(done);
        };
        if fetched {
            done.pages += 1;
        }
        current = next;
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

/// Stores `post` as a fetched post, without what it leads to. Says whether
/// it is new here.
async fn store(
    state: &AppState,
    post: &Value,
    context: Option<&Value>,
    actor_uri: &str,
    on_behalf_of: Option<i64>,
    request_id: &str,
) -> bool {
    let Some(uri) = json_ld::value_or_id(post) else {
        return false;
    };
    let held = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM statuses WHERE uri = $1) AS "e!""#,
        uri,
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(true);
    if held {
        return false;
    }
    // An embedded post is taken as the page has it, with the page's
    // `@context`, which the post itself does not repeat.
    let prefetched_body = match (post, context) {
        (Value::Object(_), Some(context)) => {
            let mut post = post.clone();
            post["@context"] = context.clone();
            Some(post)
        }
        (Value::Object(_), None) => Some(post.clone()),
        _ => None,
    };
    let fetched = crate::api::ap::inbox::fetch_remote_status_with(
        state,
        uri,
        crate::api::ap::inbox::FetchOptions {
            prefetched_body,
            on_behalf_of,
            expected_actor_uri: Some(actor_uri.to_owned()),
            request_id: Some(request_id.to_owned()),
            backfill: true,
            ..Default::default()
        },
    )
    .await;
    match fetched {
        Ok(Some((_, new))) => new,
        Ok(None) => false,
        Err(error) => {
            tracing::debug!(uri, ?error, "backfilled post not stored");
            false
        }
    }
}
