//! Signing in through OpenID Connect providers: Mastodon's OmniAuth
//! `openid_connect` strategy and the others an instance has beside it, such as
//! Google and Apple, their callbacks, and the accounts they find or make
//! (docs/operating/single-sign-on.md).
//!
//! The authorization code flow with PKCE (S256), `state` and `nonce`, through
//! the `openidconnect` crate. A browser starts at `/auth/auth/{provider}`,
//! signs in at the provider, and comes back to its `/callback`, where the ID
//! token and the user info say who it is. The account is found by its
//! `identities` row (`provider` the provider's id, `openid_connect` for
//! Mastodon's, and `uid` the `uid_field` claim), or made, as Mastodon makes
//! one, then signed in. At a provider where anyone can have an account
//! (`follow_registrations`), someone new is sent to the sign-up form instead,
//! with who they are there kept in a [`Ticket`].
//!
//! Mastodon: app/controllers/auth/omniauth_callbacks_controller.rb
//! Mastodon: app/models/concerns/user/omniauthable.rb
//! Mastodon: config/initializers/3_omniauth.rb

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex, OnceLock},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, Query},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    Form,
};
use openidconnect::{
    core::{CoreAuthenticationFlow, CoreClient, CoreGenderClaim, CoreProviderMetadata},
    AccessTokenHash, AdditionalClaims, AuthType, AuthorizationCode, ClaimsVerificationError,
    ClientId, ClientSecret, CsrfToken, IssuerUrl, JsonWebKeySet, Nonce, OAuth2TokenResponse,
    PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, SignatureVerificationError,
    TokenResponse, UserInfoClaims,
};
use serde::{Deserialize, Serialize};

use super::{client_addr, session_cookie, stored_location, ClientIpExt};
use crate::{
    config::{OidcProvider, OidcSecret, OPENID_CONNECT},
    http::cookies,
    i18n::locale::Locale,
    state::AppState,
    templates,
};

/// `omniauth_authorize_path(:user, provider)`.
pub const START_ROUTE: &str = "/auth/auth/{provider}";
/// `omniauth_callback_path`.
pub const CALLBACK_ROUTE: &str = "/auth/auth/{provider}/callback";

/// Unlinking a provider from the signed-in account.
pub const DISCONNECT_ROUTE: &str = "/auth/auth/{provider}/disconnect";

fn start_path(provider: &str) -> String {
    format!("/auth/auth/{provider}")
}

/// The longest username a provider's `username_claim` may give: the most
/// that fits in a DNS label, where Mastodon's local limit is 30
/// (`oidc-username-claim` in divergences.toml).
pub const USERNAME_LENGTH_LIMIT: usize = 63;
/// `Account::DISPLAY_NAME_LENGTH_LIMIT`.
const DISPLAY_NAME_LENGTH_LIMIT: usize = 30;
/// `User::Omniauthable::TEMP_EMAIL_PREFIX`.
const TEMP_EMAIL_PREFIX: &str = "change@me";

/// The cookie that ties a callback to the browser that started it: the
/// `state` the provider is to send back.
const STATE_COOKIE: &str = "oidc_state";
/// How long a started sign-in waits for its callback.
const STATE_TTL_SECONDS: i64 = 600;
/// The cookie naming the [`Ticket`] of someone the sign-up form is asking for
/// the rest.
const TICKET_COOKIE: &str = "oidc_sign_up";
/// How long the sign-up form can take.
const TICKET_TTL_SECONDS: i64 = 3600;
/// How long a provider's discovery document and keys are kept.
const METADATA_TTL: Duration = Duration::from_secs(3600);
/// How long after one refetch of the provider's keys, for an ID token signed
/// with a key they lacked, another waits.
const KEYS_REFETCH_INTERVAL: Duration = Duration::from_secs(30);

// ── The provider ───────────────────────────────────────────────────────────────

/// The client for the provider's endpoints: eunha's own, which follows no
/// redirect, as an OAuth client must not when it sends a code or a secret.
fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(crate::version::USER_AGENT)
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("building the OpenID Connect HTTP client")
    })
}

/// `openidconnect`'s HTTP requests, sent with eunha's reqwest.
async fn send(
    request: openidconnect::HttpRequest,
) -> Result<openidconnect::HttpResponse, reqwest::Error> {
    let (parts, body) = request.into_parts();
    let response = http()
        .request(parts.method, parts.uri.to_string())
        .headers(parts.headers)
        .body(body)
        .send()
        .await?;
    let status = response.status();
    let headers = response.headers().clone();
    let mut answer = openidconnect::http::Response::new(response.bytes().await?.to_vec());
    *answer.status_mut() = status;
    *answer.headers_mut() = headers;
    Ok(answer)
}

/// A provider's discovery document and keys, as last fetched.
struct Cached {
    /// When the discovery document was fetched.
    fetched: Instant,
    /// When the keys were last fetched again for an unknown key.
    refetched: Option<Instant>,
    metadata: CoreProviderMetadata,
}

static METADATA: LazyLock<Mutex<HashMap<String, Cached>>> = LazyLock::new(Default::default);

/// The provider's discovery document and keys, fetched at most hourly.
async fn metadata(issuer: &str) -> anyhow::Result<CoreProviderMetadata> {
    if let Some(cached) = METADATA.lock().unwrap().get(issuer) {
        if cached.fetched.elapsed() < METADATA_TTL {
            return Ok(cached.metadata.clone());
        }
    }
    let metadata =
        CoreProviderMetadata::discover_async(IssuerUrl::new(issuer.to_owned())?, &send).await?;
    METADATA.lock().unwrap().insert(
        issuer.to_owned(),
        Cached {
            fetched: Instant::now(),
            refetched: None,
            metadata: metadata.clone(),
        },
    );
    Ok(metadata)
}

/// The provider's keys fetched again, after an ID token signed with a key
/// they lacked: one the provider rotated in since they were fetched. Within
/// `KEYS_REFETCH_INTERVAL` of the last refetch, the keys that one brought.
async fn refetch_keys(issuer: &str) -> anyhow::Result<CoreProviderMetadata> {
    let jwks_uri = match METADATA.lock().unwrap().get(issuer) {
        Some(cached)
            if cached
                .refetched
                .is_some_and(|at| at.elapsed() < KEYS_REFETCH_INTERVAL) =>
        {
            return Ok(cached.metadata.clone());
        }
        Some(cached) => Some(cached.metadata.jwks_uri().clone()),
        None => None,
    };
    let Some(jwks_uri) = jwks_uri else {
        return metadata(issuer).await;
    };
    let jwks = JsonWebKeySet::fetch_async(&jwks_uri, &send).await?;
    let mut cache = METADATA.lock().unwrap();
    let cached = cache
        .get_mut(issuer)
        .ok_or_else(|| anyhow::anyhow!("the provider's metadata was dropped"))?;
    cached.metadata = cached.metadata.clone().set_jwks(jwks);
    cached.refetched = Some(Instant::now());
    Ok(cached.metadata.clone())
}

