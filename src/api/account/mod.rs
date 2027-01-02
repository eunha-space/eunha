//! The server-rendered account pages: signing in and out, registering, setup,
//! the password, deleting the account and downloading a backup.
//!
//! Mastodon: app/controllers/auth/sessions_controller.rb
//! Mastodon: app/controllers/auth/registrations_controller.rb
//! Mastodon: app/controllers/auth/setup_controller.rb
//! Mastodon: app/controllers/settings/deletes_controller.rb
//! Mastodon: app/controllers/backups_controller.rb

use axum::{
    extract::{OriginalUri, Query},
    http::{header, HeaderMap, HeaderName, HeaderValue},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
    Form, Router,
};
use cookie::{time::Duration, Cookie};
use serde::Deserialize;

pub mod email_codes;
pub mod oidc;
pub mod password_reset;
pub mod sign_in;

use crate::{
    crypto::{hash_password, verify_password},
    http::{cookies, middleware::ResolvedInstance},
    i18n::locale::Locale,
    state::AppState,
    templates,
};

const COOKIE_NAME: &str = "account_session";
/// A year, as Mastodon's `_session_id` cookie lasts.
const COOKIE_MAX_AGE: Duration = Duration::days(365);

pub fn router() -> Router {
    Router::new()
        .route("/account", get(account_home))
        .route("/account/login", get(login_page).post(login_post))
        // Mastodon's own path to the sign-in form, which other servers'
        // pages, clients and old links send people to.
        .route("/auth/sign_in", get(mastodon_sign_in))
        .route("/auth", post(registration_post))
        .route(
            "/auth/setup",
            get(setup_page)
                .post(setup_post)
                .put(setup_post)
                .patch(setup_post),
        )
        .route("/account/logout", post(logout_post))
        .route(oidc::START_ROUTE, post(oidc::start))
        .route(
            oidc::CALLBACK_ROUTE,
            get(oidc::callback).post(oidc::posted_callback),
        )
        .route(oidc::DISCONNECT_ROUTE, post(oidc::disconnect))
        .route("/backups/{id}/download", get(backup_download))
        .route("/account/password", get(password_page).post(password_post))
        .route("/account/delete", get(delete_page).post(delete_post))
        .route(
            "/auth/sessions/security_key_options",
            post(sign_in::security_key_options),
        )
        .route("/auth/password/new", get(password_reset::new_page))
        .route(
            "/auth/password/code",
            get(email_codes::reset_form).post(email_codes::reset_post),
        )
        .route(
            "/auth/confirmation/code",
            get(email_codes::confirmation_form).post(email_codes::confirmation_post),
        )
        .route("/auth/setup/code", post(email_codes::setup_post))
        .route(
            "/auth/password",
            post(password_reset::request)
                .put(password_reset::update)
                .patch(password_reset::update),
        )
        .route(
            "/auth/password/edit",
            get(password_reset::edit_page).post(password_reset::update),
        )
        .route(
            "/auth/password/reset",
            axum::routing::put(password_reset::update),
        )
        .route_layer(axum::middleware::map_response(
            crate::http::middleware::deny_framing,
        ))
}

// ── Session lookup ─────────────────────────────────────────────────────────────

struct AccountSession {
    user_id: i64,
    username: String,
    /// `session_activations.id`, Mastodon's `current_session`.
    activation_id: i64,
}

type ClientIpExt = Option<axum::extract::Extension<crate::http::remote_ip::ClientIp>>;

fn client_addr(client_ip: ClientIpExt) -> Option<std::net::IpAddr> {
    client_ip.and_then(|axum::extract::Extension(c)| c.0)
}

/// The signed-in user behind the session cookie: Mastodon's
/// `SessionActivationRememberable` strategy and `after_fetch` hook.
async fn get_session(
    headers: &HeaderMap,
    state: &AppState,
    ip: Option<std::net::IpAddr>,
) -> Option<AccountSession> {
    let session_id = session_id(headers)?;
    let session = crate::auth::sessions::fetch(&state.db, &session_id, ip).await?;
    let row = sqlx::query!(
        r#"SELECT u.id as user_id, a.username
           FROM users u
           JOIN accounts a ON a.id = u.account_id
           WHERE u.id = $1
             AND (u.disabled = false
                  -- `mails_disabled?`: waiting to be reviewed, not frozen.
                  OR (u.confirmed_at IS NULL AND u.confirmation_sent_at IS NULL))
             AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
             AND a.domain IS NULL"#,
        session.user_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()??;

    Some(AccountSession {
        user_id: row.user_id,
        username: row.username,
        activation_id: session.id,
    })
}

/// The cookie that keeps this browser signed in.
fn session_cookie(token: &str) -> Cookie<'static> {
    let mut cookie = cookies::new(COOKIE_NAME, token);
    cookie.set_max_age(COOKIE_MAX_AGE);
    cookie
}

/// `Localized#requested_locale`, for no signed-in user, or
/// `I18n.default_locale`: the `lang` parameter, then `Accept-Language`, when
/// either names one of `I18n.available_locales`.
fn requested_locale(state: &AppState, query: Option<&str>, headers: &HeaderMap) -> &'static str {
    query_lang(query)
        .and_then(|lang| crate::i18n::languages::available_locale(&lang))
        .or_else(|| {
            accept_language(headers).and_then(crate::i18n::languages::accept_language_locale)
        })
        .unwrap_or_else(|| state.instance.default_locale())
}

/// The address's `lang`.
fn query_lang(query: Option<&str>) -> Option<String> {
    url::form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .find(|(key, _)| key == "lang")
        .map(|(_, lang)| lang.into_owned())
}

fn accept_language(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::ACCEPT_LANGUAGE)
        .and_then(|v| v.to_str().ok())
}

