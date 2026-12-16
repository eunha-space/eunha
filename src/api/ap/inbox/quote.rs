//! Inbound quotes: the quote a remote post makes, and how it is verified
//! (`ActivityPub::VerifyQuoteService`); the consent handshake by which a
//! remote actor asks to quote a local status (`QuoteRequest`), our answer,
//! and theirs to ours; and a quote's stamp taken back (`Delete` of a
//! `QuoteAuthorization`). Feature requests are in `super::feature`.
//!
//! Mastodon: app/services/activitypub/verify_quote_service.rb
//! Mastodon: app/lib/activitypub/activity/quote_request.rb
//! Mastodon: app/workers/activitypub/refetch_and_verify_quote_worker.rb

use serde_json::{json, Value};

use crate::db::models::{quote_state, vis};
use crate::quotes::Quote;
use crate::{error::AppResult, state::AppState};

use super::{fetch_remote_status_prefetched, resolve_or_fetch_remote_account, same_host};
use crate::federation::json_ld_helper::{first_of_value, unsupported_uri_scheme, value_or_id};

/// `TagManager#local_url?`: whether `url`'s host, and its port unless it is
/// the scheme's own, is the web domain.
fn local_url(url: &str, web_domain: &str) -> bool {
    let Ok(url) = url::Url::parse(url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let domain = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    };
    domain.eq_ignore_ascii_case(web_domain.trim_end_matches('/'))
}

/// `value_or_id(value)`, or `""` when there is none.
fn uri_of(value: Option<&Value>) -> &str {
    value.and_then(value_or_id).unwrap_or_default()
}

/// `first_of_value(value)`, for a value that may be absent.
fn first(value: Option<&Value>) -> Option<&Value> {
    value.and_then(first_of_value)
}

/// Whether a JSON value is `present?`: not null, nor an empty string, array
/// or object.
fn present(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
        Some(Value::Bool(b)) => *b,
        Some(_) => true,
    }
}

/// What `ActivityPub::Parser::StatusParser` reads of a post's quote.
pub(super) struct QuoteFields<'a> {
    /// `quote_uri`: the first of `quote`, `_misskey_quote`, `quoteUrl` and
    /// `quoteUri` that names something.
    pub uri: Option<&'a str>,
    /// `deleted_quote?`: `quote` is a `Tombstone`.
    pub deleted: bool,
    /// `legacy_quote?`: no FEP-044f `quote` at all.
    pub legacy: bool,
    /// `quoted_object`: the inlined quote, if `quote` inlines one.
    pub object: Option<&'a Value>,
    /// `quote_approval_uri`, less one we could not fetch or that is ours.
    pub approval_uri: Option<&'a str>,
    /// `quote_approval_uri` is neither a string nor `nil` (an inlined stamp,
    /// say), on which `unsupported_uri_scheme?` raises calling
    /// `start_with?`: the `Create` or `Update` fails there.
    pub approval_unreadable: bool,
}

const QUOTE_KEYS: [&str; 4] = ["quote", "_misskey_quote", "quoteUrl", "quoteUri"];

impl<'a> QuoteFields<'a> {
    /// The error Mastodon raises reading `object`'s stamp, if it does.
    pub fn unreadable(object: &Value, local_domain: &str) -> Option<crate::error::AppError> {
        QuoteFields::parse(object, local_domain)
            .filter(|fields| fields.approval_unreadable)
            .map(|_| {
                crate::error::AppError::Internal(anyhow::anyhow!(
                    "NoMethodError: quoteAuthorization is neither a string nor nil"
                ))
            })
    }

    /// `None` unless the post quotes (`quote?`).
    pub fn parse(object: &'a Value, local_domain: &str) -> Option<Self> {
        if !QUOTE_KEYS.iter().any(|k| present(object.get(*k))) {
            return None;
        }
        let uri = QUOTE_KEYS
            .iter()
            .find_map(|k| first(object.get(*k)).and_then(value_or_id));
        let quote = object.get("quote");
        let deleted =
            quote.and_then(|q| q.get("type")).and_then(Value::as_str) == Some("Tombstone");
        // `unsupported_uri_scheme?` or `TagManager#local_url?`.
        let approval_uri = first(object.get("quoteAuthorization"))
            .and_then(value_or_id)
            .filter(|u| !unsupported_uri_scheme(Some(u)) && !local_url(u, local_domain));
        let approval_unreadable = first(object.get("quoteAuthorization"))
            .is_some_and(|stamp| !matches!(stamp, Value::Null | Value::String(_)));
        Some(Self {
            uri,
            deleted,
            approval_unreadable,
            legacy: !object.as_object().is_some_and(|o| o.contains_key("quote")),
            object: first(quote).filter(|q| q.is_object()),
            approval_uri,
        })
    }

    /// `safe_prefetched_embed`: the inlined quote, given the activity's
    /// context, when it is the quoting account's own post on its own server.
    fn embedded(&self, account_uri: &str, context: Option<&Value>) -> Option<Value> {
        let object = self.object?;
        let mut object = object.clone();
        if let Some(map) = object.as_object_mut() {
            map.insert("@context".into(), context.cloned().unwrap_or(Value::Null));
        }
        let attributed_to = first(object.get("attributedTo")).and_then(value_or_id);
        let id = object.get("id").and_then(Value::as_str).unwrap_or_default();
        (attributed_to == Some(account_uri) && same_host(account_uri, id)).then_some(object)
    }
}