/// Whether a password may sign the user in, or be reset for them. With
/// `only`, only staff's may (`UserRole.that_can(:manage_reports)`, Mastodon's
/// staff), so that the provider alone decides who else signs in, and staff
/// keep a way in while it is down (`oidc-only-refuses-passwords`).
pub(crate) async fn password_allowed(state: &AppState, user_id: i64) -> bool {
    if !state.instance.oidc.only() {
        return true;
    }
    let account_id: Option<i64> = sqlx::query_scalar("SELECT account_id FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
    let Some(account_id) = account_id else {
        return false;
    };
    match crate::moderation::role::of_account(&state.db, account_id).await {
        Ok(Some(role)) => role.can(&[crate::moderation::role::flag::MANAGE_REPORTS]),
        _ => false,
    }
}

/// `OIDC_REDIRECT_URI`, or the callback on the web domain.
fn redirect_uri(state: &AppState, provider: &OidcProvider) -> String {
    provider.redirect_uri.clone().unwrap_or_else(|| {
        format!(
            "https://{}{}/callback",
            state.instance.web_domain(),
            start_path(&provider.id)
        )
    })
}

/// Whether the provider posts its answer to the callback (`response_mode`
/// `form_post`), which Apple insists on when asked for an address.
fn posts_answer(provider: &OidcProvider) -> bool {
    matches!(provider.secret, OidcSecret::Apple { .. })
}

/// Apple's client secret: a token that says which team's app asks, signed with
/// its key (ES256).
fn apple_client_secret(
    team_id: &str,
    key_id: &str,
    private_key: &str,
    client_id: &str,
    now: i64,
) -> anyhow::Result<String> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use p256::{
        ecdsa::{signature::Signer as _, Signature, SigningKey},
        pkcs8::DecodePrivateKey as _,
    };
    let key = SigningKey::from_pkcs8_pem(private_key.trim())
        .map_err(|error| anyhow::anyhow!("reading Apple's private key: {error}"))?;
    let part = |value: serde_json::Value| URL_SAFE_NO_PAD.encode(value.to_string());
    let input = format!(
        "{}.{}",
        part(serde_json::json!({ "alg": "ES256", "kid": key_id })),
        part(serde_json::json!({
            "iss": team_id,
            "iat": now,
            "exp": now + 300,
            "aud": "https://appleid.apple.com",
            "sub": client_id,
        })),
    );
    let signature: Signature = key.sign(input.as_bytes());
    Ok(format!(
        "{input}.{}",
        URL_SAFE_NO_PAD.encode(signature.to_bytes())
    ))
}

type Client = CoreClient<
    openidconnect::EndpointSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointMaybeSet,
    openidconnect::EndpointMaybeSet,
>;

async fn client(state: &AppState, provider: &OidcProvider) -> anyhow::Result<Client> {
    client_from(state, provider, metadata(&provider.issuer).await?)
}

fn client_from(
    state: &AppState,
    provider: &OidcProvider,
    metadata: CoreProviderMetadata,
) -> anyhow::Result<Client> {
    let (secret, auth_type) = match &provider.secret {
        OidcSecret::Shared(secret) => (secret.clone(), AuthType::BasicAuth),
        // `client_secret_post` is all Apple takes.
        OidcSecret::Apple {
            team_id,
            key_id,
            private_key,
        } => (
            apple_client_secret(
                team_id,
                key_id,
                private_key,
                &provider.client_id,
                chrono::Utc::now().timestamp(),
            )?,
            AuthType::RequestBody,
        ),
    };
    Ok(CoreClient::from_provider_metadata(
        metadata,
        ClientId::new(provider.client_id.clone()),
        Some(ClientSecret::new(secret)),
    )
    .set_auth_type(auth_type)
    .set_redirect_uri(RedirectUrl::new(redirect_uri(state, provider))?))
}

// ── Starting: POST /auth/auth/{provider} ───────────────────────────────────────

/// What a started sign-in keeps for its callback.
#[derive(Serialize, Deserialize)]
struct Pending {
    /// The provider it was started at, whose callback alone finishes it. One
    /// started before this was kept was at Mastodon's.
    #[serde(default = "openid_connect")]
    provider: String,
    nonce: String,
    verifier: String,
    /// Where to go once signed in: the page that sent the browser here.
    return_to: Option<String>,
    /// The user signed in on the browser that started, whose account the
    /// identity is linked to if they still are at the callback.
    #[serde(default)]
    link_user_id: Option<i64>,
    /// The invite the sign-up form had, for someone who turns out to be new.
    #[serde(default)]
    invite: Option<String>,
}

fn openid_connect() -> String {
    OPENID_CONNECT.to_owned()
}

fn pending_key(state: &AppState, token: &str) -> String {
    state.redis_keys.key(format!("oidc_sign_in:{token}"))
}

/// A path on this site, as a place to come back to.
fn local_path(path: &str) -> Option<String> {
    (path.starts_with('/') && !path.starts_with("//") && !path.contains('\\'))
        .then(|| path.to_owned())
}

/// The `prompt` sent to the provider: the configured one, with
/// `select_account` when the person is to `choose` an account. `none`, which
/// takes no other value and shows nothing, gives way to it.
fn prompt(configured: Option<&str>, choose: bool) -> Option<String> {
    let mut values: Vec<&str> = configured.unwrap_or_default().split_whitespace().collect();
    if choose {
        values.retain(|value| *value != "none");
        if !values.contains(&"select_account") {
            values.push("select_account");
        }
    }
    (!values.is_empty()).then(|| values.join(" "))
}

