//! The middleware every request passes: its instance, its token, sign-in
//! tracking, caching headers, the default locale and the API's gates.
//!
//! Mastodon: app/controllers/api/base_controller.rb
//! Mastodon: app/controllers/concerns/user_tracking_concern.rb
//! Mastodon: app/controllers/concerns/api/caching_concern.rb
//! Mastodon: app/controllers/concerns/localized.rb
//! Mastodon: config/initializers/doorkeeper.rb

use axum::{
    extract::Request,
    middleware::Next,
    response::{IntoResponse as _, Response},
};
use tracing::Instrument as _;

use crate::{config::InstanceConfig, error::AppError, state::AppState};

/// Resolved instance config, injected into request extensions by [`resolve_instance`].
#[derive(Clone)]
pub struct ResolvedInstance(pub std::sync::Arc<InstanceConfig>);

/// Injects the instance config into every request's extensions, and runs the
/// request in its tenant's span, so that everything it logs — and every task it
/// spawns through [`crate::tenants::spawn`] — names the instance.
pub async fn resolve_instance(
    state: AppState,
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    req.extensions_mut()
        .insert(ResolvedInstance(state.instance.clone()));
    let span = crate::tenants::span(&state.instance.local_domain);
    Ok(next.run(req).instrument(span).await)
}

/// Resolved OAuth token + account, injected by [`authenticate`].
#[derive(Clone)]
pub struct AuthenticatedUser {
    pub account_id: i64,
    pub user_id: Option<i64>,
    pub token_id: i64,
    pub scopes: Vec<String>,
    pub application_id: Option<i64>,
    /// Where the user stands, for `require_user!`.
    pub standing: Standing,
    /// `users.disabled`, which the streaming server refuses outright.
    pub user_disabled: bool,
}

/// What `Api::BaseController#require_user!` asks of the user behind a token,
/// in the order it asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// `User#functional?`.
    Functional,
    /// No confirmed e-mail address.
    Unconfirmed,
    /// Awaiting approval.
    Pending,
    /// Confirmed and approved, but disabled, a memorial, moved, or missing
    /// the two-factor authentication its role requires.
    Disabled,
}

/// A valid token with no user behind it, from the client-credentials grant.
#[derive(Clone, Copy)]
pub struct AppToken;

/// A token whose account is suspended or deleting: `require_not_suspended!`
/// refuses every API request made with it.
#[derive(Clone, Copy)]
pub struct UnavailableAccount;

impl AuthenticatedUser {
    /// Returns `Err(AppError::Forbidden)` if the token does not cover `required`.
    ///
    /// Scope hierarchy:
    /// - `"read"` covers every `"read:*"` sub-scope.
    /// - `"write"` covers every `"write:*"` sub-scope.
    /// - `"follow"` covers all social-graph operations (read+write on follows/blocks/mutes).
    pub fn require_scope(&self, required: &str) -> crate::error::AppResult<()> {
        if self.has_scope(required) {
            Ok(())
        } else {
            Err(crate::error::AppError::ForbiddenScope)
        }
    }

    fn has_scope(&self, required: &str) -> bool {
        if self.scopes.iter().any(|s| s == required) {
            return true;
        }
        // Parent scope covers child: "read" → "read:*", "write" → "write:*",
        // and "admin:read" → "admin:read:*" (there is no bare "admin").
        if let Some((parent, _)) = required.rsplit_once(':') {
            if self.scopes.iter().any(|s| s == parent) {
                return true;
            }
        }
        // "follow" covers all social-graph operations (read + write on follows/blocks/mutes)
        matches!(
            required,
            "write:follows"
                | "write:blocks"
                | "write:mutes"
                | "read:follows"
                | "read:blocks"
                | "read:mutes"
        ) && self.scopes.iter().any(|s| s == "follow")
    }
}

/// Rails' default `X-Frame-Options: SAMEORIGIN`, and the same as a
/// Content-Security-Policy `frame-ancestors`, for the pages where someone
/// signs in or grants an application access: another site framing them
/// could have a visitor click through them unaware. A response that says
/// already who may frame it keeps its own answer.
pub async fn deny_framing(mut response: axum::response::Response) -> axum::response::Response {
    use axum::http::{header, HeaderValue};
    let headers = response.headers_mut();
    headers
        .entry(header::X_FRAME_OPTIONS)
        .or_insert(HeaderValue::from_static("SAMEORIGIN"));
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("frame-ancestors 'self'"),
        );
    }
    response
}

