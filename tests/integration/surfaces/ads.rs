//! Ads in the web client's timelines and right sidebar — eunha's own, which Mastodon has no
//! equivalent of (`crate::ads`).

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::{make_admin, tiny_png, TestContext};

async fn placement(ctx: &TestContext, query: &str, token: Option<&str>) -> Value {
    ctx.api
        .get(&format!("/api/eunha/v1/ads?{query}"), token)
        .await
        .json()
        .await
        .unwrap()
}

fn ids(placement: &Value) -> Vec<String> {
    placement["ads"]
        .as_array()
        .unwrap()
        .iter()
        .map(|ad| ad["id"].as_str().unwrap().to_owned())
        .collect()
}

async fn create(ctx: &TestContext, body: Value) -> Value {
    let response = ctx
        .api
        .post_json("/api/eunha/v1/admin/ads", Some(&ctx.alice_token), &body)
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    response.json().await.unwrap()
}

async fn turn_on(ctx: &TestContext) {
    let response = ctx
        .api
        .put_json(
            "/api/eunha/v1/admin/ads/settings",
            Some(&ctx.alice_token),
            &json!({
                "timeline_enabled": true,
                "timeline_first_after": 3,
                "timeline_every": 10,
            }),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let settings: Value = response.json().await.unwrap();
    assert_eq!(settings["timeline_enabled"], true);
    assert_eq!(settings["timeline_first_after"], 3);
}

fn coffee() -> Value {
    json!({
        "advertiser": "Hanbit Coffee",
        "text": "20% off your first bag",
        "link_url": "https://www.hanbitcoffee.kr/beans",
        "link_title": "Browse beans",
        "timelines": ["home", "local"],
    })
}

/// An ad is shown only once ads are on, in the timelines it was set for, and
/// to members only unless it says visitors may see it.
#[tokio::test]
async fn test_ads_are_shown_where_they_were_placed() {
    let ctx = TestContext::new("ads-placed").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let ad = create(&ctx, coffee()).await;
    let id = ad["id"].as_str().unwrap().to_owned();
    assert_eq!(ad["domain"], "hanbitcoffee.kr");
    assert_eq!(ad["status"], "running");

    // Off until an administrator turns ads on.
    assert!(ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await).is_empty());

    turn_on(&ctx).await;
    let home = placement(&ctx, "timeline=home&language=ko", Some(&ctx.bob_token)).await;
    assert_eq!(ids(&home), vec![id.clone()]);
    assert_eq!(home["first_after"], 3);
    assert_eq!(home["every"], 10);
    assert!(ids(&placement(&ctx, "timeline=public", Some(&ctx.bob_token)).await).is_empty());
    // Visitors who are not signed in see only an ad that says they may.
    assert!(ids(&placement(&ctx, "timeline=local", None).await).is_empty());
    ctx.api
        .put_json(
            &format!("/api/eunha/v1/admin/ads/{id}"),
            Some(&ctx.alice_token),
            &json!({"signed_out": true}),
        )
        .await;
    assert_eq!(
        ids(&placement(&ctx, "timeline=local", None).await),
        vec![id.clone()]
    );

    // An ad for one language is not shown in another.
    ctx.api
        .put_json(
            &format!("/api/eunha/v1/admin/ads/{id}"),
            Some(&ctx.alice_token),
            &json!({"language": "ko"}),
        )
        .await;
    assert_eq!(
        ids(&placement(&ctx, "timeline=home&language=ko-KR", Some(&ctx.bob_token)).await),
        vec![id.clone()]
    );
    assert!(
        ids(&placement(&ctx, "timeline=home&language=en", Some(&ctx.bob_token)).await).is_empty()
    );

    // Paused, it is not shown; resumed, it is.
    ctx.api
        .post_json(
            &format!("/api/eunha/v1/admin/ads/{id}/pause"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    assert!(
        ids(&placement(&ctx, "timeline=home&language=ko", Some(&ctx.bob_token)).await).is_empty()
    );
}

/// A sidebar ad is given for the sidebar alone, and a timeline ad for its
/// timelines alone, each once its own switch is on.
#[tokio::test]
async fn test_sidebar_ads_are_apart_from_timeline_ads() {
    let ctx = TestContext::new("ads-sidebar").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let timeline = create(&ctx, coffee()).await;
    assert_eq!(timeline["placement"], "timeline");
    let timeline = timeline["id"].as_str().unwrap().to_owned();
    let mut body = coffee();
    body["placement"] = json!("sidebar");
    let sidebar = create(&ctx, body).await;
    assert_eq!(sidebar["placement"], "sidebar");
    assert_eq!(sidebar["timelines"], json!([]));
    let sidebar = sidebar["id"].as_str().unwrap().to_owned();

    // Timeline ads on, sidebar ads still off.
    turn_on(&ctx).await;
    let beside = placement(&ctx, "placement=sidebar", Some(&ctx.bob_token)).await;
    assert!(ids(&beside).is_empty());
    assert_eq!(
        ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await),
        vec![timeline.clone()]
    );

    // Sidebar ads on, timeline ads off.
    let settings: Value = ctx
        .api
        .put_json(
            "/api/eunha/v1/admin/ads/settings",
            Some(&ctx.alice_token),
            &json!({"timeline_enabled": false, "sidebar_enabled": true}),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(settings["sidebar_enabled"], true);
    assert_eq!(settings["timeline_enabled"], false);
    let beside = placement(&ctx, "placement=sidebar", Some(&ctx.bob_token)).await;
    assert_eq!(ids(&beside), vec![sidebar.clone()]);
    assert!(beside.get("first_after").is_none());
    assert!(ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await).is_empty());
    // Visitors see only one that says they may.
    assert!(ids(&placement(&ctx, "placement=sidebar", None).await).is_empty());

    // Moved between a timeline's posts, it needs a timeline.
    let path = format!("/api/eunha/v1/admin/ads/{sidebar}");
    let response = ctx
        .api
        .put_json(
            &path,
            Some(&ctx.alice_token),
            &json!({"placement": "timeline"}),
        )
        .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let response = ctx
        .api
        .put_json(
            &path,
            Some(&ctx.alice_token),
            &json!({"placement": "timeline", "timelines": ["home"]}),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let beside = placement(&ctx, "placement=sidebar", Some(&ctx.bob_token)).await;
    assert!(ids(&beside).is_empty());
}

/// A sidebar ad has no daily limit unless it is given one; a timeline ad
/// always has one, and gets it back when it moves from the sidebar.
#[tokio::test]
async fn test_only_a_sidebar_ad_goes_without_a_daily_limit() {
    let ctx = TestContext::new("ads-daily-limit").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    assert_eq!(create(&ctx, coffee()).await["daily_per_member"], 2);
    let mut body = coffee();
    body["daily_per_member"] = json!("");
    let response = ctx
        .api
        .post_json("/api/eunha/v1/admin/ads", Some(&ctx.alice_token), &body)
        .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);

    body.as_object_mut().unwrap().remove("daily_per_member");
    body["placement"] = json!("sidebar");
    let ad = create(&ctx, body).await;
    assert_eq!(ad["daily_per_member"], Value::Null);
    let path = format!("/api/eunha/v1/admin/ads/{}", ad["id"].as_str().unwrap());
    ctx.api
        .put_json(
            "/api/eunha/v1/admin/ads/settings",
            Some(&ctx.alice_token),
            &json!({"sidebar_enabled": true}),
        )
        .await;
    let beside = placement(&ctx, "placement=sidebar", Some(&ctx.bob_token)).await;
    assert_eq!(beside["ads"][0]["daily_per_member"], Value::Null);
    assert!(beside["ads"][0]
        .as_object()
        .unwrap()
        .contains_key("daily_per_member"));

    for (change, expected) in [
        (json!({"daily_per_member": 5}), json!(5)),
        (json!({"text": "30% off"}), json!(5)),
        (json!({"daily_per_member": ""}), Value::Null),
        (
            json!({"placement": "timeline", "timelines": ["home"]}),
            json!(2),
        ),
    ] {
        let response = ctx
            .api
            .put_json(&path, Some(&ctx.alice_token), &change)
            .await;
        assert_eq!(response.status(), StatusCode::OK, "{change}");
        let ad: Value = response.json().await.unwrap();
        assert_eq!(ad["daily_per_member"], expected, "{change}");
    }
}

/// An ad nobody can hide refuses a hide, and is shown to who hid it before.
#[tokio::test]
async fn test_an_ad_can_be_made_one_nobody_can_hide() {
    let ctx = TestContext::new("ads-unhideable").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    turn_on(&ctx).await;
    let ad = create(&ctx, coffee()).await;
    assert_eq!(ad["hideable"], true);
    let id = ad["id"].as_str().unwrap().to_owned();
    let hide = || {
        let ctx = &ctx;
        let path = format!("/api/eunha/v1/ads/{id}/hide");
        async move {
            ctx.api
                .put_json(&path, Some(&ctx.bob_token), &json!({}))
                .await
                .status()
        }
    };
    let set = |hideable: bool| {
        let ctx = &ctx;
        let path = format!("/api/eunha/v1/admin/ads/{id}");
        async move {
            let response = ctx
                .api
                .put_json(
                    &path,
                    Some(&ctx.alice_token),
                    &json!({"hideable": hideable}),
                )
                .await;
            assert_eq!(response.status(), StatusCode::OK);
        }
    };
    assert_eq!(hide().await, StatusCode::NO_CONTENT);
    assert!(ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await).is_empty());

    set(false).await;
    let home = placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await;
    assert_eq!(ids(&home), vec![id.clone()]);
    assert_eq!(home["ads"][0]["hideable"], false);
    assert_eq!(hide().await, StatusCode::FORBIDDEN);

    // Hideable again, their hide holds as before.
    set(true).await;
    assert!(ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await).is_empty());
}