/// Sending the browser to the provider, remembering `return_to`: OmniAuth's
/// request phase. `link_user_id` is the user signed in on it, if any:
/// `signed_in_resource`, whose account the identity joins.
pub(crate) async fn begin(
    state: &AppState,
    provider: &OidcProvider,
    locale: Locale,
    return_to: Option<String>,
    link_user_id: Option<i64>,
    invite: Option<String>,
) -> Response {
    let client = match client(state, provider).await {
        Ok(client) => client,
        Err(error) => {
            tracing::error!(%error, provider = provider.id, "could not reach the OpenID Connect provider");
            return failure_page(state, locale, Failure::Provider).await;
        }
    };
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let mut request = client.authorize_url(
        CoreAuthenticationFlow::AuthorizationCode,
        CsrfToken::new_random,
        Nonce::new_random,
    );
    for scope in &provider.scopes {
        if scope != "openid" {
            request = request.add_scope(Scope::new(scope.clone()));
        }
    }
    let return_to = return_to.as_deref().and_then(local_path);
    // A sign-in for an authorization that says `force_login`, as the web
    // client's Add account does, wants another account than the one the
    // provider is signed in as: the provider is asked to let the person choose
    // (`select_account`), and does not answer for its current account at once.
    let choose = return_to
        .as_deref()
        .and_then(|path| path.strip_prefix("/oauth/authorize?"))
        .is_some_and(crate::api::mastodon::oauth::forces_login);
    // Apple has neither `prompt` nor PKCE; the nonce in its ID token ties the
    // code to this sign-in there.
    let request = if posts_answer(provider) {
        request.add_extra_param("response_mode", "form_post")
    } else {
        if let Some(prompt) = prompt(provider.prompt.as_deref(), choose) {
            request = request.add_extra_param("prompt", prompt);
        }
        request.set_pkce_challenge(challenge)
    };
    let (url, csrf, nonce) = request.url();
    let pending = Pending {
        provider: provider.id.clone(),
        nonce: nonce.secret().clone(),
        verifier: verifier.secret().clone(),
        return_to,
        link_user_id,
        invite: invite.filter(|code| !code.is_empty()),
    };
    let stored: redis::RedisResult<()> = redis::cmd("SET")
        .arg(pending_key(state, csrf.secret()))
        .arg(serde_json::to_string(&pending).unwrap_or_default())
        .arg("EX")
        .arg(STATE_TTL_SECONDS)
        .query_async(&mut state.redis_coordination.clone())
        .await;
    if let Err(error) = stored {
        tracing::warn!(%error, "could not store a pending sign-in");
        return failure_page(state, locale, Failure::Server).await;
    }
    let mut cookie = cookies::new(STATE_COOKIE, csrf.secret());
    cookie.set_path(start_path(&provider.id));
    cookie.set_max_age(cookie::time::Duration::seconds(STATE_TTL_SECONDS));
    (
        StatusCode::FOUND,
        [
            (header::LOCATION, url.to_string()),
            (header::SET_COOKIE, cookie.to_string()),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
    )
        .into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct StartForm {
    /// The page to come back to, as the sign-in forms send it.
    return_to: Option<String>,
    /// The invite code the sign-up form was opened with.
    invite: Option<String>,
}

/// `POST /auth/auth/{provider}`: a sign-in page's button.
pub async fn start(
    state: AppState,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Form(form): Form<StartForm>,
) -> Response {
    let Some(provider) = state.instance.oidc.provider(&provider) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let locale = Locale::from_request(None, &headers);
    // The session cookie is `SameSite=Lax`: a form another site posts here
    // starts a sign-in, never a link.
    let signed_in = super::signed_in_user(&headers, &state).await;
    begin(
        &state,
        &provider,
        locale,
        form.return_to.or_else(|| stored_location(&headers)),
        signed_in,
        form.invite,
    )
    .await
}

// ── Coming back: GET /auth/auth/{provider}/callback ───────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

/// Claims other than the standard ones, for a `uid_field` or
/// `username_claim` that names one.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct OtherClaims(HashMap<String, serde_json::Value>);
impl AdditionalClaims for OtherClaims {}

type Info = UserInfoClaims<OtherClaims, CoreGenderClaim>;

/// A claim by name, as a string.
fn claim(info: &Info, name: &str) -> Option<String> {
    let value = match name {
        "sub" => Some(info.subject().as_str().to_owned()),
        "preferred_username" => info.preferred_username().map(|u| u.as_str().to_owned()),
        "email" => info.email().map(|e| e.as_str().to_owned()),
        "name" => info
            .name()
            .and_then(|n| n.get(None))
            .map(|n| n.as_str().to_owned()),
        "nickname" => info
            .nickname()
            .and_then(|n| n.get(None))
            .map(|n| n.as_str().to_owned()),
        other => match info.additional_claims().0.get(other)? {
            serde_json::Value::String(value) => Some(value.clone()),
            serde_json::Value::Number(value) => Some(value.to_string()),
            _ => None,
        },
    };
    value.filter(|value| !value.is_empty())
}

/// Who the provider says signed in: OmniAuth's `auth` hash, as much as eunha
/// reads of it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Identity {
    /// `auth.uid`: the `uid_field` claim.
    pub uid: String,
    /// The `username_claim` claim, when one is configured.
    pub username: Option<String>,
    pub email: Option<String>,
    /// `auth.info.email_verified`, or `assume_email_is_verified`.
    pub email_verified: bool,
    /// `auth.info.name`.
    pub display_name: Option<String>,
}

/// Why a sign-in through the provider did not happen.
#[derive(Debug)]
pub enum Failure {
    /// The provider could not be reached, or answered wrongly.
    Provider,
    /// The provider said no, or the person turned it down there.
    Denied,
    /// No sign-in started here, or it timed out.
    Expired,
    /// `omniauth_user_creation_failure`: the account could not be made, its
    /// username or address being taken or unusable.
    Creation,
    /// Another account has the address the provider vouches for, which its
    /// owner can sign in to and link.
    EmailTaken,
    /// The instance is over its user allowance.
    OverAllowance,
    /// The account is suspended, disabled or being deleted.
    Unavailable,
    Server,
}

/// `POST /auth/auth/{provider}/callback`: the answer of a provider that posts
/// it. Another site's form brings none of this site's cookies, which are
/// `SameSite=Lax`, so the browser is sent on to the callback as any other
/// provider sends it, and nothing is believed until then.
pub async fn posted_callback(
    state: AppState,
    Path(provider): Path<String>,
    Form(answer): Form<CallbackQuery>,
) -> Response {
    if !state
        .instance
        .oidc
        .provider(&provider)
        .is_some_and(|provider| posts_answer(&provider))
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    (
        StatusCode::SEE_OTHER,
        [
            (
                header::LOCATION,
                format!(
                    "{}/callback?{}",
                    start_path(&provider),
                    serde_urlencoded::to_string(&answer).unwrap_or_default()
                ),
            ),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
    )
        .into_response()
}

/// `GET /auth/auth/{provider}/callback`.
pub async fn callback(
    state: AppState,
    Path(provider): Path<String>,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Query(query): Query<CallbackQuery>,
) -> Response {
    let locale = Locale::from_request(None, &headers);
    let ip = client_addr(client_ip);
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let Some(provider) = state.instance.oidc.provider(&provider) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let fail = |failure: Failure| refused(&state, &provider, locale, failure);

    // The browser that started this sign-in, and what it kept.
    let Some(token) = query.state.as_deref().filter(|token| {
        !token.is_empty() && cookies::get(&headers, STATE_COOKIE).as_deref() == Some(*token)
    }) else {
        return fail(Failure::Expired).await;
    };
    let key = pending_key(&state, token);
    let mut redis = state.redis_coordination.clone();
    let stored: Option<String> = redis::cmd("GET")
        .arg(&key)
        .query_async(&mut redis)
        .await
        .ok()
        .flatten();
    let _: redis::RedisResult<()> = redis::cmd("DEL").arg(&key).query_async(&mut redis).await;
    let Some(pending) = stored
        .and_then(|value| serde_json::from_str::<Pending>(&value).ok())
        .filter(|pending| pending.provider == provider.id)
    else {
        return fail(Failure::Expired).await;
    };
    if query.error.is_some() {
        return fail(Failure::Denied).await;
    }
    let Some(code) = query.code else {
        return fail(Failure::Denied).await;
    };

    let identity = match identify(&state, &provider, code, &pending).await {
        Ok(identity) => identity,
        Err(failure) => return fail(failure).await,
    };
    // `current_user`, when the same user started the sign-in signed in.
    let signed_in = match pending.link_user_id {
        Some(id) if super::signed_in_user(&headers, &state).await == Some(id) => Some(id),
        _ => None,
    };
    let found = find_for_oidc(
        &state,
        &provider,
        &identity,
        signed_in,
        ip,
        browser_locale(&headers),
    )
    .await;
    let user_id = match found {
        Ok(Some(user_id)) => user_id,
        // Someone new, whom the sign-up form asks for the rest.
        Ok(None) => {
            let ticket = Ticket {
                provider: provider.id.clone(),
                identity,
                return_to: pending.return_to,
            };
            return match ask_to_sign_up(&state, &ticket, pending.invite.as_deref()).await {
                Ok(response) => clear_state(&provider, response),
                Err(failure) => fail(failure).await,
            };
        }
        Err(failure) => {
            tracing::info!(
                ?failure,
                provider = provider.id,
                "a sign-in through an OpenID Connect provider failed"
            );
            return fail(failure).await;
        }
    };

    if let Some(locale) = browser_locale(&headers) {
        record_locale(&state, user_id, locale).await;
    }
    // `record_login_activity`.
    record_login(&state, &provider.id, user_id, ip, user_agent.as_deref()).await;
    // `after_sign_in_path_for`: where the browser was going, or `root_path`,
    // the web client, or `auth/setup` for an address still unconfirmed.
    let target = if !super::user_confirmed(&state, user_id).await {
        "/auth/setup".to_owned()
    } else {
        pending.return_to.unwrap_or_else(|| "/".to_owned())
    };
    let session_id = match crate::auth::sessions::activate(
        &state.db,
        user_id,
        ip,
        user_agent.as_deref(),
    )
    .await
    {
        Ok(id) => id,
        Err(error) => {
            tracing::error!(%error, "could not activate a session");
            return fail(Failure::Server).await;
        }
    };
    let mut response = (StatusCode::FOUND, [(header::LOCATION, target)]).into_response();
    let h = response.headers_mut();
    cookies::append(h, &session_cookie(&session_id));
    cookies::append(h, &cookies::expired(super::RETURN_TO_COOKIE));
    clear_state(&provider, response)
}

/// The page for a sign-in that failed at the callback, which is over.
async fn refused(
    state: &AppState,
    provider: &OidcProvider,
    locale: Locale,
    failure: Failure,
) -> Response {
    clear_state(provider, failure_page(state, locale, failure).await)
}

fn clear_state(provider: &OidcProvider, mut response: Response) -> Response {
    let mut cookie = cookies::expired(STATE_COOKIE);
    cookie.set_path(start_path(&provider.id));
    cookies::append(response.headers_mut(), &cookie);
    response
}

/// The code for tokens, the ID token checked, and the user info.
async fn identify(
    state: &AppState,
    config: &OidcProvider,
    code: String,
    pending: &Pending,
) -> Result<Identity, Failure> {
    let provider = |error: &dyn std::fmt::Display| {
        tracing::warn!(%error, "the OpenID Connect provider's answer was refused");
        Failure::Provider
    };
    let mut client = client(state, config).await.map_err(|e| provider(&e))?;
    let exchange = client
        .exchange_code(AuthorizationCode::new(code))
        .map_err(|e| provider(&e))?;
    let exchange = if posts_answer(config) {
        exchange
    } else {
        exchange.set_pkce_verifier(PkceCodeVerifier::new(pending.verifier.clone()))
    };
    let tokens = exchange
        .request_async(&send)
        .await
        .map_err(|e| provider(&e))?;
    let id_token = tokens.id_token().ok_or_else(|| provider(&"no ID token"))?;
    let nonce = Nonce::new(pending.nonce.clone());
    let verified = id_token.claims(&client.id_token_verifier(), &nonce);
    let claims = match verified {
        Ok(claims) => claims,
        // Signed with a key the provider rotated in since its keys were
        // fetched: fetch them again, and check the same ID token with them.
        Err(ClaimsVerificationError::SignatureVerification(
            SignatureVerificationError::NoMatchingKey | SignatureVerificationError::CryptoError(_),
        )) => {
            let metadata = refetch_keys(&config.issuer)
                .await
                .map_err(|e| provider(&e))?;
            client = client_from(state, config, metadata).map_err(|e| provider(&e))?;
            id_token
                .claims(&client.id_token_verifier(), &nonce)
                .map_err(|e| provider(&e))?
        }
        Err(error) => return Err(provider(&error)),
    };
    let verifier = client.id_token_verifier();
    // `at_hash`, when the ID token has one, binds the access token to it.
    if let Some(expected) = claims.access_token_hash() {
        let signing = id_token
            .signing_alg()
            .and_then(|alg| id_token.signing_key(&verifier).map(|key| (alg, key)));
        let actual = signing.ok().and_then(|(alg, key)| {
            AccessTokenHash::from_token(tokens.access_token(), alg, key).ok()
        });
        if actual.as_ref() != Some(expected) {
            return Err(provider(&"the access token does not match the ID token"));
        }
    }
    let info: Info = if client.user_info_url().is_some() {
        client
            .user_info(
                tokens.access_token().clone(),
                Some(claims.subject().clone()),
            )
            .map_err(|e| provider(&e))?
            .request_async(&send)
            .await
            .map_err(|e| provider(&e))?
    } else {
        // Apple has no user info endpoint: the ID token, checked above, says
        // all it will.
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
        let token = id_token.to_string();
        let payload = token.split('.').nth(1).unwrap_or_default();
        let payload = URL_SAFE_NO_PAD
            .decode(payload.trim_end_matches('='))
            .map_err(|e| provider(&e))?;
        Info::from_json::<std::convert::Infallible>(&payload, Some(claims.subject()))
            .map_err(|e| provider(&e))?
    };

    let uid = claim(&info, &config.uid_field).ok_or_else(|| provider(&"no uid claim"))?;
    let username = match config.username_claim.as_deref() {
        Some(name) => Some(claim(&info, name).ok_or_else(|| provider(&"no username claim"))?),
        None => None,
    };
    Ok(Identity {
        uid,
        username,
        email: info.email().map(|e| e.as_str().trim().to_lowercase()),
        email_verified: info.email_verified().unwrap_or(false) || config.assume_email_is_verified,
        display_name: claim(&info, "name").or_else(|| claim(&info, "nickname")),
    })
}

// ── The account ────────────────────────────────────────────────────────────────

/// `User.find_for_omniauth`: the user the identity is linked to, made if there
/// is none; with a `username_claim`, its username brought in line with it.
/// `None` for someone new who has to go by the sign-up form
/// (`follow_registrations`).
async fn find_for_oidc(
    state: &AppState,
    provider: &OidcProvider,
    identity: &Identity,
    signed_in: Option<i64>,
    ip: Option<std::net::IpAddr>,
    locale: Option<&str>,
) -> Result<Option<i64>, Failure> {
    // `signed_in_resource`: the identity joins the signed-in user's account,
    // unless another account has it, or the signed-in account has one of this
    // provider's already: someone signed in through it who picks another of
    // their accounts there is switching accounts, not linking them.
    let signed_in = match signed_in {
        Some(user_id) => {
            let has_identity: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM identities WHERE user_id = $1 AND provider = $2)",
            )
            .bind(user_id)
            .bind(&provider.id)
            .fetch_one(&state.db)
            .await
            .map_err(|error| {
                tracing::error!(%error, "could not look up a user's identities");
                Failure::Server
            })?;
            (!has_identity).then_some(user_id)
        }
        None => None,
    };
    if let Some(user_id) = signed_in {
        let linked = link_identity(&state.db, &provider.id, &identity.uid, user_id)
            .await
            .map_err(|error| {
                tracing::error!(%error, "could not link an identity");
                Failure::Server
            })?;
        if linked {
            tracing::info!(
                user_id,
                provider = provider.id,
                "linked an account to an OpenID Connect provider"
            );
        }
    }
    let linked = sqlx::query!(
        r#"SELECT u.id AS user_id, a.id AS account_id, a.username,
                  (u.disabled = false
                   OR (u.confirmed_at IS NULL AND u.confirmation_sent_at IS NULL))
                  AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                  AS "active!"
           FROM identities i
           JOIN users u ON u.id = i.user_id
           JOIN accounts a ON a.id = u.account_id
           WHERE i.provider = $1 AND i.uid = $2 AND a.domain IS NULL"#,
        provider.id,
        identity.uid,
    )
    .fetch_optional(&state.db)
    .await
    .map_err(|error| {
        tracing::error!(%error, "could not look up an identity");
        Failure::Server
    })?;

    let linked = match (linked, signed_in) {
        (None, None) if provider.follow_registrations => {
            return match identity
                .email
                .as_deref()
                .filter(|_| identity.email_verified)
            {
                Some(email) if email_taken(state, email).await? => Err(Failure::EmailTaken),
                _ => Ok(None),
            };
        }
        (None, None) => {
            return create_for_oidc(state, provider, identity, ip, locale)
                .await
                .map(Some)
        }
        // The identity's account is remote: the signed-in user stays signed
        // in, and is not renamed.
        (None, Some(user_id)) => return Ok(Some(user_id)),
        // The identity is the signed-in account's, now or already, or another
        // account's, which it signs in as.
        (Some(linked), _) => linked,
    };
    if !linked.active {
        return Err(Failure::Unavailable);
    }
    // The provider renamed the person: rename the account to match. One that
    // can't be (the name taken here) signs in under the name it has.
    if let Some(username) = identity.username.as_deref() {
        if username != linked.username {
            match crate::accounts::rename_local(
                state,
                linked.account_id,
                username,
                USERNAME_LENGTH_LIMIT,
            )
            .await
            {
                Ok(_) => tracing::info!(
                    account_id = linked.account_id,
                    "renamed an account to the provider's username"
                ),
                Err(error) => tracing::warn!(
                    account_id = linked.account_id,
                    %error,
                    "could not rename an account to the provider's username"
                ),
            }
        }
    }
    Ok(Some(linked.user_id))
}