/// Bearer token authentication. Attaches `AuthenticatedUser` if a valid token
/// is present; passes through unauthenticated requests so endpoints can decide
/// whether auth is required.
pub async fn authenticate(state: AppState, req: Request, next: Next) -> Response {
    let (mut req, token) = extract_bearer(req).await;
    if let Some(token) = token {
        req.extensions_mut().insert(BearerToken(token.clone()));
        let found = sqlx::query!(
            r#"SELECT t.id, t.resource_owner_id, u.account_id AS "account_id?", t.application_id, t.scopes,
                      t.expires_in, t.created_at, t.revoked_at, t.last_used_at, u.id as "user_id?",
                      u.current_sign_in_at AS "current_sign_in_at?",
                      u.disabled as "disabled?", a.suspended_at AS "suspended_at?",
                      a.requested_deletion_at AS "requested_deletion_at?",
                      (u.confirmed_at IS NOT NULL) AS "confirmed?", u.approved AS "approved?",
                      (a.memorial OR a.moved_to_account_id IS NOT NULL
                       OR (COALESCE(r.require_2fa, false) AND NOT u.otp_required_for_login
                           AND NOT EXISTS (SELECT 1 FROM webauthn_credentials w WHERE w.user_id = u.id))
                      ) AS "restricted?"
               FROM oauth_access_tokens t
               LEFT JOIN users u ON u.id = t.resource_owner_id
               LEFT JOIN accounts a ON a.id = u.account_id
               LEFT JOIN user_roles r ON r.id = COALESCE(u.role_id, -99)
               WHERE t.token = $1"#,
            token
        )
        .fetch_optional(&state.db)
        .await;
        let found = match found {
            Ok(found) => found,
            // Going on without a user would answer 401, on which a client
            // forgets a token that is still good.
            Err(error) => {
                tracing::error!(%error, "could not look up a bearer token");
                return token_unknowable();
            }
        };
        if let Some(tok) = found {
            req.extensions_mut()
                .insert(crate::http::rate_limit::RequestToken {
                    id: tok.id,
                    user_id: tok.resource_owner_id,
                });
            let valid =
                tok.revoked_at.is_none() && token_not_expired(tok.created_at, tok.expires_in);
            // Mastodon's `Api::BaseController#require_not_suspended!`: an
            // unavailable account cannot act, but its tokens stay intact so
            // unsuspending restores access without a new sign-in.
            let account_unavailable =
                tok.suspended_at.is_some() || tok.requested_deletion_at.is_some();
            // A disabled user's tokens stay valid too: Mastodon refuses them
            // only where `require_user!` runs (see `require_user`).
            let standing = if tok.user_id.is_none() {
                Standing::Functional
            } else if !tok.confirmed.unwrap_or(false) {
                Standing::Unconfirmed
            } else if !tok.approved.unwrap_or(false) {
                Standing::Pending
            } else if tok.disabled.unwrap_or(false) || tok.restricted.unwrap_or(false) {
                Standing::Disabled
            } else {
                Standing::Functional
            };

            // `Api::AccessTokenTrackingConcern`: when the token was last used,
            // and from where, at most once a day.
            if valid
                && tok.last_used_at.is_none_or(|at| {
                    at < chrono::Utc::now().naive_utc() - chrono::Duration::hours(24)
                })
            {
                let ip = req
                    .extensions()
                    .get::<crate::http::remote_ip::ClientIp>()
                    .and_then(|c| c.0)
                    .map(|ip| ip.to_string());
                let _ = sqlx::query!(
                    "UPDATE oauth_access_tokens SET last_used_at = now(), last_used_ip = $1::text::inet WHERE id = $2",
                    ip,
                    tok.id,
                )
                .execute(&state.db)
                .await;
            }
            // `UserTrackingConcern#update_user_sign_in`, a before action of
            // every controller, the API's included: a user whose sign-in time
            // is a day old, or unset, is signed in again now.
            if let (true, Some(user_id)) = (valid, tok.user_id) {
                if tok
                    .current_sign_in_at
                    .is_none_or(|at| at < chrono::Utc::now().naive_utc() - SIGN_IN_UPDATE_FREQUENCY)
                {
                    update_sign_in(&state, user_id, false).await;
                }
            }
            if valid && account_unavailable {
                req.extensions_mut().insert(UnavailableAccount);
            } else if let (true, None) = (valid, tok.account_id) {
                req.extensions_mut().insert(AppToken);
            } else if let (true, Some(account_id)) = (valid, tok.account_id) {
                let user = AuthenticatedUser {
                    account_id,
                    user_id: tok.user_id,
                    token_id: tok.id,
                    scopes: tok
                        .scopes
                        .as_deref()
                        .unwrap_or("read")
                        .split(|c: char| c.is_whitespace() || c == ',')
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .collect(),
                    application_id: tok.application_id,
                    standing,
                    user_disabled: tok.disabled.unwrap_or(false),
                };
                req.extensions_mut().insert(user);
            }
        }
    }
    next.run(req).await
}

/// A request whose token could not be looked up, so that whether it is signed
/// in is not known.
fn token_unknowable() -> Response {
    (
        [(axum::http::header::RETRY_AFTER, "5")],
        AppError::ServiceUnavailable("Could not check your sign-in; try again shortly".into()),
    )
        .into_response()
}

/// `UserTrackingConcern::SIGN_IN_UPDATE_FREQUENCY`.
pub const SIGN_IN_UPDATE_FREQUENCY: chrono::Duration = chrono::Duration::hours(24);

/// `User#update_sign_in!(new_sign_in:)` and the `prepare_returning_user!` it
/// ends with: the sign-in time moves to now, the last one to what it was (or
/// now), the count goes up for a new sign-in, and a confirmed user counts
/// towards the day's logins (`ActivityTracker.record('activity:logins', id)`)
/// and, when the sign-in before this one was longer ago than
/// `User::ACTIVE_DURATION`, has the home feed regenerated
/// (`User#regenerate_feed!`, [`crate::feed::home::regenerate_feed`]).
pub async fn update_sign_in(state: &AppState, user_id: i64, new_sign_in: bool) {
    let row = match sqlx::query!(
        r#"UPDATE users SET last_sign_in_at = COALESCE(current_sign_in_at, now()),
                            current_sign_in_at = now(),
                            sign_in_count = sign_in_count + CASE WHEN $2 THEN 1 ELSE 0 END
           WHERE id = $1
           RETURNING account_id, confirmed_at IS NOT NULL AS "confirmed!",
                     last_sign_in_at < now() - make_interval(days => $3) AS "inactive!""#,
        user_id,
        new_sign_in,
        crate::feed::home::ACTIVE_DAYS,
    )
    .fetch_optional(&state.db)
    .await
    {
        Ok(Some(row)) if row.confirmed => row,
        Ok(_) => return,
        Err(error) => {
            tracing::warn!(user_id, %error, "could not record a sign-in");
            return;
        }
    };
    crate::monitoring::activity_tracker::record(
        state,
        crate::monitoring::activity_tracker::LOGINS,
        user_id,
    )
    .await;
    if row.inactive {
        crate::feed::home::regenerate_feed(state, row.account_id).await;
    }
}