fn is_htmx(headers: &HeaderMap) -> bool {
    headers.get("HX-Request").and_then(|v| v.to_str().ok()) == Some("true")
}

// ── GET /account ───────────────────────────────────────────────────────────────

pub async fn account_home(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
) -> Response {
    let locale = Locale::from_request(None, &headers);

    let Some(session) = get_session(&headers, &state, client_addr(client_ip)).await else {
        return to_sign_in();
    };
    // `require_functional!`: an unconfirmed user is sent to confirm.
    if !user_confirmed(&state, session.user_id).await {
        return Redirect::to("/auth/setup").into_response();
    }

    let domain = instance.local_domain.to_owned();
    let notices = status_notices(&state, session.user_id, locale).await;
    let links = oidc::links(&state, session.user_id, locale).await;

    let html = templates::page(
        &state,
        "account_home.html",
        minijinja::context! {
            lang => locale.as_str(),
            lang_url => "/account",
            domain,
            username => session.username,
            notices,
            t_account => locale.t("account"),
            has_passwords => !state.instance.oidc.only(),
            links => minijinja::value::Serde(links),
            t_disconnect => locale.t("disconnect"),
            t_disconnect_needs_password => locale.t("disconnect_needs_password"),
            t_set_password => locale.t("set_password"),
            t_sign_in_methods => locale.t("sign_in_methods"),
            t_change_password => locale.t("change_password"),
            t_sign_out => locale.t("sign_out"),
            t_go_to_timeline => locale.t("go_to_timeline"),
            t_delete_account => locale.t("delete_account"),
        },
    )
    .await;
    Html(html).into_response()
}

/// The warnings at the head of Mastodon's account settings page
/// (*auth/registrations/_status*), where `require_functional!` sends a
/// confirmed user who may not use the account yet: one awaiting approval, or
/// one whose account redirects elsewhere. Without them, someone an app's
/// sign-in sent here would not know why.
async fn status_notices(state: &AppState, user_id: i64, locale: Locale) -> Vec<String> {
    let Ok(Some(standing)) =
        crate::auth::user_standing::UserStanding::of_user(&state.db, user_id).await
    else {
        return Vec::new();
    };
    if !standing.approved {
        return vec![locale.t("auth.status.pending").to_owned()];
    }
    if !standing.moved {
        return Vec::new();
    }
    // `Account#pretty_acct`: the username alone for a local account.
    let moved_to = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT target.username, target.domain
         FROM users u
         JOIN accounts a ON a.id = u.account_id
         JOIN accounts target ON target.id = a.moved_to_account_id
         WHERE u.id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    moved_to
        .map(|(username, domain)| {
            let acct = match domain {
                Some(domain) => format!("{username}@{domain}"),
                None => username,
            };
            vec![locale
                .t("auth.status.redirecting_to")
                .replace("%{acct}", &acct)]
        })
        .unwrap_or_default()
}

// ── GET /account/login ─────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct LoginQuery {
    /// Set by the account-deletion redirect to show Mastodon's `success_msg`.
    pub deleted: Option<String>,
    /// Set by the email-confirmation redirect: `1` once the account is live,
    /// `pending` when it still waits on an admin, `invalid` when the link had
    /// already been used or had expired. The sign-in form is what the person
    /// needs next in every one of those cases, so they all land here.
    pub confirmed: Option<String>,
    /// `1`: the password form, even with `only`, for staff
    /// (`oidc::password_allowed`), where `one_click` would go to the provider.
    pub password: Option<String>,
}

pub async fn login_page(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    headers: HeaderMap,
    OriginalUri(uri): OriginalUri,
    Query(query): Query<LoginQuery>,
) -> Response {
    let locale = Locale::from_request(None, &headers);
    let domain = instance.local_domain.to_owned();

    let (notice, error) = match query.confirmed.as_deref() {
        Some("1") => (locale.t("confirm_success"), ""),
        Some("pending") => (locale.t("pending_approval"), ""),
        Some("invalid") => ("", locale.t("confirm_invalid")),
        _ if query.deleted.as_deref() == Some("1") => (locale.t("delete_success"), ""),
        _ => ("", ""),
    };
    let password_form = query.password.as_deref() == Some("1");
    // `ONE_CLICK_SSO_LOGIN`: straight to the provider, unless there is
    // something to say first, or the password form was asked for.
    if let Some(provider) = instance
        .oidc
        .one_click()
        .filter(|_| notice.is_empty() && error.is_empty() && !password_form)
    {
        let return_to = stored_location(&headers);
        return oidc::begin(&state, &provider, locale, return_to, None, None).await;
    }

    let html = templates::page(
        &state,
        "account_login.html",
        minijinja::context! {
            lang => locale.as_str(),
            lang_url => crate::i18n::locale::switch_url(&uri.to_string()),
            domain,
            error,
            notice,
            password_form,
            oidc => oidc::buttons(&instance, locale).map(minijinja::value::Serde),
            t_email => locale.t("email"),
            t_password => locale.t("password"),
            t_sign_in => locale.t("sign_in"),
            t_account => locale.t("account"),
            t_forgot_password => locale.t("forgot_password"),
        },
    )
    .await;
    Html(html).into_response()
}

// ── POST /account/login ────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct LoginForm {
    pub email: Option<String>,
    pub password: Option<String>,
    #[serde(flatten)]
    pub step: sign_in::Submitted,
}