/// `ActivityPub::Activity::Create#process_quote` and `#fetch_and_verify_quote`,
/// for the remote status `status_id` by `account_id` just stored from
/// `object`: its quote is recorded pending (deleted, for a `Tombstone`) and
/// verified.
pub(super) async fn process_quote(
    state: &AppState,
    status_id: i64,
    account_id: i64,
    object: &Value,
    context: Option<&Value>,
    depth: u8,
) -> AppResult<()> {
    let Some(fields) = QuoteFields::parse(object, state.instance.web_domain()) else {
        return Ok(());
    };
    let quote_state = if fields.deleted {
        quote_state::DELETED
    } else {
        quote_state::PENDING
    };
    let Some(quote_id) = sqlx::query_scalar!(
        r#"INSERT INTO quotes (id, status_id, account_id, state, legacy, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, now(), now())
           ON CONFLICT (status_id) DO NOTHING
           RETURNING id"#,
        crate::snowflake::next_id(),
        status_id,
        account_id,
        quote_state,
        fields.legacy,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    let Some(quote) = crate::quotes::find(&state.db, quote_id).await? else {
        return Ok(());
    };
    let account_uri = crate::quotes::account_uri(state, account_id)
        .await?
        .unwrap_or_default();
    let embedded = fields.embedded(&account_uri, context);
    let quote_id = quote.id;
    if verify(
        state,
        quote,
        fields.approval_uri,
        fields.uri,
        embedded,
        depth,
        &mut Saved::default(),
    )
    .await?
    {
        refetch_and_verify_later(state, quote_id, fields.uri, fields.approval_uri).await;
    }
    Ok(())
}

/// `ActivityPub::ProcessStatusUpdateService`'s quote handling, for the remote
/// status `status_id` just updated from `object`: `update_quote!` for an
/// edit (`explicit`), `update_quote_approval!` otherwise. For an implicit
/// update, says whether it is broadcast: whether the quote's last save moved
/// its state (`@status.quote&.state_previously_changed?`). For an edit, says
/// whether the quote was added, dropped or replaced (`@quote_changed`), which
/// makes the edit significant; see the `remote-edit-quote-change-significant`
/// divergence.
pub(super) async fn update_quote(
    state: &AppState,
    status_id: i64,
    account_id: i64,
    object: &Value,
    context: Option<&Value>,
    explicit: bool,
) -> AppResult<bool> {
    let fields = QuoteFields::parse(object, state.instance.web_domain());
    let existing = crate::quotes::find_by_status(&state.db, status_id).await?;
    let account_uri = crate::quotes::account_uri(state, account_id)
        .await?
        .unwrap_or_default();

    let quoted_uri = match existing.as_ref().and_then(|q| q.quoted_status_id) {
        Some(id) => crate::quotes::status_uri(state, id).await?,
        None => None,
    };

    if !explicit {
        // `update_quote_approval!`
        let (Some(fields), Some(quote)) = (fields, existing) else {
            return Ok(false);
        };
        let Some(uri) = fields.uri else {
            return Ok(false);
        };
        if let Some(quoted_uri) = &quoted_uri {
            let quoted_local = quoted_account_local(state, &quote).await?;
            if quoted_uri != uri || quoted_local {
                return Ok(false);
            }
        }
        if let Some(error) = QuoteFields::unreadable(object, state.instance.web_domain()) {
            return Err(error);
        }
        let mut saved = Saved::default();
        let quote =
            reset_if_stamp_changed(state, quote, fields.approval_uri, fields.legacy, &mut saved)
                .await?;
        let embedded = fields.embedded(&account_uri, context);
        let quote_id = quote.id;
        if verify(
            state,
            quote,
            fields.approval_uri,
            Some(uri),
            embedded,
            0,
            &mut saved,
        )
        .await?
        {
            refetch_and_verify_later(state, quote_id, Some(uri), fields.approval_uri).await;
        }
        return Ok(saved.state_changed);
    }

    // `update_quote!`
    let Some(fields) = fields else {
        if let Some(quote) = existing {
            crate::quotes::destroy(&state.db, &quote).await?;
            return Ok(true);
        }
        return Ok(false);
    };
    let mut changed = false;
    let quote = match existing {
        Some(quote) if quoted_uri.is_some() && quoted_uri.as_deref() != fields.uri => {
            changed = true;
            // The quoted post changed: the old quote goes, revoked first if
            // it was an accepted quote of ours.
            if quote.accepted() && quoted_account_local(state, &quote).await? {
                crate::quotes::revoke(state, &quote, true)
                    .await
                    .map_err(crate::error::AppError::Internal)?;
            }
            crate::quotes::destroy(&state.db, &quote).await?;
            insert_pending(state, status_id, account_id, &fields, fields.deleted).await?
        }
        Some(quote) => Some(
            reset_if_stamp_changed(
                state,
                quote,
                fields.approval_uri,
                fields.legacy,
                &mut Saved::default(),
            )
            .await?,
        ),
        // `Quote.create(status:, approval_uri: nil, legacy:)`, with no state:
        // pending, even of a `Tombstone`.
        None => {
            changed = true;
            insert_pending(state, status_id, account_id, &fields, false).await?
        }
    };
    if let Some(quote) = quote {
        let embedded = fields.embedded(&account_uri, context);
        let quote_id = quote.id;
        if verify(
            state,
            quote,
            fields.approval_uri,
            fields.uri,
            embedded,
            0,
            &mut Saved::default(),
        )
        .await?
        {
            refetch_and_verify_later(state, quote_id, fields.uri, fields.approval_uri).await;
        }
    }
    Ok(changed)
}

/// A new quote of `status_id`: pending, or `deleted` when `deleted`.
async fn insert_pending(
    state: &AppState,
    status_id: i64,
    account_id: i64,
    fields: &QuoteFields<'_>,
    deleted: bool,
) -> AppResult<Option<Quote>> {
    let quote_state = if deleted {
        quote_state::DELETED
    } else {
        quote_state::PENDING
    };
    let id = sqlx::query_scalar!(
        r#"INSERT INTO quotes (id, status_id, account_id, state, legacy, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, now(), now())
           ON CONFLICT (status_id) DO NOTHING
           RETURNING id"#,
        crate::snowflake::next_id(),
        status_id,
        account_id,
        quote_state,
        fields.legacy,
    )
    .fetch_optional(&state.db)
    .await?;
    Ok(match id {
        Some(id) => crate::quotes::find(&state.db, id).await?,
        None => None,
    })
}

/// `quote.update(approval_uri: nil, state: :pending, legacy:) if
/// quote.approval_uri.present? && quote.approval_uri != approval_uri`, and
/// the counter the update moves.
async fn reset_if_stamp_changed(
    state: &AppState,
    quote: Quote,
    approval_uri: Option<&str>,
    legacy: bool,
    saved: &mut Saved,
) -> AppResult<Quote> {
    let Some(stored) = quote.approval_uri.as_deref() else {
        return Ok(quote);
    };
    if Some(stored) == approval_uri {
        return Ok(quote);
    }
    sqlx::query!(
        "UPDATE quotes SET approval_uri = NULL, state = 0, legacy = $2, updated_at = now() \
         WHERE id = $1",
        quote.id,
        legacy,
    )
    .execute(&state.db)
    .await?;
    saved.state_changed = quote.state != quote_state::PENDING;
    crate::quotes::state_changed(
        &state.db,
        quote.quoted_status_id,
        legacy,
        quote.state,
        quote_state::PENDING,
    )
    .await;
    Ok(crate::quotes::find(&state.db, quote.id)
        .await?
        .unwrap_or(quote))
}

/// `Quote#state_previously_changed?`: whether the last save of the quote
/// moved its state. A save that changes nothing else, or the state to what
/// it was, clears it; no save leaves it as it was.
#[derive(Default)]
pub(super) struct Saved {
    state_changed: bool,
}

async fn quoted_account_local(state: &AppState, quote: &Quote) -> AppResult<bool> {
    let Some(id) = quote.quoted_account_id else {
        return Ok(false);
    };
    Ok(sqlx::query_scalar!(
        r#"SELECT (domain IS NULL) AS "local!" FROM accounts WHERE id = $1"#,
        id
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(false))
}

/// `ActivityPub::VerifyQuoteService#call`: fetch the quoted post if needed,
/// and accept the quote when its author's stamp says it may be, reject it
/// when the stamp is gone. A local quoted post waits for its `QuoteRequest`.
///
/// Says whether the stamp could not be fetched for now, which Mastodon
/// raises for `RefetchAndVerifyQuoteWorker` to try again.
async fn verify(
    state: &AppState,
    mut quote: Quote,
    approval_uri: Option<&str>,
    quoted_uri: Option<&str>,
    embedded_quote: Option<Value>,
    depth: u8,
    saved: &mut Saved,
) -> AppResult<bool> {
    let approval_uri = approval_uri
        .map(str::to_owned)
        .or_else(|| quote.approval_uri.clone());

    // `fetch_quoted_post_if_needed!`
    if quote.quoted_status_id.is_none() {
        if let Some(uri) = quoted_uri {
            // A quoted post whose server does not answer is kept as
            // `@fetching_error`, and verifying goes on to the stamp. It is
            // raised again only `if @quote.status.nil?`, of the quoting post,
            // which is never nil, so it is never tried again for itself: only
            // a stamp that cannot be fetched is.
            let on_behalf_of = local_follower(state, quote.account_id).await?;
            let found =
                match find_or_fetch_status(state, uri, embedded_quote, depth, on_behalf_of).await {
                    Ok(found) => found,
                    Err(error) if super::fetch::unanswered(&error) => {
                        tracing::debug!(uri, %error, "quoted post not fetched");
                        None
                    }
                    Err(error) => return Err(error),
                };
            if let Some(found) = found {
                quote = set_quoted_status(state, quote, found, saved).await?;
            }
        }
    }
    if quoted_account_local(state, &quote).await? {
        return Ok(false);
    }
    // `fast_track_approval!`: always allow someone to quote themselves. (It
    // returns false whatever it does, so verifying goes on.)
    fast_track(state, &mut quote, saved).await?;
    let Some(approval_uri) = approval_uri.filter(|u| !u.is_empty()) else {
        return Ok(false);
    };

    // `fetch_resource(@approval_uri, raise_on_error: :temporary)`: no
    // redirect followed, and only a `200` served as ActivityPub, whose `id`
    // is the stamp's. What it raises is tried again; what it reads as `nil`
    // rejects the quote. Whoever the stamp names as its author is checked
    // below, as Mastodon checks it, not by the fetch.
    use crate::federation::json_ld::{fetch_resource, RaiseOn};
    let on_behalf_of = local_follower(state, quote.account_id).await?;
    let json = match fetch_resource(state, &approval_uri, on_behalf_of, RaiseOn::Temporary).await {
        Ok(Some(json)) => json,
        Ok(None) => {
            // `return quote.reject! if @json.nil?`
            reject(state, &mut quote, saved).await?;
            return Ok(false);
        }
        Err(error) => {
            tracing::debug!(%approval_uri, %error, "quote stamp not fetched for now");
            return Ok(true);
        }
    };

    // `value_or_id(@json['attributedTo'])`, and the same of
    // `interactingObject` and `interactionTarget` below: an array is none of
    // them (Mastodon's `value_or_id` raises `TypeError` on one, and the stamp
    // is never accepted), so the quote is left pending.
    let attributed_to = json.get("attributedTo").and_then(value_or_id);
    if !attributed_to.is_some_and(|a| same_host(&approval_uri, a)) {
        return Ok(false);
    }
    // `matching_type?`: `supported_context?` and a `QuoteAuthorization`.
    let supported_context = match json.get("@context") {
        Some(Value::String(c)) => c == ojak_vocab::ACTIVITYSTREAMS_CONTEXT,
        Some(Value::Array(cs)) => cs
            .iter()
            .any(|c| c.as_str() == Some(ojak_vocab::ACTIVITYSTREAMS_CONTEXT)),
        _ => false,
    };
    let is_authorization = match json.get("type") {
        Some(Value::String(t)) => t == "QuoteAuthorization",
        Some(Value::Array(ts)) => ts.iter().any(|t| t.as_str() == Some("QuoteAuthorization")),
        _ => false,
    };
    // `matching_quote_uri?`
    let quoting_uri = crate::quotes::status_uri(state, quote.status_id).await?;
    if !supported_context
        || !is_authorization
        || quoting_uri.as_deref() != json.get("interactingObject").and_then(value_or_id)
    {
        return Ok(false);
    }

    // `import_quoted_post_if_needed!`: an inlined `interactionTarget` from
    // the stamp's own server.
    if quote.quoted_status_id.is_none() {
        if let (Some(uri), Some(target)) = (quoted_uri, json.get("interactionTarget")) {
            if target.is_object()
                && target.get("id").and_then(Value::as_str) == Some(uri)
                && same_host(&approval_uri, uri)
            {
                let mut target = target.clone();
                target["@context"] = json.get("@context").cloned().unwrap_or(Value::Null);
                // `FetchRemoteStatusService.new.call(object['id'], prefetched_body:
                // object, on_behalf_of: …, depth: @depth)`: at the quoting
                // post's own depth, not one deeper, and not from depth 0.
                let found = Box::pin(super::fetch_remote_status_with(
                    state,
                    uri,
                    super::FetchOptions {
                        prefetched_body: Some(target),
                        on_behalf_of,
                        depth,
                        ..Default::default()
                    },
                ))
                .await?
                .map(|(id, _)| id);
                if let Some(found) = found {
                    quote = set_quoted_status(state, quote, found, saved).await?;
                    fast_track(state, &mut quote, saved).await?;
                }
            }
        }
    }
    let Some(quoted_status_id) = quote.quoted_status_id else {
        return Ok(false);
    };

    // `matching_quoted_post?` and `matching_quoted_author?`
    let target = json.get("interactionTarget").and_then(value_or_id);
    let quoted_status_uri = crate::quotes::status_uri(state, quoted_status_id).await?;
    let quoted_account_uri = match quote.quoted_account_id {
        Some(id) => crate::quotes::account_uri(state, id).await?,
        None => None,
    };
    if quoted_status_uri.as_deref() != target || quoted_account_uri.as_deref() != attributed_to {
        return Ok(false);
    }
    saved.state_changed = crate::quotes::accept(&state.db, &quote, Some(&approval_uri)).await?;
    Ok(false)
}

/// `PROCESSING_DELAY`: how long after a failed verification the first retry
/// waits, at random.
const PROCESSING_DELAY: std::ops::RangeInclusive<u64> = 30..=600;

/// `ActivityPub::RefetchAndVerifyQuoteWorker.perform_in(rand(PROCESSING_DELAY),
/// quote.id, quote_uri, { 'approval_uri' => approval_uri })`.
async fn refetch_and_verify_later(
    state: &AppState,
    quote_id: i64,
    quoted_uri: Option<&str>,
    approval_uri: Option<&str>,
) {
    let delay = std::time::Duration::from_secs(rand::random_range(PROCESSING_DELAY));
    crate::jobs::push_in(
        state,
        delay,
        RefetchAndVerifyQuoteWorker {
            quote_id,
            quoted_uri: quoted_uri.map(str::to_owned),
            approval_uri: approval_uri.map(str::to_owned),
        },
    )
    .await;
}

/// `ActivityPub::RefetchAndVerifyQuoteWorker`: verify the quote again, retried
/// while its stamp cannot be fetched for now, and refresh the quoting post in
/// local timelines if its state moved.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct RefetchAndVerifyQuoteWorker {
    pub quote_id: i64,
    #[serde(default)]
    pub quoted_uri: Option<String>,
    #[serde(default)]
    pub approval_uri: Option<String>,
}

impl crate::jobs::Job for RefetchAndVerifyQuoteWorker {
    const KIND: &'static str = "ActivityPub::RefetchAndVerifyQuoteWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT
        .queue(crate::jobs::Queue::Pull)
        .retry(5);

    fn retry_in(count: u32) -> Option<std::time::Duration> {
        crate::jobs::exponential_backoff(count)
    }

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        // `Quote.find(quote_id)`, else nothing to do.
        let Some(quote) = crate::quotes::find(&state.db, self.quote_id).await? else {
            return Ok(());
        };
        let status_id = quote.status_id;
        let mut saved = Saved::default();
        let retry = verify(
            state,
            quote,
            self.approval_uri.as_deref(),
            self.quoted_uri.as_deref(),
            None,
            0,
            &mut saved,
        )
        .await
        .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        // `if quote.state_previously_changed?`
        if saved.state_changed {
            crate::quotes::distribute_update(state, status_id, false).await;
        }
        anyhow::ensure!(!retry, "the quote's stamp could not be fetched for now");
        Ok(())
    }
}

