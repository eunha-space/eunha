//! A member's own applications: the Development settings page's API.

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::{web_app_token, TestContext};

const PATH: &str = "/api/eunha/v1/applications";

async fn create(ctx: &TestContext, token: &str, scopes: &[&str]) -> Value {
    let resp = ctx
        .api
        .post_json(
            PATH,
            Some(token),
            &json!({
                "name": "Dice bot",
                "website": "https://bot.example",
                "redirect_uris": ["urn:ietf:wg:oauth:2.0:oob"],
                "scopes": scopes,
            }),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    resp.json().await.unwrap()
}

async fn verify(ctx: &TestContext, token: &Value) -> StatusCode {
    ctx.api
        .get(
            "/api/v1/accounts/verify_credentials",
            Some(token.as_str().unwrap()),
        )
        .await
        .status()
}

#[tokio::test]
async fn test_an_application_gives_its_owner_a_working_token() {
    let ctx = TestContext::new("own-apps").await;
    let alice = web_app_token(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let app = create(&ctx, &alice, &["read", "write:statuses"]).await;
    let one = format!("{PATH}/{}", app["id"].as_str().unwrap());

    let posted = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            app["access_token"].as_str(),
            &json!({ "status": "2d6: 7" }),
        )
        .await;
    assert_eq!(posted.status(), StatusCode::OK);
    let posted: Value = posted.json().await.unwrap();
    assert_eq!(posted["account"]["id"], ctx.alice_id.as_str());

    // The list leaves the secrets out; the application's page has them, and
    // the same token each time.
    let list: Vec<Value> = ctx.api.get(PATH, Some(&alice)).await.json().await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["name"], "Dice bot");
    assert!(list[0].get("client_secret").is_none());
    assert!(list[0].get("access_token").is_none());
    let shown: Value = ctx.api.get(&one, Some(&alice)).await.json().await.unwrap();
    assert_eq!(shown, app);

    // An application's own token cannot read the secrets of any.
    let refused = ctx.api.get(PATH, app["access_token"].as_str()).await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn test_regenerating_and_other_scopes_replace_the_token() {
    let ctx = TestContext::new("own-apps-token").await;
    let alice = web_app_token(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let app = create(&ctx, &alice, &["read"]).await;
    let one = format!("{PATH}/{}", app["id"].as_str().unwrap());

    let regenerated: Value = ctx
        .api
        .post_json(&format!("{one}/regenerate"), Some(&alice), &json!({}))
        .await
        .json()
        .await
        .unwrap();
    assert_ne!(regenerated["access_token"], app["access_token"]);
    assert_eq!(regenerated["client_id"], app["client_id"]);
    assert_eq!(
        verify(&ctx, &app["access_token"]).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        verify(&ctx, &regenerated["access_token"]).await,
        StatusCode::OK
    );

    // Another name keeps the token; other scopes do not.
    let renamed: Value = ctx
        .api
        .put_json(&one, Some(&alice), &json!({ "name": "Battle bot" }))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(renamed["name"], "Battle bot");
    assert_eq!(renamed["website"], "https://bot.example");
    assert_eq!(renamed["access_token"], regenerated["access_token"]);
    let widened: Value = ctx
        .api
        .put_json(&one, Some(&alice), &json!({ "scopes": ["read", "write"] }))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(widened["scopes"], json!(["read", "write"]));
    assert_ne!(widened["access_token"], renamed["access_token"]);
    assert_eq!(
        verify(&ctx, &renamed["access_token"]).await,
        StatusCode::UNAUTHORIZED
    );

    let deleted = ctx.api.delete(&one, &alice).await;
    assert_eq!(deleted.status(), StatusCode::OK);
    assert_eq!(
        verify(&ctx, &widened["access_token"]).await,
        StatusCode::UNAUTHORIZED
    );
    let gone = ctx.api.get(&one, Some(&alice)).await;
    assert_eq!(gone.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_applications_are_their_owners_alone_and_validated() {
    let ctx = TestContext::new("own-apps-owner").await;
    let alice = web_app_token(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let bob = web_app_token(&ctx.db, ctx.bob_id.parse().unwrap()).await;
    let app = create(&ctx, &alice, &["read"]).await;
    let one = format!("{PATH}/{}", app["id"].as_str().unwrap());

    assert_eq!(
        ctx.api.get(&one, Some(&bob)).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        ctx.api
            .put_json(&one, Some(&bob), &json!({ "name": "Mine" }))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        ctx.api
            .post_json(&format!("{one}/regenerate"), Some(&bob), &json!({}))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        ctx.api.delete(&one, &bob).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(verify(&ctx, &app["access_token"]).await, StatusCode::OK);

    for wrong in [
        json!({ "name": "", "redirect_uris": ["urn:ietf:wg:oauth:2.0:oob"], "scopes": ["read"] }),
        json!({ "name": "Bot", "redirect_uris": [], "scopes": ["read"] }),
        json!({ "name": "Bot", "redirect_uris": ["urn:ietf:wg:oauth:2.0:oob"], "scopes": ["everything"] }),
    ] {
        let resp = ctx.api.post_json(PATH, Some(&alice), &wrong).await;
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY, "{wrong}");
    }
}