/// The sign-in form again, with `error`: the message alone for htmx, which
/// puts it in the form's message box.
async fn login_refused(
    state: &AppState,
    instance: &crate::config::InstanceConfig,
    locale: Locale,
    htmx: bool,
    error: &'static str,
) -> Response {
    if htmx {
        return Html(format!("<div class=\"error\">{error}</div>")).into_response();
    }
    let html = templates::page(
        state,
        "account_login.html",
        minijinja::context! {
            lang => locale.as_str(),
            domain => instance.local_domain.as_str(),
            error,
            // The form posted, so it stays.
            password_form => true,
            oidc => oidc::buttons(instance, locale).map(minijinja::value::Serde),
            t_email => locale.t("email"),
            t_password => locale.t("password"),
            t_sign_in => locale.t("sign_in"),
            t_account => locale.t("account"),
            t_forgot_password => locale.t("forgot_password"),
        },
    )
    .await;
    // Devise's `config.responder.error_status`, since 5.0.
    (axum::http::StatusCode::UNPROCESSABLE_ENTITY, Html(html)).into_response()
}

/// `Auth::SessionsController#create`: the password, then whatever
/// [`sign_in`] asks for, then a session.
pub async fn login_post(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Form(form): Form<LoginForm>,
) -> Response {
    let locale = Locale::from_request(None, &headers);
    let htmx = is_htmx(&headers);
    let ip = client_addr(client_ip);
    let user_agent = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok());

    let render_error = |error| login_refused(&state, &instance, locale, htmx, error);

    let step = if form.step.is_attempt() {
        sign_in::continue_attempt(
            &state,
            &form.step,
            sign_in::Continuation::Account,
            ip,
            user_agent,
        )
        .await
    } else {
        let email = form.email.as_deref().unwrap_or("").trim();
        let row = match sqlx::query!(
            r#"SELECT u.id, u.encrypted_password
               FROM users u
               JOIN accounts a ON a.id = u.account_id
               WHERE lower(u.email) = lower($1)
                 AND (u.disabled = false
                  -- `mails_disabled?`: waiting to be reviewed, not frozen.
                  OR (u.confirmed_at IS NULL AND u.confirmation_sent_at IS NULL))
                 AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                 AND a.domain IS NULL"#,
            email,
        )
        .fetch_optional(&state.db)
        .await
        {
            Ok(Some(r)) if !r.encrypted_password.is_empty() => r,
            _ => {
                crate::crypto::spend_password_check(form.password.as_deref().unwrap_or("")).await;
                return render_error(locale.t("invalid_credentials")).await;
            }
        };
        if verify_password(
            form.password.as_deref().unwrap_or(""),
            &row.encrypted_password,
        )
        .await
        .is_err()
        {
            crate::accounts::record_login(
                &state.db,
                row.id,
                ip,
                user_agent,
                "password",
                false,
                Some("invalid"),
            )
            .await;
            return render_error(locale.t("invalid_credentials")).await;
        }
        if !oidc::password_allowed(&state, row.id).await {
            return render_error(locale.t("password_sign_in_staff_only")).await;
        }
        sign_in::after_password(
            &state,
            row.id,
            sign_in::Continuation::Account,
            ip,
            user_agent,
        )
        .await
    };

    let user_id = match step {
        sign_in::Step::SignedIn(user_id, _) => user_id,
        sign_in::Step::Render(page) => {
            let page = sign_in::render(&state, locale, &page).await;
            if htmx {
                // The form swaps into a message box; the next step is a page.
                let mut h = HeaderMap::new();
                h.insert(
                    HeaderName::from_static("hx-retarget"),
                    HeaderValue::from_static("body"),
                );
                h.insert(
                    HeaderName::from_static("hx-reswap"),
                    HeaderValue::from_static("innerHTML"),
                );
                return (h, page).into_response();
            }
            return page;
        }
        sign_in::Step::Restart(_) => return render_error(locale.t("session_timeout")).await,
        sign_in::Step::Failed(_) => return render_error(locale.t("err_server")).await,
    };

    // `sign_in(user)`, and the session it activates.
    let session_id = match crate::auth::sessions::activate(&state.db, user_id, ip, user_agent).await
    {
        Ok(id) => id,
        Err(error) => {
            tracing::error!(%error, "could not activate a session");
            return render_error(locale.t("err_server")).await;
        }
    };

    // `after_sign_in_path_for`: where the browser was sent here from, when
    // it was, and the account page otherwise — unless the address is still
    // unconfirmed, where `require_functional!` sends the user on to
    // `auth/setup`.
    let stored = stored_location(&headers);
    let target = if user_confirmed(&state, user_id).await {
        stored.clone().unwrap_or_else(|| "/account".to_owned())
    } else {
        "/auth/setup".to_owned()
    };
    let mut h = HeaderMap::new();
    cookies::append(&mut h, &session_cookie(&session_id));
    if stored.is_some() {
        cookies::append(&mut h, &cookies::expired(RETURN_TO_COOKIE));
    }
    if htmx {
        if let Ok(value) = HeaderValue::from_str(&target) {
            h.insert(HeaderName::from_static("hx-redirect"), value);
        }
        return (h, "").into_response();
    }
    (h, Redirect::to(&target)).into_response()
}

// ── Stored location ───────────────────────────────────────────────────────────

/// Devise's `user_return_to`: the page a signed-out browser asked for, kept
/// until it has signed in.
const RETURN_TO_COOKIE: &str = "account_return_to";

/// This browser's session cookie.
pub(crate) fn session_id(headers: &HeaderMap) -> Option<String> {
    cookies::get(headers, COOKIE_NAME)
}

/// `current_user` for the OAuth pages: the user signed in on this browser.
pub(crate) async fn signed_in_user(headers: &HeaderMap, state: &AppState) -> Option<i64> {
    get_session(headers, state, None).await.map(|s| s.user_id)
}

/// `redirect_to(new_user_session_url)`, remembering `path` to come back to.
pub(crate) fn sign_in_redirect(path: &str) -> Response {
    redirect_to_sign_in(path)
}

/// The cookie that has signing in go on to `return_to`.
pub(crate) fn return_to_cookie(return_to: &str) -> Cookie<'static> {
    cookies::new(RETURN_TO_COOKIE, urlencoding::encode(return_to))
}

