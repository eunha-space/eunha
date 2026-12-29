//! Where a visitor who is not signed in is sent for a remote account's, post's
//! or collection's page: `/redirect/…`, which names the page on its own
//! server. Remote content is then not published under this instance's domain.
//!
//! Mastodon answers the page itself with a redirect. The server here does not
//! know who is reading, because the web app keeps its token to itself, so the
//! page says in its head where a visitor goes ([`head`]), and the web app goes
//! there, before it draws anything, when nobody is signed in
//! (*frontend/src/main.tsx*).
//!
//! Mastodon: app/lib/permalink_redirector.rb
//! Mastodon: app/controllers/redirect/base_controller.rb
//! Mastodon: app/controllers/redirect/accounts_controller.rb
//! Mastodon: app/controllers/redirect/statuses_controller.rb
//! Mastodon: app/controllers/redirect/collections_controller.rb
//! Mastodon: app/views/redirects/show.html.haml

use axum::{
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    response::{Html, IntoResponse, Response},
};

use super::escape_html_attribute;
use crate::{i18n::locale::Locale, state::AppState};

/// What a path names on another server.
pub struct Original {
    kind: &'static str,
    id: i64,
    /// Its page there.
    url: String,
}

/// What `PermalinkRedirector#object` makes of a path.
pub enum Named {
    /// The path is not of a remote account, post or collection.
    Nothing,
    /// It has a remote account's handle, and names nothing known.
    Missing,
    Found(Original),
}

type Row = (i64, Option<String>, String);

/// `ActivityPub::TagManager#url_for`, or else `#uri_for`, which only a page a
/// browser can open is taken from.
fn original(kind: &'static str, (id, url, uri): Row) -> Option<Original> {
    let url = url
        .into_iter()
        .chain([uri])
        .find(|url| url.starts_with("https://") || url.starts_with("http://"))?;
    Some(Original { kind, id, url })
}

/// What `path`, without its leading slash, names.
pub async fn named(state: &AppState, path: &str) -> Named {
    let mut segments = path.split('/');
    let first = segments.next().unwrap_or_default();
    let second = segments.next().filter(|segment| !segment.is_empty());
    let id = second
        .filter(|segment| segment.bytes().all(|b| b.is_ascii_digit()))
        .map(|segment| segment.parse::<i64>().unwrap_or(-1));

    let (kind, found) = if first == "collections" {
        let Some(id) = id else {
            return Named::Nothing;
        };
        ("collections", collection(state, id).await)
    } else {
        let handle = first
            .strip_prefix('@')
            .and_then(|handle| handle.split_once('@'));
        let Some((username, domain)) = handle else {
            return Named::Nothing;
        };
        match id {
            // `at_username_status_request?`.
            Some(id) => ("statuses", status(state, id, false).await),
            // `Account.find_remote`, ignoring case; a local account is no
            // answer.
            None => (
                "accounts",
                sqlx::query_as(
                    "SELECT id, url, uri FROM accounts
                      WHERE lower(username) = lower($1) AND lower(domain) = lower($2)
                        AND suspended_at IS NULL
                      LIMIT 1",
                )
                .bind(username)
                .bind(domain.split('@').next().unwrap_or_default())
                .fetch_optional(&state.db)
                .await,
            ),
        }
    };
    match found {
        Ok(Some(row)) => original(kind, row).map_or(Named::Nothing, Named::Found),
        Ok(None) if kind != "collections" => Named::Missing,
        Ok(None) => Named::Nothing,
        Err(error) => {
            tracing::warn!(%error, path, "could not look up what a page names");
            Named::Nothing
        }
    }
}

/// A public or unlisted remote post; with `suspended`, a suspended account's too.
async fn status(state: &AppState, id: i64, suspended: bool) -> sqlx::Result<Option<Row>> {
    sqlx::query_as(
        "SELECT s.id, s.url, s.uri FROM statuses s JOIN accounts a ON a.id = s.account_id
          WHERE s.id = $1 AND s.deleted_at IS NULL AND s.visibility IN (0, 1)
            AND s.local IS NOT TRUE AND s.uri IS NOT NULL AND a.domain IS NOT NULL
            AND ($2 OR a.suspended_at IS NULL)",
    )
    .bind(id)
    .bind(suspended)
    .fetch_optional(&state.db)
    .await
}

/// A remote collection, of an account that is not suspended.
async fn collection(state: &AppState, id: i64) -> sqlx::Result<Option<Row>> {
    sqlx::query_as(
        "SELECT c.id, c.url, c.uri FROM collections c JOIN accounts a ON a.id = c.account_id
          WHERE c.id = $1 AND c.local IS NOT TRUE AND c.uri IS NOT NULL
            AND a.suspended_at IS NULL",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await
}

/// What the page of something remote adds to its head: where a visitor goes,
/// for the web app and for a browser that runs no script, and for a crawler,
/// that the page is the original's and not one to list.
pub fn head(original: &Original) -> String {
    let to = format!("/redirect/{}/{}", original.kind, original.id);
    format!(
        concat!(
            r#"<meta name="visitors-go-to" content="{to}" />"#,
            r#"<noscript><meta http-equiv="refresh" content="0;url={to}" /></noscript>"#,
            r#"<meta name="robots" content="noindex, noarchive" />"#,
            r#"<link rel="canonical" href="{url}" />"#,
        ),
        to = to,
        url = escape_html_attribute(&original.url),
    )
}

/// `Redirect::BaseController#show`, for `/redirect/{accounts,statuses,collections}/:id`:
/// the page that says the visitor is leaving and links the original.
/// `None` where there is nothing remote to go to.
pub async fn page(
    state: &AppState,
    uri: &Uri,
    headers: &HeaderMap,
    rest: &str,
) -> crate::error::AppResult<Option<Response>> {
    let Some((kind, id)) = rest.split_once('/') else {
        return Ok(None);
    };
    let Ok(id) = id.parse::<i64>() else {
        return Ok(None);
    };
    let found = match kind {
        "accounts" => {
            sqlx::query_as("SELECT id, url, uri FROM accounts WHERE id = $1 AND domain IS NOT NULL")
                .bind(id)
                .fetch_optional(&state.db)
                .await?
                .and_then(|row| original("accounts", row))
        }
        "statuses" => status(state, id, true)
            .await?
            .and_then(|row| original("statuses", row)),
        "collections" => collection(state, id)
            .await?
            .and_then(|row| original("collections", row)),
        _ => None,
    };
    let Some(original) = found else {
        return Ok(None);
    };
    let lang = super::query_param(uri.query(), "lang");
    let locale = Locale::from_request(lang.as_deref(), headers);
    let domain = &state.urls.web_domain;
    let html = crate::templates::page(
        state,
        "redirect.html",
        minijinja::context! {
            lang => locale.as_str(),
            lang_url => uri.path(),
            domain,
            title => locale.t("redirects.title").replace("%{instance}", domain),
            prompt => locale.t("redirects.prompt"),
            url => original.url,
        },
    )
    .await;
    Ok(Some(
        (
            StatusCode::OK,
            [(
                header::VARY,
                HeaderValue::from_static("Accept-Language, Cookie"),
            )],
            Html(html),
        )
            .into_response(),
    ))
}
