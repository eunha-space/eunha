//! The pages that take a code mailed beside a link ([`crate::email_codes`]):
//! an account's confirmation, from `/auth/setup` while signed in or from
//! `/auth/confirmation/code` with the address, and a password reset, from the
//! page that asked for it or from `/auth/password/code`. A right code does
//! what following the link does.
//!
//! Mastodon: none

use axum::{
    extract::Form,
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
};
use serde::Deserialize;

use super::{client_addr, get_session, redirect_to_sign_in, ClientIpExt};
use crate::{
    email_codes::{self, Outcome, Purpose},
    locale::Locale,
    state::AppState,
};

fn locale(headers: &HeaderMap) -> Locale {
    Locale::from_request(None, headers)
}

/// A page with a form that takes a code.
pub(crate) struct CodePage<'a> {
    pub title: &'a str,
    pub hint: &'a str,
    pub notice: Option<&'a str>,
    pub error: Option<&'a str>,
    pub action: &'a str,
    pub hidden: Vec<(&'a str, String)>,
    /// Whether the form asks for the address too.
    pub ask_email: bool,
    pub email: &'a str,
    pub button: &'a str,
    pub footer: Option<(&'a str, &'a str)>,
}

pub(crate) async fn render(state: &AppState, locale: Locale, page: CodePage<'_>) -> Response {
    let (footer_href, footer_text) = page.footer.unzip();
    let hidden: Vec<[String; 2]> = page
        .hidden
        .into_iter()
        .map(|(name, value)| [name.to_owned(), value])
        .collect();
    let html = crate::templates::page(
        state,
        "email_code.html",
        minijinja::context! {
            lang => locale.as_str(),
            domain => &state.instance.local_domain,
            title => page.title,
            hint => page.hint,
            notice => page.notice,
            error => page.error,
            action => page.action,
            hidden,
            ask_email => page.ask_email,
            email => page.email,
            button => page.button,
            footer_href,
            footer_text,
            t_email => locale.t("email"),
            t_code => locale.t("code"),
        },
    )
    .await;
    Html(html).into_response()
}

