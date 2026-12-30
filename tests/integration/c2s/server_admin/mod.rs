//! The server administration Mastodon has only as server-rendered admin
//! pages, as eunha serves it over REST: the server settings and site uploads,
//! and what the settings drive, here; the rest in the modules below.

mod announcements;
mod auto_close_registrations;
mod dashboard;
mod follow_recommendations;
mod hosted;
mod instances;
mod invites;
mod relays;
mod roles;
mod rules;
mod software_updates;
mod webhooks;

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::TestContext;

fn id(s: &str) -> i64 {
    s.parse().unwrap()
}

async fn make_admin(ctx: &TestContext) {
    crate::helpers::make_admin(&ctx.db, id(&ctx.alice_id)).await;
}

/// A role with `permissions` at `position`, given to `account_id`, whose
/// tokens get the admin scopes.
async fn give_role(ctx: &TestContext, account_id: &str, position: i32, permissions: i64) -> i64 {
    let role: i64 = sqlx::query_scalar(
        "INSERT INTO user_roles (name, position, permissions, highlighted, created_at, updated_at)
         VALUES ($1, $2, $3, true, now(), now()) RETURNING id",
    )
    .bind(format!("Role {position}"))
    .bind(position)
    .bind(permissions)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    sqlx::query("UPDATE users SET role_id = $1 WHERE account_id = $2")
        .bind(role)
        .bind(id(account_id))
        .execute(&ctx.db)
        .await
        .unwrap();
    crate::helpers::grant_admin_scopes(&ctx.db, id(account_id)).await;
    role
}

async fn json_ok(resp: reqwest::Response) -> Value {
    let status = resp.status();
    let text = resp.text().await.unwrap();
    assert_eq!(status, StatusCode::OK, "{text}");
    serde_json::from_str(&text).unwrap()
}

