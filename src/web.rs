//! eunha's web frontend, and the pages served beside it.
//!
//! Mastodon: app/controllers/custom_css_controller.rb
//! Mastodon: app/controllers/robots_controller.rb
//! Mastodon: app/controllers/concerns/web_app_controller_concern.rb
//! Mastodon: app/views/layouts/application.html.haml
//! Mastodon: app/controllers/remote_accounts_controller.rb
//! Mastodon: app/controllers/health_controller.rb
//! Mastodon: app/controllers/intents_controller.rb
//! Mastodon: app/controllers/directory_controller.rb
//! Mastodon: app/controllers/manifests_controller.rb
//! Mastodon: app/serializers/manifest_serializer.rb
//! Mastodon: app/controllers/remote_interaction_helper_controller.rb
//! Mastodon: app/views/remote_interaction_helper/index.html.haml

mod assets;
pub mod pages;
mod redirect;
pub mod rss;

/// Serves eunha's own web frontend: a React Router (Vite) single-page app that
/// is a first-party client of the Mastodon Client-to-Server (C2S) REST API.
///
/// The built SPA lives in `frontend/dist`. Static assets (hashed JS/CSS, fonts,
/// images, manifest, etc.) are served directly; every other path falls back to
/// `index.html` so the client-side router can take over.
use axum::{
    http::{header, HeaderMap, HeaderValue, StatusCode, Uri},
    response::{Html, IntoResponse, Response},
};

use crate::state::AppState;

const DIST: &str = "frontend/dist";

/// The built SPA carried in the executable, sorted by path. A build from the
/// crates.io package or with `EUNHA_EMBED_FRONTEND=1`, as CI's release and
/// download builds are, fills it (see *build.rs*), so the executable serves the
/// web frontend with nothing beside it; any other build in the repository
/// leaves it empty. A *frontend/dist* on disk always comes first.
static EMBEDDED_DIST: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/frontend_dist.rs"));

static AVATAR_MISSING: &[u8] = include_bytes!("../assets/avatar_missing.png");
static HEADER_MISSING: &[u8] = include_bytes!("../assets/header_missing.png");

fn missing_picture(bytes: &'static [u8]) -> Response {
    with_cache(
        ([(header::CONTENT_TYPE, "image/png")], bytes).into_response(),
        "public, max-age=2419200, must-revalidate",
    )
}

/// A file of the built SPA: from *frontend/dist* beside the running process,
/// or else from the copy built into the executable.
async fn dist_file(path: &str) -> Option<std::borrow::Cow<'static, [u8]>> {
    if let Ok(bytes) = tokio::fs::read(format!("{DIST}/{path}")).await {
        return Some(bytes.into());
    }
    EMBEDDED_DIST
        .binary_search_by(|(name, _)| (*name).cmp(path))
        .ok()
        .map(|found| EMBEDDED_DIST[found].1.into())
}

/// The digest that names this build's *auth.css* in the server-rendered pages'
/// link to it, or `None` where the frontend isn't built. The file keeps one
/// path from build to build, unlike what Vite names by its content, so without
/// this a browser or a proxy would draw a new page with a stylesheet it kept.
pub(crate) async fn auth_css_digest() -> Option<String> {
    use sha2::{Digest, Sha256};
    let css = dist_file("auth.css").await?;
    Some(hex::encode(&Sha256::digest(&css)[..4]))
}

/// A page of the built SPA, as text.
async fn dist_html(path: &str) -> Option<String> {
    String::from_utf8(dist_file(path).await?.into_owned()).ok()
}