/// What a wrong or held-back code is told.
fn refusal(locale: Locale, outcome: &Outcome) -> &'static str {
    match outcome {
        Outcome::Locked => locale.t("code_locked"),
        _ => locale.t("code_wrong"),
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct CodeForm {
    pub email: Option<String>,
    pub code: Option<String>,
}

// ── Confirming an address ─────────────────────────────────────────────────

async fn confirmation_page(
    state: &AppState,
    locale: Locale,
    email: &str,
    error: Option<&str>,
) -> Response {
    render(
        state,
        locale,
        CodePage {
            title: locale.t("confirm_code_title"),
            hint: locale.t("confirm_code_hint"),
            notice: None,
            error,
            action: "/auth/confirmation/code",
            hidden: Vec::new(),
            ask_email: true,
            email,
            button: locale.t("confirm_code_button"),
            footer: Some(("/account/login", locale.t("sign_in"))),
        },
    )
    .await
}

/// GET /auth/confirmation/code: the address and the code, for someone not
/// signed in here, such as one who signed up in an app.
pub async fn confirmation_form(state: AppState, headers: HeaderMap) -> Response {
    confirmation_page(&state, locale(&headers), "", None).await
}

/// Confirm the user a right code was for, as following the link would: only
/// while the address it was mailed to is still the one awaiting confirmation.
async fn confirm(
    state: &AppState,
    headers: &HeaderMap,
    outcome: Outcome,
) -> Result<Response, Outcome> {
    let Outcome::Good { subject_id, email } = outcome else {
        return Err(outcome);
    };
    let user: Option<(String, bool)> = sqlx::query_as(
        "SELECT lower(btrim(COALESCE(NULLIF(unconfirmed_email, ''), email))), confirmed_at IS NULL
           FROM users WHERE id = $1",
    )
    .bind(subject_id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    let Some((_, new_here)) = user.filter(|(awaiting, _)| *awaiting == email) else {
        return Err(Outcome::Wrong);
    };
    if let Err(e) = crate::accounts::confirm_user(state, subject_id, true).await {
        tracing::error!(error = %format!("{e:#}"), "could not confirm a user");
        return Ok(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    Ok(
        crate::api::mastodon::signup::after_confirmation(state, headers, subject_id, new_here)
            .await,
    )
}

/// POST /auth/confirmation/code
pub async fn confirmation_post(
    state: AppState,
    headers: HeaderMap,
    Form(form): Form<CodeForm>,
) -> Response {
    let locale = locale(&headers);
    let email = form.email.as_deref().unwrap_or("").trim().to_lowercase();
    let code = form.code.as_deref().unwrap_or("");
    let outcome =
        match email_codes::check_by_email(&state, Purpose::Confirmation, &email, code).await {
            Ok(outcome) => outcome,
            Err(error) => {
                tracing::error!(%error, "could not check a confirmation code");
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
        };
    match confirm(&state, &headers, outcome).await {
        Ok(response) => response,
        Err(outcome) => {
            confirmation_page(&state, locale, &email, Some(refusal(locale, &outcome))).await
        }
    }
}

/// POST /auth/setup/code: the code, from the page a signed-in user waits on
/// for their confirmation, which knows whose it is.
pub async fn setup_post(
    state: AppState,
    client_ip: ClientIpExt,
    headers: HeaderMap,
    Form(form): Form<CodeForm>,
) -> Response {
    let Some(session) = get_session(&headers, &state, client_addr(client_ip)).await else {
        return redirect_to_sign_in("/auth/setup");
    };
    let code = form.code.as_deref().unwrap_or("");
    let outcome =
        match email_codes::check(&state, Purpose::Confirmation, session.user_id, code).await {
            Ok(outcome) => outcome,
            Err(error) => {
                tracing::error!(%error, "could not check a confirmation code");
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
        };
    match confirm(&state, &headers, outcome).await {
        Ok(response) => response,
        Err(Outcome::Locked) => Redirect::to("/auth/setup?code=locked").into_response(),
        Err(_) => Redirect::to("/auth/setup?code=wrong").into_response(),
    }
}

// ── Resetting a password ──────────────────────────────────────────────────

/// The form for the code a reset mailed. With `email`, the address is carried
/// rather than asked for again: the answer to asking for a reset, which looks
/// the same whether or not the address has an account.
pub(crate) async fn reset_page(
    state: &AppState,
    locale: Locale,
    email: Option<&str>,
    notice: Option<&str>,
    error: Option<&str>,
) -> Response {
    render(
        state,
        locale,
        CodePage {
            title: locale.t("reset_code_title"),
            hint: locale.t(if email.is_some() {
                "reset_code_sent_hint"
            } else {
                "reset_code_hint"
            }),
            notice,
            error,
            action: "/auth/password/code",
            hidden: email
                .map(|e| vec![("email", e.to_owned())])
                .unwrap_or_default(),
            ask_email: email.is_none(),
            email: "",
            button: locale.t("continue"),
            footer: Some(("/account/login", locale.t("sign_in"))),
        },
    )
    .await
}

/// GET /auth/password/code
pub async fn reset_form(state: AppState, headers: HeaderMap) -> Response {
    reset_page(&state, locale(&headers), None, None, None).await
}

/// The user a right reset code was for, while the address it was mailed to is
/// still theirs and a password may still be set (as [`super::password_reset`]
/// holds a mailed token to).
async fn reset_user(state: &AppState, outcome: Outcome) -> Result<i64, Outcome> {
    let Outcome::Good { subject_id, email } = outcome else {
        return Err(outcome);
    };
    let current: Option<String> = sqlx::query_scalar(
        "SELECT lower(btrim(email)) FROM users WHERE id = $1 AND encrypted_password <> ''",
    )
    .bind(subject_id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    if current.as_deref() != Some(email.as_str())
        || !crate::api::account::oidc::password_allowed(state, subject_id).await
    {
        return Err(Outcome::Wrong);
    }
    Ok(subject_id)
}

/// POST /auth/password/code: a right code is exchanged for a reset token, as
/// the mailed link carries, and the new password form that takes it.
pub async fn reset_post(
    state: AppState,
    headers: HeaderMap,
    Form(form): Form<CodeForm>,
) -> Response {
    let locale = locale(&headers);
    let html = super::password_reset::wants_html(&headers);
    let email = form.email.as_deref().unwrap_or("").trim().to_lowercase();
    let code = form.code.as_deref().unwrap_or("");
    let outcome =
        match email_codes::check_by_email(&state, Purpose::PasswordReset, &email, code).await {
            Ok(outcome) => outcome,
            Err(error) => {
                tracing::error!(%error, "could not check a password reset code");
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
        };
    let user_id = match reset_user(&state, outcome).await {
        Ok(user_id) => user_id,
        Err(outcome) if html => {
            return reset_page(
                &state,
                locale,
                Some(&email),
                None,
                Some(refusal(locale, &outcome)),
            )
            .await
        }
        Err(outcome) => {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                axum::Json(serde_json::json!({ "error": refusal(Locale::En, &outcome) })),
            )
                .into_response()
        }
    };
    let token = match crate::accounts::set_reset_password_token(&state, user_id).await {
        Ok(token) => token,
        Err(error) => {
            tracing::error!(%error, "could not set a reset password token");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    if html {
        super::password_reset::edit_form(&state, locale, &token).await
    } else {
        axum::Json(serde_json::json!({ "reset_password_token": token })).into_response()
    }
}
