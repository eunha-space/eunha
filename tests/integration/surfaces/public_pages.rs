//! What a browser, a crawler, a feed reader or another site's embed gets from
//! the paths the web app used to swallow.

use reqwest::StatusCode;
use serde_json::Value;

use crate::helpers::{set_setting, TestContext};

/// `/health` says OK without the web app, whatever state the app is in.
#[tokio::test]
async fn health_is_plain_ok() {
    let ctx = TestContext::new("web-health").await;
    let resp = ctx.api.get("/health", None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers()["content-type"]
        .to_str()
        .unwrap()
        .starts_with("text/plain"));
    assert_eq!(resp.text().await.unwrap(), "OK");
}

#[tokio::test]
async fn manifest_describes_the_instance() {
    let ctx = TestContext::new("web-manifest").await;
    for path in ["/manifest", "/manifest.json"] {
        let resp = ctx.api.get(path, None).await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()["cache-control"], "max-age=180, public");
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["display"], "standalone");
        assert_eq!(body["icons"].as_array().unwrap().len(), 9);
        assert_eq!(body["prefer_related_applications"], false);
        assert!(body.get("related_applications").is_none());
        // 5.0.0-rc.3 leaves the colours to the page's theme.
        assert!(body.get("theme_color").is_none());
        assert!(body.get("background_color").is_none());
    }
}

#[tokio::test]
async fn remote_interaction_helper_may_reach_any_server_but_only_be_framed_here() {
    let ctx = TestContext::new("web-interaction-helper").await;
    let resp = ctx.api.get("/remote_interaction_helper", None).await;
    let headers = resp.headers().clone();
    let csp = headers["content-security-policy"].to_str().unwrap();
    for directive in [
        "default-src 'none'",
        "frame-ancestors 'self'",
        "connect-src https:",
        "script-src 'self'",
    ] {
        assert!(csp.contains(directive), "{csp}");
    }
    assert_eq!(headers["x-frame-options"], "SAMEORIGIN");
    assert_eq!(headers["referrer-policy"], "no-referrer");
    // Built, the page is the helper's script, cached as upstream caches it.
    if resp.status() == StatusCode::OK {
        assert!(headers["cache-control"]
            .to_str()
            .unwrap()
            .starts_with("max-age=300, public"));
        let body = resp.text().await.unwrap();
        assert!(body.contains("remote_interaction_helper"), "{body}");
    } else {
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    }
}

#[tokio::test]
async fn old_paths_redirect_as_mastodon_routes_them() {
    let ctx = TestContext::new("web-redirects").await;
    for (path, status, location) in [
        (
            "/.well-known/change-password",
            301,
            "/account/password".to_owned(),
        ),
        (
            "/.well-known/proxy?uri=a%40b.example",
            301,
            "/authorize_interaction?uri=a%40b.example".to_owned(),
        ),
        (
            "/authorize_follow?acct=a%40b.example",
            301,
            "/authorize_interaction?acct=a%40b.example".to_owned(),
        ),
        (
            "/intent?uri=web%2Bmastodon%3A%2F%2Ffollow%3Furi%3Dacct%3Aa%40b.example",
            302,
            "/authorize_interaction?uri=a%40b.example".to_owned(),
        ),
        (
            "/intent?uri=web%2Bmastodon%3A%2F%2Fshare%3Ftext%3Dhi%2520there",
            302,
            "/share?text=hi%20there".to_owned(),
        ),
    ] {
        let resp = ctx.api.get(path, None).await;
        assert_eq!(resp.status().as_u16(), status, "{path}");
        assert_eq!(resp.headers()["location"], location.as_str(), "{path}");
    }
    for path in [
        "/intent",
        "/intent?uri=https%3A%2F%2Fexample.com",
        "/intent?uri=web%2Bmastodon%3A%2F%2Fnope",
    ] {
        let resp = ctx.api.get(path, None).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
    }
}