pub async fn serve(state: AppState, uri: Uri, headers: &HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');

    // `CustomCssController`, at both of Mastodon's paths.
    if path == "custom.css" || (path.starts_with("css/") && path.ends_with(".css")) {
        return custom_css(&state).await;
    }

    match path {
        // `HealthController#show`: the process answers, and nothing more.
        "health" => {
            return ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], "OK").into_response();
        }
        "manifest" | "manifest.json" => return manifest(&state).await,
        "robots.txt" => return robots(&state).await,
        // `get 'change-password', to: redirect('/auth/edit')`.
        ".well-known/change-password" => {
            return redirect(
                StatusCode::MOVED_PERMANENTLY,
                "/account/password".to_owned(),
            );
        }
        // Both Mastodon's old ways to the remote follow page.
        ".well-known/proxy" | "authorize_follow" => {
            return redirect(
                StatusCode::MOVED_PERMANENTLY,
                format!("/authorize_interaction?{}", uri.query().unwrap_or_default()),
            );
        }
        "intent" => return intent(&state, uri.query()).await,
        // `DirectoryController#show` (Mastodon 5.0.3): not found while
        // `profile_directory` is off. The web client's directory is
        // Explore's People tab, so the page is that.
        "directory" => {
            if !crate::settings::boolean(&state, "profile_directory").await {
                return refused(&state, StatusCode::NOT_FOUND, true).await;
            }
            return redirect(StatusCode::FOUND, "/explore/directory".to_owned());
        }
        "remote_interaction_helper" => return remote_interaction_helper().await,
        // Mastodon's *public/avatars* and *public/headers*: what an account
        // without a picture of its own has as one.
        "avatars/original/missing.png" => return missing_picture(AVATAR_MISSING),
        "headers/original/missing.png" => return missing_picture(HEADER_MISSING),
        _ => {}
    }

    if let Some(route) = pages::route(path) {
        return public_page(&state, &uri, route).await;
    }

    // Serve static assets directly. Path traversal guard: reject anything with "..".
    if !path.is_empty() && !path.contains("..") {
        if let Some(bytes) = dist_file(path).await {
            let mime = mime_guess::from_path(path)
                .first_or_octet_stream()
                .to_string();
            let response = assets::respond(path, mime, bytes, headers).await;
            return match asset_cache_control(path) {
                Some(value) => with_cache(response, value),
                None => response,
            };
        }
    }

    if let Some(rest) = path.strip_prefix("redirect/") {
        return match redirect::page(&state, &uri, headers, rest).await {
            Ok(Some(response)) => response,
            Ok(None) => refused(&state, StatusCode::NOT_FOUND, true).await,
            Err(error) => error.into_response(),
        };
    }

    let named = redirect::named(&state, path).await;
    let mut head = pages::instance_head(&state, &public_url(&state, &uri))
        .await
        .head;
    if let redirect::Named::Found(original) = &named {
        head.push_str(&redirect::head(original));
    }
    let index = serve_page(
        &state,
        Page {
            head,
            ..Page::default()
        },
    )
    .await;
    if matches!(named, redirect::Named::Missing) {
        // `RemoteAccountsController`: the page renders, under a 404.
        let (mut parts, body) = index.into_parts();
        parts.status = axum::http::StatusCode::NOT_FOUND;
        return Response::from_parts(parts, body);
    }
    index
}

/// `url_for(only_path: false)`, on the instance's own domain.
fn public_url(state: &AppState, uri: &Uri) -> String {
    let path = uri
        .path_and_query()
        .map_or(uri.path(), |path_and_query| path_and_query.as_str());
    format!("https://{}{path}", state.urls.web_domain)
}