/// A `302` to `target`, with `return_to` kept as the page to come back to
/// (`store_location_for`).
pub(crate) fn redirect_storing_location(target: &str, return_to: &str) -> Response {
    let cookie = return_to_cookie(return_to).to_string();
    (
        axum::http::StatusCode::FOUND,
        [
            (header::LOCATION, target.to_owned()),
            (header::SET_COOKIE, cookie),
        ],
    )
        .into_response()
}

/// The stored location, if it is a path on this site.
pub(crate) fn stored_location(headers: &HeaderMap) -> Option<String> {
    let value = cookies::get(headers, RETURN_TO_COOKIE)?;
    let path = urlencoding::decode(&value).ok()?.into_owned();
    (path.starts_with('/') && !path.starts_with("//") && !path.contains('\\')).then_some(path)
}

/// `redirect_to(stored_location_for(:user) || default)`: the stored location is
/// used up.
pub(crate) fn redirect_to_stored_location(headers: &HeaderMap, default: &str) -> Response {
    let Some(stored) = stored_location(headers) else {
        return Redirect::to(default).into_response();
    };
    let mut response = Redirect::to(&stored).into_response();
    cookies::append(response.headers_mut(), &cookies::expired(RETURN_TO_COOKIE));
    response
}

/// `GET /auth/sign_in`, Devise's `new_user_session_path`: eunha's sign-in
/// form is at `/account/login`, so this sends the browser there, keeping the
/// query the form reads.
async fn mastodon_sign_in(uri: axum::http::Uri) -> Response {
    let location = match uri.query() {
        Some(query) if !query.is_empty() => format!("/account/login?{query}"),
        _ => "/account/login".to_owned(),
    };
    (
        axum::http::StatusCode::FOUND,
        [(header::LOCATION, location)],
    )
        .into_response()
}

/// The account pages' own redirect to the sign-in page when no one is signed
/// in: a `302`, as Rails' `redirect_to` answers, with nothing stored.
fn to_sign_in() -> Response {
    (
        axum::http::StatusCode::FOUND,
        [(header::LOCATION, "/account/login")],
    )
        .into_response()
}

/// `authenticate_user!` failing: Devise's failure app remembers the page
/// (`store_location_for`) and redirects to the sign-in page with a `302`.
fn redirect_to_sign_in(path: &str) -> Response {
    redirect_storing_location("/account/login", path)
}

// ── GET /backups/{id}/download ────────────────────────────────────────────────

/// `BackupsController#download`. `authenticate_user!` lets in any signed-in
/// user whose account is not a memorial (`active_for_authentication?`),
/// functional or not, so a suspended member can still take their archive
/// away. The archive is looked up among the user's own
/// (`current_user.backups.find`), and the browser is redirected to a link
/// to the file that works for `BACKUP_LINK_TIMEOUT`.
pub async fn backup_download(
    state: AppState,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    let session = match session_id(&headers) {
        Some(session_id) => {
            crate::auth::sessions::fetch(&state.db, &session_id, client_addr(client_ip)).await
        }
        None => None,
    };
    let account_id = match session {
        Some(session) => sqlx::query_scalar!(
            r#"SELECT u.account_id FROM users u JOIN accounts a ON a.id = u.account_id
               WHERE u.id = $1 AND a.domain IS NULL AND NOT a.memorial"#,
            session.user_id,
        )
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten(),
        None => None,
    };
    let Some(account_id) = account_id else {
        return redirect_to_sign_in(&format!("/backups/{id}/download"));
    };
    let Ok(backup_id) = id.parse::<i64>() else {
        return crate::error::AppError::NotFound.into_response();
    };
    match crate::portability::backup::download_url(&state, account_id, backup_id).await {
        Ok(url) => (axum::http::StatusCode::FOUND, [(header::LOCATION, url)]).into_response(),
        Err(error) => error.into_response(),
    }
}

// ── POST /account/logout ───────────────────────────────────────────────────────

#[derive(Debug, Default, Deserialize)]
struct LogoutForm {
    /// `destroy_user_session_path(continue: true)` from the authorization
    /// page: where to sign in again and come back to.
    #[serde(rename = "continue")]
    continue_to: Option<String>,
    /// The account the web client is signing out of, one of several its
    /// switcher may hold: the session ends only when it is that account's.
    account_id: Option<i64>,
}

/// `Warden::Manager.before_logout`: the session deactivated.
pub async fn logout_post(state: AppState, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    let form: LogoutForm = serde_urlencoded::from_bytes(&body).unwrap_or_default();

    if let Some(session_id) = session_id(&headers) {
        // Signing one account out of the web client's switcher leaves
        // another account's session alone; it is still signed in.
        if let Some(account_id) = form.account_id {
            let owner = sqlx::query_scalar!(
                r#"SELECT u.account_id FROM session_activations s
                   JOIN users u ON u.id = s.user_id
                   WHERE s.session_id = $1"#,
                session_id,
            )
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten();
            if owner.is_some_and(|owner| owner != account_id) {
                return ().into_response();
            }
        }
        if let Ok(tokens) = crate::auth::sessions::deactivate(&state.db, &session_id).await {
            crate::auth::sessions::kill_streams(&state, tokens).await;
        }
    }

    let signed_out = cookies::expired(COOKIE_NAME).to_string();
    // `Auth::SessionsController#destroy` with `continue`: signed out, and on
    // to sign in again for the page it came from — the authorization page,
    // which asks a signed-out browser to sign in.
    if let Some(path) = form
        .continue_to
        .filter(|p| p.starts_with("/oauth/authorize?") && !p.contains('\\'))
    {
        return (
            axum::http::StatusCode::FOUND,
            [(header::LOCATION, path), (header::SET_COOKIE, signed_out)],
        )
            .into_response();
    }

    if is_htmx(&headers) {
        // Client JS (hx-on::after-request) clears Elk IDB/localStorage and redirects.
        return ([(header::SET_COOKIE, signed_out)], "").into_response();
    }

    // Non-HTMX fallback: inline JS page.
    let html = r#"<!doctype html><html><head><meta charset="utf-8"></head><body><script>
Object.keys(localStorage).filter(k=>k.startsWith('elk-')).forEach(k=>localStorage.removeItem(k));
var r=indexedDB.open('keyval-store');
r.onsuccess=function(e){var t=e.target.result.transaction('keyval','readwrite');t.objectStore('keyval').delete('elk-users');t.oncomplete=go;t.onerror=go};
r.onerror=go;
function go(){location.replace('/')}
</script></body></html>"#;

    ([(header::SET_COOKIE, signed_out)], Html(html)).into_response()
}