async fn error_of(resp: reqwest::Response, status: StatusCode) -> String {
    let got = resp.status();
    let text = resp.text().await.unwrap();
    assert_eq!(got, status, "{text}");
    serde_json::from_str::<Value>(&text).unwrap()["error"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

async fn logs(ctx: &TestContext) -> Vec<(String, String)> {
    sqlx::query_as("SELECT action, target_type FROM admin_action_logs ORDER BY id")
        .fetch_all(&ctx.db)
        .await
        .unwrap()
}

async fn patch_settings(ctx: &TestContext, body: Value) -> reqwest::Response {
    ctx.api
        .patch_json("/api/v1/admin/settings", Some(&ctx.alice_token), &body)
        .await
}

const MANAGE_SETTINGS: i64 = 1 << 6;

/// The settings answer only to `manage_settings`, and show what was imported
/// from the configuration (see `test_import_config_fills_only_what_is_not_saved`).
#[tokio::test]
async fn test_settings_need_manage_settings() {
    let ctx = TestContext::new("srv-settings-auth").await;
    crate::helpers::grant_admin_scopes(&ctx.db, id(&ctx.bob_id)).await;
    let refused = ctx
        .api
        .get("/api/v1/admin/settings", Some(&ctx.bob_token))
        .await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);

    give_role(&ctx, &ctx.bob_id, 10, MANAGE_SETTINGS).await;
    let settings = json_ok(
        ctx.api
            .get("/api/v1/admin/settings", Some(&ctx.bob_token))
            .await,
    )
    .await;
    assert_eq!(settings["site_title"], "c2s test");
    assert_eq!(settings["registrations_mode"], "open");
    assert_eq!(settings["trends"], true);
    assert_eq!(settings["backups_retention_period"], 7);
    assert_eq!(settings["thumbnail"], Value::Null);
    // eunha has no authorized fetch setting (the `no-authorized-fetch`
    // divergence), and so nothing the instance configuration overrides.
    assert_eq!(settings.get("authorized_fetch"), None);
    assert_eq!(settings.get("overridden"), None);
    // Saving settings is not logged, as `Admin::SettingsController` logs
    // nothing.
    json_ok(
        ctx.api
            .patch_json(
                "/api/v1/admin/settings",
                Some(&ctx.bob_token),
                &json!({"site_title": "Renamed"}),
            )
            .await,
    )
    .await;
    assert!(logs(&ctx).await.is_empty());
}

/// `Form::AdminSettings`' validations, with its messages, refuse the whole
/// save.
#[tokio::test]
async fn test_settings_validate_as_the_form_does() {
    let ctx = TestContext::new("srv-settings-validate").await;
    make_admin(&ctx).await;
    let saved_before: i64 = sqlx::query_scalar("SELECT count(*) FROM settings")
        .fetch_one(&ctx.db)
        .await
        .unwrap();

    let cases = [
        (
            json!({"registrations_mode": "sometimes"}),
            "Validation failed: Registrations mode is not included in the list",
        ),
        (
            json!({"site_short_description": "x".repeat(201)}),
            "Validation failed: Site short description is too long (maximum is 200 characters)",
        ),
        (
            json!({"status_page_url": "status.example.com"}),
            "Validation failed: Status page url is invalid",
        ),
        (
            json!({"media_cache_retention_period": "soon"}),
            "Validation failed: Media cache retention period is not a number",
        ),
        (
            json!({"content_cache_retention_period": "1.5"}),
            "Validation failed: Content cache retention period must be an integer",
        ),
        (
            json!({"local_topic_feed_access": "disabled"}),
            "Validation failed: Local topic feed access is not included in the list",
        ),
        (
            json!({"site_contact_username": "nobody"}),
            "Validation failed: Site contact email can't be blank, \
             Site contact username could not find a local user with that username",
        ),
        (
            json!({"bootstrap_timeline_accounts": "bob,ghost"}),
            "Validation failed: Bootstrap timeline accounts could not find ghost",
        ),
        (
            json!({"background_fit": "fill"}),
            "Validation failed: Background fit is not included in the list",
        ),
        (
            json!({"background_focal_point": "120,5"}),
            "Validation failed: Background focal point is invalid",
        ),
        (
            json!({"background_fill": "navy"}),
            "Validation failed: Background fill is invalid",
        ),
        (
            json!({"background_blur": "40"}),
            "Validation failed: Background blur must be in 0..20",
        ),
        (
            json!({"background_color": "cream"}),
            "Validation failed: Background color is invalid",
        ),
        (
            json!({"font_family": "comic"}),
            "Validation failed: Font family is not included in the list",
        ),
        (
            json!({"theme_color": "custom"}),
            "Validation failed: Accent color can't be blank",
        ),
        (
            json!({"sidebar_links": "Blog | https://blog.example/\nRules"}),
            "Validation failed: Sidebar links line 2 has no `|` between its label and link",
        ),
        (
            json!({"sidebar_links": "Bad | javascript:alert(1)"}),
            "Validation failed: Sidebar links line 1's link is not an http or https address",
        ),
    ];
    for (body, message) in cases {
        let error = error_of(
            patch_settings(&ctx, body.clone()).await,
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
        assert_eq!(error, message, "for {body}");
    }
    // Nothing was saved by any of them.
    let saved: i64 = sqlx::query_scalar("SELECT count(*) FROM settings")
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(saved, saved_before);
}

/// What the branding, about and registrations pages save is what the instance
/// API, the sign-up and the directory then serve.
#[tokio::test]
async fn test_settings_drive_the_instance() {
    let ctx = TestContext::new("srv-settings-drive").await;
    make_admin(&ctx).await;

    json_ok(
        patch_settings(
            &ctx,
            json!({
                "site_title": "Galaxy",
                "site_short_description": "A small server",
                "site_contact_email": "staff@example.com",
                "site_contact_username": "@bob",
                "status_page_url": "https://status.example.com",
                "registrations_mode": "none",
                "closed_registrations_message": "We are **closed**.",
                "site_extended_description": "# About\n\nHello.",
            }),
        )
        .await,
    )
    .await;

    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["title"], "Galaxy");
    assert_eq!(v2["description"], "A small server");
    assert_eq!(v2["contact"]["email"], "staff@example.com");
    assert_eq!(v2["contact"]["account"]["username"], "bob");
    assert_eq!(
        v2["configuration"]["urls"]["status"],
        "https://status.example.com"
    );
    assert_eq!(v2["registrations"]["enabled"], false);
    assert_eq!(
        v2["registrations"]["message"],
        "<p>We are <strong>closed</strong>.</p>\n"
    );
    let v1 = json_ok(ctx.api.get("/api/v1/instance", None).await).await;
    assert_eq!(v1["title"], "Galaxy");
    assert_eq!(v1["short_description"], "A small server");
    assert_eq!(v1["registrations"], false);
    let about = json_ok(
        ctx.api
            .get("/api/v1/instance/extended_description", None)
            .await,
    )
    .await;
    assert_eq!(about["content"], "<h1>About</h1>\n<p>Hello.</p>\n");
    assert!(about["updated_at"].is_string());

    let signup = |username: &'static str, reason: Option<&'static str>| {
        let ctx = &ctx;
        async move {
            let mut body = json!({
                "username": username,
                "email": format!("{username}@example.com"),
                "password": "a-long-enough-password",
                "agreement": true,
            });
            if let Some(reason) = reason {
                body["reason"] = json!(reason);
            }
            ctx.sign_up(&body).await
        }
    };
    // `check_enabled_registrations`: closed, and no invite.
    assert_eq!(signup("carol", None).await.status(), StatusCode::FORBIDDEN);

    // Approval with a reason required.
    json_ok(
        patch_settings(
            &ctx,
            json!({"registrations_mode": "approved", "require_invite_text": "1"}),
        )
        .await,
    )
    .await;
    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["registrations"]["enabled"], true);
    assert_eq!(v2["registrations"]["approval_required"], true);
    assert_eq!(v2["registrations"]["reason_required"], true);
    assert_eq!(v2["registrations"]["message"], Value::Null);
    assert_eq!(
        error_of(
            signup("carol", None).await,
            StatusCode::UNPROCESSABLE_ENTITY
        )
        .await,
        "Validation failed: Reason can't be blank"
    );
    assert_eq!(
        signup("carol", Some("I like stars")).await.status(),
        StatusCode::OK
    );

    // The directory follows `profile_directory`.
    assert_eq!(
        ctx.api
            .get("/api/v1/directory", Some(&ctx.alice_token))
            .await
            .status(),
        StatusCode::OK
    );
    json_ok(patch_settings(&ctx, json!({"profile_directory": false})).await).await;
    assert_eq!(
        ctx.api
            .get("/api/v1/directory", Some(&ctx.alice_token))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );

    // NodeInfo reads the same settings.
    let nodeinfo = json_ok(ctx.api.get("/nodeinfo/2.1", None).await).await;
    assert_eq!(nodeinfo["metadata"]["nodeName"], "Galaxy");
    assert_eq!(nodeinfo["openRegistrations"], true);
    // Misskey's `themeColor`, the accent of the site's palette: the first
    // palette's until one is chosen, and for a colour that is not eunha's.
    assert_eq!(nodeinfo["metadata"]["themeColor"], "#197a68");
    json_ok(patch_settings(&ctx, json!({"theme_color": "rose"})).await).await;
    let nodeinfo = json_ok(ctx.api.get("/nodeinfo/2.1", None).await).await;
    assert_eq!(nodeinfo["metadata"]["themeColor"], "#a3314d");
    json_ok(patch_settings(&ctx, json!({"theme_color": "indigo"})).await).await;
    let nodeinfo = json_ok(ctx.api.get("/nodeinfo/2.1", None).await).await;
    assert_eq!(nodeinfo["metadata"]["themeColor"], "#197a68");
}