async fn fast_track(state: &AppState, quote: &mut Quote, saved: &mut Saved) -> AppResult<()> {
    if quote.quoted_status_id.is_some() && Some(quote.account_id) == quote.quoted_account_id {
        saved.state_changed = crate::quotes::accept(&state.db, quote, None).await?;
        quote.state = quote_state::ACCEPTED;
    }
    Ok(())
}

/// `Quote#reject!`, which saves nothing of a revoked quote.
async fn reject(state: &AppState, quote: &mut Quote, saved: &mut Saved) -> AppResult<()> {
    if quote.state == quote_state::REVOKED {
        return Ok(());
    }
    saved.state_changed = crate::quotes::reject(&state.db, quote).await?;
    quote.state = if quote.accepted() {
        quote_state::REVOKED
    } else {
        quote_state::REJECTED
    };
    quote.approval_uri = None;
    Ok(())
}

/// `ActivityPub::TagManager#uri_to_resource(uri, Status)`, of a status not
/// deleted: a local one by its path, `/@{username}/{id}` as much as its id,
/// and any other by its URI without a fragment.
async fn status_from_uri(state: &AppState, uri: &str) -> AppResult<Option<i64>> {
    let Some(id) = crate::federation::local_uri::status(state, uri).await else {
        return Ok(None);
    };
    Ok(sqlx::query_scalar!(
        "SELECT id FROM statuses WHERE id = $1 AND deleted_at IS NULL",
        id,
    )
    .fetch_optional(&state.db)
    .await?)
}