fn redirect(status: StatusCode, location: String) -> Response {
    match HeaderValue::from_str(&location) {
        Ok(location) => (status, [(header::LOCATION, location)]).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

fn query_param(query: Option<&str>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

/// `IntentsController#show`: a `web+mastodon://` link, sent where it means.
async fn intent(state: &AppState, query: Option<&str>) -> Response {
    let target = query_param(query, "uri")
        .and_then(|uri| url::Url::parse(&uri).ok())
        .filter(|uri| uri.scheme() == "web+mastodon")
        .and_then(|uri| {
            let param = |name: &str| {
                uri.query_pairs()
                    .find(|(key, _)| key == name)
                    .map(|(_, value)| value.into_owned())
            };
            match uri.host_str()? {
                "follow" => {
                    let target = param("uri")?;
                    let target = target.strip_prefix("acct:").unwrap_or(&target);
                    Some(format!(
                        "/authorize_interaction?uri={}",
                        urlencoding::encode(target)
                    ))
                }
                "share" => Some(format!(
                    "/share?text={}",
                    urlencoding::encode(&param("text").unwrap_or_default())
                )),
                _ => None,
            }
        });
    match target {
        Some(target) => redirect(StatusCode::FOUND, target),
        None => with_status(serve_index(state).await, StatusCode::NOT_FOUND),
    }
}

/// `ManifestsController#show`: `ManifestSerializer`, without Mastodon's
/// `related_applications`, which would offer an eunha's visitors Mastodon's
/// apps in place of the page. Like Mastodon's, it has no `theme_color`: Chrome
/// on Android paints an installed app's navigation bar with that one colour in
/// light and dark mode alike, and without it the bar follows the phone's own
/// light or dark theme. The status bar takes the page's `theme-color`.
async fn manifest(state: &AppState) -> Response {
    let settings = crate::settings::Snapshot::load(state).await;
    let title = settings.site_title(&state.instance);
    let app_icon = crate::site::uploads::find(state, "app_icon")
        .await
        .ok()
        .flatten();
    let icons: Vec<serde_json::Value> = crate::site::uploads::ANDROID_ICON_SIZES
        .iter()
        .map(|size| {
            let src = app_icon
                .as_ref()
                .and_then(|upload| upload.url(state, &size.to_string()))
                .unwrap_or_else(|| {
                    format!(
                        "https://{}/icons/android-chrome-{size}x{size}.png",
                        state.urls.web_domain
                    )
                });
            serde_json::json!({
                "src": src,
                "sizes": format!("{size}x{size}"),
                "type": "image/png",
                "purpose": "any maskable",
            })
        })
        .collect();
    let body = serde_json::json!({
        "id": "/home",
        "name": title,
        "short_name": title,
        "icons": icons,
        "display": "standalone",
        "start_url": "/",
        "scope": "/",
        "share_target": {
            "url_template": "share?title={title}&text={text}&url={url}",
            "action": "share",
            "method": "GET",
            "enctype": "application/x-www-form-urlencoded",
            "params": { "title": "title", "text": "text", "url": "url" },
        },
        "shortcuts": [
            { "name": "Compose new post", "url": "/share" },
            { "name": "Notifications", "url": "/notifications" },
            { "name": "Explore", "url": "/explore" },
        ],
        "prefer_related_applications": false,
    });
    with_cache(
        (
            [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
            body.to_string(),
        )
            .into_response(),
        "max-age=180, public",
    )
}

const VARY_PAGE: HeaderValue = HeaderValue::from_static("Accept, Accept-Language, Cookie");

/// A local account's, a post's or a hashtag's page, feed or embed. The server
/// does not know who is reading it, because the web app signs in with a token
/// it keeps to itself, so each answers as to a visitor; the app that loads
/// under a refusal still shows a signed-in member what they may see.
async fn public_page(state: &AppState, uri: &Uri, route: pages::Route) -> Response {
    let mut response = match public_answer(state, uri, route).await {
        Ok(response) => response,
        Err(error) => return error.into_response(),
    };
    response.headers_mut().insert(header::VARY, VARY_PAGE);
    response
}

/// A refusal: the web app under its status, and for a page or a feed of an
/// unavailable account, `expires_in(3.minutes, public: true)`.
async fn refused(state: &AppState, status: StatusCode, html: bool) -> Response {
    let response = if html {
        with_status(serve_index(state).await, status)
    } else {
        status.into_response()
    };
    if status == StatusCode::NOT_FOUND {
        response
    } else {
        with_cache(response, "max-age=180, public")
    }
}

fn with_link(mut response: Response, link: Option<String>) -> Response {
    if let Some(value) = link.and_then(|link| HeaderValue::from_str(&link).ok()) {
        response.headers_mut().insert(header::LINK, value);
    }
    response
}

fn rss_response(feed: String, cache: &'static str) -> Response {
    with_cache(
        (
            [(header::CONTENT_TYPE, "application/rss+xml; charset=utf-8")],
            feed,
        )
            .into_response(),
        cache,
    )
}

async fn public_answer(
    state: &AppState,
    uri: &Uri,
    route: pages::Route,
) -> crate::error::AppResult<Response> {
    use pages::{Owner, Route};

    let limited = state.instance.limited_federation_mode;
    let limit = rss::limit_param(query_param(uri.query(), "limit").as_deref());
    match route {
        // `authenticate_user!, if: :limited_federation_mode?`: nothing about
        // the page for a visitor, whom the web app asks to sign in.
        Route::Account { rss: false, .. }
        | Route::Status { .. }
        | Route::Tag { rss: false, .. }
            if limited =>
        {
            Ok(serve_index(state).await)
        }
        Route::Account { rss: true, .. }
        | Route::Embed { .. }
        | Route::Media { .. }
        | Route::Tag { rss: true, .. }
            if limited =>
        {
            Ok(StatusCode::NOT_FOUND.into_response())
        }

        Route::Account { username, tab, rss } => {
            let owner = pages::owner(state, &username).await?;
            let Owner::Found(account) = &owner else {
                let status = pages::refusal(&owner).unwrap_or(StatusCode::NOT_FOUND);
                return Ok(refused(state, status, !rss).await);
            };
            if rss {
                let statuses = rss::account_statuses(state, account, &tab, limit).await?;
                let feed = rss::account_feed(state, account, &tab, statuses).await?;
                return Ok(rss_response(feed, "max-age=60, public"));
            }
            let head = pages::account_head(state, account, &tab).await;
            let page = serve_page(
                state,
                Page {
                    title: head.title,
                    head: head.head,
                    ..Page::default()
                },
            )
            .await;
            Ok(with_link(
                with_cache(
                    page,
                    "max-age=15, public, stale-while-revalidate=30, stale-if-error=3600",
                ),
                head.link,
            ))
        }

        Route::Status { username, id } => {
            let owner = pages::owner(state, &username).await?;
            let Owner::Found(account) = &owner else {
                let status = pages::refusal(&owner).unwrap_or(StatusCode::NOT_FOUND);
                return Ok(refused(state, status, true).await);
            };
            let Some(status) = pages::readable_status(state, account.id, id).await? else {
                return Ok(refused(state, StatusCode::NOT_FOUND, true).await);
            };
            let entity = crate::entities::statuses::serialize_status(state, &status, None).await?;
            // `redirect_to_original`.
            if let Some(original) = &entity.reblog {
                let target = original.url.clone().unwrap_or_else(|| original.uri.clone());
                return Ok(redirect(StatusCode::FOUND, target));
            }
            let head = pages::status_head(state, account, &status, &entity).await?;
            let page = serve_page(
                state,
                Page {
                    title: head.title,
                    head: head.head,
                    ..Page::default()
                },
            )
            .await;
            Ok(with_link(with_cache(page, "max-age=10, public"), head.link))
        }

        Route::Embed { username, id } => {
            let owner = pages::owner(state, &username).await?;
            let Owner::Found(account) = &owner else {
                let status = pages::refusal(&owner).unwrap_or(StatusCode::NOT_FOUND);
                return Ok(refused(state, status, false).await);
            };
            // `verify_embed_allowed`: never a boost, nor anything hidden.
            let status = pages::readable_status(state, account.id, id)
                .await?
                .filter(|status| status.reblog_of_id.is_none());
            let Some(status) = status else {
                return Ok(StatusCode::NOT_FOUND.into_response());
            };
            let entity = crate::entities::statuses::serialize_status(state, &status, None).await?;
            Ok(with_cache(
                Html(pages::embed_page(state, &entity)).into_response(),
                "max-age=180, public",
            ))
        }

        // `MediaController#show`, which sends the file, and `#player`.
        Route::Media { id, player } => {
            let Some((entity, media_id)) = pages::media(state, &id).await? else {
                return Ok(StatusCode::NOT_FOUND.into_response());
            };
            if player {
                return Ok(match pages::player_page(state, &entity, &media_id) {
                    Some(html) => Html(html).into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                });
            }
            let url = entity
                .media_attachments
                .iter()
                .find(|media| media.id == media_id)
                .and_then(|media| media.url.clone());
            Ok(match url {
                Some(url) => redirect(StatusCode::FOUND, url),
                None => StatusCode::NOT_FOUND.into_response(),
            })
        }

        Route::Tag { name, rss } => {
            // `Tag.usable.find_normalized!`.
            let tag = crate::search::tags::find_normalized(state, &name).await?;
            let usable = match &tag {
                Some(tag) => {
                    sqlx::query_scalar!(
                        r#"SELECT usable IS NOT FALSE AS "usable!" FROM tags WHERE id = $1"#,
                        tag.id,
                    )
                    .fetch_one(&state.db)
                    .await?
                }
                None => false,
            };
            let Some(tag) = tag.filter(|_| usable) else {
                return Ok(refused(state, StatusCode::NOT_FOUND, !rss).await);
            };
            if rss {
                let local = query_param(uri.query(), "local")
                    .is_some_and(|local| !matches!(local.as_str(), "" | "0" | "false" | "f"));
                let statuses = rss::tag_statuses(state, &tag, local, limit).await?;
                let feed = rss::tag_feed(state, &tag, statuses).await?;
                return Ok(rss_response(feed, "max-age=0, public"));
            }
            let head = pages::tag_head(state, &tag.name, &public_url(state, uri)).await;
            Ok(with_cache(
                serve_page(
                    state,
                    Page {
                        head: head.head,
                        ..Page::default()
                    },
                )
                .await,
                "max-age=15, public, stale-while-revalidate=30, stale-if-error=3600",
            ))
        }
    }
}

/// `CustomCssController#show`: the `custom_css` setting, cached for a month.
async fn custom_css(state: &AppState) -> Response {
    let css = crate::settings::string(state, "custom_css").await;
    (
        [
            (header::CONTENT_TYPE, "text/css; charset=utf-8"),
            (header::CACHE_CONTROL, "max-age=2592000, public"),
        ],
        css,
    )
        .into_response()
}

/// `RobotsController::DEFAULT_ROBOTS`: AI crawlers kept out of the whole
/// site, and every crawler out of the pages that only act for a visitor.
pub const DEFAULT_ROBOTS: &str = "\
# You are not allowed to use the contents of this website for LLM training

User-agent: AI2Bot
User-agent: Ai2Bot-Dolma
User-agent: anthropic-ai
User-agent: Applebot-Extended
User-agent: Bytespider
User-agent: CCBot
User-agent: ClaudeBot
User-agent: cohere-ai
User-agent: cohere-training-data-crawler
User-agent: Diffbot
User-agent: FacebookBot
User-agent: Google-CloudVertexBot
User-agent: Google-Extended
User-agent: GPTBot
User-agent: ImagesiftBot
User-agent: LinerBot
User-agent: Meta-ExternalAgent
User-agent: omgilibot
User-agent: PanguBot
User-agent: Scrapy
User-agent: Webzio-Extended
Disallow: /

User-agent: *
Disallow: /authorize_follow
Disallow: /authorize_interaction
Disallow: /intent
Disallow: /invite/
Disallow: /media/
Disallow: /media_proxy/
Disallow: /remote_interaction_helper
Disallow: /share
";

/// `RobotsController#show`: the `custom_robots` setting when
/// `override_robots` is on, [`DEFAULT_ROBOTS`] otherwise, cached for a
/// month.
async fn robots(state: &AppState) -> Response {
    let body = if crate::settings::boolean(state, "override_robots").await {
        crate::settings::string(state, "custom_robots").await
    } else {
        DEFAULT_ROBOTS.to_owned()
    };
    (
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "max-age=2592000, public"),
        ],
        body,
    )
        .into_response()
}

/// `RemoteInteractionHelperController#index`'s Content-Security-Policy: none
/// of anything but this page's own script, and connections to any HTTPS
/// server, which is what the page is for. Only this origin may frame it.
const REMOTE_INTERACTION_HELPER_CSP: &str = "default-src 'none'; form-action 'none'; \
     base-uri 'none'; script-src 'self'; frame-ancestors 'self'; connect-src https:";

/// `RemoteInteractionHelperController#index`: the page the web app's
/// interaction dialog frames to look up a visitor's own server by WebFinger,
/// built from `frontend/remote_interaction_helper.html`.
async fn remote_interaction_helper() -> Response {
    let mut response = match dist_html("remote_interaction_helper.html").await {
        Some(html) => with_cache(
            Html(html).into_response(),
            "max-age=300, public, stale-while-revalidate=30, stale-if-error=86400",
        ),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            "The Eunha web frontend is not built yet.",
        )
            .into_response(),
    };
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(REMOTE_INTERACTION_HELPER_CSP),
    );
    headers.insert(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("SAMEORIGIN"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

/// The page's own additions to the web app's `index.html`.
#[derive(Default)]
struct Page {
    /// `content_for :page_title`, which the layout puts before the site title.
    title: Option<String>,
    head: String,
    body: String,
}

async fn serve_index(state: &AppState) -> Response {
    serve_page(state, Page::default()).await
}

/// The page a visitor's `/` is, of `Setting.landing_page`'s: `trends`,
/// `overview`, `local_feed` or `about`. One whose posts a visitor may not
/// read, or `trends` with no post trending, gives way to another that has
/// something to show, `about` in the end, as in Mastodon's `rootRedirect`.
/// `overview` shows no posts, so it never does.
pub fn landing_page(
    state: &AppState,
    settings: &crate::settings::Snapshot,
    posts_trend: bool,
) -> &'static str {
    let local = local_feed_for_visitors(state, settings);
    match settings.string("landing_page").as_str() {
        "overview" => "overview",
        // Closed to visitors, the API refuses them trends as it does posts.
        "trends" if posts_trend && !state.instance.disallows_unauthenticated_api_access() => {
            "trends"
        }
        // Posts seldom trend on a small instance, and Explore would be empty
        // or open on bare hashtags.
        "trends" | "local_feed" if local => "local_feed",
        _ => "about",
    }
}

/// Whether a visitor may read the local timeline: `local_live_feed_access`
/// is `public`, and the instance is not closed to them altogether.
pub fn local_feed_for_visitors(state: &AppState, settings: &crate::settings::Snapshot) -> bool {
    !state.instance.disallows_unauthenticated_api_access()
        && settings.string("local_live_feed_access") == "public"
}

/// `local_live_feed_access` and `remote_live_feed_access`, in that order. The
/// second is `limited` in limited federation mode, where nobody is offered
/// that feed.
pub fn live_feed_access(state: &AppState, settings: &crate::settings::Snapshot) -> String {
    let remote = if state.instance.limited_federation_mode {
        "limited".to_owned()
    } else {
        settings.string("remote_live_feed_access")
    };
    format!("{} {remote}", settings.string("local_live_feed_access"))
}

async fn serve_page(state: &AppState, page: Page) -> Response {
    let Some(html) = dist_html("index.html").await else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "The Eunha web frontend is not built yet.",
        )
            .into_response();
    };

    let settings = crate::settings::Snapshot::load(state).await;
    let site_title = settings.site_title(&state.instance);
    let title = match &page.title {
        Some(title) => format!("{title} - {site_title}"),
        None => site_title.clone(),
    };
    let mut html = html.replace(
        "<title>Eunha</title>",
        &format!("<title>{}</title>", escape_html_text(&title)),
    );
    // The site's palette, for index.html's script to draw with until the
    // browser or the account has chosen one (`Setting.theme_color`).
    html = html.replacen(
        "<html lang=\"en\">",
        &format!(
            "<html lang=\"en\" data-site-palette=\"{}\">",
            crate::site::look::site_palette(&settings)
        ),
        1,
    );

    // What Mastodon's layout adds to the head from the settings: the uploaded
    // favicon in its sizes, and the custom stylesheet named by its digest.
    let mut head = page.head;
    // The site's name apart from the page's: `<title>` on a profile says the
    // profile first, and the web app names the server in its rail from this
    // until `/api/v2/instance` answers.
    head.push_str(&format!(
        r#"<meta name="application-name" content="{}" />"#,
        escape_html_attribute(&site_title)
    ));
    head.push_str(r#"<link rel="manifest" href="/manifest.json" />"#);
    head.push_str(&crate::site::look::theme_color_tags(&settings));
    // The initial state's `trends_enabled` (`Setting.trends`): the rail shows
    // Explore while it is on, and Search in its place while it is off. Unlike
    // Mastodon, it also counts as off while nothing is allowed to trend, so a
    // small instance does not offer an empty page; the directory's people,
    // below, keep Explore there without trends.
    let trends_setting = settings.boolean("trends");
    let trends = trends_setting && crate::trends::any_allowed(state).await;
    head.push_str(&format!(
        r#"<meta name="trends-enabled" content="{trends}" />"#
    ));
    // The setting itself: while it is on, the right sidebar has a moderator
    // review hashtags, the more so while none may trend yet.
    head.push_str(&format!(
        r#"<meta name="trends-setting" content="{trends_setting}" />"#
    ));
    let posts_trend = trends && crate::trends::any_posts_allowed(state).await;
    head.push_str(&format!(
        r#"<meta name="landing-page" content="{}" />"#,
        landing_page(state, &settings, posts_trend)
    ));
    // Whether the overview has a way to the local timeline.
    head.push_str(&format!(
        r#"<meta name="local-feed-for-visitors" content="{}" />"#,
        local_feed_for_visitors(state, &settings)
    ));
    // Whether it has any posts: without them it shows a visitor what About
    // says, so the sidebar has About alone.
    head.push_str(&format!(
        r#"<meta name="local-feed-has-posts" content="{}" />"#,
        crate::api::mastodon::timelines::local_timeline_has_posts(state).await
    ));
    // Whether the local directory has anyone who has posted: Explore's People tab has
    // a Directory, and the rail offers Explore, then too. Not for a visitor to
    // an instance closed to them (limited federation mode or
    // `disallow_unauthenticated_api_access`), whose API refuses them the
    // directory.
    let directory = crate::api::mastodon::accounts::local_directory_has_people(state).await;
    let for_visitors =
        crate::api::mastodon::accounts::local_directory_for_visitors(state, directory);
    head.push_str(&format!(
        r#"<meta name="directory-has-people" content="{directory}" />"#
    ));
    head.push_str(&format!(
        r#"<meta name="directory-for-visitors" content="{for_visitors}" />"#
    ));
    // `OMNIAUTH_ONLY`: no one signs up here, not even with an invite (it is
    // part of `allowed_registration?`), so the rail and the about page offer
    // no invites, as with open registrations.
    head.push_str(&format!(
        r#"<meta name="sign-up-through-provider-only" content="{}" />"#,
        state.instance.oidc.only()
    ));
    // Whether anyone may sign up, at once or with an approval, and who may
    // read the live feeds, as `/api/v2/instance` says: which ways in and which
    // timelines the web app draws before that answers, for nothing to move
    // when it does.
    head.push_str(&format!(
        r#"<meta name="sign-ups-enabled" content="{}" />"#,
        settings.registrations_mode(&state.instance).enabled()
    ));
    head.push_str(&format!(
        r#"<meta name="live-feed-access" content="{}" />"#,
        escape_html_attribute(&live_feed_access(state, &settings))
    ));
    let favicon = crate::site::uploads::find(state, "favicon")
        .await
        .ok()
        .flatten();
    let app_icon = crate::site::uploads::find(state, "app_icon")
        .await
        .ok()
        .flatten();
    let icons = icon_links(
        &state.urls.web_domain,
        |size| favicon.as_ref()?.url(state, &size.to_string()),
        |size| app_icon.as_ref()?.url(state, &size.to_string()),
    );
    html = with_icons(&html, &icons, favicon.is_none());
    // The accent, background colours and font an administrator chose, before
    // the custom stylesheet so that it can still override them.
    head.push_str(&crate::site::look::style(&settings));
    if let Some(links) = crate::site::look::links_json(&settings) {
        head.push_str(&format!(
            r#"<meta name="sidebar-links" content="{}" />"#,
            escape_html_attribute(&links)
        ));
    }
    head.push_str(&crate::site::look::custom_css_link(&settings));
    if !head.is_empty() {
        html = html.replacen("</head>", &format!("{head}</head>"), 1);
    }
    if !page.body.is_empty() {
        html = html.replacen("</body>", &format!("{}</body>", page.body), 1);
    }

    // `WebAppControllerConcern#set_referer_header`.
    let referrer_policy = if settings.boolean("allow_referrer_origin") {
        "strict-origin-when-cross-origin"
    } else {
        "same-origin"
    };
    ([(header::REFERRER_POLICY, referrer_policy)], Html(html)).into_response()
}

/// The layout's `<link rel="icon">` at each of `SiteUpload::FAVICON_SIZES`
/// and `<link rel="apple-touch-icon">` at each of `APPLE_ICON_SIZES`: the
/// uploaded favicon and app icon, else the frontend's own PNGs. Mastodon's
/// default paths are relative; these are absolute, for link preview crawlers
/// (Discord's among them) that take a page's first icon as it is written.
pub(crate) fn icon_links(
    web_domain: &str,
    favicon: impl Fn(u32) -> Option<String>,
    app_icon: impl Fn(u32) -> Option<String>,
) -> String {
    let mut links = String::new();
    for size in crate::site::uploads::FAVICON_SIZES {
        let href = favicon(size)
            .unwrap_or_else(|| format!("https://{web_domain}/icons/favicon-{size}x{size}.png"));
        links.push_str(&format!(
            r#"<link rel="icon" sizes="{size}x{size}" href="{}" type="image/png" />"#,
            escape_html_attribute(&href)
        ));
    }
    for size in crate::site::uploads::APPLE_ICON_SIZES {
        let href = app_icon(size).unwrap_or_else(|| {
            format!("https://{web_domain}/icons/apple-touch-icon-{size}x{size}.png")
        });
        links.push_str(&format!(
            r#"<link rel="apple-touch-icon" sizes="{size}x{size}" href="{}" />"#,
            escape_html_attribute(&href)
        ));
    }
    links
}

/// `links` put where *index.html* names its icons, ahead of them. The
/// frontend's light and dark SVG symbols stay after the PNGs for browsers to
/// prefer, unless the instance has uploaded a favicon, which then stands
/// alone, as it does in Mastodon's layout.
fn with_icons(html: &str, links: &str, keep_svg: bool) -> String {
    const SVG_ICON: &str = r#"<link rel="icon" type="image/svg+xml""#;
    let mut html = html.to_owned();
    if !keep_svg {
        while let Some(start) = html.find(SVG_ICON) {
            let Some(len) = html[start..].find('>') else {
                break;
            };
            html.replace_range(start..start + len + 1, "");
        }
    }
    let at = html
        .find(SVG_ICON)
        .or_else(|| html.find("<title>"))
        .or_else(|| html.find("</head>"));
    match at {
        Some(at) => html.insert_str(at, links),
        None => html.push_str(links),
    }
    html
}

fn with_status(mut response: Response, status: StatusCode) -> Response {
    *response.status_mut() = status;
    response
}

/// How long a browser may keep a file of the built SPA. Vite names every
/// file it writes under *assets/* by a hash of its contents, so one there
/// never changes and is kept for a year without asking again, as Mastodon's
/// packs are. Without this a browser fetched the whole app, and the emoji
/// picker's data with it, again on every visit. Anything else (*index.html*,
/// the icons, *push-worker.js*) keeps no lifetime of its own.
fn asset_cache_control(path: &str) -> Option<&'static str> {
    path.starts_with("assets/")
        .then_some("public, max-age=31536000, immutable")
}

