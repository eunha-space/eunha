use reqwest::StatusCode;
use serde_json::Value;

use crate::helpers::{seed_token_with_scopes, TestContext};

/// Set the home marker and get it back.
#[tokio::test]
async fn test_markers_home() {
    let ctx = TestContext::new("markers-home").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "marker test", "public")
        .await;
    let id = status["id"].as_str().unwrap();

    let set_resp = ctx
        .api
        .post_form(
            "/api/v1/markers",
            Some(&ctx.alice_token),
            &[("home[last_read_id]", id)],
        )
        .await;
    assert_eq!(set_resp.status(), StatusCode::OK);
    let markers: Value = set_resp.json().await.unwrap();
    assert_eq!(markers["home"]["last_read_id"].as_str(), Some(id));

    let get_resp = ctx
        .api
        .get("/api/v1/markers?timeline[]=home", Some(&ctx.alice_token))
        .await;
    assert_eq!(get_resp.status(), StatusCode::OK);
    let markers2: Value = get_resp.json().await.unwrap();
    assert_eq!(markers2["home"]["last_read_id"].as_str(), Some(id));
}

/// Set the notifications marker and get it back.
#[tokio::test]
async fn test_markers_notifications() {
    let ctx = TestContext::new("markers-notif").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    let notifs: Vec<Value> = ctx
        .api
        .get("/api/v1/notifications", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    let notif_id = notifs[0]["id"].as_str().unwrap();

    let set_resp = ctx
        .api
        .post_form(
            "/api/v1/markers",
            Some(&ctx.bob_token),
            &[("notifications[last_read_id]", notif_id)],
        )
        .await;
    assert_eq!(set_resp.status(), StatusCode::OK);
    let markers: Value = set_resp.json().await.unwrap();
    assert_eq!(
        markers["notifications"]["last_read_id"].as_str(),
        Some(notif_id)
    );
}

/// The updated_at field on a marker is an ISO 8601 timestamp (RFC 3339 format).
#[tokio::test]
async fn test_marker_updated_at_is_iso8601() {
    let ctx = TestContext::new("markers-ts").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "ts marker test", "public")
        .await;
    let id = status["id"].as_str().unwrap();

    let resp: serde_json::Value = ctx
        .api
        .post_form(
            "/api/v1/markers",
            Some(&ctx.alice_token),
            &[("home[last_read_id]", id)],
        )
        .await
        .json()
        .await
        .unwrap();

    let ts = resp["home"]["updated_at"]
        .as_str()
        .expect("updated_at missing");
    // RFC 3339 ends with 'Z' or a numeric offset like +00:00.
    assert!(
        ts.contains('T') && (ts.ends_with('Z') || ts.contains('+')),
        "updated_at is not ISO 8601: {ts}",
    );
}

/// Updating the home marker increments the version.
#[tokio::test]
async fn test_marker_version_increments() {
    let ctx = TestContext::new("markers-ver").await;

    let s1 = ctx
        .api
        .post_status(&ctx.alice_token, "marker v1", "public")
        .await;
    let s2 = ctx
        .api
        .post_status(&ctx.alice_token, "marker v2", "public")
        .await;
    let id1 = s1["id"].as_str().unwrap();
    let id2 = s2["id"].as_str().unwrap();

    ctx.api
        .post_form(
            "/api/v1/markers",
            Some(&ctx.alice_token),
            &[("home[last_read_id]", id1)],
        )
        .await;
    let m: Value = ctx
        .api
        .post_form(
            "/api/v1/markers",
            Some(&ctx.alice_token),
            &[("home[last_read_id]", id2)],
        )
        .await
        .json()
        .await
        .unwrap();

    assert!(
        m["home"]["version"].as_i64().unwrap_or(0) >= 2,
        "version should be ≥ 2 after two updates"
    );
}

/// Markers can be set with a JSON body, not only a form-encoded one.
///
/// Rails parses either transparently, so a client that posts JSON — as several
/// do — reaches Mastodon's controller with the same parameters. eunha read only
/// the bracket notation of a form post, and answered a JSON one with an empty
/// object and no error, so the marker silently never moved.
#[tokio::test]
async fn test_markers_accept_a_json_body() {
    let ctx = TestContext::new("markers-json").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "something to mark", "public")
        .await;
    let id = status["id"].as_str().unwrap();

    let response = ctx
        .api
        .post_json(
            "/api/v1/markers",
            Some(&ctx.alice_token),
            &serde_json::json!({"home": {"last_read_id": id}}),
        )
        .await;
    assert_eq!(response.status().as_u16(), 200);

    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(
        body["home"]["last_read_id"].as_str(),
        Some(id),
        "a JSON body should set the marker: {body}"
    );

    // And it is still there on the next read.
    let fetched: serde_json::Value = ctx
        .api
        .get("/api/v1/markers?timeline[]=home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(fetched["home"]["last_read_id"].as_str(), Some(id));
}