// ── GET /account/password ──────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct PasswordQuery {
    pub ok: Option<String>,
    pub err: Option<String>,
    pub mismatch: Option<String>,
}

pub async fn password_page(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Query(query): Query<PasswordQuery>,
) -> Response {
    let locale = Locale::from_request(None, &headers);

    let Some(_session) = get_session(&headers, &state, client_addr(client_ip)).await else {
        return to_sign_in();
    };

    let domain = instance.local_domain.to_owned();
    let ok = query.ok.as_deref() == Some("1");
    let err = query.err.as_deref() == Some("1");
    let mismatch = query.mismatch.as_deref() == Some("1");

    let html = templates::page(
        &state,
        "account_password.html",
        minijinja::context! {
            lang => locale.as_str(),
            lang_url => "/account/password",
            domain,
            ok,
            err,
            mismatch,
            t_account => locale.t("account"),
            t_change_password => locale.t("change_password"),
            t_current_password => locale.t("current_password"),
            t_new_password => locale.t("new_password"),
            t_confirm_password => locale.t("confirm_new_password"),
            t_sign_out => locale.t("sign_out"),
            t_back_to_account => locale.t("back_to_account"),
            t_password_changed => locale.t("password_changed"),
            t_password_error => locale.t("password_error"),
            t_password_mismatch => locale.t("password_mismatch"),
        },
    )
    .await;
    Html(html).into_response()
}

// ── POST /account/password ─────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct PasswordForm {
    pub current_password: String,
    pub new_password: String,
    pub new_password_confirm: String,
}

pub async fn password_post(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(_instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Form(form): Form<PasswordForm>,
) -> Response {
    let locale = Locale::from_request(None, &headers);
    let htmx = is_htmx(&headers);

    macro_rules! err {
        ($msg:expr, $url:expr) => {{
            if htmx {
                return Html(format!("<div class=\"error\">{}</div>", $msg)).into_response();
            }
            return Redirect::to($url).into_response();
        }};
    }

    let Some(session) = get_session(&headers, &state, client_addr(client_ip)).await else {
        return to_sign_in();
    };

    if form.new_password != form.new_password_confirm {
        err!(
            locale.t("password_mismatch"),
            "/account/password?mismatch=1"
        );
    }

    // Devise's `password_length`, 8 to 72 characters.
    if crate::accounts::password_problem(&form.new_password, None).is_some() {
        err!(locale.t("password_error"), "/account/password?err=1");
    }

    let row = match sqlx::query!(
        "SELECT encrypted_password FROM users WHERE id = $1",
        session.user_id,
    )
    .fetch_one(&state.db)
    .await
    {
        Ok(r) => r,
        Err(_) => err!(locale.t("password_error"), "/account/password?err=1"),
    };

    if verify_password(&form.current_password, &row.encrypted_password)
        .await
        .is_err()
    {
        err!(locale.t("password_error"), "/account/password?err=1");
    }

    let new_hash = match hash_password(&form.new_password).await {
        Ok(h) => h,
        Err(_) => err!(locale.t("password_error"), "/account/password?err=1"),
    };

    match sqlx::query!(
        "UPDATE users SET encrypted_password = $1, updated_at = now() WHERE id = $2",
        new_hash,
        session.user_id,
    )
    .execute(&state.db)
    .await
    {
        Ok(_) => {
            // `Auth::RegistrationsController#update`: every other session
            // ends, and Devise's `password_change` mail goes out.
            match crate::auth::sessions::destroy_others(
                &state.db,
                session.user_id,
                Some(session.activation_id),
            )
            .await
            {
                Ok(tokens) => crate::auth::sessions::kill_streams(&state, tokens).await,
                Err(error) => tracing::warn!(%error, "could not end the other sessions"),
            }
            crate::accounts::notify_password_change(&state, session.user_id).await;
            if htmx {
                return Html(format!(
                    "<div class=\"success\">{}</div>",
                    locale.t("password_changed")
                ))
                .into_response();
            }
            Redirect::to("/account/password?ok=1").into_response()
        }
        Err(_) => err!(locale.t("password_error"), "/account/password?err=1"),
    }
}

// ── GET /account/delete ────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct DeleteQuery {
    pub err: Option<String>,
}

