//! Fediverse Auxiliary Service Providers: Mastodon's `Fasp` models, behind
//! its experimental `fasp` feature (`[instance] experimental_features`).
//!
//! A FASP is a service a server delegates work to — searching accounts it
//! does not know yet, recommending whom to follow, watching what trends — and
//! shares public data with. A provider registers itself
//! (`POST /api/fasp/registration`, [`api`]), an administrator confirms it and
//! picks the capabilities to use (`/api/v1/admin/fasp`), and from then on
//! each side signs what it sends the other ([`request`], [`signature`]) with
//! the Ed25519 keys exchanged at registration ([`keys`]). What is announced
//! to providers, and what is asked of them, runs in the background
//! ([`workers`]).
//!
//! The tables are Mastodon's: `fasp_providers`, `fasp_capabilities`,
//! `fasp_subscriptions`, `fasp_backfill_requests`, `fasp_debug_callbacks` and
//! `fasp_follow_recommendations`.
//!
//! Mastodon: app/models/fasp.rb, app/models/fasp/

pub mod api;
pub mod declared;
pub mod events;
pub mod keys;
pub mod request;
pub mod signature;
pub mod workers;

use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::state::AppState;

/// `Fasp::DATA_CATEGORIES`.
pub const DATA_CATEGORIES: &[&str] = &["account", "content"];

/// `Fasp::Subscription::TYPES`.
pub const SUBSCRIPTION_TYPES: &[&str] = &["lifecycle", "trends"];

/// `Fasp::Provider::RETRY_INTERVAL`: how long after its last failure an
/// unavailable provider is tried again anyway.
const RETRY_INTERVAL_SECONDS: i64 = 60 * 60;

/// `Mastodon::Feature.fasp_enabled?`.
pub fn enabled(state: &AppState) -> bool {
    state.instance.fasp_enabled()
}

/// A `fasp_providers` row.
#[derive(Debug, Clone)]
pub struct Provider {
    pub id: i64,
    pub confirmed: bool,
    pub name: String,
    pub base_url: String,
    pub sign_in_url: Option<String>,
    pub remote_identifier: String,
    pub provider_public_key_pem: String,
    pub server_private_key_pem: String,
    pub privacy_policy: Option<Value>,
    pub contact_email: Option<String>,
    pub fediverse_account: Option<String>,
    pub created_at: chrono::NaiveDateTime,
    pub updated_at: chrono::NaiveDateTime,
    pub delivery_last_failed_at: Option<chrono::NaiveDateTime>,
}

/// A `fasp_capabilities` row: `Fasp::Capability`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Capability {
    #[serde(serialize_with = "id_as_string")]
    pub id: i64,
    pub fasp_provider_id: i64,
    pub name: String,
    pub version: String,
    pub enabled: bool,
}

fn id_as_string<S: Serializer>(id: &i64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&id.to_string())
}

impl Capability {
    /// `#major_version`.
    pub fn major_version(&self) -> &str {
        self.version.split('.').next().unwrap_or_default()
    }

    pub async fn find(state: &AppState, id: i64) -> sqlx::Result<Option<Self>> {
        sqlx::query_as!(
            Capability,
            r#"SELECT id, fasp_provider_id, name, version, enabled
                 FROM fasp_capabilities WHERE id = $1"#,
            id
        )
        .fetch_optional(&state.db)
        .await
    }
}

impl Provider {
    pub async fn find(state: &AppState, id: i64) -> sqlx::Result<Option<Self>> {
        sqlx::query_as!(
            Provider,
            "SELECT
                                   id, confirmed, name, base_url, sign_in_url,
                                   remote_identifier, provider_public_key_pem,
                                   server_private_key_pem, privacy_policy, contact_email,
                                   fediverse_account, created_at, updated_at,
                                   delivery_last_failed_at
                                   FROM fasp_providers WHERE id = $1",
            id
        )
        .fetch_optional(&state.db)
        .await
    }

    /// `Fasp::Provider.with_capability(name)`: providers that have `name`
    /// enabled, confirmed or not.
    pub async fn with_capability(state: &AppState, name: &str) -> sqlx::Result<Vec<Self>> {
        sqlx::query_as!(
            Provider,
            r#"SELECT
                 p.id, p.confirmed, p.name, p.base_url, p.sign_in_url, p.remote_identifier,
                 p.provider_public_key_pem, p.server_private_key_pem, p.privacy_policy,
                 p.contact_email, p.fediverse_account, p.created_at, p.updated_at,
                 p.delivery_last_failed_at
              FROM fasp_providers p
                WHERE EXISTS (SELECT 1 FROM fasp_capabilities c
                               WHERE c.fasp_provider_id = p.id
                                 AND c.name = $1 AND c.enabled)
                ORDER BY p.id"#,
            name
        )
        .fetch_all(&state.db)
        .await
    }