/// The address oEmbed hands out answers, framed by anyone, with the post in it.
#[tokio::test]
async fn embed_page_draws_a_public_post() {
    let ctx = TestContext::new("web-embed").await;
    let status = ctx
        .api
        .post_status(&ctx.alice_token, "Embed <me> please", "public")
        .await;
    let id = status["id"].as_str().unwrap();

    let url = format!("https://{}/@alice/{id}", ctx.domain);
    let oembed: Value = ctx
        .api
        .get(
            &format!("/api/oembed?url={}", urlencoding::encode(&url)),
            None,
        )
        .await
        .json()
        .await
        .unwrap();
    let html = oembed["html"].as_str().unwrap();
    assert!(
        html.contains(&format!(r#"data-embed-url="{url}/embed""#)),
        "{html}"
    );
    assert!(html.contains("/embed.js"), "{html}");

    let resp = ctx.api.get(&format!("/@alice/{id}/embed"), None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers().get("x-frame-options").is_none());
    assert_eq!(resp.headers()["cache-control"], "max-age=180, public");
    let page = resp.text().await.unwrap();
    assert!(page.contains("Embed &lt;me&gt; please"), "{page}");
    assert!(page.contains(r#"<meta name="robots" content="noindex" />"#));
    assert!(page.contains("setHeight"));
}

#[tokio::test]
async fn embed_page_refuses_what_is_hidden_or_boosted() {
    let ctx = TestContext::new("web-embed-refused").await;
    let private = ctx
        .api
        .post_status(&ctx.alice_token, "Followers only", "private")
        .await;
    let public = ctx
        .api
        .post_status(&ctx.alice_token, "Boost me", "public")
        .await;
    let boost: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{}/reblog", public["id"].as_str().unwrap()),
            Some(&ctx.alice_token),
            &serde_json::json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    for id in [
        private["id"].as_str().unwrap(),
        boost["id"].as_str().unwrap(),
        "999999999",
    ] {
        let resp = ctx.api.get(&format!("/@alice/{id}/embed"), None).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{id}");
    }
    let resp = ctx
        .api
        .get(
            &format!("/@bob/{}/embed", public["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn account_feed_carries_public_posts_and_leaves_the_rest_out() {
    let ctx = TestContext::new("web-rss-account").await;
    ctx.api
        .post_status(&ctx.alice_token, "A public <post> #rusty", "public")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "An unlisted post", "unlisted")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "A followers post", "private")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "A direct post", "direct")
        .await;

    let resp = ctx.api.get("/@alice.rss", None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()["content-type"],
        "application/rss+xml; charset=utf-8"
    );
    assert_eq!(resp.headers()["cache-control"], "max-age=60, public");
    let feed = resp.text().await.unwrap();
    roxmltree::Document::parse(&feed).expect("a feed is well-formed XML");
    assert!(feed.contains(r#"<rss version="2.0""#), "{feed}");
    assert!(feed.contains("A public"), "{feed}");
    assert!(feed.contains("<category>rusty</category>"), "{feed}");
    assert!(feed.contains("An unlisted post"), "{feed}");
    assert!(!feed.contains("A followers post"), "{feed}");
    assert!(!feed.contains("A direct post"), "{feed}");

    let feed = ctx
        .api
        .get("/@alice/tagged/rusty.rss", None)
        .await
        .text()
        .await
        .unwrap();
    assert!(feed.contains("A public"), "{feed}");
    assert!(!feed.contains("An unlisted post"), "{feed}");

    let feed = ctx
        .api
        .get("/@alice.rss?limit=1", None)
        .await
        .text()
        .await
        .unwrap();
    assert_eq!(feed.matches("<item>").count(), 1);

    let resp = ctx.api.get("/@nobody.rss", None).await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

/// An image without a thumbnail of its own gets its small version as the
/// account feed's `media:thumbnail`, as Mastodon 5.0's does; a tag's feed
/// still names only a thumbnail of its own.
#[tokio::test]
async fn account_feed_gives_every_attachment_a_thumbnail() {
    let ctx = TestContext::new("web-rss-thumbnail").await;
    let media: Value = ctx
        .api
        .post_multipart_file(
            "/api/v1/media",
            &ctx.alice_token,
            "test.png",
            "image/png",
            crate::helpers::tiny_png(),
            &[],
        )
        .await
        .json()
        .await
        .unwrap();
    let status: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &serde_json::json!({
                "status": "A picture #pictured",
                "visibility": "public",
                "media_ids": [media["id"]],
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    let small = status["media_attachments"][0]["preview_url"]
        .as_str()
        .unwrap()
        .to_owned();

    let feed = ctx.api.get("/@alice.rss", None).await.text().await.unwrap();
    roxmltree::Document::parse(&feed).expect("a feed is well-formed XML");
    assert!(
        feed.contains(&format!(r#"<media:thumbnail url="{small}"/>"#)),
        "{feed}"
    );
    let feed = ctx
        .api
        .get("/tags/pictured.rss", None)
        .await
        .text()
        .await
        .unwrap();
    assert!(feed.contains("A picture"), "{feed}");
    assert!(!feed.contains("media:thumbnail"), "{feed}");
}

#[tokio::test]
async fn account_feed_leaves_out_replies_to_others_until_asked() {
    let ctx = TestContext::new("web-rss-replies").await;
    let bobs = ctx
        .api
        .post_status(&ctx.bob_token, "From bob", "public")
        .await;
    let reply: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &serde_json::json!({
                "status": "@bob a reply to bob",
                "visibility": "public",
                "in_reply_to_id": bobs["id"],
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(reply["id"].is_string(), "{reply}");

    let feed = ctx.api.get("/@alice.rss", None).await.text().await.unwrap();
    assert!(!feed.contains("a reply to bob"), "{feed}");
    let feed = ctx
        .api
        .get("/@alice/with_replies.rss", None)
        .await
        .text()
        .await
        .unwrap();
    assert!(feed.contains("a reply to bob"), "{feed}");
}

#[tokio::test]
async fn tag_feed_carries_only_public_posts() {
    let ctx = TestContext::new("web-rss-tag").await;
    ctx.api
        .post_status(&ctx.alice_token, "Public #feedtag", "public")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "Unlisted #feedtag", "unlisted")
        .await;

    let resp = ctx.api.get("/tags/feedtag.rss", None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers()["cache-control"], "max-age=0, public");
    let feed = resp.text().await.unwrap();
    roxmltree::Document::parse(&feed).expect("a feed is well-formed XML");
    assert!(feed.contains("<title>#feedtag</title>"), "{feed}");
    assert!(feed.contains("Public"), "{feed}");
    assert!(!feed.contains("Unlisted"), "{feed}");

    let resp = ctx.api.get("/tags/nosuchtagatall.rss", None).await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

/// A closed instance tells a visitor nothing at these addresses.
#[tokio::test]
async fn limited_federation_shows_visitors_nothing() {
    let ctx = TestContext::with_instance("web-limited", |instance| {
        instance.limited_federation_mode = true;
    })
    .await;
    let status = ctx
        .api
        .post_status(&ctx.alice_token, "Inside only #closed", "public")
        .await;
    let id = status["id"].as_str().unwrap();
    for path in [
        "/@alice.rss".to_owned(),
        "/tags/closed.rss".to_owned(),
        format!("/@alice/{id}/embed"),
    ] {
        let resp = ctx.api.get(&path, None).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
    }
}

/// The heads themselves, which need no built web app to check.
#[tokio::test]
async fn account_and_post_heads_say_what_crawlers_read() {
    use eunha::web::pages::{
        account_head, owner, readable_status, status_head, tag_head, Owner, Tab,
    };

    let ctx = TestContext::new("web-heads").await;
    let status = ctx
        .api
        .post_status(&ctx.alice_token, "A post with <brackets>", "public")
        .await;
    let id: i64 = status["id"].as_str().unwrap().parse().unwrap();

    let Owner::Found(account) = owner(&ctx.state, "ALICE").await.unwrap() else {
        panic!("alice has an account");
    };
    let head = account_head(&ctx.state, &account, &Tab::Posts).await;
    assert!(head
        .title
        .as_deref()
        .unwrap()
        .contains(&format!("@alice@{}", ctx.domain)));
    assert!(head.head.contains(r#"type="application/rss+xml""#));
    assert!(head
        .head
        .contains(&format!(r#"href="https://{}/@alice.rss""#, ctx.domain)));
    assert!(head
        .head
        .contains(r#"property="og:type" content="profile""#));
    assert!(head.link.as_deref().unwrap().contains(r#"rel="lrdd""#));

    let row = readable_status(&ctx.state, account.id, id)
        .await
        .unwrap()
        .unwrap();
    let entity = eunha::entities::statuses::serialize_status(&ctx.state, &row, None)
        .await
        .unwrap();
    let head = status_head(&ctx.state, &account, &row, &entity)
        .await
        .unwrap();
    assert!(head
        .head
        .contains(r#"property="og:type" content="article""#));
    assert!(
        head.head.contains("A post with &lt;brackets&gt;"),
        "{}",
        head.head
    );
    assert!(!head.head.contains("<brackets>"), "{}", head.head);
    assert!(head.head.contains("application/json+oembed"));
    assert!(head.head.contains(r#"<script type="application/ld+json">"#));
    assert!(head
        .head
        .contains(r#"property="twitter:card" content="summary""#));

    let head = tag_head(
        &ctx.state,
        "rusty",
        &format!("https://{}/tags/rusty", ctx.domain),
    )
    .await;
    assert!(head
        .head
        .contains(r#"<meta name="robots" content="noindex" />"#));
    assert!(head.head.contains("/tags/rusty.rss"));
}

/// The schema.org JSON-LD a head carries.
fn seo_schema(head: &str) -> Value {
    let start = head
        .find(r#"<script type="application/ld+json">"#)
        .expect("a schema")
        + r#"<script type="application/ld+json">"#.len();
    let end = start + head[start..].find("</script>").unwrap();
    serde_json::from_str(&head[start..end]).unwrap()
}

/// `SEO::ProfilePageSerializer` on a profile, and on a post a full author, the
/// post it replies to and the one it quotes, as Mastodon 5.0's do.
#[tokio::test]
async fn heads_carry_schema_org_profiles_replies_and_quotes() {
    use eunha::web::pages::{account_head, owner, readable_status, status_head, Owner, Tab};

    let ctx = TestContext::new("web-seo").await;
    let Owner::Found(account) = owner(&ctx.state, "alice").await.unwrap() else {
        panic!("alice has an account");
    };
    let head = account_head(&ctx.state, &account, &Tab::Posts).await;
    let profile = seo_schema(&head.head);
    assert_eq!(profile["@context"], "https://schema.org");
    assert_eq!(profile["@type"], "ProfilePage");
    assert!(profile["datePublished"].as_str().unwrap().ends_with('Z'));
    let person = &profile["mainEntity"];
    assert_eq!(person["@type"], "Person");
    assert_eq!(person["identifier"], format!("alice@{}", ctx.domain));
    assert_eq!(person["url"], format!("https://{}/@alice", ctx.domain));
    assert_eq!(
        person["agentInteractionStatistic"][0]["interactionType"],
        "https://schema.org/WriteAction"
    );
    assert!(person["image"].as_str().unwrap().starts_with("http"));

    let first = ctx
        .api
        .post_status(&ctx.alice_token, "The first", "public")
        .await;
    let first_id = first["id"].as_str().unwrap();
    let reply: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &serde_json::json!({
                "status": "A reply that quotes",
                "visibility": "public",
                "in_reply_to_id": first_id,
                "quoted_status_id": first_id,
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    let id: i64 = reply["id"].as_str().unwrap().parse().unwrap();
    let row = readable_status(&ctx.state, account.id, id)
        .await
        .unwrap()
        .unwrap();
    let entity = eunha::entities::statuses::serialize_status(&ctx.state, &row, None)
        .await
        .unwrap();
    let head = status_head(&ctx.state, &account, &row, &entity)
        .await
        .unwrap();
    let posting = seo_schema(&head.head);
    let first_url = format!("https://{}/@alice/{first_id}", ctx.domain);
    assert_eq!(posting["@type"], "SocialMediaPosting");
    assert_eq!(
        posting["parentItem"],
        serde_json::json!({"@type": "SocialMediaPosting", "url": first_url})
    );
    assert_eq!(
        posting["sharedContent"],
        serde_json::json!({"@type": "SocialMediaPosting", "url": first_url})
    );
    assert_eq!(posting["author"]["@type"], "Person");
    assert_eq!(
        posting["author"]["agentInteractionStatistic"][0]["userInteractionCount"],
        2
    );
    assert!(posting["datePublished"].as_str().unwrap().ends_with('Z'));
    assert_eq!(posting["dateModified"], Value::Null);

    // Opted out of indexing, a profile carries no schema.
    sqlx::query("UPDATE users SET settings = '{\"noindex\":true}' WHERE account_id = $1")
        .bind(account.id)
        .execute(&ctx.db)
        .await
        .unwrap();
    let head = account_head(&ctx.state, &account, &Tab::Posts).await;
    assert!(
        !head.head.contains(r#"<script type="application/ld+json">"#),
        "{}",
        head.head
    );
}

/// Pages for what a visitor may not see answer as Mastodon's do, the web app
/// loading underneath so a signed-in member can still read it.
#[tokio::test]
async fn pages_answer_with_mastodons_statuses() {
    let ctx = TestContext::new("web-statuses").await;
    let private = ctx
        .api
        .post_status(&ctx.alice_token, "Followers only", "private")
        .await;
    let public = ctx
        .api
        .post_status(&ctx.alice_token, "Boost me", "public")
        .await;
    let boost: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{}/reblog", public["id"].as_str().unwrap()),
            Some(&ctx.bob_token),
            &serde_json::json!({}),
        )
        .await
        .json()
        .await
        .unwrap();

    for path in [
        "/@nobody".to_owned(),
        format!("/@alice/{}", private["id"].as_str().unwrap()),
        "/@alice/999999999".to_owned(),
        "/tags/nosuchtagatall".to_owned(),
    ] {
        let resp = ctx.api.get(&path, None).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(resp.headers()["vary"], "Accept, Accept-Language, Cookie");
    }

    // A boost's page is the original's.
    let resp = ctx
        .api
        .get(&format!("/@bob/{}", boost["id"].as_str().unwrap()), None)
        .await;
    assert_eq!(resp.status(), StatusCode::FOUND);
    assert!(resp.headers()["location"]
        .to_str()
        .unwrap()
        .ends_with(&format!("/@alice/{}", public["id"].as_str().unwrap())));

    // Cached, and with its headers, whether or not the web app is built.
    let resp = ctx
        .api
        .get(&format!("/@alice/{}", public["id"].as_str().unwrap()), None)
        .await;
    assert_eq!(resp.headers()["cache-control"], "max-age=10, public");
    assert!(resp.headers()["link"]
        .to_str()
        .unwrap()
        .contains("activity+json"));
}

/// A post with one attachment, made to stand for a video once uploaded: the
/// attachment's address (`MediaAttachment#to_param`, its id, as new media has
/// no shortcode), the post, and the attachment's id.
async fn post_with_video(ctx: &TestContext, visibility: &str) -> (String, Value, String) {
    let media: Value = ctx
        .api
        .post_multipart_file(
            "/api/v1/media",
            &ctx.alice_token,
            "test.png",
            "image/png",
            crate::helpers::tiny_png(),
            &[],
        )
        .await
        .json()
        .await
        .unwrap();
    let media_id = media["id"].as_str().unwrap().to_owned();
    // `MediaAttachment.types[:video]`, so that the post plays.
    sqlx::query(
        "UPDATE media_attachments SET type = 2, file_content_type = 'video/mp4',
                description = 'A clip' WHERE id = $1",
    )
    .bind(media_id.parse::<i64>().unwrap())
    .execute(&ctx.db)
    .await
    .unwrap();
    let status: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &serde_json::json!({
                "status": "A clip",
                "visibility": visibility,
                "media_ids": [media_id],
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    (media_id.clone(), status, media_id)
}

#[tokio::test]
async fn media_pages_send_the_file_and_play_it_for_any_site() {
    let ctx = TestContext::new("web-media-player").await;
    let (shortcode, status, media_id) = post_with_video(&ctx, "public").await;
    let file = status["media_attachments"][0]["url"]
        .as_str()
        .unwrap()
        .to_owned();

    // `MediaController#show`, by id, and by the shortcode older media has.
    let legacy = "abcdefghijklmnopqrs";
    sqlx::query("UPDATE media_attachments SET shortcode = $1 WHERE id = $2")
        .bind(legacy)
        .bind(media_id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();
    for id in [legacy, media_id.as_str()] {
        let resp = ctx.api.get(&format!("/media/{id}"), None).await;
        assert_eq!(resp.status(), StatusCode::FOUND);
        assert_eq!(resp.headers()["location"], file.as_str());
    }

    let resp = ctx
        .api
        .get(&format!("/media/{shortcode}/player"), None)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    // Any site may frame it.
    assert!(resp.headers().get("x-frame-options").is_none());
    let body = resp.text().await.unwrap();
    assert!(body.contains("<video"), "{body}");
    assert!(body.contains(&format!(r#"src="{file}""#)), "{body}");
    assert!(body.contains(r#"aria-label="A clip""#), "{body}");

    // The post's page names the player, as a player card and in its schema.
    // Its head is read directly: the page around it needs the built web app.
    use eunha::web::pages::{owner, readable_status, status_head, Owner};
    let Owner::Found(account) = owner(&ctx.state, "alice").await.unwrap() else {
        panic!("alice has an account");
    };
    let id: i64 = status["id"].as_str().unwrap().parse().unwrap();
    let db_status = readable_status(&ctx.state, account.id, id)
        .await
        .unwrap()
        .unwrap();
    let entity = eunha::entities::statuses::serialize_status(&ctx.state, &db_status, None)
        .await
        .unwrap();
    let page = status_head(&ctx.state, &account, &db_status, &entity)
        .await
        .unwrap()
        .head;
    // Named by the shortcode, now that it has one.
    let player = format!("/media/{legacy}/player");
    assert!(
        page.contains(r#"property="twitter:card" content="player""#),
        "{page}"
    );
    assert!(page.contains(r#"property="twitter:player""#), "{page}");
    assert!(page.contains(&player), "{page}");
    assert!(page.contains(r#""embedUrl""#), "{page}");
}

#[tokio::test]
async fn media_pages_refuse_what_a_visitor_cannot_see_or_play() {
    let ctx = TestContext::new("web-media-refused").await;
    let (shortcode, _, _) = post_with_video(&ctx, "private").await;
    for path in [
        format!("/media/{shortcode}"),
        format!("/media/{shortcode}/player"),
    ] {
        let resp = ctx.api.get(&path, None).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
    }
    for path in ["/media/nope", "/media/123/player"] {
        let resp = ctx.api.get(path, None).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
    }

    // An image is sent, but has no player (`check_playable`).
    let (shortcode, _, media_id) = post_with_video(&ctx, "public").await;
    sqlx::query(
        "UPDATE media_attachments SET type = 0, file_content_type = 'image/png' WHERE id = $1",
    )
    .bind(media_id.parse::<i64>().unwrap())
    .execute(&ctx.db)
    .await
    .unwrap();
    let resp = ctx.api.get(&format!("/media/{shortcode}"), None).await;
    assert_eq!(resp.status(), StatusCode::FOUND);
    let resp = ctx
        .api
        .get(&format!("/media/{shortcode}/player"), None)
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

/// What the page's `landing-page` says a visitor's `/` is
/// (`landing-page-local-by-default`); the page itself needs the built web
/// client, which these tests run without.
#[tokio::test]
async fn landing_page_is_one_a_visitor_can_read() {
    let ctx = TestContext::new("web-landing-page").await;
    async fn page(ctx: &TestContext, posts_trend: bool) -> &'static str {
        // `set_setting` writes past the settings the instance keeps.
        eunha::settings::changed(&ctx.state).await;
        let settings = eunha::settings::Snapshot::load(&ctx.state).await;
        eunha::web::landing_page(&ctx.state, &settings, posts_trend)
    }

    // Nobody has chosen: the local timeline, whatever trends.
    assert_eq!(page(&ctx, true).await, "local_feed");

    for (access, chosen, trending, quiet) in [
        ("public", "trends", "trends", "local_feed"),
        ("public", "overview", "overview", "overview"),
        ("public", "local_feed", "local_feed", "local_feed"),
        ("public", "about", "about", "about"),
        ("authenticated", "trends", "trends", "about"),
        ("authenticated", "overview", "overview", "overview"),
        ("authenticated", "local_feed", "about", "about"),
        ("disabled", "local_feed", "about", "about"),
    ] {
        set_setting(&ctx.db, "local_live_feed_access", access).await;
        set_setting(&ctx.db, "landing_page", chosen).await;
        assert_eq!(page(&ctx, true).await, trending, "{access} {chosen}");
        assert_eq!(page(&ctx, false).await, quiet, "{access} {chosen}, quiet");
    }
}

/// An instance closed to visitors has no posts or trends to show them.
#[tokio::test]
async fn landing_page_shows_no_posts_when_closed_to_visitors() {
    for (label, limited) in [("landing-closed-lfm", true), ("landing-closed-api", false)] {
        let ctx = TestContext::with_instance(label, |instance| {
            if limited {
                instance.limited_federation_mode = true;
            } else {
                instance.disallow_unauthenticated_api_access = true;
            }
        })
        .await;
        for (chosen, shown) in [
            ("trends", "about"),
            ("overview", "overview"),
            ("local_feed", "about"),
        ] {
            set_setting(&ctx.db, "landing_page", chosen).await;
            eunha::settings::changed(&ctx.state).await;
            let settings = eunha::settings::Snapshot::load(&ctx.state).await;
            assert_eq!(
                eunha::web::landing_page(&ctx.state, &settings, true),
                shown,
                "{chosen}"
            );
            assert!(!eunha::web::local_feed_for_visitors(&ctx.state, &settings));
        }
    }
}

/// What the page's `local-feed-has-posts` says is whether the API has any post
/// of the local timeline for a visitor.
#[tokio::test]
async fn the_page_says_whether_the_local_timeline_has_posts() {
    let ctx = TestContext::new("web-local-feed-has-posts").await;
    async fn has_posts(ctx: &TestContext) -> bool {
        let said = eunha::api::mastodon::timelines::local_timeline_has_posts(&ctx.state).await;
        let listed: Vec<serde_json::Value> = ctx
            .api
            .get("/api/v1/timelines/public?local=true", None)
            .await
            .json()
            .await
            .unwrap();
        assert_eq!(said, !listed.is_empty(), "{listed:?}");
        said
    }

    assert!(!has_posts(&ctx).await);
    ctx.api
        .post_status(&ctx.alice_token, "followers only", "private")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "@bob hello", "public")
        .await;
    assert!(!has_posts(&ctx).await);
    ctx.api
        .post_status(&ctx.alice_token, "hello", "public")
        .await;
    assert!(has_posts(&ctx).await);

    sqlx::query("UPDATE accounts SET silenced_at = now() WHERE domain IS NULL")
        .execute(&ctx.db)
        .await
        .unwrap();
    assert!(!has_posts(&ctx).await);
}

/// What the page's `live-feed-access` says is what `/api/v2/instance` does,
/// but for the remote feed of limited federation mode, which nobody is offered.
#[tokio::test]
async fn the_page_says_who_may_read_the_live_feeds() {
    for (label, limited) in [("web-feed-access", false), ("web-feed-access-lfm", true)] {
        let ctx = TestContext::with_instance(label, |instance| {
            instance.limited_federation_mode = limited;
        })
        .await;
        for (local, remote) in [("public", "authenticated"), ("authenticated", "disabled")] {
            set_setting(&ctx.db, "local_live_feed_access", local).await;
            set_setting(&ctx.db, "remote_live_feed_access", remote).await;
            eunha::settings::changed(&ctx.state).await;
            let settings = eunha::settings::Snapshot::load(&ctx.state).await;
            let remote = if limited { "limited" } else { remote };
            assert_eq!(
                eunha::web::live_feed_access(&ctx.state, &settings),
                format!("{local} {remote}")
            );
        }
    }
}

/// Something remote is shown to visitors on its own server: its page here
/// says where they go, and that page links the original.
#[tokio::test]
async fn remote_pages_send_visitors_to_the_original() {
    let ctx = TestContext::new("web-redirect-remote").await;
    let carol: i64 = sqlx::query_scalar(
        "INSERT INTO accounts (username, domain, uri, url, created_at, updated_at)
         VALUES ('carol', 'remote.example', 'https://remote.example/users/carol',
                 'https://remote.example/@carol?a=1&b=2', now(), now())
         RETURNING id",
    )
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    let mut posts = Vec::new();
    // Public, with no page of its own but its URI; and followers-only.
    for (visibility, n) in [(0, 1), (2, 2)] {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO statuses (account_id, text, uri, visibility, local, created_at, updated_at)
             VALUES ($1, 'hi', $2, $3, false, now(), now()) RETURNING id",
        )
        .bind(carol)
        .bind(format!("https://remote.example/notes/{n}"))
        .bind(visibility)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
        posts.push(id);
    }
    let alice: i64 =
        sqlx::query_scalar("SELECT id FROM accounts WHERE username = 'alice' AND domain IS NULL")
            .fetch_one(&ctx.db)
            .await
            .unwrap();

    for (path, original) in [
        (
            format!("/redirect/accounts/{carol}"),
            "https://remote.example/@carol?a=1&amp;b=2",
        ),
        (
            format!("/redirect/statuses/{}", posts[0]),
            "https://remote.example/notes/1",
        ),
    ] {
        let resp = ctx.api.get(&path, None).await;
        assert_eq!(resp.status(), StatusCode::OK, "{path}");
        assert_eq!(resp.headers()["vary"], "Accept-Language, Cookie");
        // minijinja writes `/` in an attribute as `&#x2f;`.
        let body = resp.text().await.unwrap().replace("&#x2f;", "/");
        assert!(
            body.contains(&format!(r#"<a href="{original}" rel="noopener">"#)),
            "{body}"
        );
        assert!(body.contains("noindex"), "{body}");
        assert!(body.contains("You are leaving"), "{body}");
    }
    for path in [
        format!("/redirect/accounts/{alice}"),
        format!("/redirect/accounts/{carol}.json"),
        format!("/redirect/statuses/{}", posts[1]),
        "/redirect/statuses/1".to_owned(),
        "/redirect/nothing/1".to_owned(),
    ] {
        let resp = ctx.api.get(&path, None).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
    }

    // The pages themselves, which are the web app: nothing to read unless it
    // is built, but for their status.
    for (path, to) in [
        (
            "/@Carol@remote.example".to_owned(),
            Some(format!("/redirect/accounts/{carol}")),
        ),
        (
            "/@carol@remote.example/followers".to_owned(),
            Some(format!("/redirect/accounts/{carol}")),
        ),
        (
            format!("/@carol@remote.example/{}", posts[0]),
            Some(format!("/redirect/statuses/{}", posts[0])),
        ),
        (format!("/@carol@remote.example/{}", posts[1]), None),
        ("/@nobody@remote.example".to_owned(), None),
    ] {
        let resp = ctx.api.get(&path, None).await;
        if to.is_none() {
            assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
        } else if resp.status() == StatusCode::SERVICE_UNAVAILABLE {
            continue;
        }
        let body = resp.text().await.unwrap();
        match to {
            Some(to) => assert!(
                body.contains(&format!(r#"<meta name="visitors-go-to" content="{to}" />"#)),
                "{body}"
            ),
            None => assert!(!body.contains("visitors-go-to"), "{body}"),
        }
    }
    let local = ctx.api.get("/@alice", None).await.text().await.unwrap();
    assert!(!local.contains("visitors-go-to"), "{local}");
}