/// Which of `Api::CachingConcern`'s caching a route's action asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ApiCaching {
    /// `cache_even_if_authenticated!`.
    EvenIfAuthenticated,
    /// `cache_if_unauthenticated!`.
    IfUnauthenticated,
}

/// The actions that call `cache_even_if_authenticated!` or
/// `cache_if_unauthenticated!`, by route. Only `GET`s do.
fn api_caching(path: &str) -> Option<ApiCaching> {
    use ApiCaching::*;
    Some(match path {
        "/api/v1/instance"
        | "/api/v2/instance"
        | "/api/v1/custom_emojis"
        | "/api/v1/peers/search"
        | "/api/v1/instance/activity"
        | "/api/v1/instance/extended_description"
        | "/api/v1/instance/languages"
        | "/api/v1/instance/peers"
        | "/api/v1/instance/privacy_policy"
        | "/api/v1/instance/rules"
        | "/api/v1/instance/terms_of_service"
        | "/api/v1/instance/terms_of_service/{date}"
        | "/api/v1/instance/translation_languages" => EvenIfAuthenticated,
        "/api/v1/accounts"
        | "/api/v1/accounts/{id}"
        | "/api/v1/accounts/lookup"
        | "/api/v1/accounts/{id}/followers"
        | "/api/v1/accounts/{id}/following"
        | "/api/v1/accounts/{id}/statuses"
        | "/api/v1/accounts/{id}/endorsements"
        | "/api/v1/accounts/{id}/collections"
        | "/api/v1/accounts/{id}/in_collections"
        | "/api/v1/collections/{id}"
        | "/api/v1/directory"
        | "/api/v1/polls/{id}"
        | "/api/v1/statuses"
        | "/api/v1/statuses/{id}"
        | "/api/v1/statuses/{id}/context"
        | "/api/v1/statuses/{id}/favourited_by"
        | "/api/v1/statuses/{id}/history"
        | "/api/v1/statuses/{id}/quotes"
        | "/api/v1/statuses/{id}/reblogged_by"
        | "/api/v1/tags/{name}"
        | "/api/v1/timelines/link"
        | "/api/v1/timelines/public"
        | "/api/v1/timelines/tag/{hashtag}"
        | "/api/v1/trends"
        | "/api/v1/trends/links"
        | "/api/v1/trends/statuses"
        | "/api/v1/trends/tags" => IfUnauthenticated,
        _ => return None,
    })
}

/// What an API response varies by, as each controller's `vary_by` says:
/// `Authorization` (`Api::BaseController`) unless the controller says
/// otherwise. `None` is `vary_by ''`, no `Vary` at all.
fn api_vary(
    path: &str,
    disallows_unauthenticated: bool,
    show_all_domain_blocks: bool,
) -> Option<&'static str> {
    match path {
        // `Api::V2::InstancesController`, and `Api::V1::InstancesController`
        // under it.
        "/api/v1/instance" | "/api/v2/instance" => None,
        // `vary_by '', if: -> { Setting.show_domain_blocks == 'all' }`.
        "/api/v1/instance/domain_blocks" => (!show_all_domain_blocks).then_some("Authorization"),
        // `Api::V1::Instances::BaseController`.
        p if p.starts_with("/api/v1/instance/") => None,
        "/api/v1/peers/search" => None,
        // `vary_by '', unless: :disallow_unauthenticated_api_access?`.
        "/api/v1/custom_emojis" => disallows_unauthenticated.then_some("Authorization"),
        "/api/v1/trends/statuses" | "/api/v1/trends/links" => {
            Some("Authorization, Accept-Language")
        }
        _ => Some("Authorization"),
    }
}