    /// Whether this provider has the capability `name` enabled.
    pub async fn has_enabled(&self, state: &AppState, name: &str) -> sqlx::Result<bool> {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM fasp_capabilities
                             WHERE fasp_provider_id = $1 AND name = $2 AND enabled)",
        )
        .bind(self.id)
        .bind(name)
        .fetch_one(&state.db)
        .await
    }

    /// `#fasp_capabilities`.
    pub async fn capabilities(&self, state: &AppState) -> sqlx::Result<Vec<Capability>> {
        sqlx::query_as!(
            Capability,
            r#"SELECT id, fasp_provider_id, name, version, enabled
                 FROM fasp_capabilities WHERE fasp_provider_id = $1 ORDER BY id"#,
            self.id
        )
        .fetch_all(&state.db)
        .await
    }

    /// `#capability_enabled?`.
    pub async fn capability_enabled(&self, state: &AppState, name: &str) -> sqlx::Result<bool> {
        if !self.confirmed {
            return Ok(false);
        }
        sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM fasp_capabilities
                               WHERE fasp_provider_id = $1 AND name = $2 AND enabled) AS "e!""#,
            self.id,
            name
        )
        .fetch_one(&state.db)
        .await
    }

    /// `#url(path)`: the provider's base URL with `path` after it.
    pub fn url(&self, path: &str) -> String {
        let base = if path.starts_with('/') {
            self.base_url.strip_suffix('/').unwrap_or(&self.base_url)
        } else {
            &self.base_url
        };
        format!("{base}{path}")
    }

    /// The host the provider's failures are tracked under.
    pub fn host(&self) -> Option<String> {
        ojak::origin::host_of(&self.base_url)
    }

    /// The seed this server signs for this provider with.
    pub fn server_key(&self) -> anyhow::Result<[u8; 32]> {
        Ok(keys::parse_private_key_pem(&self.server_private_key_pem)?.0)
    }

    /// `#server_public_key_base64`.
    pub fn server_public_key_base64(&self) -> anyhow::Result<String> {
        use base64::Engine as _;
        let (_, public) = keys::parse_private_key_pem(&self.server_private_key_pem)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(public))
    }

    /// `#provider_public_key_raw`.
    pub fn provider_public_key(&self) -> anyhow::Result<[u8; 32]> {
        keys::public_key_from_pem(&self.provider_public_key_pem)
    }

    /// `#provider_public_key_fingerprint`.
    pub fn provider_public_key_fingerprint(&self) -> Option<String> {
        self.provider_public_key()
            .ok()
            .map(|raw| keys::fingerprint(&raw))
    }

    /// `#available?`: the provider's host is not marked unavailable, or its
    /// last failure is an hour old and it is worth another try.
    pub async fn available(&self, state: &AppState) -> bool {
        if self.host_available(state).await {
            return true;
        }
        sqlx::query_scalar!(
            r#"SELECT EXISTS (
                 SELECT 1 FROM fasp_providers
                  WHERE id = $1
                    AND delivery_last_failed_at < now() - make_interval(secs => $2)
               ) AS "e!""#,
            self.id,
            RETRY_INTERVAL_SECONDS as f64,
        )
        .fetch_one(&state.db)
        .await
        .unwrap_or(false)
    }

    /// `DeliveryFailureTracker#available?`, asked of the table.
    async fn host_available(&self, state: &AppState) -> bool {
        let Some(host) = self.host() else {
            return true;
        };
        !sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM unavailable_domains WHERE domain = $1) AS "e!""#,
            host
        )
        .fetch_one(&state.db)
        .await
        .unwrap_or(false)
    }

    /// `#update_availability!`: when the provider last failed, if its host
    /// is marked unavailable, and nothing if it is not.
    pub async fn update_availability(&self, state: &AppState) {
        let available = self.host_available(state).await;
        let result = sqlx::query!(
            r#"UPDATE fasp_providers
                  SET delivery_last_failed_at = CASE WHEN $2 THEN NULL ELSE now() END,
                      updated_at = now()
                WHERE id = $1 AND NOT ($2 AND delivery_last_failed_at IS NULL)"#,
            self.id,
            available,
        )
        .execute(&state.db)
        .await;
        if let Err(error) = result {
            tracing::warn!(provider = self.id, %error, "could not record a FASP's availability");
        }
    }
}