/// A status by `uri`, fetched (bounded) when it is not here
/// (`uri_to_resource`, then `FetchRemoteStatusService`).
async fn find_or_fetch_status(
    state: &AppState,
    uri: &str,
    prefetched: Option<Value>,
    depth: u8,
    on_behalf_of: Option<i64>,
) -> AppResult<Option<i64>> {
    if let Some(id) = status_from_uri(state, uri).await? {
        return Ok(Some(id));
    }
    // `raise Mastodon::RecursionLimitExceededError if @depth >
    // MAX_SYNCHRONOUS_DEPTH && status.nil?`
    if depth > super::fetch::MAX_FETCH_DEPTH {
        return Ok(None);
    }
    Ok(Box::pin(super::fetch_remote_status_with(
        state,
        uri,
        super::FetchOptions {
            prefetched_body: prefetched,
            on_behalf_of,
            depth: depth + 1,
            ..Default::default()
        },
    ))
    .await?
    .map(|(id, _)| id))
}

/// `@quote.account.followers.local.first`: the local account that last
/// followed the quoting account, on whose behalf what verifying a quote
/// needs is fetched; the instance actor when there is none.
async fn local_follower(state: &AppState, account_id: i64) -> AppResult<Option<i64>> {
    Ok(sqlx::query_scalar!(
        r#"SELECT f.account_id FROM follows f JOIN accounts a ON a.id = f.account_id
           WHERE f.target_account_id = $1 AND a.domain IS NULL
           ORDER BY f.id DESC LIMIT 1"#,
        account_id,
    )
    .fetch_optional(&state.db)
    .await?)
}

