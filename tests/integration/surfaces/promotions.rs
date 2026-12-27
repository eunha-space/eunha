//! Hashtags and accounts a moderator promotes: eunha's own, which Mastodon has
//! no equivalent of (`eunha::api::eunha::promotions`).

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::TestContext;

const TAGS: &str = "/api/eunha/v1/admin/promoted_tags";
const ACCOUNTS: &str = "/api/eunha/v1/admin/promoted_accounts";

async fn put(ctx: &TestContext, path: &str) -> reqwest::Response {
    ctx.api
        .put_json(path, Some(&ctx.alice_token), &json!({}))
        .await
}

async fn trending(ctx: &TestContext) -> Vec<String> {
    let tags: Vec<Value> = ctx
        .api
        .get("/api/v1/trends/tags", None)
        .await
        .json()
        .await
        .unwrap();
    tags.iter()
        .map(|tag| tag["name"].as_str().unwrap().to_owned())
        .collect()
}

async fn suggested(ctx: &TestContext, token: &str) -> Vec<String> {
    let found: Vec<Value> = ctx
        .api
        .get("/api/v2/suggestions", Some(token))
        .await
        .json()
        .await
        .unwrap();
    found
        .iter()
        .map(|s| s["account"]["id"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn a_moderator_makes_any_hashtag_trend() {
    let ctx = TestContext::new("promote-tag").await;
    let path = format!("{TAGS}/Quiet");
    let refused = put(&ctx, &path).await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    crate::helpers::make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;

    // One that scores, to come after it.
    crate::helpers::open_trends(&ctx.db).await;
    crate::helpers::posted_by_crowd(&ctx, "Hello #busy").await;
    crate::helpers::refresh_trends(&ctx).await;
    assert_eq!(trending(&ctx).await, ["busy"]);

    // Nobody has used it yet, and it trends at once and after a rescoring.
    let promoted = put(&ctx, &path).await;
    assert_eq!(promoted.status(), StatusCode::OK);
    let promoted: Value = promoted.json().await.unwrap();
    assert_eq!(promoted["promoted"], true);
    assert_eq!(trending(&ctx).await, ["Quiet", "busy"]);
    crate::helpers::refresh_trends(&ctx).await;
    assert_eq!(trending(&ctx).await, ["Quiet", "busy"]);

    ctx.api.delete(&path, &ctx.alice_token).await;
    assert_eq!(trending(&ctx).await, ["busy"]);

    // Keeping it from trending ends a promotion.
    put(&ctx, &path).await;
    let id = promoted["id"].as_str().unwrap();
    ctx.api
        .post_json(
            &format!("/api/v1/admin/trends/tags/{id}/reject"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    assert_eq!(trending(&ctx).await, ["busy"]);
    let now: Value = ctx
        .api
        .get(&path, Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(now["promoted"], false);
}

#[tokio::test]
async fn a_moderator_recommends_an_account_to_everyone() {
    let ctx = TestContext::new("promote-account").await;
    let (_, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let path = format!("{ACCOUNTS}/{}", ctx.bob_id);
    assert_eq!(put(&ctx, &path).await.status(), StatusCode::FORBIDDEN);
    crate::helpers::make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;

    // One who asked not to be found is not recommended.
    sqlx::query("UPDATE accounts SET discoverable = false WHERE username = 'bob'")
        .execute(&ctx.db)
        .await
        .unwrap();
    assert_eq!(
        put(&ctx, &path).await.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    sqlx::query("UPDATE accounts SET discoverable = true WHERE username = 'bob'")
        .execute(&ctx.db)
        .await
        .unwrap();

    assert_eq!(put(&ctx, &path).await.status(), StatusCode::OK);
    assert_eq!(
        suggested(&ctx, &carol_token).await.first(),
        Some(&ctx.bob_id.to_string())
    );

    ctx.api.delete(&path, &ctx.alice_token).await;
    assert!(!suggested(&ctx, &carol_token)
        .await
        .contains(&ctx.bob_id.to_string()));
}