/// `Fasp::Capability#update_remote_capability`, a `before_update`: the provider
/// hears of the change first, and a provider that cannot be told leaves it
/// unsaved. One that did not change tells nobody.
pub async fn set_capability_enabled(
    state: &AppState,
    provider: &Provider,
    capability: &Capability,
    enabled: bool,
) -> Result<(), request::Error> {
    if capability.enabled == enabled {
        return Ok(());
    }
    let path = format!(
        "/capabilities/{}/{}/activation",
        capability.name,
        capability.major_version()
    );
    if enabled {
        request::post(state, provider, &path, None).await?;
    } else {
        request::delete(state, provider, &path).await?;
    }
    sqlx::query!(
        "UPDATE fasp_capabilities SET enabled = $2, updated_at = now() WHERE id = $1",
        capability.id,
        enabled,
    )
    .execute(&state.db)
    .await
    .map_err(anyhow::Error::from)?;
    Ok(())
}

/// `Fasp::Provider#update_info!` with `confirm: true`: confirm the provider,
/// and record what its `/provider_info` says about itself. Nothing is saved
/// if the provider cannot be asked. Capabilities it no longer lists go; those
/// it still does keep whether they are enabled.
pub async fn confirm(state: &AppState, provider: &Provider) -> Result<(), request::Error> {
    let mut confirmed = provider.clone();
    confirmed.confirmed = true;
    let info = request::get(state, &confirmed, "/provider_info")
        .await?
        .unwrap_or(Value::Null);
    let string = |name: &str| info.get(name).and_then(Value::as_str).map(str::to_owned);
    let privacy_policy = info.get("privacyPolicy").filter(|v| !v.is_null()).cloned();
    let capabilities: Vec<(String, String)> = info
        .get("capabilities")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let name = c.get("id")?.as_str()?.to_owned();
            // `find_or_create_by!` on a string column casts a number to one.
            let version = match c.get("version") {
                Some(Value::String(v)) => v.clone(),
                Some(Value::Null) | None => String::new(),
                Some(other) => other.to_string(),
            };
            Some((name, version))
        })
        .collect();
    let names: Vec<String> = capabilities.iter().map(|(n, _)| n.clone()).collect();
    let saved: sqlx::Result<()> = async {
        let mut tx = state.db.begin().await?;
        sqlx::query!(
            "DELETE FROM fasp_capabilities WHERE fasp_provider_id = $1 AND NOT (name = ANY($2))",
            provider.id,
            &names,
        )
        .execute(&mut *tx)
        .await?;
        for (name, version) in &capabilities {
            sqlx::query!(
                r#"INSERT INTO fasp_capabilities
                     (fasp_provider_id, name, version, created_at, updated_at)
                   VALUES ($1, $2, $3, now(), now())
                   ON CONFLICT (fasp_provider_id, name, version) DO NOTHING"#,
                provider.id,
                name,
                version,
            )
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query!(
            r#"UPDATE fasp_providers
                  SET confirmed = true, privacy_policy = $2, sign_in_url = $3,
                      contact_email = $4, fediverse_account = $5, updated_at = now()
                WHERE id = $1"#,
            provider.id,
            privacy_policy,
            string("signInUrl"),
            string("contactEmail"),
            string("fediverseAccount"),
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await
    }
    .await;
    saved.map_err(|e| request::Error::Other(e.into()))
}

/// `Fasp::Provider#destroy`: the provider, and its subscriptions, backfill
/// requests, debug callbacks and capabilities with it.
pub async fn delete_provider(state: &AppState, id: i64) -> sqlx::Result<()> {
    let mut tx = state.db.begin().await?;
    sqlx::query!(
        "DELETE FROM fasp_backfill_requests WHERE fasp_provider_id = $1",
        id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM fasp_debug_callbacks WHERE fasp_provider_id = $1",
        id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM fasp_subscriptions WHERE fasp_provider_id = $1",
        id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "DELETE FROM fasp_capabilities WHERE fasp_provider_id = $1",
        id
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!("DELETE FROM fasp_providers WHERE id = $1", id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

/// `ActivityPub::TagManager#uri_for(account)`.
pub async fn account_uri(state: &AppState, account_id: i64) -> sqlx::Result<Option<String>> {
    let row = sqlx::query!(
        "SELECT id, domain, uri, id_scheme, username FROM accounts WHERE id = $1",
        account_id
    )
    .fetch_optional(&state.db)
    .await?;
    Ok(row.map(|a| {
        if a.domain.is_some() {
            a.uri.unwrap_or_default()
        } else {
            crate::federation::tag::account_uri(
                state.instance.web_domain(),
                a.id,
                a.id_scheme,
                &a.username,
            )
        }
    }))
}

/// `ActivityPub::TagManager#uri_for(status)`: the stored URI, or for a local
/// status stored without one, the URI it is served at — a boost's activity's.
pub async fn status_uri(state: &AppState, status_id: i64) -> sqlx::Result<Option<String>> {
    let row = sqlx::query!(
        r#"SELECT s.id, s.uri, s.local, s.reblog_of_id, a.id AS account_id, a.id_scheme,
                  a.username, a.domain
             FROM statuses s JOIN accounts a ON a.id = s.account_id
            WHERE s.id = $1"#,
        status_id
    )
    .fetch_optional(&state.db)
    .await?;
    Ok(row.map(|s| {
        local_status_uri(
            state,
            &s.uri,
            s.domain.is_none(),
            s.reblog_of_id.is_some(),
            s.id,
            s.account_id,
            s.id_scheme,
            &s.username,
        )
    }))
}

#[allow(clippy::too_many_arguments)]
fn local_status_uri(
    state: &AppState,
    stored: &Option<String>,
    local: bool,
    reblog: bool,
    id: i64,
    account_id: i64,
    id_scheme: Option<i32>,
    username: &str,
) -> String {
    match stored.as_deref().filter(|u| !u.is_empty()) {
        Some(uri) => uri.to_owned(),
        None if local => {
            let uri = crate::federation::tag::status_uri(
                state.instance.web_domain(),
                account_id,
                id_scheme,
                username,
                id,
            );
            if reblog {
                format!("{uri}/activity")
            } else {
                uri
            }
        }
        None => String::new(),
    }
}

/// The request header a client sends when it polls again after an
/// `AsyncRefresh`, which must not start the work once more.
const ASYNC_REFRESH_ID_HEADER: &str = "mastodon-async-refresh-id";

/// `Api::V2::SuggestionsController#schedule_fasp_retrieval`: unless this
/// request follows up an earlier one, or a retrieval is still running, ask
/// providers for follow recommendations for `account_id` in the background,
/// and return the `Mastodon-Async-Refresh` header to answer with.
pub async fn schedule_follow_recommendations(
    state: &AppState,
    account_id: i64,
    headers: &axum::http::HeaderMap,
) -> Option<String> {
    if !enabled(state) || headers.contains_key(ASYNC_REFRESH_ID_HEADER) {
        return None;
    }
    let key = workers::follow_recommendation_refresh_key(account_id);
    if crate::async_refresh::AsyncRefresh::new(state, &key)
        .await
        .is_running()
    {
        return None;
    }
    let refresh = crate::async_refresh::AsyncRefresh::create(state, &key, false).await;
    workers::follow_recommendation_async(state, account_id).await;
    refresh.header_value(state, 3)
}

/// `@query_fasp`: set on a search whose `Mastodon-Async-Refresh` header
/// `handle_fasp_requests` created, for `AccountSearchService` to start
/// `Fasp::AccountSearchWorker` if the search reaches it. A search for posts
/// alone asks the providers that search posts instead, which is eunha's own.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum QueryFasp {
    Accounts,
    Posts,
}

/// The `Mastodon-Async-Refresh-Id` of a search for posts that is sent beside
/// the account search for the same query: it may start the refresh of a post
/// search, and not the account search's, which is the other request's to start.
const POSTS_ONLY: &str = "posts";

/// For a search for posts alone, when there are providers that search posts:
/// the header to answer with, and whether to ask them. `None`: the search is
/// not for this, and is as upstream has it.
async fn handle_post_search(
    state: &AppState,
    params: &std::collections::HashMap<String, String>,
    headers: &axum::http::HeaderMap,
) -> Option<Option<String>> {
    let given = |name: &str| params.get(name).is_some_and(|v| !v.trim().is_empty());
    let posts_only = headers
        .get(ASYNC_REFRESH_ID_HEADER)
        .is_some_and(|id| id == POSTS_ONLY);
    let query = crate::search::normalize_query(params.get("q")?);
    if params.get("type").map(String::as_str) != Some("statuses")
        || query.is_empty()
        || query.starts_with("http")
        || (headers.contains_key(ASYNC_REFRESH_ID_HEADER) && !posts_only)
        || params.get("limit").is_some_and(|l| l == "0")
        // A later page, or a search of what is here already.
        || ["offset", "account_id", "min_id", "max_id"].into_iter().any(given)
    {
        return None;
    }
    match Provider::with_capability(state, "post_search").await {
        Ok(providers) if !providers.is_empty() => {}
        _ => return None,
    }
    let key = workers::post_search_refresh_key(&query);
    if crate::async_refresh::AsyncRefresh::new(state, &key)
        .await
        .is_running()
    {
        return Some(None);
    }
    let refresh = crate::async_refresh::AsyncRefresh::create(state, &key, true).await;
    Some(refresh.header_value(state, 1))
}

/// Asks the providers that search posts for `query`, as the search reads it.
pub async fn query_post_search_providers(state: &AppState, query: &str) {
    crate::jobs::push(
        state,
        workers::PostSearchWorker {
            query: query.to_owned(),
        },
    )
    .await;
}

/// `Api::V2::SearchController#handle_fasp_requests`: unless the search
/// follows up an earlier one, or the same `q` is still being searched,
/// create the refresh keyed by an MD5 of `q` as sent and return the header to
/// answer with. It does so for any search type, as upstream does.
pub async fn handle_fasp_requests(
    state: &AppState,
    query: &str,
    headers: &axum::http::HeaderMap,
) -> Option<String> {
    if !enabled(state) || query.trim().is_empty() || headers.contains_key(ASYNC_REFRESH_ID_HEADER) {
        return None;
    }
    let key = workers::account_search_refresh_key(query);
    if crate::async_refresh::AsyncRefresh::new(state, &key)
        .await
        .is_running()
    {
        return None;
    }
    let refresh = crate::async_refresh::AsyncRefresh::create(state, &key, false).await;
    refresh.header_value(state, 3)
}

/// `AccountSearchService#call` with `query_fasp`:
/// `Fasp::AccountSearchWorker.perform_async(@query)`, with the query as the
/// account search reads it (stripped, without a leading `@`). The worker
/// keys its refresh by that query, so a search sent with a leading `@` or
/// surrounding space finishes a refresh other than the one its header names.
pub async fn query_account_search_providers(state: &AppState, query: &str) {
    let query = query.trim();
    let query = query.strip_prefix('@').unwrap_or(query).to_owned();
    workers::account_search_async(state, query).await;
}

/// `Api::V2::SearchController`'s `before_action :handle_fasp_requests`, as a
/// layer around `GET /api/v2/search`: create the refresh, mark the request
/// for the account search, and put the `Mastodon-Async-Refresh` header on
/// whatever the action renders. An unrescued exception's page carries none.
pub async fn search_hook(
    mut request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let Some(state) = request.extensions().get::<AppState>().cloned() else {
        return next.run(request).await;
    };
    if !enabled(&state) {
        return next.run(request).await;
    }
    let params: std::collections::HashMap<String, String> =
        serde_urlencoded::from_str(request.uri().query().unwrap_or("")).unwrap_or_default();
    let auth = request
        .extensions()
        .get::<crate::middleware::AuthenticatedUser>();
    // The before actions that run first and may halt the request:
    // `authorize_if_got_token!`, `validate_search_params!`,
    // `query_pagination_error`, `remote_resolve_error` and
    // `require_valid_pagination_options!`.
    if auth.is_some_and(|auth| auth.require_scope("read:search").is_err()) {
        return next.run(request).await;
    }
    let signed_in = auth.is_some();
    let resolve = params.get("resolve").is_some_and(|v| truthy(v));
    if !signed_in && (resolve || params.get("offset").is_some_and(|v| !v.is_empty())) {
        return next.run(request).await;
    }
    let negative = |name: &str| {
        params
            .get(name)
            .is_some_and(|v| crate::search::ruby_to_i(v) < 0)
    };
    if negative("limit") || negative("offset") {
        return next.run(request).await;
    }
    let posts = match signed_in {
        true => handle_post_search(&state, &params, request.headers()).await,
        false => None,
    };
    let (header, asks) = match (posts, params.get("q")) {
        (Some(header), _) => (header, QueryFasp::Posts),
        (None, Some(q)) => (
            handle_fasp_requests(&state, q, request.headers()).await,
            QueryFasp::Accounts,
        ),
        (None, None) => (None, QueryFasp::Accounts),
    };
    if header.is_some() {
        request.extensions_mut().insert(asks);
    }
    let mut response = next.run(request).await;
    if let Some(value) =
        header.filter(|_| response.status() != axum::http::StatusCode::INTERNAL_SERVER_ERROR)
    {
        if let Ok(value) = value.parse() {
            response
                .headers_mut()
                .insert(crate::async_refresh::HEADER, value);
        }
    }
    response
}

/// `ActiveModel::Type::Boolean`'s cast of a parameter, as `truthy_param?`
/// reads it.
fn truthy(value: &str) -> bool {
    !value.is_empty() && !matches!(value, "0" | "f" | "F" | "false" | "FALSE" | "off" | "OFF")
}