/// `identity.user = user; identity.save!`, over no row or a row left without
/// a user: whether the identity is now the user's.
pub(crate) async fn link_identity(
    executor: impl sqlx::PgExecutor<'_>,
    provider: &str,
    uid: &str,
    user_id: i64,
) -> sqlx::Result<bool> {
    let linked = sqlx::query_scalar!(
        r#"INSERT INTO identities (provider, uid, user_id, created_at, updated_at)
           VALUES ($1, $2, $3, now(), now())
           ON CONFLICT (uid, provider) DO UPDATE
             SET user_id = EXCLUDED.user_id, updated_at = now()
             WHERE identities.user_id IS NULL
           RETURNING id"#,
        provider,
        uid,
        user_id,
    )
    .fetch_optional(executor)
    .await?;
    Ok(linked.is_some())
}

/// `ensure_valid_username(auth.uid)`: the part before an `@`, with whatever
/// isn't a letter, digit or underscore taken out, cut to 30.
fn username_from_uid(uid: &str) -> String {
    uid.split('@')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(crate::accounts::USERNAME_LENGTH_LIMIT)
        .collect()
}

async fn email_taken(state: &AppState, email: &str) -> Result<bool, Failure> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM users WHERE lower(email) = lower($1)) AS "taken!""#,
        email,
    )
    .fetch_one(&state.db)
    .await
    .map_err(|error| {
        tracing::error!(%error, "could not check whether an address is taken");
        Failure::Server
    })
}