/// eunha's counterpart to Mastodon's `/settings/delete`.
pub async fn delete_page(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Query(query): Query<DeleteQuery>,
) -> Response {
    let locale = Locale::from_request(None, &headers);

    let Some(session) = get_session(&headers, &state, client_addr(client_ip)).await else {
        return to_sign_in();
    };

    // `require_not_suspended!`
    let account = match load_deletion_subject(&state, session.user_id).await {
        Some(a) if a.suspended => return Redirect::to("/account").into_response(),
        Some(a) => a,
        None => return to_sign_in(),
    };

    let html = templates::page(
        &state,
        "account_delete.html",
        minijinja::context! {
            lang => locale.as_str(),
            lang_url => "/account/delete",
            domain => instance.local_domain.to_owned(),
            err => query.err.as_deref() == Some("1"),
            has_password => !account.encrypted_password.is_empty(),
            confirmed_and_approved => account.confirmed_and_approved,
            contact_email => crate::settings::Snapshot::load(&state).await.site_contact_email(&instance),
            t_warning_email_change => locale.t("delete_warning_email_change"),
            t_warning_email_reconfirmation => locale.t("delete_warning_email_reconfirmation"),
            t_warning_email_contact => locale.t("delete_warning_email_contact"),
            t_warning_username_available => locale.t("delete_warning_username_available"),
            t_warning_more_details => locale.t("delete_warning_more_details"),
            t_privacy_policy => locale.t("privacy_policy"),
            t_delete_account => locale.t("delete_account"),
            t_warning_before => locale.t("delete_warning_before"),
            t_warning_irreversible => locale.t("delete_warning_irreversible"),
            t_warning_username_unavailable => locale.t("delete_warning_username_unavailable"),
            t_warning_data_removal => locale.t("delete_warning_data_removal"),
            username => account.username.clone(),
            t_title => locale.t("delete_title").replace("%{acct}", &format!("{}@{}", account.username, state.instance.local_domain)),
            t_confirm_password => locale.t("delete_confirm_password"),
            t_confirm_username => locale.t("delete_confirm_username"),
            t_confirm_username_hint => locale.t("delete_confirm_username_hint").split_once("%{username}").map(|(before, after)| [before, after]),
            t_challenge_not_passed => locale.t("delete_challenge_not_passed"),
            t_sign_out => locale.t("sign_out"),
            t_back_to_account => locale.t("back_to_account"),
        },
    )
    .await;
    Html(html).into_response()
}

struct DeletionSubject {
    account_id: i64,
    username: String,
    encrypted_password: String,
    suspended: bool,
    /// `current_user.confirmed? && current_user.approved?`, which decides
    /// which warnings the page shows.
    confirmed_and_approved: bool,
}

async fn load_deletion_subject(state: &AppState, user_id: i64) -> Option<DeletionSubject> {
    let row = sqlx::query!(
        r#"SELECT u.account_id, u.encrypted_password, a.username,
                  a.suspended_at, a.requested_deletion_at,
                  (u.confirmed_at IS NOT NULL AND u.approved) AS "confirmed_and_approved!"
           FROM users u JOIN accounts a ON a.id = u.account_id
           WHERE u.id = $1"#,
        user_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()??;
    Some(DeletionSubject {
        account_id: row.account_id,
        username: row.username,
        encrypted_password: row.encrypted_password,
        suspended: row.suspended_at.is_some() || row.requested_deletion_at.is_some(),
        confirmed_and_approved: row.confirmed_and_approved,
    })
}

// ── POST /account/delete ───────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct DeleteForm {
    pub password: Option<String>,
    pub username: Option<String>,
}

/// Port of `Settings::DeletesController#destroy`: pass the challenge, suspend
/// the account, purge it, and sign out.
pub async fn delete_post(
    state: AppState,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Form(form): Form<DeleteForm>,
) -> Response {
    let locale = Locale::from_request(None, &headers);
    let htmx = is_htmx(&headers);

    let Some(session) = get_session(&headers, &state, client_addr(client_ip)).await else {
        return to_sign_in();
    };
    let Some(account) = load_deletion_subject(&state, session.user_id).await else {
        return to_sign_in();
    };
    if account.suspended {
        return Redirect::to("/account").into_response();
    }

    // `challenge_passed?`
    let passed = crate::accounts::deletion::challenge_passed(
        &account.username,
        state.instance.web_domain(),
        &account.encrypted_password,
        form.username.as_deref().unwrap_or(""),
        form.password.as_deref().unwrap_or(""),
    )
    .await;
    if !passed {
        if htmx {
            return Html(format!(
                "<div class=\"error\">{}</div>",
                locale.t("delete_challenge_not_passed")
            ))
            .into_response();
        }
        return Redirect::to("/account/delete?err=1").into_response();
    }

    if let Err(e) = crate::accounts::deletion::mark_deleted(&state, account.account_id).await {
        tracing::error!(account_id = account.account_id, error = %e, "failed to mark account deleted");
        if htmx {
            return Html(format!(
                "<div class=\"error\">{}</div>",
                locale.t("err_server")
            ))
            .into_response();
        }
        return Redirect::to("/account/delete?err=1").into_response();
    }

    crate::accounts::deletion::call_later(
        &state,
        account.account_id,
        crate::accounts::deletion::Options::self_service(),
    )
    .await;

    // `sign_out`
    if let Some(session_id) = session_id(&headers) {
        if let Ok(tokens) = crate::auth::sessions::deactivate(&state.db, &session_id).await {
            crate::auth::sessions::kill_streams(&state, tokens).await;
        }
    }
    let mut h = HeaderMap::new();
    cookies::append(&mut h, &cookies::expired(COOKIE_NAME));
    if htmx {
        h.insert(
            HeaderName::from_static("hx-redirect"),
            HeaderValue::from_static("/account/login?deleted=1"),
        );
        return (h, Html(String::new())).into_response();
    }
    (h, Redirect::to("/account/login?deleted=1")).into_response()
}

// The instance invite tree now lives in the SPA (`/invite-tree`, backed by
// `GET /api/eunha/v1/invite_tree`); the old server-rendered `/account/invites`
// page was removed to avoid maintaining a second implementation.

// ── Sign-up and its confirmation ───────────────────────────────────────────────