/// With nothing saved, the web hostname is the title. Other settings keep
/// their Mastodon defaults.
#[tokio::test]
async fn test_site_settings_use_hostname_until_a_title_is_saved() {
    let ctx = TestContext::new("srv-settings-defaults").await;
    sqlx::query("DELETE FROM settings")
        .execute(&ctx.db)
        .await
        .unwrap();

    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["title"], ctx.domain);
    assert_eq!(v2["description"], "");
    assert_eq!(v2["contact"]["email"], "");
    // `has_one :account` with none set is sent as `null`, not left out.
    assert_eq!(v2["contact"].get("account"), Some(&Value::Null));
    assert_eq!(v2["registrations"]["enabled"], false);
    let v1 = json_ok(ctx.api.get("/api/v1/instance", None).await).await;
    assert_eq!(v1["title"], ctx.domain);
    assert_eq!(v1["registrations"], false);
    let about = json_ok(
        ctx.api
            .get("/api/v1/instance/extended_description", None)
            .await,
    )
    .await;
    assert_eq!(about, json!({"updated_at": null, "content": ""}));
    let signup = ctx
        .sign_up(&json!({
            "username": "carol",
            "email": "carol@example.com",
            "password": "a-long-enough-password",
            "agreement": true,
        }))
        .await;
    assert_eq!(signup.status(), StatusCode::FORBIDDEN);
}

/// `eunha settings import-config` copies the configured identity and
/// registrations into settings nobody has saved, and leaves saved ones be.
#[tokio::test]
async fn test_import_config_fills_only_what_is_not_saved() {
    let ctx = TestContext::new("srv-settings-import").await;
    sqlx::query("DELETE FROM settings")
        .execute(&ctx.db)
        .await
        .unwrap();
    crate::helpers::set_setting(&ctx.db, "site_title", "\"Saved title\"").await;
    let mut instance = ctx.state.instance.as_ref().clone();
    instance.title = "Configured title".into();
    instance.description = "About us.".into();
    instance.contact_email = Some("staff@example.com".into());
    instance.approval_required = true;

    let report = eunha::settings::import::import_config(&ctx.db, &instance, false)
        .await
        .unwrap();
    assert_eq!(report.kept, ["site_title"]);
    for var in [
        "site_short_description",
        "site_extended_description",
        "site_contact_email",
        "registrations_mode",
        "site_contact_username",
    ] {
        assert!(report.written.iter().any(|w| w == var), "{var}");
    }

    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["title"], "Saved title");
    assert_eq!(v2["description"], "About us.");
    assert_eq!(v2["contact"]["email"], "staff@example.com");
    assert_eq!(v2["contact"]["account"]["username"], "alice");
    assert_eq!(v2["registrations"]["enabled"], true);
    assert_eq!(v2["registrations"]["approval_required"], true);

    // A second run writes nothing.
    let again = eunha::settings::import::import_config(&ctx.db, &instance, false)
        .await
        .unwrap();
    assert!(again.written.is_empty(), "{again:?}");
}

