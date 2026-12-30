//! What a protected account likes, reacts to and boosts
//! (`eunha::statuses::protected_interactions`): shown to its followers, and to
//! the post's author only as one of them.

use serde_json::{json, Value};

use crate::helpers::{seed_user, TestContext};

async fn protect(ctx: &TestContext, on: bool) {
    let resp = ctx
        .api
        .http
        .patch(ctx.api.url("/api/v1/accounts/update_credentials"))
        .header("host", &ctx.api.host)
        .bearer_auth(&ctx.alice_token)
        .multipart(reqwest::multipart::Form::new().text("source[protected]", on.to_string()))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
}

/// `account_id` follows alice, as if she had approved it.
async fn follows_alice(ctx: &TestContext, account_id: i64) {
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2::bigint, now(), now())",
    )
    .bind(account_id)
    .bind(&ctx.alice_id)
    .execute(&ctx.db)
    .await
    .unwrap();
}

async fn act(ctx: &TestContext, path: &str) -> Value {
    let resp = ctx
        .api
        .post_json(path, Some(&ctx.alice_token), &json!({}))
        .await;
    assert_eq!(resp.status(), 200, "{path}");
    resp.json().await.unwrap()
}

async fn react(ctx: &TestContext, id: &str) {
    let resp = ctx
        .api
        .put_json(
            &format!("/api/v1/pleroma/statuses/{id}/reactions/%F0%9F%8E%89"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), 200);
}

async fn read(ctx: &TestContext, path: &str, token: Option<&str>) -> Value {
    ctx.api.get(path, token).await.json().await.unwrap()
}

/// The likes, boosts, emoji reactions and named likers `token` sees.
async fn seen(ctx: &TestContext, id: &str, token: Option<&str>) -> (i64, i64, usize, usize) {
    let status = read(ctx, &format!("/api/v1/statuses/{id}"), token).await;
    let likers = read(ctx, &format!("/api/v1/statuses/{id}/favourited_by"), token).await;
    (
        status["favourites_count"].as_i64().unwrap(),
        status["reblogs_count"].as_i64().unwrap(),
        status["pleroma"]["emoji_reactions"]
            .as_array()
            .map_or(0, Vec::len),
        likers.as_array().unwrap().len(),
    )
}

async fn notified(ctx: &TestContext) -> usize {
    let path = "/api/v1/notifications?types[]=favourite&types[]=reblog";
    let list = read(ctx, path, Some(&ctx.bob_token)).await;
    list.as_array().unwrap().len()
}

#[tokio::test]
async fn test_an_author_does_not_see_a_protected_accounts_interactions() {
    let ctx = TestContext::new("protected_interactions").await;
    let (carol_id, carol) =
        seed_user(&ctx.db, &ctx.api.host, "carol", "carol@example.invalid").await;
    follows_alice(&ctx, carol_id).await;
    let post = ctx.api.post_status(&ctx.bob_token, "hello", "public").await;
    let id = post["id"].as_str().unwrap();

    protect(&ctx, true).await;
    react(&ctx, id).await;
    let boost = act(&ctx, &format!("/api/v1/statuses/{id}/reblog")).await;
    assert_eq!(boost["reblog"]["reblogs_count"], 1);

    let all = (1, 1, 1, 1);
    let none = (0, 0, 0, 0);
    assert_eq!(seen(&ctx, id, Some(&ctx.alice_token)).await, all);
    assert_eq!(seen(&ctx, id, Some(&carol)).await, all);
    assert_eq!(seen(&ctx, id, Some(&ctx.bob_token)).await, none);
    assert_eq!(seen(&ctx, id, None).await, none);
    assert_eq!(notified(&ctx).await, 0);

    // Counting afresh does not bring them out.
    eunha::tootctl::cache::recount_status(&ctx.db, id.parse().unwrap())
        .await
        .unwrap();
    assert_eq!(seen(&ctx, id, Some(&ctx.bob_token)).await, none);

    // Nor does stopping, and taking them back takes nothing off the counts.
    protect(&ctx, false).await;
    assert_eq!(seen(&ctx, id, Some(&ctx.bob_token)).await, none);
    ctx.api
        .post_json(
            &format!("/api/v1/statuses/{id}/favourite"),
            Some(&carol),
            &json!({}),
        )
        .await;
    act(&ctx, &format!("/api/v1/statuses/{id}/unfavourite")).await;
    act(&ctx, &format!("/api/v1/statuses/{id}/unreblog")).await;
    assert_eq!(seen(&ctx, id, Some(&ctx.bob_token)).await, (1, 0, 0, 1));

    // Made again in the open, they show.
    act(&ctx, &format!("/api/v1/statuses/{id}/favourite")).await;
    act(&ctx, &format!("/api/v1/statuses/{id}/reblog")).await;
    assert_eq!(seen(&ctx, id, Some(&ctx.bob_token)).await, (2, 1, 0, 2));
    assert_eq!(notified(&ctx).await, 3);
}