/// `@quote.update(quoted_status: status) if status.present? &&
/// !status.reblog?`, which `Quote#validate_visibility` refuses for someone
/// else's post that is not public or unlisted.
async fn set_quoted_status(
    state: &AppState,
    quote: Quote,
    status_id: i64,
    saved: &mut Saved,
) -> AppResult<Quote> {
    let Some(quoted) = sqlx::query!(
        "SELECT id, account_id, visibility, reblog_of_id FROM statuses WHERE id = $1",
        status_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(quote);
    };
    if quoted.reblog_of_id.is_some()
        || (quoted.account_id != quote.account_id
            && !matches!(quoted.visibility, vis::PUBLIC | vis::UNLISTED))
    {
        return Ok(quote);
    }
    sqlx::query!(
        r#"UPDATE quotes SET quoted_status_id = $2, quoted_account_id = $3, updated_at = now()
           WHERE id = $1"#,
        quote.id,
        quoted.id,
        quoted.account_id,
    )
    .execute(&state.db)
    .await?;
    saved.state_changed = false;
    Ok(crate::quotes::find(&state.db, quote.id)
        .await?
        .unwrap_or(quote))
}

/// The `QuoteRequest` a quote is asked for with, as
/// `ActivityPub::QuoteRequestSerializer` writes it without inlining: who asks
/// (`actor`), to quote what (`object`), in which post (`instrument`).
fn quote_request_object(id: &str, actor: &str, object: &str, instrument: &str) -> Value {
    json!({
        "id": id,
        "type": "QuoteRequest",
        "actor": actor,
        "object": object,
        "instrument": instrument,
    })
}