async fn username_taken(state: &AppState, username: &str) -> Result<bool, Failure> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM accounts
             WHERE replace(lower(username), '-', '_') = replace(lower($1), '-', '_')
               AND domain IS NULL) AS "taken!""#,
        username,
    )
    .fetch_one(&state.db)
    .await
    .map_err(|error| {
        tracing::error!(%error, "could not check a username");
        Failure::Server
    })
}

/// Takes the username, and an address the provider verified, back from
/// accounts whose deletion is done. Mastodon keeps both reserved for good;
/// with a `username_claim` the provider says whose they are, and it can give a
/// deleted account's name to someone new. The old record stays, under
/// `deleted_<id>`: its key signs the `Delete` still going out, and its reports
/// and strikes are kept. An account with a deletion request keeps both: it is
/// suspended and can still be brought back, or its data is still being
/// deleted. So does the username of one whose actor id is made of it, not
/// numeric, which a new account must not be taken for.
async fn release_deleted(
    state: &AppState,
    username: &str,
    verified_email: Option<&str>,
) -> Result<(), sqlx::Error> {
    let mut tx = state.db.begin().await?;
    let named: Vec<i64> = sqlx::query_scalar(
        "SELECT a.id FROM accounts a
         WHERE replace(lower(a.username), '-', '_') = replace(lower($1), '-', '_')
           AND a.domain IS NULL AND a.id <> -99
           AND (a.suspended_at IS NOT NULL OR a.requested_deletion_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM account_deletion_requests r WHERE r.account_id = a.id)
         FOR UPDATE OF a",
    )
    .bind(username)
    .fetch_all(&mut *tx)
    .await?;
    crate::accounts::deletion::free_usernames(&mut tx, state.instance.web_domain(), &named).await?;
    if let Some(email) = verified_email {
        let released: Vec<i64> = sqlx::query_scalar(
            "UPDATE users u
             SET email = 'deleted-' || a.id || '@deleted.invalid', unconfirmed_email = NULL,
                 updated_at = now()
             FROM accounts a
             WHERE a.id = u.account_id AND lower(u.email) = lower($1)
               AND a.domain IS NULL AND u.disabled
               AND (a.suspended_at IS NOT NULL OR a.requested_deletion_at IS NOT NULL)
               AND NOT EXISTS (SELECT 1 FROM account_deletion_requests r WHERE r.account_id = a.id)
             RETURNING a.id",
        )
        .bind(email)
        .fetch_all(&mut *tx)
        .await?;
        // The block its suspension put on the address.
        sqlx::query("DELETE FROM canonical_email_blocks WHERE reference_account_id = ANY($1)")
            .bind(&released)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await
}

/// `create_for_auth`: a new account for the identity, linked to it.
async fn create_for_oidc(
    state: &AppState,
    provider: &OidcProvider,
    identity: &Identity,
    ip: Option<std::net::IpAddr>,
    locale: Option<&str>,
) -> Result<i64, Failure> {
    if !state.growth_limits.registrations() {
        return Err(Failure::OverAllowance);
    }
    if let Some(username) = identity.username.as_deref() {
        let verified_email = identity
            .email
            .as_deref()
            .filter(|_| identity.email_verified);
        release_deleted(state, username, verified_email)
            .await
            .map_err(|error| {
                tracing::error!(%error, "could not release a deleted account's username");
                Failure::Server
            })?;
    }
    let username = match identity.username.as_deref() {
        // The provider's username, exactly, or no account.
        Some(username) => {
            if !crate::accounts::valid_local_username(username)
                || username.chars().count() > USERNAME_LENGTH_LIMIT
                || username_taken(state, username).await?
            {
                return Err(Failure::Creation);
            }
            username.to_owned()
        }
        // `ensure_unique_username`: `_1`, `_2`, … until one is free.
        None => {
            let base = username_from_uid(&identity.uid);
            if base.is_empty() {
                return Err(Failure::Creation);
            }
            let mut username = base.clone();
            let mut i = 0;
            while username_taken(state, &username).await? {
                i += 1;
                username = format!("{base}_{i}");
            }
            username
        }
    };
    // `email || "#{TEMP_EMAIL_PREFIX}-#{auth.uid}-#{auth.provider}.com"`.
    let temporary = identity.email.is_none();
    let email = identity
        .email
        .clone()
        .unwrap_or_else(|| format!("{TEMP_EMAIL_PREFIX}-{}-{}.com", identity.uid, provider.id));
    let confirmed = identity.email_verified && !temporary;
    if !temporary && !crate::accounts::valid_email(&email) {
        return Err(Failure::Creation);
    }
    if email_taken(state, &email).await? {
        return Err(if confirmed {
            Failure::EmailTaken
        } else {
            Failure::Creation
        });
    }
    // `BlacklistedEmailValidator`, for an address not yet confirmed.
    if !confirmed
        && !temporary
        && crate::moderation::signup::check_email(state, &email, false)
            .await
            .is_err()
    {
        return Err(Failure::Creation);
    }
    // `set_approved`: an external user is approved unless a block asks for
    // review.
    let approved =
        !crate::moderation::signup::requires_approval(state, &username, &email, ip).await;
    let display_name: String = identity
        .display_name
        .as_deref()
        .unwrap_or_default()
        .chars()
        .take(DISPLAY_NAME_LENGTH_LIMIT)
        .collect();

    let server = |error: &dyn std::fmt::Display| {
        tracing::error!(%error, "could not make an account for a provider's identity");
        Failure::Server
    };
    let prepared = crate::accounts::prepare_local(
        &state.db,
        true,
        crate::settings::actors_require_signature(state),
    )
    .await
    .map_err(|e| server(&e))?;
    let mut tx = state.db.begin().await.map_err(|e| server(&e))?;
    let created = crate::accounts::insert_local(
        &mut tx,
        state.encryptor.as_ref(),
        state.instance.web_domain(),
        crate::accounts::NewLocalUser {
            username: &username,
            email: &email,
            // `password_required?` is false for an external user.
            password_hash: "",
            role_id: None,
            approved,
            disabled: false,
            invite_id: None,
            locale,
            app_id: None,
            sign_up_ip: ip,
            invite_request: None,
            time_zone: None,
            confirmed: false,
            confirmation_token: None,
            account_id: None,
        },
        prepared,
    )
    .await
    // A username or address taken since it was checked.
    .map_err(|_| Failure::Creation)?;
    if !display_name.is_empty() {
        sqlx::query!(
            "UPDATE accounts SET display_name = $2 WHERE id = $1",
            created.account_id,
            display_name,
        )
        .execute(&mut *tx)
        .await
        .map_err(|e| server(&e))?;
    }
    // Another sign-in linked the identity first.
    if !link_identity(&mut *tx, &provider.id, &identity.uid, created.user_id)
        .await
        .map_err(|e| server(&e))?
    {
        return Err(Failure::Creation);
    }
    tx.commit().await.map_err(|e| server(&e))?;

    crate::moderation::webhooks::trigger(
        state,
        "account.created",
        crate::moderation::webhooks::Object::Account(created.account_id),
    )
    .await;
    crate::fasp::events::account_created(state, created.account_id).await;
    if confirmed {
        // `user.mark_email_as_confirmed!`.
        if let Err(error) = crate::accounts::confirm_user(state, created.user_id, false).await {
            tracing::warn!(%error, "could not confirm a new external account");
        }
    } else if !temporary {
        if let Err(error) =
            crate::accounts::send_confirmation_instructions(state, created.user_id).await
        {
            tracing::warn!(%error, "could not mail a new external account its confirmation");
        }
    }
    Ok(created.user_id)
}

// ── Someone new, at the sign-up form ───────────────────────────────────────────

/// Who a provider says someone new here is, while the sign-up form asks them
/// for a username and the rest.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ticket {
    /// The provider's id.
    pub provider: String,
    pub identity: Identity,
    /// Where the browser was going.
    pub return_to: Option<String>,
}