#[tokio::test]
async fn test_an_author_who_follows_sees_a_protected_accounts_interactions() {
    let ctx = TestContext::new("protected_interactions_follower").await;
    follows_alice(&ctx, ctx.bob_id.parse().unwrap()).await;
    let post = ctx.api.post_status(&ctx.bob_token, "hello", "public").await;
    let id = post["id"].as_str().unwrap();
    protect(&ctx, true).await;
    act(&ctx, &format!("/api/v1/statuses/{id}/favourite")).await;
    act(&ctx, &format!("/api/v1/statuses/{id}/reblog")).await;
    assert_eq!(seen(&ctx, id, Some(&ctx.bob_token)).await, (1, 1, 0, 1));
    assert_eq!(notified(&ctx).await, 2);
}

async fn seed_remote(ctx: &TestContext, username: &str, domain: &str) -> i64 {
    let id = eunha::db::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key,
                                 inbox_url, shared_inbox_url, outbox_url, followers_url, protocol,
                                 created_at, updated_at)
           VALUES ($1, $2, $3, $2, '', $4, $4, '', $4 || '/inbox', 'https://' || $3 || '/inbox',
                   $4 || '/outbox', $4 || '/followers', 1, now(), now())"#,
    )
    .bind(id)
    .bind(username)
    .bind(domain)
    .bind(format!("https://{domain}/users/{username}"))
    .execute(&ctx.db)
    .await
    .unwrap();
    id
}

/// The inbox and activity of each `Like`, `Announce` and `Undo` queued.
async fn sent(ctx: &TestContext) -> Vec<(String, Value)> {
    sqlx::query_as(
        "SELECT payload->>'inbox', payload->'activity' FROM eunha.ojak_queue
         WHERE queue IN ('delivery', 'delivery-priority')
           AND payload->'activity'->>'type' IN ('Like', 'Announce', 'Undo')
         ORDER BY id",
    )
    .fetch_all(&ctx.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn test_a_remote_author_is_sent_nothing_of_a_protected_accounts_interactions() {
    let ctx = TestContext::new("protected_interactions_remote").await;
    let (private, public) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let alice_id = ctx.alice_id.parse().unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, alice_id, &private, &public)
        .await
        .unwrap();
    let rob = seed_remote(&ctx, "rob", "rob.invalid").await;
    // One follower beside the author, and one elsewhere.
    let neighbour = seed_remote(&ctx, "ned", "rob.invalid").await;
    follows_alice(&ctx, neighbour).await;
    let elsewhere = seed_remote(&ctx, "eve", "eve.invalid").await;
    follows_alice(&ctx, elsewhere).await;
    let id = eunha::db::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO statuses (id, account_id, text, spoiler_text, visibility, uri, url, local, created_at, updated_at)
           VALUES ($1, $2, 'robs post', '', 0, $3, $3, false, now(), now())"#,
    )
    .bind(id)
    .bind(rob)
    .bind("https://rob.invalid/users/rob/statuses/1")
    .execute(&ctx.db)
    .await
    .unwrap();

    protect(&ctx, true).await;
    for action in ["favourite", "reblog", "unfavourite", "unreblog"] {
        act(&ctx, &format!("/api/v1/statuses/{id}/{action}")).await;
    }
    let hidden = sent(&ctx).await;
    let kinds: Vec<_> = hidden
        .iter()
        .map(|(inbox, activity)| (inbox.as_str(), activity["type"].as_str().unwrap()))
        .collect();
    assert_eq!(
        kinds,
        [
            ("https://eve.invalid/inbox", "Announce"),
            ("https://eve.invalid/inbox", "Undo"),
        ]
    );
    // Nor is the author named as one it is for.
    assert_eq!(hidden[0].1["cc"], json!([]));

    // As a follower, the author is sent all of it.
    follows_alice(&ctx, rob).await;
    for action in ["favourite", "reblog", "unfavourite", "unreblog"] {
        act(&ctx, &format!("/api/v1/statuses/{id}/{action}")).await;
    }
    let told = sent(&ctx).await[hidden.len()..]
        .iter()
        .filter(|(inbox, _)| inbox.contains("rob.invalid"))
        .map(|(_, activity)| activity["type"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    assert_eq!(told, ["Like", "Announce", "Undo", "Undo"]);
}
