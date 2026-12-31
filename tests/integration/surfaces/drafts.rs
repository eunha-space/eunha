//! Posts saved to finish later: eunha's own, which Mastodon has no equivalent
//! of (`eunha::api::eunha::drafts`).

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::TestContext;

const PATH: &str = "/api/eunha/v1/drafts";

async fn list(ctx: &TestContext, token: &str) -> Vec<Value> {
    ctx.api.get(PATH, Some(token)).await.json().await.unwrap()
}

async fn save(ctx: &TestContext, body: Value) -> Value {
    let response = ctx.api.post_json(PATH, Some(&ctx.alice_token), &body).await;
    assert_eq!(response.status(), StatusCode::OK);
    response.json().await.unwrap()
}

/// An upload of `account`'s that no post has taken, `days` old.
async fn upload(ctx: &TestContext, account: &str, days: i32) -> i64 {
    let id = eunha::db::snowflake::next_id();
    sqlx::query(
        "INSERT INTO media_attachments (id, account_id, type, created_at, updated_at)
         VALUES ($1, $2, 0, now() - make_interval(days => $3), now())",
    )
    .bind(id)
    .bind(account.parse::<i64>().unwrap())
    .bind(days)
    .execute(&ctx.db)
    .await
    .unwrap();
    id
}

async fn media_exists(ctx: &TestContext, id: i64) -> bool {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM media_attachments WHERE id = $1)")
        .bind(id)
        .fetch_one(&ctx.db)
        .await
        .unwrap()
}

fn ids(drafts: Vec<Value>) -> Vec<Value> {
    drafts
        .into_iter()
        .map(|draft| draft["id"].clone())
        .collect()
}

#[tokio::test]
async fn a_draft_is_saved_changed_and_deleted_by_its_owner_alone() {
    let ctx = TestContext::new("drafts-own").await;
    let media = upload(&ctx, &ctx.alice_id, 0).await;
    let first = save(
        &ctx,
        json!({
            "text": "half a thought",
            "spoiler_text": "thoughts",
            "visibility": "private",
            "scheduled_at": "2030-01-02T03:04:00.000Z",
            "in_reply_to_id": "42",
            "quoted_status_id": "43",
            "media_ids": [media.to_string()],
        }),
    )
    .await;
    assert_eq!(first["text"], "half a thought");
    assert_eq!(first["spoiler_text"], "thoughts");
    assert_eq!(first["visibility"], "private");
    assert_eq!(first["in_reply_to_id"], "42");
    assert_eq!(first["quoted_status_id"], "43");
    assert_eq!(first["media_attachments"][0]["id"], media.to_string());

    let poll = json!({ "options": ["yes", ""], "expires_in": 86400, "multiple": true });
    let second = save(&ctx, json!({ "text": "", "poll": poll })).await;
    assert_eq!(second["poll"], poll, "an unfinished poll is kept as it is");
    assert_eq!(
        ids(list(&ctx, &ctx.alice_token).await),
        [second["id"].clone(), first["id"].clone()]
    );

    // Saved again, it comes first, and has all it had that isn't changed.
    let path = format!("{PATH}/{}", first["id"].as_str().unwrap());
    let body = json!({ "text": "a whole thought" });
    let response = ctx.api.put_json(&path, Some(&ctx.alice_token), &body).await;
    assert_eq!(response.status(), StatusCode::OK);
    let changed = list(&ctx, &ctx.alice_token).await[0].clone();
    let mut expected = first.clone();
    expected["text"] = json!("a whole thought");
    expected["updated_at"] = changed["updated_at"].clone();
    assert_eq!(changed, expected);

    // So it is when a file of its is gone, which is left out as ever.
    sqlx::query("DELETE FROM media_attachments WHERE id = $1")
        .bind(media)
        .execute(&ctx.db)
        .await
        .unwrap();
    let response = ctx.api.put_json(&path, Some(&ctx.alice_token), &body).await;
    assert_eq!(response.status(), StatusCode::OK);

    // `null` clears.
    let fields = [
        "spoiler_text",
        "visibility",
        "scheduled_at",
        "in_reply_to_id",
        "quoted_status_id",
    ];
    let mut cleared = json!({ "media_ids": null });
    for field in fields {
        cleared[field] = Value::Null;
    }
    let response = ctx
        .api
        .put_json(&path, Some(&ctx.alice_token), &cleared)
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let changed: Value = response.json().await.unwrap();
    assert_eq!(changed["text"], "a whole thought");
    assert_eq!(changed["media_attachments"], json!([]));
    for field in fields {
        assert!(changed[field].is_null(), "{field}");
    }

    // A poll left out stays too.
    let second_path = format!("{PATH}/{}", second["id"].as_str().unwrap());
    let body = json!({ "text": "which?" });
    let response = ctx
        .api
        .put_json(&second_path, Some(&ctx.alice_token), &body)
        .await;
    assert_eq!(response.json::<Value>().await.unwrap()["poll"], poll);

    // Nobody else sees it, or may touch it.
    assert!(list(&ctx, &ctx.bob_token).await.is_empty());
    let response = ctx.api.put_json(&path, Some(&ctx.bob_token), &body).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let response = ctx.api.delete(&path, &ctx.bob_token).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        ctx.api.get(PATH, None).await.status(),
        StatusCode::UNAUTHORIZED
    );

    let response = ctx.api.delete(&path, &ctx.alice_token).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        ids(list(&ctx, &ctx.alice_token).await),
        [second["id"].clone()]
    );
}

#[tokio::test]
async fn a_draft_takes_only_its_owners_unposted_files() {
    let ctx = TestContext::new("drafts-invalid").await;
    let bobs = upload(&ctx, &ctx.bob_id, 0).await;
    for body in [
        json!({ "text": "x", "media_ids": [bobs.to_string()] }),
        json!({ "text": "x", "media_ids": ["1", "2", "3", "4", "5"] }),
        json!({ "text": "x", "visibility": "everyone" }),
        json!({ "text": "x".repeat(50_001) }),
    ] {
        let response = ctx.api.post_json(PATH, Some(&ctx.alice_token), &body).await;
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }
    assert!(list(&ctx, &ctx.alice_token).await.is_empty());
}

#[tokio::test]
async fn the_vacuum_spares_a_drafts_files_until_it_is_deleted() {
    let ctx = TestContext::new("drafts-vacuum").await;
    let kept = upload(&ctx, &ctx.alice_id, 3).await;
    let orphan = upload(&ctx, &ctx.alice_id, 3).await;
    let draft = save(&ctx, json!({ "media_ids": [kept.to_string()] })).await;

    eunha::maintenance::vacuum::vacuum_media_attachments(&ctx.state, None)
        .await
        .unwrap();
    assert!(media_exists(&ctx, kept).await);
    assert!(!media_exists(&ctx, orphan).await);

    let path = format!("{PATH}/{}", draft["id"].as_str().unwrap());
    ctx.api.delete(&path, &ctx.alice_token).await;
    eunha::maintenance::vacuum::vacuum_media_attachments(&ctx.state, None)
        .await
        .unwrap();
    assert!(!media_exists(&ctx, kept).await);
}

#[tokio::test]
async fn drafts_go_with_the_account() {
    let ctx = TestContext::new("drafts-account").await;
    save(&ctx, json!({ "text": "never sent" })).await;
    Box::pin(eunha::accounts::deletion::call(
        &ctx.state,
        ctx.alice_id.parse().unwrap(),
        Default::default(),
    ))
    .await
    .unwrap();
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM eunha.drafts")
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
}