impl Ticket {
    /// The address the provider vouches for, which the form doesn't ask for
    /// and nothing is mailed to confirm.
    pub fn verified_email(&self) -> Option<&str> {
        self.identity
            .email
            .as_deref()
            .filter(|email| self.identity.email_verified && crate::accounts::valid_email(email))
    }
}

fn ticket_key(state: &AppState, token: &str) -> String {
    state.redis_keys.key(format!("oidc_sign_up:{token}"))
}

/// The redirect to the sign-up form, which finds the ticket by a cookie.
async fn ask_to_sign_up(
    state: &AppState,
    ticket: &Ticket,
    invite: Option<&str>,
) -> Result<Response, Failure> {
    let token = crate::crypto::generate_token(32);
    let stored: redis::RedisResult<()> = redis::cmd("SET")
        .arg(ticket_key(state, &token))
        .arg(serde_json::to_string(ticket).unwrap_or_default())
        .arg("EX")
        .arg(TICKET_TTL_SECONDS)
        .query_async(&mut state.redis_coordination.clone())
        .await;
    if let Err(error) = stored {
        tracing::warn!(%error, "could not store who is signing up");
        return Err(Failure::Server);
    }
    let location = match invite {
        Some(code) => format!(
            "/auth/signup?identity=1&invite={}",
            urlencoding::encode(code)
        ),
        None => "/auth/signup?identity=1".to_owned(),
    };
    let mut response = (StatusCode::FOUND, [(header::LOCATION, location)]).into_response();
    let mut cookie = cookies::new(TICKET_COOKIE, token);
    cookie.set_path("/auth");
    cookie.set_max_age(cookie::time::Duration::seconds(TICKET_TTL_SECONDS));
    cookies::append(response.headers_mut(), &cookie);
    Ok(response)
}