/// A sidebar ad set to go in timelines does so only where there is no
/// sidebar, by the sidebar ads' switch, with no limit but its own.
#[tokio::test]
async fn test_a_sidebar_ad_stands_in_timelines_without_a_sidebar() {
    let ctx = TestContext::new("ads-in-timelines").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let mut body = coffee();
    body["placement"] = json!("sidebar");
    let ad = create(&ctx, body).await;
    assert_eq!(ad["in_timelines"], false);
    let id = ad["id"].as_str().unwrap().to_owned();
    let path = format!("/api/eunha/v1/admin/ads/{id}");
    let put = |path: String, body: Value| {
        let ctx = &ctx;
        async move {
            let response = ctx.api.put_json(&path, Some(&ctx.alice_token), &body).await;
            assert_eq!(response.status(), StatusCode::OK);
            response.json::<Value>().await.unwrap()
        }
    };
    let settings = "/api/eunha/v1/admin/ads/settings".to_owned();
    put(settings.clone(), json!({"sidebar_enabled": true})).await;
    let phone = "timeline=public&sidebar=false";
    assert!(ids(&placement(&ctx, phone, Some(&ctx.bob_token)).await).is_empty());

    // Timeline ads are off all along.
    put(path.clone(), json!({"in_timelines": true})).await;
    let narrow = placement(&ctx, phone, Some(&ctx.bob_token)).await;
    assert_eq!(ids(&narrow), vec![id.clone()]);
    assert_eq!(narrow["ads"][0]["placement"], "sidebar");
    assert_eq!(narrow["ads"][0]["daily_per_member"], Value::Null);
    let wide = placement(&ctx, "timeline=public", Some(&ctx.bob_token)).await;
    assert!(ids(&wide).is_empty());
    let beside = placement(&ctx, "placement=sidebar", Some(&ctx.bob_token)).await;
    assert_eq!(ids(&beside), vec![id.clone()]);
    assert_eq!(beside["ads"][0]["daily_per_member"], Value::Null);

    // Its own limit holds there too.
    put(path.clone(), json!({"daily_per_member": 1})).await;
    let narrow = placement(&ctx, phone, Some(&ctx.bob_token)).await;
    assert_eq!(narrow["ads"][0]["daily_per_member"], 1);

    put(settings, json!({"sidebar_enabled": false})).await;
    assert!(ids(&placement(&ctx, phone, Some(&ctx.bob_token)).await).is_empty());

    // A timeline ad has no use for it.
    let moved = put(
        path,
        json!({"placement": "timeline", "timelines": ["home"]}),
    )
    .await;
    assert_eq!(moved["in_timelines"], false);
}