/// `ApplicationController#set_cache_control_defaults` and
/// `Api::CachingConcern`: an API response is `private, no-store` unless its
/// action says it may be cached — for five minutes whoever asked
/// (`cache_even_if_authenticated!`, not in limited federation mode), or for
/// fifteen seconds when nobody is signed in (`cache_if_unauthenticated!`),
/// either served stale for thirty seconds while revalidating and for a day
/// on error. It carries the controller's `Vary` ([`api_vary`]), and
/// `CacheConcern#enforce_cache_control!` makes one that varies by
/// `Authorization` `private, no-store` again when the request had one.
pub async fn api_cache_control(req: Request, next: Next) -> Response {
    use axum::http::{header, HeaderValue, Method};

    let Some(path) = req
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(|p| p.as_str().to_owned())
        .filter(|p| p.starts_with("/api/"))
    else {
        return next.run(req).await;
    };
    let state = req.extensions().get::<AppState>().cloned();
    let signed_in = req
        .extensions()
        .get::<AuthenticatedUser>()
        .is_some_and(|a| a.user_id.is_some());
    let authorization = req
        .headers()
        .get(header::AUTHORIZATION)
        .is_some_and(|v| !v.as_bytes().trim_ascii().is_empty());
    let mut caching = (req.method() == Method::GET)
        .then(|| api_caching(&path))
        .flatten();
    let disallows_unauthenticated = state
        .as_ref()
        .is_some_and(|s| s.instance.disallows_unauthenticated_api_access());
    let mut show_all_domain_blocks = false;
    if let Some(state) = &state {
        match path.as_str() {
            // `cache_even_if_authenticated! unless
            // disallow_unauthenticated_api_access?`.
            "/api/v1/custom_emojis" if disallows_unauthenticated => {
                caching = None;
            }
            // `DomainBlocksController#index`, by `show_domain_blocks`.
            "/api/v1/instance/domain_blocks" => {
                show_all_domain_blocks =
                    crate::settings::string(state, "show_domain_blocks").await == "all";
                if req.method() == Method::GET {
                    caching = Some(if show_all_domain_blocks {
                        ApiCaching::EvenIfAuthenticated
                    } else {
                        ApiCaching::IfUnauthenticated
                    });
                }
            }
            _ => {}
        }
    }
    let vary = api_vary(&path, disallows_unauthenticated, show_all_domain_blocks);
    let limited = state
        .as_ref()
        .is_some_and(|s| s.instance.limited_federation_mode);

    let mut response = next.run(req).await;
    if let Some(vary) = vary {
        if !response.headers().contains_key(header::VARY) {
            response
                .headers_mut()
                .insert(header::VARY, HeaderValue::from_static(vary));
        }
    }
    // `enforce_cache_control!`.
    if authorization && vary.is_some_and(|vary| vary.contains("Authorization")) {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        return response;
    }
    if response.headers().contains_key(header::CACHE_CONTROL) {
        return response;
    }
    let public = response.status().is_success()
        && match caching {
            Some(ApiCaching::EvenIfAuthenticated) => !limited,
            Some(ApiCaching::IfUnauthenticated) => !signed_in,
            None => false,
        };
    let value = match (public, caching) {
        (true, Some(ApiCaching::EvenIfAuthenticated)) => {
            "max-age=300, public, stale-while-revalidate=30, stale-if-error=86400"
        }
        (true, _) => "max-age=15, public, stale-while-revalidate=30, stale-if-error=86400",
        (false, _) => "private, no-store",
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    response
}

/// `Localized#requested_locale` with `FORCE_DEFAULT_LOCALE`: the browser's
/// `Accept-Language` is not asked, so a request names the instance's default
/// locale unless `lang` or the user's own locale says otherwise. Everything
/// that reads the header then reads the default in its place.
pub async fn force_default_locale(mut req: Request, next: Next) -> Response {
    let forced = req
        .extensions()
        .get::<AppState>()
        .filter(|state| state.instance.force_default_locale)
        .map(|state| state.instance.default_locale());
    if let Some(locale) = forced {
        req.headers_mut().insert(
            axum::http::header::ACCEPT_LANGUAGE,
            axum::http::HeaderValue::from_static(locale),
        );
    }
    next.run(req).await
}

/// The route that answered a request, as it is declared: put on the response
/// by [`record_route`], or [`Route::FALLBACK`] by the fallback that serves the
/// web app, for [`log_failures`] to name. A layer of the whole app runs before
/// the request is routed, so `MatchedPath` is not on the request it sees.
#[derive(Clone, Debug)]
pub struct Route(pub String);

impl Route {
    /// The web app's pages, and the JSON 404 under `/api/`: what no route claims.
    pub const FALLBACK: &'static str = "fallback";
    /// A response no route or fallback made: one that eunha's ActivityPub
    /// layer or a middleware answered.
    pub const UNROUTED: &'static str = "unrouted";
}

/// Put the route a request matched on its response, as a [`Route`]. Layered
/// with `route_layer`, so the route is known.
pub async fn record_route(req: Request, next: Next) -> Response {
    let route = req
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(|matched| matched.as_str().to_owned());
    let mut response = next.run(req).await;
    if let Some(route) = route {
        response.extensions_mut().insert(Route(route));
    }
    response
}

/// Log failed requests (4xx/5xx) with their method, path and status, and
/// report each server error (see [`crate::monitoring::error_reporting`]).
///
/// Never the body, nor the query string: a refused password grant, sign-up or
/// password reset carries the very credentials that were refused, and a
/// streaming URL can carry an access token.
pub async fn log_failures(req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    // For a refused delivery: the key it claimed to be signed with, which
    // names the sender when nothing else about the request can be trusted,
    // and the headers its signature covered as they arrived here. The request
    // is passed on untouched: a sender may have signed any header it sent.
    let inbox_post = method == axum::http::Method::POST && path.ends_with("/inbox");
    let key_id = inbox_post.then(|| claimed_key_id(req.headers())).flatten();
    let covered = inbox_post.then(|| covered_headers(req.headers()));

    let response = next.run(req).await;
    let status = response.status();

    if status.is_server_error() {
        // The route, `/api/v1/accounts/{id}`: what a report of a server error
        // names, where the path could name a member. This layer runs before
        // the request is routed, so the route comes back on the response.
        let route = response
            .extensions()
            .get::<Route>()
            .map_or(Route::UNROUTED, |route| route.0.as_str());
        // Reported, from inside the request's tenant span, so the report
        // says which instance and which route; `TraceLayer` only logs it.
        tracing::error!(
            method = %method,
            route = %route,
            status = %status,
            "{method} {route} answered {status}",
        );
    }
    if status.is_client_error() || status.is_server_error() {
        tracing::warn!(
            method = %method,
            path = %path,
            status = %status,
            "request failed",
        );
    }

    // Why an inbox refused a delivery is in the body ojak answers with, and
    // nowhere else; without it a peer that cannot reach us is only a count.
    if inbox_post && status.is_client_error() {
        let (parts, body) = response.into_parts();
        let bytes = axum::body::to_bytes(body, 4096).await.unwrap_or_default();
        let reason = body_text(&parts, &bytes);
        tracing::warn!(
            path = %path,
            status = %status,
            key_id = key_id.as_deref().unwrap_or(""),
            reason = %reason,
            covered = covered.as_deref().unwrap_or(""),
            "inbox refused a delivery",
        );
        return Response::from_parts(parts, axum::body::Body::from(bytes));
    }

    // A forwarded activity ojak could not establish is accepted and dropped,
    // as Mastodon drops it, with why in the body.
    if inbox_post && status == axum::http::StatusCode::ACCEPTED {
        let (parts, body) = response.into_parts();
        let bytes = axum::body::to_bytes(body, 4096).await.unwrap_or_default();
        if !bytes.is_empty() {
            tracing::debug!(
                path = %path,
                key_id = key_id.as_deref().unwrap_or(""),
                reason = %body_text(&parts, &bytes),
                "inbox dropped a delivery",
            );
        }
        return Response::from_parts(parts, axum::body::Body::from(bytes));
    }

    response
}

/// A response body as text: gzipped if the sender asked for it, and decoded
/// here for the log only.
fn body_text(parts: &axum::http::response::Parts, bytes: &[u8]) -> String {
    let gzip = parts
        .headers
        .get(axum::http::header::CONTENT_ENCODING)
        .is_some_and(|encoding| encoding == "gzip");
    if gzip {
        use std::io::Read as _;
        let mut text = String::new();
        let _ = flate2::read::GzDecoder::new(bytes).read_to_string(&mut text);
        text
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// The headers a request's draft HTTP signature covers, each with the value it
/// arrived with: what a signature that does not verify was made over, as far
/// as this end can tell. The signature itself is left out.
fn covered_headers(headers: &axum::http::HeaderMap) -> String {
    let Some(signature) = headers.get("signature").and_then(|v| v.to_str().ok()) else {
        return String::new();
    };
    let marker = "headers=\"";
    let Some(start) = signature.find(marker).map(|i| i + marker.len()) else {
        return String::new();
    };
    let Some(len) = signature[start..].find('"') else {
        return String::new();
    };
    signature[start..start + len]
        .split_whitespace()
        .map(|name| {
            let value = headers.get(name).and_then(|v| v.to_str().ok());
            let value = match value {
                Some(value) => value,
                None if name.starts_with('(') => "…",
                None => "<absent>",
            };
            format!("{name}: {value}")
        })
        .collect::<Vec<_>>()
        .join(" | ")
}

/// The `keyId` a request's HTTP signature names, in either scheme.
fn claimed_key_id(headers: &axum::http::HeaderMap) -> Option<String> {
    let field = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    // RFC 9421 names it in Signature-Input as keyid="…"; the draft in
    // Signature as keyId="…".
    let (value, marker) = match field("signature-input") {
        Some(input) => (input, "keyid=\""),
        None => (field("signature")?, "keyId=\""),
    };
    let start = value.find(marker)? + marker.len();
    let end = value[start..].find('"')?;
    Some(value[start..start + end].to_owned())
}

/// The token a request carried, as [`doorkeeper_token`] found it, put there
/// by [`authenticate`] whether or not it is any good: `doorkeeper_token`'s
/// string, for the endpoints that look it up themselves.
#[derive(Debug, Clone)]
pub struct BearerToken(pub String);

/// The `access_token` and `bearer_token` parameters of one of the places a
/// request carries parameters. `Some("")` is a parameter given blank, which
/// still shadows the other place's, as Rails merges them.
#[derive(Debug, Default, Clone)]
pub struct TokenParams {
    pub access_token: Option<String>,
    pub bearer_token: Option<String>,
}

impl TokenParams {
    /// Read from `key=value` pairs, the last of a repeated key winning, as
    /// Rack reads them.
    pub fn from_pairs<'a>(pairs: impl IntoIterator<Item = (&'a str, &'a str)>) -> Self {
        let mut params = Self::default();
        for (key, value) in pairs {
            match key {
                "access_token" => params.access_token = Some(value.to_owned()),
                "bearer_token" => params.bearer_token = Some(value.to_owned()),
                _ => {}
            }
        }
        params
    }

    /// From a query string.
    pub fn from_query(query: Option<&str>) -> Self {
        let pairs: Vec<(String, String)> = query
            .and_then(|q| serde_urlencoded::from_str(q).ok())
            .unwrap_or_default();
        Self::from_pairs(pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())))
    }

    /// From a JSON object's top-level strings.
    fn from_json(value: &serde_json::Value) -> Self {
        let text = |key: &str| value.get(key).and_then(|v| v.as_str()).map(str::to_owned);
        Self {
            access_token: text("access_token"),
            bearer_token: text("bearer_token"),
        }
    }
}