/// `eunha migrate` imports the configuration once, into a database migration
/// 023 found serving, and never again; a database with nothing owed is left
/// to Mastodon's defaults.
#[tokio::test]
async fn test_migrate_imports_the_configuration_once_when_owed() {
    let ctx = TestContext::new("srv-settings-owed").await;
    sqlx::query("DELETE FROM settings")
        .execute(&ctx.db)
        .await
        .unwrap();
    sqlx::query("DELETE FROM eunha.site_settings_import")
        .execute(&ctx.db)
        .await
        .unwrap();
    let mut instance = ctx.state.instance.as_ref().clone();
    instance.title = "Configured title".into();

    let nothing = eunha::settings::import::import_if_owed(&ctx.db, &instance)
        .await
        .unwrap();
    assert_eq!(nothing, None, "nothing owed");
    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["title"], ctx.domain);

    // What migration 023 leaves for a database that was serving.
    sqlx::query("INSERT INTO eunha.site_settings_import DEFAULT VALUES")
        .execute(&ctx.db)
        .await
        .unwrap();
    let report = eunha::settings::import::import_if_owed(&ctx.db, &instance)
        .await
        .unwrap()
        .expect("owed");
    assert!(report.written.iter().any(|w| w == "site_title"));
    assert!(!eunha::settings::import::owed(&ctx.db).await.unwrap());
    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["title"], "Configured title");

    sqlx::query("DELETE FROM settings WHERE var = 'site_title'")
        .execute(&ctx.db)
        .await
        .unwrap();
    let again = eunha::settings::import::import_if_owed(&ctx.db, &instance)
        .await
        .unwrap();
    assert_eq!(again, None, "imported once");
}

/// `ContactPresenter#account`: the account `site_contact_username` names,
/// remote ones included.
#[tokio::test]
async fn test_contact_account_may_be_remote() {
    let ctx = TestContext::new("srv-settings-contact").await;
    sqlx::query(
        "INSERT INTO accounts (id, username, domain, uri, protocol, created_at, updated_at)
         VALUES ($1, 'Staff', 'remote.example', 'https://remote.example/users/staff', 1, now(), now())",
    )
    .bind(eunha::db::snowflake::next_id())
    .execute(&ctx.db)
    .await
    .unwrap();
    crate::helpers::set_setting(
        &ctx.db,
        "site_contact_username",
        "\"@staff@Remote.example\"",
    )
    .await;
    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["contact"]["account"]["acct"], "Staff@remote.example");
    crate::helpers::set_setting(
        &ctx.db,
        "site_contact_username",
        &format!("\"bob@{}\"", ctx.domain),
    )
    .await;
    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert_eq!(v2["contact"]["account"]["username"], "bob");
}