/// Whether the user has confirmed their address.
pub(crate) async fn user_confirmed(state: &AppState, user_id: i64) -> bool {
    sqlx::query_scalar!(
        r#"SELECT confirmed_at IS NOT NULL AS "confirmed!" FROM users WHERE id = $1"#,
        user_id
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()
    .unwrap_or(false)
}

/// `POST /auth`: `Auth::RegistrationsController#create`. The user is saved
/// as a sign-up through the API saves it, signed in (Devise's `sign_up`, as
/// `active_for_authentication?` lets an unconfirmed user in), and sent to
/// `auth/setup` (`after_sign_up_path_for`) to wait for the link.
pub async fn registration_post(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    uri: axum::http::Uri,
    crate::http::extractors::Params(mut form): crate::http::extractors::Params<
        crate::api::mastodon::signup::ApiCreateAccountForm,
    >,
) -> Response {
    let ip = client_addr(client_ip);
    // `build_resource`: `resource.locale = I18n.locale`, whatever the form
    // says.
    form.locale = Some(requested_locale(&state, uri.query(), &headers).to_owned());
    let instance = crate::settings::Snapshot::load(&state)
        .await
        .amend(&instance);
    // Someone who came from a provider, which says who they are there.
    let external = if form.identity.is_some() {
        let Some(external) = oidc::ticket(&state, &headers).await else {
            let locale = Locale::from_request(None, &headers);
            return crate::error::AppError::Unprocessable(locale.t("oidc_failed").into())
                .into_response();
        };
        Some(external)
    } else {
        None
    };
    let ticket = external.as_ref().map(|(_, ticket)| ticket);
    let registered =
        match crate::api::mastodon::signup::register(&state, &instance, &form, ip, None, ticket)
            .await
        {
            Ok(registered) => registered,
            Err(error) => return error.into_response(),
        };
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    let session_id = match crate::auth::sessions::activate(
        &state.db,
        registered.user_id,
        ip,
        user_agent,
    )
    .await
    {
        Ok(id) => id,
        Err(error) => {
            tracing::error!(%error, "could not activate a session");
            return axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let mut h = HeaderMap::new();
    cookies::append(&mut h, &session_cookie(&session_id));
    // A language that came in the address alone, as from a link, holds on the
    // pages that follow, as one picked with the switcher does.
    if let Some(locale) = query_lang(uri.query()).and_then(|lang| Locale::parse(&lang)) {
        cookies::append(&mut h, &locale.cookie());
    }
    // `session[:created_by_app_id] = session.delete(:registration_app_id)`.
    use crate::api::mastodon::oauth::{CREATED_BY_APP_COOKIE, REGISTRATION_APP_COOKIE};
    if let Some(app_id) = cookies::get(&headers, REGISTRATION_APP_COOKIE) {
        cookies::append(&mut h, &cookies::new(CREATED_BY_APP_COOKIE, app_id));
        cookies::append(&mut h, &cookies::expired(REGISTRATION_APP_COOKIE));
    }
    // `after_sign_up_path_for`: back to the authorization page that sent
    // them, otherwise `auth/setup`.
    let authorizing =
        stored_location(&headers).filter(|path| path.starts_with("/oauth/authorize?"));
    if authorizing.is_some() {
        cookies::append(&mut h, &cookies::expired(RETURN_TO_COOKIE));
    }
    let mut target = authorizing.as_deref().unwrap_or("/auth/setup").to_owned();
    if let Some(ticket) = ticket {
        oidc::record_login(&state, &ticket.provider, registered.user_id, ip, user_agent).await;
        cookies::append(&mut h, &oidc::spend_ticket(&state, &headers).await);
        // Nothing to set up with an address the provider vouched for: where
        // the sign-in was going, or what the account waits for.
        if ticket.verified_email().is_some() {
            let approved: bool = sqlx::query_scalar("SELECT approved FROM users WHERE id = $1")
                .bind(registered.user_id)
                .fetch_one(&state.db)
                .await
                .unwrap_or(false);
            target = if approved {
                cookies::append(&mut h, &cookies::expired(RETURN_TO_COOKIE));
                ticket
                    .return_to
                    .clone()
                    .unwrap_or_else(|| "/start".to_owned())
            } else {
                "/account".to_owned()
            };
        }
    }
    let target = target.as_str();
    if is_htmx(&headers) {
        if let Ok(target) = HeaderValue::from_str(target) {
            h.insert(HeaderName::from_static("hx-redirect"), target);
        }
        return (h, "").into_response();
    }
    (h, Redirect::to(target)).into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct SetupQuery {
    pub sent: Option<String>,
    /// What a code typed on this page came to (`wrong` or `locked`), when it
    /// did not confirm the address.
    pub code: Option<String>,
}

/// `GET /auth/setup`: `Auth::SetupController#show`, for a signed-in user
/// still unconfirmed or awaiting approval: the address the link went to, and
/// a form to put it right and have the link sent again.
pub async fn setup_page(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Query(query): Query<SetupQuery>,
) -> Response {
    let locale = Locale::from_request(None, &headers);
    let error = match query.code.as_deref() {
        Some("locked") => Some(locale.t("code_locked").to_owned()),
        Some(_) => Some(locale.t("code_wrong").to_owned()),
        None => None,
    };
    render_setup(
        &state,
        &instance,
        client_ip,
        &headers,
        query.sent.as_deref() == Some("1"),
        error,
    )
    .await
}

async fn render_setup(
    state: &AppState,
    instance: &crate::config::InstanceConfig,
    client_ip: ClientIpExt,
    headers: &HeaderMap,
    sent: bool,
    error: Option<String>,
) -> Response {
    let locale = Locale::from_request(None, headers);
    // `authenticate_user!`.
    let Some(session) = get_session(headers, state, client_addr(client_ip)).await else {
        return redirect_to_sign_in("/auth/setup");
    };
    let Some(user) = sqlx::query!(
        r#"SELECT email, confirmed_at IS NOT NULL AS "confirmed!", approved,
                  (disabled AND confirmed_at IS NULL AND confirmation_sent_at IS NULL)
                  AS "mails_disabled!"
           FROM users WHERE id = $1"#,
        session.user_id
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten() else {
        return to_sign_in();
    };
    // `require_unconfirmed_or_pending!`.
    if user.confirmed && user.approved {
        return Redirect::to("/").into_response();
    }
    let html = templates::page(
        state,
        "auth_setup.html",
        minijinja::context! {
            lang => locale.as_str(),
            lang_url => "/auth/setup",
            domain => instance.local_domain.to_owned(),
            email => user.email.clone(),
            sent,
            error,
            // `mails_disabled?`: no link has gone out, and none will until
            // the application has been reviewed.
            email_hint => locale.t(if user.mails_disabled { "setup_email_hint_wait" } else { "setup_email_hint" }).replace("%{email}", &user.email),
            t_setup_title => locale.t(if user.mails_disabled { "setup_title_wait" } else { "setup_title" }),
            t_setup_sent => locale.t("setup_sent"),
            t_link_not_received => locale.t(if user.mails_disabled { "setup_wrong_email" } else { "setup_link_not_received" }),
            t_below_hint => locale.t(if user.mails_disabled { "setup_wrong_email_below_hint" } else { "setup_below_hint" }),
            t_email => locale.t("email"),
            t_resend_confirmation => locale.t(if user.mails_disabled { "setup_correct_email" } else { "resend_confirmation" }),
            t_sign_out => locale.t("sign_out"),
            // The code mailed beside the link (`crate::email::codes`), while
            // there is an address to confirm and a mail went to it.
            takes_code => !user.confirmed && !user.mails_disabled,
            t_setup_code_hint => locale.t("setup_code_hint"),
            t_code => locale.t("code"),
            t_confirm_code_button => locale.t("confirm_code_button"),
        },
    )
    .await;
    Html(html).into_response()
}

#[derive(Debug, Deserialize)]
pub struct SetupForm {
    pub email: String,
}

/// `PUT /auth/setup`: `Auth::SetupController#update`. The address is updated
/// without the password the settings ask for, as only a user not yet
/// confirmed may: Devise's reconfirmable holds a new one in
/// `unconfirmed_email`. Then the link goes out again
/// (`resend_confirmation_instructions unless @user.confirmed?`).
pub async fn setup_post(
    state: AppState,
    axum::extract::Extension(ResolvedInstance(instance)): axum::extract::Extension<
        ResolvedInstance,
    >,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Form(form): Form<SetupForm>,
) -> Response {
    let Some(session) = get_session(&headers, &state, client_addr(client_ip)).await else {
        return redirect_to_sign_in("/auth/setup");
    };
    let Some(user) = sqlx::query!(
        r#"SELECT email, confirmed_at IS NOT NULL AS "confirmed!", approved
           FROM users WHERE id = $1"#,
        session.user_id
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten() else {
        return to_sign_in();
    };
    if user.confirmed && user.approved {
        return Redirect::to("/").into_response();
    }
    let email = form.email.trim().to_lowercase();
    let mut mailed = false;
    if email != user.email {
        let problem = if !crate::accounts::valid_email(&email) {
            Some("E-mail address is invalid".to_owned())
        } else if sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM users WHERE lower(email) = $1 AND id <> $2) AS "e!""#,
            email,
            session.user_id,
        )
        .fetch_one(&state.db)
        .await
        .unwrap_or(true)
        {
            Some("E-mail address has already been taken".to_owned())
        } else if let Err(refusal) =
            crate::moderation::signup::check_email(&state, &email, user.confirmed).await
        {
            let (_, label, _, message) = refusal.detail();
            Some(format!("{label} {message}"))
        } else {
            None
        };
        if let Some(problem) = problem {
            return render_setup(&state, &instance, client_ip, &headers, false, Some(problem))
                .await;
        }
        if let Err(error) =
            crate::accounts::set_unconfirmed_email(&state.db, session.user_id, &email).await
        {
            tracing::error!(%error, "could not change the address awaiting confirmation");
            return axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        // `after_commit :send_reconfirmation_instructions`, for the address
        // `update` held back.
        if let Err(error) =
            crate::accounts::send_confirmation_instructions(&state, session.user_id).await
        {
            tracing::error!(error = %format!("{error:#}"), "could not send reconfirmation instructions");
        }
        mailed = true;
    }
    // Not again for an address just mailed, as Mastodon would: a second mail
    // carries a new code and leaves the first one's spent.
    if !user.confirmed && !mailed {
        if let Err(error) =
            crate::accounts::send_confirmation_instructions(&state, session.user_id).await
        {
            tracing::error!(error = %format!("{error:#}"), "could not resend confirmation instructions");
        }
    }
    Redirect::to("/auth/setup?sent=1").into_response()
}

/// Devise's `sign_in(user)` from a page outside this module, then on to
/// `target`, with `return_to` kept as the page to come back to after signing
/// in (`store_location_for`).
pub async fn sign_in_and_redirect(
    state: &AppState,
    user_id: i64,
    ip: Option<std::net::IpAddr>,
    user_agent: Option<&str>,
    target: &str,
    return_to: Option<&str>,
) -> Response {
    let session_id = match crate::auth::sessions::activate(&state.db, user_id, ip, user_agent).await
    {
        Ok(id) => id,
        Err(error) => {
            tracing::error!(%error, "could not activate a session");
            return axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let mut h = HeaderMap::new();
    cookies::append(&mut h, &session_cookie(&session_id));
    if let Some(path) = return_to {
        cookies::append(&mut h, &return_to_cookie(path));
    }
    // `redirect_to`, a `302`.
    if let Ok(location) = HeaderValue::from_str(target) {
        h.insert(header::LOCATION, location);
    }
    (axum::http::StatusCode::FOUND, h).into_response()
}