/// Ruby's `present?` of a string: not empty and not only whitespace.
fn present(value: Option<&str>) -> Option<&str> {
    value.filter(|v| !v.trim().is_empty())
}

/// `Doorkeeper::OAuth::Token.from_request` with Mastodon's (the default)
/// `access_token_methods`: the `Authorization: Bearer` header, then the
/// `access_token` parameter, then `bearer_token`, the query's winning over
/// the body's. Since Doorkeeper 5.9.7 (Mastodon 4.7.3) a request that sends
/// a token by more than one method — the header, the query and the body
/// each counting as one — carries none (RFC 6750 §2), even when the tokens
/// agree.
pub fn doorkeeper_token(
    authorization: Option<&str>,
    query: &TokenParams,
    body: &TokenParams,
) -> Option<String> {
    // `from_bearer_authorization`: `/^Bearer /i`, the rest of the header.
    let header = authorization
        .filter(|h| h.len() >= 7 && h.as_bytes()[..7].eq_ignore_ascii_case(b"bearer "))
        .and_then(|h| present(Some(&h[7..])));
    let used = usize::from(header.is_some())
        + [
            &query.access_token,
            &body.access_token,
            &query.bearer_token,
            &body.bearer_token,
        ]
        .iter()
        .filter(|v| present(v.as_deref()).is_some())
        .count();
    if used > 1 {
        return None;
    }
    let merged = |query: &Option<String>, body: &Option<String>| {
        present(query.as_deref().or(body.as_deref())).map(str::to_owned)
    };
    header
        .map(str::to_owned)
        .or_else(|| merged(&query.access_token, &body.access_token))
        .or_else(|| merged(&query.bearer_token, &body.bearer_token))
}