/// The ticket of the browser signing up, while its provider is still on, and
/// that provider.
pub(crate) async fn ticket(
    state: &AppState,
    headers: &HeaderMap,
) -> Option<(OidcProvider, Ticket)> {
    let token = cookies::get(headers, TICKET_COOKIE).filter(|token| !token.is_empty())?;
    let stored: Option<String> = redis::cmd("GET")
        .arg(ticket_key(state, &token))
        .query_async(&mut state.redis_coordination.clone())
        .await
        .ok()
        .flatten();
    let ticket: Ticket = serde_json::from_str(&stored?).ok()?;
    let provider = state.instance.oidc.provider(&ticket.provider)?;
    Some((provider, ticket))
}

/// The ticket is used: what forgets it, and its cookie.
pub(super) async fn spend_ticket(state: &AppState, headers: &HeaderMap) -> cookie::Cookie<'static> {
    if let Some(token) = cookies::get(headers, TICKET_COOKIE) {
        let _: redis::RedisResult<()> = redis::cmd("DEL")
            .arg(ticket_key(state, &token))
            .query_async(&mut state.redis_coordination.clone())
            .await;
    }
    let mut cookie = cookies::expired(TICKET_COOKIE);
    cookie.set_path("/auth");
    cookie
}

/// The language picked on the account pages, or else the one the browser asks
/// for.
fn browser_locale(headers: &HeaderMap) -> Option<&'static str> {
    Locale::chosen(None, headers)
        .map(Locale::as_str)
        .or_else(|| {
            headers
                .get(header::ACCEPT_LANGUAGE)
                .and_then(|v| v.to_str().ok())
                .and_then(crate::i18n::languages::accept_language_locale)
        })
}

/// Keeps the browser's language as the user's, unless they have one: an
/// account made before sign-ups through the provider kept it has none, and its
/// mail would be in the instance's default language, whatever they read.
async fn record_locale(state: &AppState, user_id: i64, locale: &str) {
    if let Err(error) = sqlx::query!(
        "UPDATE users SET locale = $2, updated_at = now()
         WHERE id = $1 AND COALESCE(locale, '') = ''",
        user_id,
        locale,
    )
    .execute(&state.db)
    .await
    {
        tracing::warn!(%error, "could not record a user's language");
    }
}

/// `login_activities.create(authentication_method: :omniauth, provider:)`.
pub(super) async fn record_login(
    state: &AppState,
    provider: &str,
    user_id: i64,
    ip: Option<std::net::IpAddr>,
    user_agent: Option<&str>,
) {
    let result = sqlx::query!(
        r#"INSERT INTO login_activities
             (user_id, authentication_method, provider, success, ip, user_agent, created_at)
           VALUES ($1, 'omniauth', $2, true, $3::text::inet, $4, now())"#,
        user_id,
        provider,
        ip.map(|ip| ip.to_string()),
        user_agent.unwrap_or_default(),
    )
    .execute(&state.db)
    .await;
    if let Err(error) = result {
        tracing::warn!(%error, "could not record a sign-in");
    }
}

// ── The sign-in pages ──────────────────────────────────────────────────────────

/// What the sign-in pages show of the providers: a button for each, and
/// whether they are the only way in.
#[derive(Debug, Serialize)]
pub struct Buttons {
    pub providers: Vec<Button>,
    pub only: bool,
}

#[derive(Debug, Serialize)]
pub struct Button {
    /// Its segment of the path the button posts to, and its mark.
    pub id: String,
    pub name: String,
    pub label: String,
}

/// `key`'s text with the provider's name in it. Korean's `(으)로` follows a
/// name it can't know; Google and Apple both take `로`.
fn named(provider: &OidcProvider, locale: Locale, key: &'static str) -> String {
    let text = locale.t(key);
    let text = if matches!(provider.id.as_str(), "google" | "apple") {
        text.replace("(으)로", "로")
    } else {
        text.to_owned()
    };
    text.replace("%{provider}", &provider.name)
}

fn button(provider: &OidcProvider, locale: Locale, key: &'static str) -> Button {
    Button {
        label: named(provider, locale, key),
        id: provider.id.clone(),
        name: provider.name.clone(),
    }
}

/// The providers' buttons for a sign-in page, when any is set up.
pub fn buttons(instance: &crate::config::InstanceConfig, locale: Locale) -> Option<Buttons> {
    let providers = instance.oidc.active_providers();
    (!providers.is_empty()).then(|| Buttons {
        providers: providers
            .iter()
            .map(|provider| button(provider, locale, "sign_in_with"))
            .collect(),
        only: instance.oidc.only(),
    })
}

/// The buttons beside the sign-up form: the providers whose members sign up by
/// its rules.
pub(crate) fn sign_up_buttons(
    instance: &crate::config::InstanceConfig,
    locale: Locale,
) -> Vec<Button> {
    instance
        .oidc
        .active_providers()
        .iter()
        .filter(|provider| provider.follow_registrations)
        .map(|provider| button(provider, locale, "sign_up_with"))
        .collect()
}

/// What the sign-up form says to someone who comes from the provider.
pub(crate) fn signing_up_notice(
    provider: &OidcProvider,
    ticket: &Ticket,
    locale: Locale,
) -> String {
    match ticket.verified_email() {
        Some(email) => named(provider, locale, "signing_up_with_email").replace("%{email}", email),
        None => named(provider, locale, "signing_up_with"),
    }
}

/// The sign-in methods on the account page.
#[derive(Debug, Default, Serialize)]
pub(super) struct Links {
    /// Providers the user signs in through.
    linked: Vec<Linked>,
    /// Buttons to link the others.
    linkable: Vec<Button>,
    /// Whether the one provider left can go once there is a password.
    needs_password: bool,
}

#[derive(Debug, Serialize)]
struct Linked {
    id: String,
    line: String,
    /// What the button to disconnect it says to a screen reader, when it can
    /// be disconnected.
    disconnect: Option<String>,
}

/// Whether a user can still sign in without `provider`: through another of the
/// `active` providers they are `linked` to, or with a password. With `only`,
/// the providers say who is a member, so none is ever disconnected.
fn can_disconnect(
    provider: &str,
    linked: &[String],
    active: &[OidcProvider],
    has_password: bool,
    only: bool,
) -> bool {
    !only
        && (has_password
            || active
                .iter()
                .any(|other| other.id != provider && linked.contains(&other.id)))
}