fn quote_request_context() -> Value {
    json!([
        ojak_vocab::ACTIVITYSTREAMS_CONTEXT,
        {"QuoteRequest": "https://w3id.org/fep/044f#QuoteRequest"},
    ])
}

/// `ActivityPub::Activity::QuoteRequest#perform`: a remote account asks to
/// quote a local post. It is accepted when `StatusPolicy#quote?` lets it
/// quote, and rejected otherwise.
pub(super) async fn handle_quote_request(
    state: &AppState,
    _instance: &crate::config::InstanceConfig,
    activity: &Value,
) -> AppResult<()> {
    let req_id = activity.get("id").and_then(Value::as_str).unwrap_or("");
    let actor_uri = uri_of(activity.get("actor"));
    let object_uri = uri_of(activity.get("object"));
    let instrument_uri = uri_of(activity.get("instrument"));
    if req_id.is_empty() || object_uri.is_empty() || actor_uri.is_empty() {
        return Ok(());
    }
    // `return if non_matching_uri_hosts?(@account.uri, @json['id'])`
    if !same_host(actor_uri, req_id) {
        return Ok(());
    }

    // `return if quoted_status.nil? || !quoted_status.account.local? ||
    // !quoted_status.distributable? || quoted_status.reblog?`
    let Some(quoted_id) = status_from_uri(state, object_uri).await? else {
        return Ok(());
    };
    let Some(quoted) = sqlx::query!(
        r#"SELECT s.id, s.account_id, s.quote_approval_policy, s.visibility, s.reblog_of_id,
                  a.username, a.id_scheme,
                  (a.suspended_at IS NOT NULL OR a.requested_deletion_at IS NOT NULL) AS "unavailable!"
           FROM statuses s JOIN accounts a ON a.id = s.account_id
           WHERE s.id = $1 AND a.domain IS NULL"#,
        quoted_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    if !matches!(quoted.visibility, vis::PUBLIC | vis::UNLISTED) || quoted.reblog_of_id.is_some() {
        return Ok(());
    }

    let Ok(quoter_id) = resolve_or_fetch_remote_account(state, actor_uri).await else {
        return Ok(());
    };
    let quoter = sqlx::query!(
        "SELECT uri, domain, inbox_url FROM accounts WHERE id = $1",
        quoter_id,
    )
    .fetch_one(&state.db)
    .await?;
    let domain = &state.instance.web_domain();
    let actor_url = crate::federation::tag::account_uri(
        domain,
        quoted.account_id,
        quoted.id_scheme,
        &quoted.username,
    );
    let key_id = format!("{actor_url}#main-key");
    let quoter_uri = quoter.uri.clone().unwrap_or_else(|| actor_uri.to_string());

    // `StatusPolicy#quote?`: `show?` (the author is there, and blocks
    // neither the quoter nor its server), `!blocking_author?`, and a policy
    // that does not deny it.
    let relation = sqlx::query!(
        r#"SELECT
             EXISTS (SELECT 1 FROM follows WHERE account_id = $1 AND target_account_id = $2) AS "follows_author!",
             EXISTS (SELECT 1 FROM follows WHERE account_id = $2 AND target_account_id = $1) AS "followed_by_author!",
             EXISTS (SELECT 1 FROM blocks
                     WHERE (account_id = $1 AND target_account_id = $2)
                        OR (account_id = $2 AND target_account_id = $1)) AS "blocked!",
             EXISTS (SELECT 1 FROM account_domain_blocks
                     WHERE account_id = $2 AND domain = $3) AS "domain_blocked!""#,
        quoter_id,
        quoted.account_id,
        quoter.domain.as_deref().unwrap_or_default(),
    )
    .fetch_one(&state.db)
    .await?;
    use crate::db::models::quote_policy;
    let allowed = !quoted.unavailable
        && !relation.blocked
        && !relation.domain_blocked
        && quote_policy::for_account(
            quoted.quote_approval_policy,
            quoter_id == quoted.account_id,
            relation.follows_author,
            relation.followed_by_author,
        ) != quote_policy::ForAccount::Denied;

    // `ActivityPub::DeliveryWorker` cannot deliver without the quoter's
    // inbox or the author's key; the answer is not sent then, but the
    // quote is taken all the same.
    let deliverable = !quoter.inbox_url.is_empty()
        && crate::federation::keypair::has_signing_key(state, quoted.account_id)
            .await
            .unwrap_or(false);

    if !allowed {
        // `reject_quote_request!`, about a quote never saved:
        // `RejectQuoteRequestSerializer` names the Reject after that unsaved
        // quote's id, which is nil, so every Reject an account sends has the
        // one id. ojak tells such activities apart by what they say.
        let mut reject = json!({
            "@context": quote_request_context(),
            "id": format!("{actor_url}#rejects/quote_requests/"),
            "type": "Reject",
            "actor": actor_url,
            "object": quote_request_object(req_id, &quoter_uri, object_uri, instrument_uri),
        });
        if instrument_uri.is_empty() {
            reject["object"]["instrument"] = Value::Null;
        }
        if !deliverable {
            return Ok(());
        }
        if let Err(e) = crate::federation::delivery::deliver_to_inboxes(
            state,
            reject,
            vec![quoter.inbox_url],
            key_id,
        )
        .await
        {
            tracing::warn!(error = %e, "failed to enqueue quote Reject");
        }
        return Ok(());
    }

    // `accept_quote_request!`: the quoting post, known, inlined, or fetched.
    let mut quoting_id = status_from_uri(state, instrument_uri).await?;
    if quoting_id.is_none() {
        // `import_instrument`
        if let Some(instrument) = activity.get("instrument").filter(|i| i.is_object()) {
            let id = instrument.get("id").and_then(Value::as_str).unwrap_or("");
            if same_host(actor_uri, id) {
                let mut body = instrument.clone();
                body["@context"] = activity.get("@context").cloned().unwrap_or(Value::Null);
                quoting_id = fetch_remote_status_prefetched(state, id, body).await?;
            }
        }
    }
    // `FetchRemoteStatusService.new.call(instrument_uri, on_behalf_of:
    // quoted_status.account)`, whose unanswered request fails the activity,
    // to be retried.
    if quoting_id.is_none() && !instrument_uri.is_empty() {
        quoting_id = super::fetch_remote_status_with(
            state,
            instrument_uri,
            super::FetchOptions {
                on_behalf_of: Some(quoted.account_id),
                ..Default::default()
            },
        )
        .await?
        .map(|(id, _)| id);
    }
    // `# TODO: raise if status is nil`: it raises regardless, calling
    // `quote` on nil, and the activity is tried again.
    let Some(quoting_id) = quoting_id else {
        return Err(crate::error::AppError::Internal(anyhow::anyhow!(
            "the QuoteRequest's instrument {instrument_uri:?} could not be found"
        )));
    };
    // Sanity check: `status.quote.quoted_status == quoted_status &&
    // status.account == @account`.
    let quoting_account =
        sqlx::query_scalar!("SELECT account_id FROM statuses WHERE id = $1", quoting_id)
            .fetch_one(&state.db)
            .await?;
    // `status.quote.quoted_status` raises for a status that quotes nothing.
    let Some(quote) = crate::quotes::find_by_status(&state.db, quoting_id).await? else {
        return Err(crate::error::AppError::Internal(anyhow::anyhow!(
            "the QuoteRequest's instrument {instrument_uri:?} quotes nothing"
        )));
    };
    if quote.quoted_status_id != Some(quoted.id) || quoting_account != quoter_id {
        return Ok(());
    }

    crate::quotes::ensure_quoted_access(&state.db, &quote).await;
    if let Err(error) = sqlx::query!(
        "UPDATE quotes SET activity_uri = $2, updated_at = now() WHERE id = $1",
        quote.id,
        req_id,
    )
    .execute(&state.db)
    .await
    {
        tracing::debug!(quote_id = quote.id, %error, "could not keep the QuoteRequest's id");
    }
    crate::quotes::accept(&state.db, &quote, None).await?;
    let Some(quote) = crate::quotes::find(&state.db, quote.id).await? else {
        return Ok(());
    };

    // `ActivityPub::AcceptQuoteRequestSerializer`, to the quoter's own inbox.
    let result = crate::quotes::approval_uri_for(state, &quote, true).await?;
    let instrument = crate::quotes::status_uri(state, quote.status_id)
        .await?
        .unwrap_or_default();
    let accept = json!({
        "@context": quote_request_context(),
        "id": format!("{actor_url}#accepts/quote_requests/{}", quote.id),
        "type": "Accept",
        "actor": actor_url,
        "object": quote_request_object(
            quote.activity_uri.as_deref().unwrap_or(req_id),
            &quoter_uri,
            object_uri,
            &instrument,
        ),
        "result": result,
    });
    if deliverable {
        if let Err(e) = crate::federation::delivery::deliver_to_inboxes(
            state,
            accept,
            vec![quoter.inbox_url],
            key_id,
        )
        .await
        {
            tracing::warn!(error = %e, "failed to enqueue quote Accept");
        }
    }

    // `LocalNotificationWorker`, then `DistributionWorker` with
    // `skip_notifications` so local followers see the approval.
    crate::quotes::notify(state, &quote).await;
    crate::quotes::distribute_update(state, quote.status_id, true).await;
    Ok(())
}

/// `ActivityPub::Activity::Accept#accept_quote!` and
/// `ActivityPub::Activity::Reject#reject_quote!`: the quoted author answers
/// a `QuoteRequest` of ours, found by its id (`quote_request_from_object`).
/// Says whether the object was one.
pub(super) async fn handle_quote_answer(
    state: &AppState,
    activity: &Value,
    accept: bool,
) -> AppResult<bool> {
    let actor_uri = uri_of(activity.get("actor"));
    let object_uri = uri_of(activity.get("object"));
    if object_uri.is_empty() {
        return Ok(false);
    }
    let Some(quote_id) = sqlx::query_scalar!(
        r#"SELECT q.id FROM quotes q JOIN accounts a ON a.id = q.quoted_account_id
           WHERE q.activity_uri = $1 AND a.uri = $2"#,
        object_uri,
        actor_uri,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(false);
    };
    let Some(quote) = crate::quotes::find(&state.db, quote_id).await? else {
        return Ok(false);
    };
    // `quote.status.local?` (a deleted status's quote went with it).
    let status_local = sqlx::query_scalar!(
        r#"SELECT local AS "local?" FROM statuses s JOIN accounts a ON a.id = s.account_id
           WHERE s.id = $1 AND s.deleted_at IS NULL AND a.domain IS NULL"#,
        quote.status_id,
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();
    if !status_local {
        return Ok(true);
    }

    if !accept {
        // TODO upstream: "broadcast an update?" It does not.
        crate::quotes::reject(&state.db, &quote).await?;
        return Ok(true);
    }

    let approval_uri = first(activity.get("result")).and_then(value_or_id);
    // `unsupported_uri_scheme?(approval_uri) || non_matching_uri_hosts?(…)`.
    let Some(approval_uri) =
        approval_uri.filter(|u| !unsupported_uri_scheme(Some(u)) && same_host(u, actor_uri))
    else {
        return Ok(true);
    };
    if quote.state != quote_state::PENDING {
        return Ok(true);
    }
    crate::quotes::accept(&state.db, &quote, Some(approval_uri)).await?;

    // `DistributionWorker` with `update`, and
    // `ActivityPub::StatusUpdateDistributionWorker`: the quote is shown
    // approved here, and federated with its stamp.
    crate::quotes::distribute_update(state, quote.status_id, false).await;
    if let (Ok(Some(quoting)), Ok(Some(author))) = (
        sqlx::query_as!(
            crate::db::models::Status,
            "SELECT
             id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
             sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
             account_id, application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at,
             trendable, ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
             FROM statuses WHERE id = $1 AND deleted_at IS NULL",
            quote.status_id,
        )
        .fetch_optional(&state.db)
        .await,
        sqlx::query_as!(
            crate::db::models::Account,
            "SELECT
             id, username, domain, public_key, created_at, updated_at, note, display_name, uri,
             url, avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
             header_file_name, header_content_type, header_file_size, header_updated_at,
             avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
             outbox_url, shared_inbox_url, followers_url, protocol, memorial,
             moved_to_account_id, featured_collection_url, fields, actor_type, discoverable,
             also_known_as, silenced_at, suspended_at, hide_collections,
             avatar_storage_schema_version, header_storage_schema_version, suspension_origin,
             sensitized_at, trendable, reviewed_at, requested_review_at, indexable,
             attribution_domains, following_url, id_scheme, feature_approval_policy,
             avatar_description, header_description, show_media, show_media_replies,
             show_featured, collections_url, requested_deletion_at
             FROM accounts WHERE id = $1",
            quote.account_id,
        )
        .fetch_optional(&state.db)
        .await,
    ) {
        if let Err(e) = crate::api::mastodon::statuses::federate_status_update(
            state, quoting.id, &author, &quoting,
        )
        .await
        {
            tracing::warn!(error = %e, "failed to federate quote acceptance Update");
        }
    }
    Ok(true)
}

/// `ActivityPub::Activity::Delete#revoke_quote`: the remote author of a
/// quoted post takes back the stamp `approval_uri` they gave. Says whether
/// there was such a quote.
pub(super) async fn revoke_by_stamp(
    state: &AppState,
    activity: &Value,
    actor_uri: &str,
    approval_uri: &str,
) -> AppResult<bool> {
    let Some(quote_id) = sqlx::query_scalar!(
        r#"SELECT q.id FROM quotes q JOIN accounts a ON a.id = q.quoted_account_id
           WHERE q.approval_uri = $1 AND a.uri = $2 AND q.state IN (0, 1)"#,
        approval_uri,
        actor_uri,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(false);
    };
    let Some(quote) = crate::quotes::find(&state.db, quote_id).await? else {
        return Ok(false);
    };
    // `ActivityPub::Forwarder.new(@account, @options[:forwardable_json],
    // @quote.status).forward! if @quote.status.present?`, whatever the
    // quoting post's visibility; `forward` sends nothing when nothing was
    // kept to be forwarded.
    let quoting_live = sqlx::query_scalar!(
        "SELECT id FROM statuses WHERE id = $1 AND deleted_at IS NULL",
        quote.status_id,
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();
    if quoting_live {
        if let Some(sender) = quote.quoted_account_id {
            crate::federation::forwarder::forward(state, sender, activity, quote.status_id).await;
        }
    }
    crate::quotes::reject(&state.db, &quote).await?;
    crate::quotes::distribute_update(state, quote.status_id, false).await;
    Ok(true)
}