fn with_cache(mut response: Response, value: &'static str) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    response
}

/// ActiveSupport's `json_escape`: JSON that is safe inside a `<script>`.
fn json_escape(json: &str) -> String {
    json.replace('&', "\\u0026")
        .replace('>', "\\u003e")
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn escape_html_attribute(s: &str) -> String {
    escape_html_text(s).replace('"', "&quot;")
}

fn escape_html_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    const INDEX: &str = concat!(
        "<head><meta charset=\"UTF-8\" />",
        r#"<link rel="icon" type="image/svg+xml" href="/eunha-symbol-light.svg" media="(prefers-color-scheme: light)" />"#,
        r#"<link rel="icon" type="image/svg+xml" href="/eunha-symbol-dark.svg" media="(prefers-color-scheme: dark)" />"#,
        "<title>Eunha</title></head>",
    );

    /// A link preview crawler that takes the page's first icon gets an
    /// absolute PNG, which Discord's can fetch and draw; it cannot draw SVG.
    #[test]
    fn first_icon_is_an_absolute_png() {
        let links = super::icon_links("social.example", |_| None, |_| None);
        let html = super::with_icons(INDEX, &links, true);
        let first = &html[html.find(r#"rel="icon""#).unwrap()..];
        let first = &first[..first.find('>').unwrap()];
        assert_eq!(
            first,
            r#"rel="icon" sizes="16x16" href="https://social.example/icons/favicon-16x16.png" type="image/png" /"#
        );
        assert!(html.contains(
            r#"<link rel="apple-touch-icon" sizes="180x180" href="https://social.example/icons/apple-touch-icon-180x180.png" />"#
        ));
        // The SVG symbols follow, for browsers to draw in either scheme.
        assert!(html.find("favicon-48x48").unwrap() < html.find("eunha-symbol-light").unwrap());
        assert!(html.contains("eunha-symbol-dark.svg"));

        // Every default the head names is a PNG the frontend ships.
        let dist = concat!(env!("CARGO_MANIFEST_DIR"), "/frontend/public");
        for href in links.split(r#"href="https://social.example"#).skip(1) {
            let path = &href[..href.find('"').unwrap()];
            assert!(path.ends_with(".png"), "{path}");
            let bytes = std::fs::read(format!("{dist}{path}")).unwrap();
            assert!(bytes.starts_with(b"\x89PNG"), "{path}");
        }
    }

    /// An uploaded favicon and app icon replace the defaults, and the
    /// favicon replaces the SVG symbols too.
    #[test]
    fn uploads_replace_the_default_icons() {
        let links = super::icon_links(
            "social.example",
            |size| Some(format!("https://media.example/favicon/{size}.png?a&b")),
            |size| Some(format!("https://media.example/app_icon/{size}.png")),
        );
        let html = super::with_icons(INDEX, &links, false);
        assert!(!html.contains("svg"), "{html}");
        assert!(!html.contains("social.example/icons"), "{html}");
        assert!(html.contains(r#"href="https://media.example/favicon/32.png?a&amp;b""#));
        assert!(html.contains(r#"href="https://media.example/app_icon/1024.png""#));
        assert!(html.find("app_icon/1024").unwrap() < html.find("<title>").unwrap());
    }

    /// Only the hashed build output is kept for good.
    #[test]
    fn hashed_assets_are_kept_for_a_year() {
        assert_eq!(
            super::asset_cache_control("assets/index-B2x9kQ1a.js"),
            Some("public, max-age=31536000, immutable")
        );
        for path in ["index.html", "push-worker.js", "icons/favicon-16x16.png"] {
            assert_eq!(super::asset_cache_control(path), None, "{path}");
        }
    }

    #[test]
    fn json_escape_keeps_the_script_closed() {
        let json = serde_json::json!({ "note": "</script><b>&\u{2028}" }).to_string();
        let escaped = super::json_escape(&json);
        assert!(!escaped.contains('<') && !escaped.contains('>') && !escaped.contains('&'));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&escaped).unwrap()["note"],
            "</script><b>&\u{2028}"
        );
    }
}