/// The providers a user is linked to, and whether they have a password. The
/// user's row is locked, for a transaction, with `lock`.
async fn ways_in(
    connection: &mut sqlx::PgConnection,
    user_id: i64,
    lock: bool,
) -> sqlx::Result<(Vec<String>, bool)> {
    let has_password: bool = sqlx::query_scalar(if lock {
        "SELECT encrypted_password <> '' FROM users WHERE id = $1 FOR UPDATE"
    } else {
        "SELECT encrypted_password <> '' FROM users WHERE id = $1"
    })
    .bind(user_id)
    .fetch_one(&mut *connection)
    .await?;
    let linked = sqlx::query_scalar("SELECT provider FROM identities WHERE user_id = $1")
        .bind(user_id)
        .fetch_all(connection)
        .await?;
    Ok((linked, has_password))
}

pub(super) async fn links(state: &AppState, user_id: i64, locale: Locale) -> Links {
    let active = state.instance.oidc.active_providers();
    if active.is_empty() {
        return Links::default();
    }
    let ways = async {
        let mut connection = state.db.acquire().await?;
        ways_in(&mut connection, user_id, false).await
    };
    let (linked, has_password) = match ways.await {
        Ok(ways) => ways,
        Err(error) => {
            tracing::error!(%error, "could not look up a user's identities");
            return Links::default();
        }
    };
    let only = state.instance.oidc.only();
    let (with, without): (Vec<_>, Vec<_>) = active
        .iter()
        .partition(|provider| linked.contains(&provider.id));
    Links {
        needs_password: !only && !has_password && with.len() == 1,
        linked: with
            .into_iter()
            .map(|provider| Linked {
                id: provider.id.clone(),
                line: named(provider, locale, "signs_in_with"),
                disconnect: can_disconnect(&provider.id, &linked, &active, has_password, only)
                    .then(|| named(provider, locale, "disconnect_provider")),
            })
            .collect(),
        linkable: without
            .into_iter()
            .map(|provider| button(provider, locale, "link_provider"))
            .collect(),
    }
}

/// `POST /auth/auth/{provider}/disconnect`: the account page's button. Where
/// the user would be left with no way in, nothing changes, and the page they
/// go back to says what to do first.
pub async fn disconnect(
    state: AppState,
    Path(provider): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(provider) = state.instance.oidc.provider(&provider) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // The session cookie is `SameSite=Lax`, so another site's form has none.
    let Some(user_id) = super::signed_in_user(&headers, &state).await else {
        return super::to_sign_in();
    };
    match unlink_identity(&state, &provider.id, user_id).await {
        Ok(_) => Redirect::to("/account").into_response(),
        Err(error) => {
            tracing::error!(%error, "could not disconnect a provider");
            let locale = Locale::from_request(None, &headers);
            failure_page(&state, locale, Failure::Server).await
        }
    }
}

/// Takes the user's identity at `provider` away, unless it is their last way
/// in: whether it did. The lock has two at once see each other.
async fn unlink_identity(state: &AppState, provider: &str, user_id: i64) -> sqlx::Result<bool> {
    let mut tx = state.db.begin().await?;
    let (linked, has_password) = ways_in(&mut tx, user_id, true).await?;
    let oidc = &state.instance.oidc;
    let active = oidc.active_providers();
    if !can_disconnect(provider, &linked, &active, has_password, oidc.only()) {
        return Ok(false);
    }
    let deleted = sqlx::query("DELETE FROM identities WHERE user_id = $1 AND provider = $2")
        .bind(user_id)
        .bind(provider)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    Ok(deleted > 0)
}

async fn failure_page(state: &AppState, locale: Locale, failure: Failure) -> Response {
    let (status, message) = match failure {
        Failure::Provider => (StatusCode::BAD_GATEWAY, locale.t("oidc_provider_error")),
        Failure::Denied | Failure::Expired => (StatusCode::BAD_REQUEST, locale.t("oidc_failed")),
        Failure::Creation => (
            StatusCode::UNPROCESSABLE_ENTITY,
            locale.t("omniauth_user_creation_failure"),
        ),
        // Without passwords, there is no signing in to link it.
        Failure::EmailTaken if state.instance.oidc.only() => (
            StatusCode::UNPROCESSABLE_ENTITY,
            locale.t("omniauth_user_creation_failure"),
        ),
        Failure::EmailTaken => (
            StatusCode::UNPROCESSABLE_ENTITY,
            locale.t("oidc_email_taken"),
        ),
        Failure::OverAllowance => (StatusCode::FORBIDDEN, locale.t("oidc_over_allowance")),
        Failure::Unavailable => (StatusCode::FORBIDDEN, locale.t("oidc_unavailable")),
        Failure::Server => (StatusCode::INTERNAL_SERVER_ERROR, locale.t("err_server")),
    };
    let html = templates::page(
        state,
        "account_login.html",
        minijinja::context! {
            lang => locale.as_str(),
            domain => state.instance.local_domain.clone(),
            error => message,
            oidc => buttons(&state.instance, locale).map(minijinja::value::Serde),
            t_email => locale.t("email"),
            t_password => locale.t("password"),
            t_sign_in => locale.t("sign_in"),
            t_account => locale.t("account"),
            t_forgot_password => locale.t("forgot_password"),
        },
    )
    .await;
    (status, Html(html)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_from_uids_are_made_as_mastodon_makes_them() {
        assert_eq!(username_from_uid("alice@example.com"), "alice");
        assert_eq!(username_from_uid("my-site"), "mysite");
        assert_eq!(username_from_uid("Ünïcode_9"), "ncode_9");
        assert_eq!(username_from_uid(&"a".repeat(40)).len(), 30);
        assert_eq!(username_from_uid("@x"), "");
    }

    #[test]
    fn apples_client_secret_is_signed_with_the_key() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
        use p256::{
            ecdsa::{signature::Verifier as _, Signature, SigningKey, VerifyingKey},
            pkcs8::EncodePrivateKey as _,
        };
        let key = SigningKey::from_slice(&[7; 32]).unwrap();
        let pem = p256::SecretKey::from(&key)
            .to_pkcs8_pem(Default::default())
            .unwrap();
        let token = apple_client_secret("TEAM", "KEY", &pem, "space.eunha", 1_000).unwrap();
        let (input, signature) = token.rsplit_once('.').unwrap();
        let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(signature).unwrap()).unwrap();
        VerifyingKey::from(&key)
            .verify(input.as_bytes(), &signature)
            .unwrap();
        let part = |part: &str| -> serde_json::Value {
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(part).unwrap()).unwrap()
        };
        let (header, claims) = input.split_once('.').unwrap();
        assert_eq!(part(header)["kid"], "KEY");
        assert_eq!(part(claims)["iss"], "TEAM");
        assert_eq!(part(claims)["sub"], "space.eunha");
        assert_eq!(part(claims)["aud"], "https://appleid.apple.com");
        assert!(apple_client_secret("TEAM", "KEY", "not a key", "space.eunha", 0).is_err());
    }

    #[test]
    fn only_local_paths_are_returned_to() {
        assert_eq!(
            local_path("/oauth/authorize?x=1").as_deref(),
            Some("/oauth/authorize?x=1")
        );
        assert_eq!(local_path("//evil.example"), None);
        assert_eq!(local_path("https://evil.example"), None);
        assert_eq!(local_path("/\\evil.example"), None);
    }
}