/// What a body Doorkeeper reads parameters from may be: a form or JSON, and
/// small enough to read twice. A multipart body (an upload) is not read for
/// a token.
const TOKEN_BODY_LIMIT: u64 = 1024 * 1024;

/// The request's token, as [`doorkeeper_token`] finds it, reading a form or
/// JSON body and putting it back for the handler.
async fn extract_bearer(req: Request) -> (Request, Option<String>) {
    let authorization = req
        .headers()
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    // The streaming API is Mastodon's other process, not Doorkeeper's: it
    // reads its own `access_token` (see `api::mastodon::streaming`), and
    // that must not count as an API request signing the user in.
    if req.uri().path().starts_with("/api/v1/streaming") {
        let token = authorization
            .as_deref()
            .and_then(|h| h.strip_prefix("Bearer "))
            .map(str::to_owned);
        return (req, token);
    }
    let query = TokenParams::from_query(req.uri().query());
    let content_type = req
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            v.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
        });
    let form = match content_type.as_deref() {
        Some("application/x-www-form-urlencoded") => Some(false),
        Some(ct) if ct == "application/json" || ct.ends_with("+json") => Some(true),
        _ => None,
    };
    let length = req
        .headers()
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let (req, body) = match (form, length) {
        (Some(json), Some(length)) if length > 0 && length <= TOKEN_BODY_LIMIT => {
            let (parts, body) = req.into_parts();
            let bytes = axum::body::to_bytes(body, TOKEN_BODY_LIMIT as usize)
                .await
                .unwrap_or_default();
            let params = if json {
                serde_json::from_slice::<serde_json::Value>(&bytes)
                    .map(|v| TokenParams::from_json(&v))
                    .unwrap_or_default()
            } else {
                let pairs: Vec<(String, String)> =
                    serde_urlencoded::from_bytes(&bytes).unwrap_or_default();
                TokenParams::from_pairs(pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            };
            (
                Request::from_parts(parts, axum::body::Body::from(bytes)),
                params,
            )
        }
        _ => (req, TokenParams::default()),
    };
    let token = doorkeeper_token(authorization.as_deref(), &query, &body);
    (req, token)
}

#[cfg(test)]
mod doorkeeper_token_tests {
    use super::{doorkeeper_token, TokenParams};

    fn params(access_token: Option<&str>, bearer_token: Option<&str>) -> TokenParams {
        TokenParams {
            access_token: access_token.map(str::to_owned),
            bearer_token: bearer_token.map(str::to_owned),
        }
    }

    #[test]
    fn one_method_gives_the_token() {
        let none = TokenParams::default();
        assert_eq!(
            doorkeeper_token(Some("Bearer abc"), &none, &none).as_deref(),
            Some("abc")
        );
        assert_eq!(
            doorkeeper_token(Some("bearer abc"), &none, &none).as_deref(),
            Some("abc")
        );
        assert_eq!(
            doorkeeper_token(None, &params(Some("abc"), None), &none).as_deref(),
            Some("abc")
        );
        assert_eq!(
            doorkeeper_token(None, &none, &params(None, Some("abc"))).as_deref(),
            Some("abc")
        );
        assert_eq!(doorkeeper_token(Some("Basic abc"), &none, &none), None);
        assert_eq!(doorkeeper_token(Some("Bearer  "), &none, &none), None);
    }

    #[test]
    fn more_than_one_method_gives_none() {
        let none = TokenParams::default();
        let abc = params(Some("abc"), None);
        assert_eq!(doorkeeper_token(Some("Bearer abc"), &abc, &none), None);
        assert_eq!(doorkeeper_token(Some("Bearer abc"), &none, &abc), None);
        assert_eq!(doorkeeper_token(None, &abc, &abc), None);
        assert_eq!(
            doorkeeper_token(None, &params(Some("abc"), Some("abc")), &none),
            None
        );
        // A blank parameter is not a method, but shadows the body's.
        assert_eq!(doorkeeper_token(None, &params(Some(""), None), &abc), None);
        assert_eq!(
            doorkeeper_token(Some("Bearer abc"), &params(Some(" "), None), &none).as_deref(),
            Some("abc")
        );
    }
}

fn token_not_expired(created_at: chrono::NaiveDateTime, expires_in: Option<i32>) -> bool {
    expires_in
        .map(|seconds| {
            created_at + chrono::Duration::seconds(seconds as i64) > chrono::Utc::now().naive_utc()
        })
        .unwrap_or(true)
}