/// A PNG of `width` by `height` pixels.
fn png(width: u32, height: u32) -> Vec<u8> {
    let image =
        image::RgbImage::from_fn(width, height, |x, _| image::Rgb([(x % 255) as u8, 80, 160]));
    let mut out = std::io::Cursor::new(Vec::new());
    image.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// The thumbnail and app icon are uploaded with the settings, rendered in
/// Mastodon's styles, served by the instance API, and removed again.
#[tokio::test]
async fn test_site_uploads() {
    let ctx = TestContext::new("srv-site-uploads").await;
    make_admin(&ctx).await;

    let form = reqwest::multipart::Form::new()
        .text("thumbnail_description", "Stars over a hill")
        .part(
            "thumbnail",
            reqwest::multipart::Part::bytes(png(60, 30))
                .file_name("thumb.png")
                .mime_str("image/png")
                .unwrap(),
        )
        .part(
            "app_icon",
            reqwest::multipart::Part::bytes(png(64, 64))
                .file_name("icon.png")
                .mime_str("image/png")
                .unwrap(),
        );
    let settings = json_ok(
        ctx.api
            .http
            .patch(ctx.api.url("/api/v1/admin/settings"))
            .header("host", &ctx.api.host)
            .bearer_auth(&ctx.alice_token)
            .multipart(form)
            .send()
            .await
            .unwrap(),
    )
    .await;
    let thumbnail = &settings["thumbnail"];
    assert_eq!(thumbnail["meta"], json!({"width": 60, "height": 30}));
    assert!(thumbnail["url"]
        .as_str()
        .unwrap()
        .contains("/site_uploads/files/"));

    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    let url = v2["thumbnail"]["url"].as_str().unwrap();
    assert!(url.contains("/@1x/") && url.ends_with(".png"), "{url}");
    assert!(v2["thumbnail"]["blurhash"].is_string());
    assert_eq!(v2["thumbnail"]["description"], "Stars over a hill");
    assert!(v2["thumbnail"]["versions"]["@2x"]
        .as_str()
        .unwrap()
        .contains("/@2x/"));
    let icons = v2["icon"].as_array().unwrap();
    assert_eq!(icons.len(), 9);
    assert_eq!(icons[0]["size"], "36x36");
    assert!(icons[0]["src"].as_str().unwrap().contains("/36/"));

    // Something that is not an image is refused.
    let form = reqwest::multipart::Form::new().part(
        "favicon",
        reqwest::multipart::Part::bytes(b"not an image".to_vec())
            .file_name("favicon.txt")
            .mime_str("text/plain")
            .unwrap(),
    );
    let refused = ctx
        .api
        .http
        .patch(ctx.api.url("/api/v1/admin/settings"))
        .header("host", &ctx.api.host)
        .bearer_auth(&ctx.alice_token)
        .multipart(form)
        .send()
        .await
        .unwrap();
    assert_eq!(
        error_of(refused, StatusCode::UNPROCESSABLE_ENTITY).await,
        "Validation failed: Favicon is invalid"
    );

    // A camera's photo is larger than axum's default two megabytes.
    let noisy = image::RgbImage::from_fn(1600, 1200, |x, y| {
        let n = (x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(40_503)).rotate_left(x % 31);
        image::Rgb([n as u8, (n >> 8) as u8, (n >> 16) as u8])
    });
    let mut big = std::io::Cursor::new(Vec::new());
    noisy.write_to(&mut big, image::ImageFormat::Png).unwrap();
    let big = big.into_inner();
    assert!(big.len() > 4 * 1024 * 1024, "{}", big.len());
    let form = reqwest::multipart::Form::new().part(
        "mascot",
        reqwest::multipart::Part::bytes(big)
            .file_name("mascot.png")
            .mime_str("image/png")
            .unwrap(),
    );
    let settings = json_ok(
        ctx.api
            .http
            .patch(ctx.api.url("/api/v1/admin/settings"))
            .header("host", &ctx.api.host)
            .bearer_auth(&ctx.alice_token)
            .multipart(form)
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(
        settings["mascot"]["meta"],
        json!({"width": 1600, "height": 1200})
    );

    let upload_id = thumbnail["id"].as_str().unwrap();
    json_ok(
        ctx.api
            .delete(
                &format!("/api/v1/admin/site_uploads/{upload_id}"),
                &ctx.alice_token,
            )
            .await,
    )
    .await;
    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert!(v2["thumbnail"]["url"]
        .as_str()
        .unwrap()
        .ends_with("/images/preview.png"));
}

/// eunha's own background upload is kept as it was given and offered to
/// the web client by `/api/eunha/v1/instance`, which Mastodon's instance
/// API knows nothing of.
#[tokio::test]
async fn test_site_background() {
    let ctx = TestContext::new("srv-site-background").await;
    make_admin(&ctx).await;
    let before = json_ok(ctx.api.get("/api/eunha/v1/instance", None).await).await;
    assert_eq!(before["background"], Value::Null);

    let form = reqwest::multipart::Form::new().part(
        "background",
        reqwest::multipart::Part::bytes(png(80, 50))
            .file_name("sky.png")
            .mime_str("image/png")
            .unwrap(),
    );
    let settings = json_ok(
        ctx.api
            .http
            .patch(ctx.api.url("/api/v1/admin/settings"))
            .header("host", &ctx.api.host)
            .bearer_auth(&ctx.alice_token)
            .multipart(form)
            .send()
            .await
            .unwrap(),
    )
    .await;
    let background = &settings["background"];
    assert_eq!(background["meta"], json!({"width": 80, "height": 50}));
    let url = background["url"].as_str().unwrap();
    assert!(
        url.contains("/site_uploads/files/") && url.contains("/original/"),
        "{url}"
    );

    let extras = json_ok(ctx.api.get("/api/eunha/v1/instance", None).await).await;
    assert_eq!(extras["background"], url);
    // Drawn as the defaults say until the Appearance page says otherwise.
    assert_eq!(
        extras["background_options"],
        json!({
            "fit": "cover", "focal_point": [50, 50], "tile_width": null, "fill": null,
            "fade": 0, "dark_fade": 0, "blur": 0, "dark": null, "portrait": null,
            "phones": "drawer",
        })
    );
    // Mastodon's instance API is as it was.
    let v2 = json_ok(ctx.api.get("/api/v2/instance", None).await).await;
    assert!(v2.get("background").is_none());

    // How it is drawn, and a picture for the dark theme.
    json_ok(
        patch_settings(
            &ctx,
            json!({
                "background_fit": "tile",
                "background_tile_width": "120",
                "background_focal_point": "20,80",
                "background_fill": "#14224a",
                "background_fade": "30",
                "background_dark_fade": "",
                "background_blur": "4",
                "background_phones": "none",
            }),
        )
        .await,
    )
    .await;
    let form = reqwest::multipart::Form::new().part(
        "background_dark",
        reqwest::multipart::Part::bytes(png(40, 25))
            .file_name("night.png")
            .mime_str("image/png")
            .unwrap(),
    );
    let settings = json_ok(
        ctx.api
            .http
            .patch(ctx.api.url("/api/v1/admin/settings"))
            .header("host", &ctx.api.host)
            .bearer_auth(&ctx.alice_token)
            .multipart(form)
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(settings["background_fit"], "tile");
    assert_eq!(settings["background_tile_width"], 120);
    assert_eq!(settings["background_dark_fade"], Value::Null);
    let dark = settings["background_dark"]["url"].as_str().unwrap();
    let extras = json_ok(ctx.api.get("/api/eunha/v1/instance", None).await).await;
    assert_eq!(
        extras["background_options"],
        json!({
            "fit": "tile", "focal_point": [20, 80], "tile_width": 120, "fill": "#14224a",
            // A blank dark fade is the light theme's.
            "fade": 30, "dark_fade": 30, "blur": 4, "dark": dark, "portrait": null,
            "phones": "none",
        })
    );
}

/// The content retention periods drive the vacuum: remote posts and cached
/// remote media past them are forgotten, local ones never are.
#[tokio::test]
async fn test_content_retention() {
    let ctx = TestContext::new("srv-retention").await;
    let remote: i64 = sqlx::query_scalar(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, protocol, created_at, updated_at)
           VALUES ($1, 'far', 'remote.invalid', 'far', '', 'https://remote.invalid/@far',
                   'https://remote.invalid/users/far', 1, now(), now())
           RETURNING id"#,
    )
    .bind(eunha::db::snowflake::next_id())
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    let old_id = |days: i64| {
        (chrono::Utc::now() - chrono::Duration::days(days)).timestamp_millis() << 16 | 7
    };
    let insert = |status_id: i64, account_id: i64| {
        let db = ctx.db.clone();
        async move {
            sqlx::query(
                r#"INSERT INTO statuses (id, account_id, text, visibility, uri, local, created_at, updated_at)
                   VALUES ($1, $2, 'post', 0, 'https://remote.invalid/s/' || $1, false, now(), now())"#,
            )
            .bind(status_id)
            .bind(account_id)
            .execute(&db)
            .await
            .unwrap();
        }
    };
    let (old_remote, new_remote, old_local) = (old_id(40), old_id(2), old_id(41));
    insert(old_remote, remote).await;
    insert(new_remote, remote).await;
    insert(old_local, id(&ctx.alice_id)).await;
    let media: i64 = sqlx::query_scalar(
        r#"INSERT INTO media_attachments (id, account_id, status_id, remote_url, file_file_name,
             file_content_type, type, created_at, updated_at)
           VALUES ($1, $2, $3, 'https://remote.invalid/m.png', 'm.png', 'image/png', 0,
                   now() - interval '20 days', now() - interval '20 days')
           RETURNING id"#,
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(remote)
    .bind(new_remote)
    .fetch_one(&ctx.db)
    .await
    .unwrap();

    // Without periods, nothing goes.
    eunha::maintenance::vacuum::perform(&ctx.state).await;
    let count = |ids: Vec<i64>| {
        let db = ctx.db.clone();
        async move {
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM statuses WHERE id = ANY($1)")
                .bind(ids)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };
    assert_eq!(count(vec![old_remote, new_remote, old_local]).await, 3);

    crate::helpers::set_setting(&ctx.db, "content_cache_retention_period", "30").await;
    crate::helpers::set_setting(&ctx.db, "media_cache_retention_period", "14").await;
    eunha::maintenance::vacuum::perform(&ctx.state).await;
    assert_eq!(count(vec![old_remote]).await, 0);
    assert_eq!(count(vec![new_remote, old_local]).await, 2);
    let (file, remote_url): (Option<String>, String) =
        sqlx::query_as("SELECT file_file_name, remote_url FROM media_attachments WHERE id = $1")
            .bind(media)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(file, None);
    assert_eq!(remote_url, "https://remote.invalid/m.png");
}

/// `RobotsController`: the default rules keep AI crawlers out, until an
/// administrator overrides them on the crawlers page.
#[tokio::test]
async fn test_robots_txt_follows_the_crawler_settings() {
    let ctx = TestContext::new("srv-robots").await;
    make_admin(&ctx).await;

    let resp = ctx.api.get("/robots.txt", None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers()["cache-control"], "max-age=2592000, public");
    assert!(resp.headers()["content-type"]
        .to_str()
        .unwrap()
        .starts_with("text/plain"));
    let body = resp.text().await.unwrap();
    assert!(body.starts_with("# You are not allowed to use the contents"));
    assert!(body.contains("User-agent: GPTBot\n"));
    assert!(body.contains("User-agent: *\nDisallow: /authorize_follow\n"));
    assert!(body.ends_with("Disallow: /share\n"));

    let settings = json_ok(
        ctx.api
            .get("/api/v1/admin/settings", Some(&ctx.alice_token))
            .await,
    )
    .await;
    assert_eq!(settings["override_robots"], false);
    assert_eq!(settings["custom_robots"], "");

    // Custom rules alone change nothing until the override is on.
    json_ok(
        patch_settings(
            &ctx,
            json!({"custom_robots": "User-agent: *\nDisallow: /\n"}),
        )
        .await,
    )
    .await;
    let body = ctx.api.get("/robots.txt", None).await.text().await.unwrap();
    assert!(body.contains("User-agent: GPTBot"), "{body}");

    let settings = json_ok(patch_settings(&ctx, json!({"override_robots": true})).await).await;
    assert_eq!(settings["override_robots"], true);
    assert_eq!(
        ctx.api.get("/robots.txt", None).await.text().await.unwrap(),
        "User-agent: *\nDisallow: /\n"
    );
}

/// The Appearance page's own colours, font and links (`site_look`): saved,
/// then carried by the web app's page, and the accent by nodeinfo.
#[tokio::test]
async fn test_site_look_reaches_the_page() {
    let ctx = TestContext::new("srv-look").await;
    make_admin(&ctx).await;

    json_ok(
        patch_settings(
            &ctx,
            json!({
                "theme_color": "custom",
                "accent_color": "#ff6600",
                "background_color": "#fdf6e3",
                "background_color_dark": "#002b36",
                "font_family": "serif",
                "sidebar_links": "Blog | https://blog.example/\n\nCode of conduct | https://example.com/coc",
            }),
        )
        .await,
    )
    .await;
    let settings = json_ok(
        ctx.api
            .get("/api/v1/admin/settings", Some(&ctx.alice_token))
            .await,
    )
    .await;
    assert_eq!(settings["accent_color"], "#ff6600");
    assert_eq!(settings["font_family"], "serif");

    let nodeinfo = json_ok(ctx.api.get("/nodeinfo/2.1", None).await).await;
    assert_eq!(nodeinfo["metadata"]["themeColor"], "#ff6600");

    // The page itself, once the web app is built.
    let resp = ctx.api.get("/about", None).await;
    if resp.status() == StatusCode::OK {
        let html = resp.text().await.unwrap();
        assert!(html.contains(r#"data-site-palette="custom""#), "{html}");
        assert!(
            html.contains("oklch(from #ff6600 min(l, 0.52) c h)"),
            "{html}"
        );
        assert!(
            html.contains(":root:not(.dark){--background:#fdf6e3;"),
            "{html}"
        );
        assert!(html.contains(":root.dark{--background:#002b36;"), "{html}");
        // The surfaces drawn from it too: the message composer's ground.
        assert!(
            html.contains("--secondary:color-mix(in oklab, #fdf6e3 95%, black)"),
            "{html}"
        );
        assert!(
            html.contains(
                "--secondary:oklch(from color-mix(in oklab, #002b36 92%, white) max(l, 0.225) c h)"
            ),
            "{html}"
        );
        assert!(html.contains("--font-sans:ui-serif"), "{html}");
        assert!(
            html.contains(
                r#"<meta name="sidebar-links" content="[{&quot;label&quot;:&quot;Blog&quot;,&quot;url&quot;:&quot;https://blog.example/&quot;},{&quot;label&quot;:&quot;Code of conduct&quot;,&quot;url&quot;:&quot;https://example.com/coc&quot;}]" />"#
            ),
            "{html}"
        );
    }

    // Back to a palette of eunha's: the accent stays saved, unused.
    json_ok(
        patch_settings(
            &ctx,
            json!({"theme_color": "lilac", "font_family": "default", "sidebar_links": ""}),
        )
        .await,
    )
    .await;
    let nodeinfo = json_ok(ctx.api.get("/nodeinfo/2.1", None).await).await;
    assert_eq!(nodeinfo["metadata"]["themeColor"], "#6b48a9");
    let resp = ctx.api.get("/about", None).await;
    if resp.status() == StatusCode::OK {
        let html = resp.text().await.unwrap();
        assert!(html.contains(r#"data-site-palette="lilac""#));
        assert!(!html.contains("--palette-light"));
        assert!(!html.contains("--font-sans"));
        assert!(!html.contains("sidebar-links"));
    }
}

/// The pages the server draws itself carry the same look as the web app's:
/// the palette, colours and font, the background, the favicon, and the custom
/// stylesheet last, for a visitor who has not signed in.
#[tokio::test]
async fn test_site_look_reaches_the_server_rendered_pages() {
    let ctx = TestContext::new("srv-look-pages").await;
    make_admin(&ctx).await;

    let page = |path: &'static str, status: StatusCode| {
        let api = &ctx.api;
        async move {
            let resp = api.get(path, None).await;
            assert_eq!(resp.status(), status, "{path}");
            resp.text().await.unwrap()
        }
    };

    // With nothing chosen, eunha's own.
    let html = page("/account/login", StatusCode::OK).await;
    assert!(html.contains(r#"data-site-palette="mint""#), "{html}");
    assert!(html.contains("/icons/favicon-32x32.png"), "{html}");
    assert!(!html.contains("site-look"), "{html}");
    assert!(!html.contains("site-background-layer"), "{html}");
    assert!(!html.contains("/css/custom-"), "{html}");

    json_ok(
        patch_settings(
            &ctx,
            json!({
                "theme_color": "custom",
                "accent_color": "#ff6600",
                "background_color": "#fdf6e3",
                "font_family": "serif",
                "background_fit": "tile",
                "background_phones": "none",
                "custom_css": ".card { border-width: 3px }",
            }),
        )
        .await,
    )
    .await;
    let image = |name: &'static str| {
        reqwest::multipart::Part::bytes(png(64, 64))
            .file_name(name)
            .mime_str("image/png")
            .unwrap()
    };
    let form = reqwest::multipart::Form::new()
        .part("background", image("sky.png"))
        .part("favicon", image("icon.png"));
    let settings = json_ok(
        ctx.api
            .http
            .patch(ctx.api.url("/api/v1/admin/settings"))
            .header("host", &ctx.api.host)
            .bearer_auth(&ctx.alice_token)
            .multipart(form)
            .send()
            .await
            .unwrap(),
    )
    .await;
    let background = settings["background"]["url"].as_str().unwrap();

    for (path, status) in [
        ("/account/login", StatusCode::OK),
        ("/auth/signup", StatusCode::OK),
        ("/auth/password/new", StatusCode::OK),
        ("/auth/confirmation/code", StatusCode::OK),
        ("/oauth/authorize/native?code=abc", StatusCode::OK),
        // A link from an email that no longer names anything.
        ("/unsubscribe", StatusCode::NOT_FOUND),
    ] {
        let html = page(path, status).await;
        for expected in [
            r#"data-site-palette="custom""#,
            r#"data-site-background-phones="none""#,
            "oklch(from #ff6600 min(l, 0.52) c h)",
            ":root:not(.dark){--background:#fdf6e3;",
            "html{font-family:ui-serif",
            "--sb-repeat:repeat;",
            r#"<div class="site-background-layer""#,
        ] {
            assert!(html.contains(expected), "{path} lacks {expected}: {html}");
        }
        assert!(
            html.contains(&format!(r#"--sb-image:url("{background}")"#)),
            "{path}: {html}"
        );
        // The uploaded favicon alone.
        assert!(!html.contains("eunha-symbol"), "{path}: {html}");
        assert!(!html.contains("/icons/favicon-"), "{path}: {html}");
        // The custom stylesheet can override everything before it.
        let custom = html.find("/css/custom-").expect(path);
        assert!(html.find("/auth.css").unwrap() < custom, "{path}");
        assert!(html.find("site-look").unwrap() < custom, "{path}");
        assert!(custom < html.find("</head>").unwrap(), "{path}");

        let href = &html[custom..];
        let css = ctx
            .api
            .get(&href[..href.find('"').unwrap()], None)
            .await
            .text()
            .await
            .unwrap();
        assert_eq!(css, ".card { border-width: 3px }");
    }
}