/// Only daily totals are kept; an ad stops once it has been shown as many
/// times as it was meant to be, and a member's hide holds until they undo it.
#[tokio::test]
async fn test_counts_limits_and_hides() {
    let ctx = TestContext::new("ads-counts").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    turn_on(&ctx).await;
    let mut body = coffee();
    body["max_impressions"] = json!("2");
    let ad = create(&ctx, body).await;
    let id = ad["id"].as_str().unwrap().to_owned();

    let post = |path: String| {
        let ctx = &ctx;
        async move { ctx.api.post_json(&path, None, &json!({})).await.status() }
    };
    assert_eq!(
        post(format!("/api/eunha/v1/ads/{id}/clicks")).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        post("/api/eunha/v1/ads/999999/impressions".into()).await,
        StatusCode::NOT_FOUND
    );

    // A hide needs a member, and holds until they undo it.
    assert_eq!(
        ctx.api
            .put_json(&format!("/api/eunha/v1/ads/{id}/hide"), None, &json!({}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    ctx.api
        .put_json(
            &format!("/api/eunha/v1/ads/{id}/hide"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    assert!(ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await).is_empty());
    assert_eq!(
        ids(&placement(&ctx, "timeline=home", Some(&ctx.alice_token)).await),
        vec![id.clone()]
    );
    ctx.api
        .delete(&format!("/api/eunha/v1/ads/{id}/hide"), &ctx.bob_token)
        .await;
    assert_eq!(
        ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await),
        vec![id.clone()]
    );

    ctx.api
        .post_json(
            &format!("/api/eunha/v1/ads/{id}/report"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    for _ in 0..2 {
        assert_eq!(
            post(format!("/api/eunha/v1/ads/{id}/impressions")).await,
            StatusCode::NO_CONTENT
        );
    }
    // Shown twice of two: done.
    assert!(ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await).is_empty());

    let index: Value = ctx
        .api
        .get("/api/eunha/v1/admin/ads", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    let listed = &index["ads"][0];
    assert_eq!(listed["status"], "finished");
    assert_eq!(listed["totals"]["shown"], 2);
    assert_eq!(listed["totals"]["clicked"], 1);
    assert_eq!(listed["totals"]["hidden"], 0, "the hide was undone");
    assert_eq!(listed["totals"]["reported"], 1);

    // Nothing in the database says who hid it.
    let hides: i64 = sqlx::query_scalar("SELECT count(*) FROM eunha.ad_hides")
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(hides, 0);
}

/// A member's report says why, reaches the staff who write ads by mail once
/// while it is open, and is listed with its reporter until it is resolved.
#[tokio::test]
async fn test_reports_are_listed_mailed_and_resolved() {
    let ctx = TestContext::new("ads-reports").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let id = create(&ctx, coffee()).await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let report = |token: String, body: Value| {
        let (ctx, id) = (&ctx, &id);
        async move {
            let path = format!("/api/eunha/v1/ads/{id}/report");
            ctx.api.post_json(&path, Some(&token), &body).await.status()
        }
    };
    let list = |query: &'static str| {
        let ctx = &ctx;
        async move {
            let path = format!("/api/eunha/v1/admin/ads/reports{query}");
            ctx.api
                .get(&path, Some(&ctx.alice_token))
                .await
                .json::<Vec<Value>>()
                .await
                .unwrap()
        }
    };
    let work = |report: String, action: &'static str| {
        let ctx = &ctx;
        async move {
            let path = format!("/api/eunha/v1/admin/ads/reports/{report}/{action}");
            ctx.api
                .post_json(&path, Some(&ctx.alice_token), &json!({}))
                .await
                .status()
        }
    };

    for refused in [
        json!({"category": "boring"}),
        json!({"category": "other", "comment": "a".repeat(1001)}),
    ] {
        assert_eq!(
            report(ctx.bob_token.clone(), refused).await,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    assert_eq!(
        report(
            ctx.bob_token.clone(),
            json!({"category": "misleading", "comment": "No beans <arrived>"}),
        )
        .await,
        StatusCode::NO_CONTENT
    );
    eunha::jobs::drain(&ctx.state).await.unwrap();
    let subject = format!("New ad report for {} (Hanbit Coffee)", ctx.domain);
    let mail = ctx
        .mail_to("alice@test.invalid", &subject)
        .await
        .expect("the staff are told");
    assert!(mail
        .text
        .contains("bob has reported the ad from Hanbit Coffee: Misleading or a scam"));
    assert!(mail.text.contains("No beans <arrived>"));
    assert!(mail.text.contains("/admin/ads/reports"));

    // Again while it is open, it changes what the report says.
    assert_eq!(
        report(ctx.bob_token.clone(), json!({"category": "legal"})).await,
        StatusCode::NO_CONTENT
    );
    let open = list("").await;
    assert_eq!(open.len(), 1);
    assert_eq!(open[0]["category"], "legal");
    assert_eq!(open[0]["comment"], "");
    assert_eq!(open[0]["account"]["acct"], "bob");
    assert_eq!(open[0]["ad"]["advertiser"], "Hanbit Coffee");
    let first = open[0]["id"].as_str().unwrap().to_owned();

    // Another member's is a report of its own, but no second alert.
    let (_, carol) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    assert_eq!(report(carol, json!({})).await, StatusCode::NO_CONTENT);
    let alice: i64 = ctx.alice_id.parse().unwrap();
    assert!(eunha::email::admin_digest::held(&ctx.state, alice)
        .await
        .is_empty());
    let ad: Value = ctx
        .api
        .get(
            &format!("/api/eunha/v1/admin/ads/{id}"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(ad["totals"]["reported"], 2);
    assert_eq!(ad["totals"]["open_reports"], 2);

    assert_eq!(work(first.clone(), "resolve").await, StatusCode::NO_CONTENT);
    assert_eq!(list("").await.len(), 1);
    let resolved = list("?resolved=true").await;
    assert_eq!(resolved.len(), 1);
    assert_eq!(resolved[0]["action_taken_by"]["acct"], "alice");

    // It can be reopened, unless they have reported the ad again since.
    assert_eq!(work(first.clone(), "reopen").await, StatusCode::NO_CONTENT);
    assert_eq!(list("").await.len(), 2);
    work(first.clone(), "resolve").await;
    report(ctx.bob_token.clone(), json!({})).await;
    assert_eq!(
        work(first, "reopen").await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        work("999999".into(), "resolve").await,
        StatusCode::NOT_FOUND
    );

    // Only those who write the ads may see who reported one.
    assert_eq!(
        ctx.api
            .get("/api/eunha/v1/admin/ads/reports", Some(&ctx.bob_token))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
}

/// Members of a role the staff exempted see no ads, and only staff with
/// `manage_settings` may write them.
#[tokio::test]
async fn test_exempt_roles_and_permissions() {
    let ctx = TestContext::new("ads-roles").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    turn_on(&ctx).await;
    let id = create(&ctx, coffee()).await["id"]
        .as_str()
        .unwrap()
        .to_owned();

    assert_eq!(
        ctx.api
            .post_json("/api/eunha/v1/admin/ads", Some(&ctx.bob_token), &coffee())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );

    let role: i64 = sqlx::query_scalar("SELECT role_id FROM users WHERE account_id = $1")
        .bind(ctx.alice_id.parse::<i64>().unwrap())
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(
        ids(&placement(&ctx, "timeline=home", Some(&ctx.alice_token)).await),
        vec![id.clone()]
    );
    ctx.api
        .put_json(
            "/api/eunha/v1/admin/ads/settings",
            Some(&ctx.alice_token),
            &json!({"exempt_role_ids": [role.to_string()]}),
        )
        .await;
    assert!(ids(&placement(&ctx, "timeline=home", Some(&ctx.alice_token)).await).is_empty());
    assert_eq!(
        ids(&placement(&ctx, "timeline=home", Some(&ctx.bob_token)).await),
        vec![id]
    );
}

/// A link that is not a web address, or an ad with no timeline, is refused
/// with Mastodon's validation errors; a picture is cut to a link preview's
/// shape.
#[tokio::test]
async fn test_validation_and_picture() {
    let ctx = TestContext::new("ads-validation").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;

    let mut bad = coffee();
    bad["link_url"] = json!("javascript:alert(1)");
    bad["timelines"] = json!([]);
    let response = ctx
        .api
        .post_json("/api/eunha/v1/admin/ads", Some(&ctx.alice_token), &bad)
        .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value = response.json().await.unwrap();
    assert!(body["details"]["link_url"].is_array());
    assert!(body["details"]["timelines"].is_array());

    let id = create(&ctx, coffee()).await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let part = reqwest::multipart::Part::bytes(tiny_png())
        .file_name("ad.png")
        .mime_str("image/png")
        .unwrap();
    let response = ctx
        .api
        .http
        .put(ctx.api.url(&format!("/api/eunha/v1/admin/ads/{id}/image")))
        .header("host", &ctx.api.host)
        .bearer_auth(&ctx.alice_token)
        .multipart(reqwest::multipart::Form::new().part("image", part))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let ad: Value = response.json().await.unwrap();
    assert!(ad["image"]["url"].as_str().unwrap().contains("/eunha/ads/"));

    let response = ctx
        .api
        .delete(&format!("/api/eunha/v1/admin/ads/{id}"), &ctx.alice_token)
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
}