/// `Api::BaseController`'s `require_functional!` (in limited federation mode),
/// `require_authenticated_user!` (when unauthenticated access is disallowed),
/// `require_not_suspended!` and `require_user!`, in that order, for the
/// Mastodon API routes. Layered with `route_layer`, so the route a request
/// matched is known.
pub async fn api_gates(req: Request, next: Next) -> Response {
    let Some(path) = req
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(|p| p.as_str().to_owned())
    else {
        return next.run(req).await;
    };
    if !path.starts_with("/api/") {
        return next.run(req).await;
    }
    let (limited, disallow) = req
        .extensions()
        .get::<AppState>()
        .map(|state| {
            (
                state.instance.limited_federation_mode,
                state.instance.disallows_unauthenticated_api_access(),
            )
        })
        .unwrap_or_default();
    let unavailable = req.extensions().get::<UnavailableAccount>().is_some();
    let auth = req
        .extensions()
        .get::<AuthenticatedUser>()
        .filter(|a| a.user_id.is_some());
    // `Api::V1::Accounts::CredentialsController#require_potential_user!`:
    // an app may ask after a user who cannot use the account yet.
    if auth.is_some() && allows_nonfunctional(req.method(), &path, req.uri().query()) {
        return next.run(req).await;
    }
    // `ApplicationController#require_functional!`, which `Api::BaseController`
    // skips unless in limited federation mode: a signed-in user who cannot
    // use the account is refused everywhere, as `require_user!` refuses them.
    if limited {
        if unavailable {
            return AppError::ForbiddenMsg("Your login is currently disabled".into())
                .into_response();
        }
        if let Some(auth) = auth.filter(|a| a.standing != Standing::Functional) {
            if let Err(error) = require_user(Some(auth)) {
                return error.into_response();
            }
        }
    }
    // `require_authenticated_user!`, run when `disallow_unauthenticated_api_access?`
    // by every controller that does not skip it. A token with no user behind
    // it is no authenticated user.
    if disallow
        && auth.is_none()
        && !unavailable
        && !open_without_user(req.method(), &path, limited)
    {
        return AppError::UnauthorizedMsg("This method requires an authenticated user".into())
            .into_response();
    }
    if unavailable {
        return AppError::ForbiddenMsg("Your login is currently disabled".into()).into_response();
    }
    if requires_user(req.method(), &path) {
        // Without a token, the route's own `doorkeeper_authorize!` answers.
        let auth = req.extensions().get::<AuthenticatedUser>();
        if auth.is_some() || req.extensions().get::<AppToken>().is_some() {
            // `require_user!` ends in `update_user_sign_in`, which
            // [`authenticate`] already ran for every authenticated request.
            if let Err(error) = require_user(auth) {
                return error.into_response();
            }
        }
    }
    next.run(req).await
}

/// Whether the controller behind a route skips `require_authenticated_user!`,
/// so that it stays open to a request with no user even when
/// `disallow_unauthenticated_api_access?`. Some skip it only outside limited
/// federation mode.
pub fn open_without_user(method: &axum::http::Method, path: &str, limited: bool) -> bool {
    use axum::http::Method;
    match path {
        // `Api::V2::InstancesController` and its v1 subclass, and eunha's
        // additions to what they say for its About page.
        "/api/v1/instance" | "/api/v2/instance" | "/api/eunha/v1/instance" => true,
        // `Api::OEmbedController`.
        "/api/oembed" => true,
        // `Api::V1::AppsController` and `Api::V1::AccountsController#create`.
        "/api/v1/apps" | "/api/v1/accounts" => method == Method::POST,
        // `Api::V1::Peers::SearchController`, unless in limited federation mode.
        "/api/v1/peers/search" => !limited,
        // `Api::V1::Instances::BaseController`, unless in limited federation mode.
        _ if path.starts_with("/api/v1/instance/") => !limited,
        _ => false,
    }
}

/// Whether this is `verify_credentials?allow_nonfunctional=true`.
fn allows_nonfunctional(method: &axum::http::Method, path: &str, query: Option<&str>) -> bool {
    method == axum::http::Method::GET
        && path == "/api/v1/accounts/verify_credentials"
        && query.is_some_and(|query| {
            url::form_urlencoded::parse(query.as_bytes()).any(|(key, value)| {
                key == "allow_nonfunctional"
                    && !matches!(
                        value.to_ascii_lowercase().as_str(),
                        "" | "0" | "f" | "false" | "off"
                    )
            })
        })
}

/// `Api::BaseController#require_user!`.
pub fn require_user(auth: Option<&AuthenticatedUser>) -> crate::error::AppResult<()> {
    let Some(auth) = auth.filter(|a| a.user_id.is_some()) else {
        return Err(AppError::Unprocessable(
            "This method requires an authenticated user".into(),
        ));
    };
    let refusal = match auth.standing {
        Standing::Functional => return Ok(()),
        Standing::Unconfirmed => "Your login is missing a confirmed e-mail address",
        Standing::Pending => "Your login is currently pending approval",
        Standing::Disabled => "Your login is currently disabled",
    };
    Err(AppError::ForbiddenMsg(refusal.into()))
}