/// An id sent unquoted works too, since clients send both.
#[tokio::test]
async fn test_markers_accept_a_numeric_json_id() {
    let ctx = TestContext::new("markers-json-num").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "something to mark", "public")
        .await;
    let id: i64 = status["id"].as_str().unwrap().parse().unwrap();

    let response = ctx
        .api
        .post_json(
            "/api/v1/markers",
            Some(&ctx.alice_token),
            &serde_json::json!({"home": {"last_read_id": id}}),
        )
        .await;
    assert_eq!(response.status().as_u16(), 200);

    let body: serde_json::Value = response.json().await.unwrap();
    assert_eq!(
        body["home"]["last_read_id"].as_str(),
        Some(id.to_string().as_str())
    );
}

/// `/api/eunha/v1/notifications/read` is the notifications marker for a token
/// that may only see notifications: it moves forward, to the newest at most.
#[tokio::test]
async fn test_notifications_read_position() {
    const PATH: &str = "/api/eunha/v1/notifications/read";
    let ctx = TestContext::new("notifs-read").await;
    let bob_id = ctx.bob_id.parse::<i64>().unwrap();
    let reader = seed_token_with_scopes(&ctx.db, bob_id, "read:notifications").await;
    let writer = seed_token_with_scopes(&ctx.db, bob_id, "write:notifications").await;
    let position = async |resp: reqwest::Response| {
        assert_eq!(resp.status(), StatusCode::OK);
        resp.json::<Value>().await.unwrap()["last_read_id"].clone()
    };
    let mark = async |id: &str| {
        let body = serde_json::json!({ "last_read_id": id });
        ctx.api.post_json(PATH, Some(&writer), &body).await
    };

    // Nothing to read yet, so nothing to have read.
    assert_eq!(position(mark("5").await).await, Value::Null);

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "read me", "public")
        .await;
    let favourite = format!(
        "/api/v1/statuses/{}/favourite",
        status["id"].as_str().unwrap()
    );
    ctx.api
        .post_form(&favourite, Some(&ctx.alice_token), &[])
        .await;
    let notifs: Vec<Value> = ctx
        .api
        .get("/api/v1/notifications", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    let newest = notifs[0]["id"].as_str().unwrap();
    let older = notifs[1]["id"].as_str().unwrap();

    assert_eq!(position(mark(older).await).await, older);
    let count: Value = ctx
        .api
        .get("/api/v1/notifications/unread_count", Some(&reader))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(count["count"], 1);
    assert_eq!(position(mark("9000000000000000000").await).await, newest);
    assert_eq!(position(mark(older).await).await, newest);
    assert_eq!(
        position(ctx.api.get(PATH, Some(&reader)).await).await,
        newest
    );

    // A direct message is unread until its chat is read, wherever the marker is.
    let chats = async || {
        let resp = ctx.api.get(PATH, Some(&reader)).await;
        resp.json::<Value>().await.unwrap()["unread_chats"].clone()
    };
    assert_eq!(chats().await, 0);
    super::conversations::accept_private_mentions(&ctx).await;
    for text in ["@bob one", "@bob two"] {
        ctx.api.post_status(&ctx.alice_token, text, "direct").await;
    }
    assert_eq!(chats().await, 1);
    mark("9000000000000000000").await;
    assert_eq!(chats().await, 1);
    let list: Vec<Value> = ctx
        .api
        .get("/api/eunha/v1/chats", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    let with = [("account_ids[]", list[0]["account_ids"][0].as_str().unwrap())];
    ctx.api
        .post_form("/api/eunha/v1/chats/read", Some(&ctx.bob_token), &with)
        .await;
    assert_eq!(chats().await, 0);
    // The marker went on to those messages' notifications.
    let latest = position(ctx.api.get(PATH, Some(&reader)).await).await;
    let newest = latest.as_str().unwrap();

    assert_eq!(
        mark("nonsense").await.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let body = serde_json::json!({ "last_read_id": newest });
    let refused = ctx.api.post_json(PATH, Some(&reader), &body).await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    let refused = ctx.api.get(PATH, Some(&writer)).await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    let refused = ctx.api.get(PATH, None).await;
    assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    let refused = ctx.api.post_json(PATH, None, &body).await;
    assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
}