/// Whether the Mastodon controller action behind a route runs
/// `require_user!`. The public and hashtag timelines run it only when their
/// feed is not public, which their handlers decide.
pub fn requires_user(method: &axum::http::Method, path: &str) -> bool {
    use axum::http::Method;
    let Some(rest) = path
        .strip_prefix("/api/v1/")
        .or_else(|| path.strip_prefix("/api/v2/"))
        .or_else(|| path.strip_prefix("/api/v1_alpha/"))
    else {
        return false;
    };
    let first = rest.split('/').next().unwrap_or("");
    // Controllers that run it for every action.
    if matches!(
        first,
        "announcements"
            | "async_refreshes"
            | "blocks"
            | "bookmarks"
            | "conversations"
            | "domain_blocks"
            | "donation_campaigns"
            | "endorsements"
            | "favourites"
            | "featured_tags"
            | "filters"
            | "follow_requests"
            | "followed_tags"
            | "lists"
            | "markers"
            | "media"
            | "mutes"
            | "notifications"
            | "preferences"
            | "push"
            | "reports"
            | "scheduled_statuses"
            | "suggestions"
    ) {
        return true;
    }
    match rest {
        "accounts/verify_credentials"
        | "accounts/update_credentials"
        | "accounts/search"
        | "accounts/relationships"
        | "accounts/familiar_followers"
        | "profile"
        | "profile/avatar"
        | "profile/header"
        | "timelines/home"
        | "timelines/list/{id}"
        | "polls/{id}/votes" => return true,
        // `Api::V1::StatusesController`: all but index and show.
        "statuses" => return method == Method::POST,
        "statuses/{id}" => return method != Method::GET,
        // `Api::V1::CollectionsController`: create, update and destroy.
        "collections" => return method == Method::POST,
        "collections/{id}" => return method != Method::GET,
        // `Api::V1::Statuses::QuotesController#revoke` (Mastodon 5.0.1).
        "statuses/{status_id}/quotes/{id}/revoke" => return true,
        _ => {}
    }
    if rest.starts_with("collections/") {
        // `Api::V1::CollectionItemsController`.
        return true;
    }
    if let Some(action) = rest.strip_prefix("statuses/{id}/") {
        return matches!(
            action,
            "favourite"
                | "unfavourite"
                | "reblog"
                | "unreblog"
                | "bookmark"
                | "unbookmark"
                | "pin"
                | "unpin"
                | "mute"
                | "unmute"
                | "translate"
                // `Api::V1::Statuses::InteractionPoliciesController`
                // (Mastodon 5.0.1).
                | "interaction_policy"
        );
    }
    if let Some(action) = rest.strip_prefix("accounts/{id}/") {
        // `Api::V1::AccountsController` but index, show and create, and the
        // per-account controllers that run it.
        return matches!(
            action,
            "follow"
                | "unfollow"
                | "remove_from_followers"
                | "block"
                | "unblock"
                | "mute"
                | "unmute"
                | "note"
                | "lists"
                | "identity_proofs"
                | "in_collections"
                | "endorse"
                | "unendorse"
                | "pin"
                | "unpin"
        );
    }
    // `Api::V1::TagsController` but show.
    if let Some(action) = rest.strip_prefix("tags/{name}/") {
        return matches!(action, "follow" | "unfollow" | "feature" | "unfeature");
    }
    false
}

#[cfg(test)]
mod claimed_key_tests {
    use super::claimed_key_id;
    use axum::http::HeaderMap;

    #[test]
    fn reads_the_key_either_scheme_names() {
        let mut draft = HeaderMap::new();
        draft.insert(
            "signature",
            r#"keyId="https://a.example/users/bob#main-key",algorithm="rsa-sha256",headers="(request-target) host date digest",signature="abc""#
                .parse()
                .unwrap(),
        );
        assert_eq!(
            claimed_key_id(&draft).as_deref(),
            Some("https://a.example/users/bob#main-key")
        );

        let mut rfc9421 = HeaderMap::new();
        rfc9421.insert(
            "signature-input",
            r#"sig1=("@method" "@target-uri");created=1;keyid="https://b.example/actor#key";alg="rsa-v1_5-sha256""#
                .parse()
                .unwrap(),
        );
        rfc9421.insert("signature", "sig1=:abc:".parse().unwrap());
        assert_eq!(
            claimed_key_id(&rfc9421).as_deref(),
            Some("https://b.example/actor#key")
        );

        assert_eq!(claimed_key_id(&HeaderMap::new()), None);
    }

    #[test]
    fn lists_what_the_signature_covered_as_it_arrived() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "signature",
            r#"keyId="https://a.example/@bob#main-key",algorithm="rsa-sha256",headers="(request-target) host date accept-encoding",signature="abc""#
                .parse()
                .unwrap(),
        );
        headers.insert("host", "seoul.earth".parse().unwrap());
        headers.insert("date", "Mon, 28 Sep 2026 10:00:00 GMT".parse().unwrap());
        assert_eq!(
            super::covered_headers(&headers),
            "(request-target): … | host: seoul.earth | date: Mon, 28 Sep 2026 10:00:00 GMT | accept-encoding: <absent>"
        );
        assert_eq!(super::covered_headers(&HeaderMap::new()), "");
    }
}

#[cfg(test)]
mod route_tests {
    use super::{record_route, Route};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        middleware::from_fn,
        response::IntoResponse,
        routing::get,
        Router,
    };
    use tower::ServiceExt;

    /// As `build_app` puts it together: routes behind another router's
    /// fallback, and a layer outside both that reads what came back.
    fn app() -> Router {
        let routes = Router::new()
            .route(
                "/things/{id}",
                get(|| async { StatusCode::INTERNAL_SERVER_ERROR }),
            )
            .route_layer(from_fn(record_route))
            .fallback(|| async {
                let mut response = StatusCode::INTERNAL_SERVER_ERROR.into_response();
                response
                    .extensions_mut()
                    .insert(Route(Route::FALLBACK.to_owned()));
                response
            });
        Router::new().fallback_service(routes)
    }

    async fn route_of(path: &str) -> Option<String> {
        let response = app()
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        response
            .extensions()
            .get::<Route>()
            .map(|route| route.0.clone())
    }

    #[tokio::test]
    async fn a_response_names_the_route_that_answered() {
        assert_eq!(route_of("/things/7").await.as_deref(), Some("/things/{id}"));
        assert_eq!(
            route_of("/elsewhere").await.as_deref(),
            Some(Route::FALLBACK)
        );
    }
}
