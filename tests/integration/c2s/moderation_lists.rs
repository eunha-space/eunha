//! Moderation list subscriptions: reading a list, applying what it advises or
//! suggesting it, retracting what it stops listing.

use std::sync::{Arc, Mutex};

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::{grant_admin_scopes, make_admin, TestContext};
use eunha::moderation::lists;

async fn context(label: &str) -> TestContext {
    let ctx = TestContext::with_config(label, |config| {
        config.allowed_private_networks = vec!["127.0.0.0/8".into()];
        config.instance.experimental_features = vec!["moderation_subscriptions".into()];
    })
    .await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    grant_admin_scopes(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    ctx
}

/// A server publishing a list, which the test can change.
async fn list_server(body: &str) -> (String, Arc<Mutex<String>>) {
    let list = Arc::new(Mutex::new(body.to_owned()));
    let served = list.clone();
    let app = axum::Router::new().route(
        "/list.csv",
        axum::routing::get(move || {
            let served = served.clone();
            async move { served.lock().unwrap().clone() }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}/list.csv"), list)
}

async fn subscribe(ctx: &TestContext, url: &str, form: Value) -> String {
    let mut body = json!({"name": "Shared list", "url": url, "priority": 10});
    body.as_object_mut()
        .unwrap()
        .extend(form.as_object().unwrap().clone());
    let response = ctx
        .api
        .post_json(
            "/api/v1/admin/moderation_subscriptions",
            Some(&ctx.alice_token),
            &body,
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let created: Value = response.json().await.unwrap();
    created["id"].as_str().unwrap().to_owned()
}

async fn block_of(ctx: &TestContext, domain: &str) -> Option<(i32, Option<i64>)> {
    sqlx::query_as(
        "SELECT severity, moderation_subscription_id FROM domain_blocks WHERE domain = $1",
    )
    .bind(domain)
    .fetch_optional(&ctx.db)
    .await
    .unwrap()
}

async fn logs_count(ctx: &TestContext) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM admin_action_logs WHERE account_id = -99")
        .fetch_one(&ctx.db)
        .await
        .unwrap()
}

async fn suggestions(ctx: &TestContext) -> Value {
    ctx.api
        .get(
            "/api/v1/admin/moderation_suggestions",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn the_feature_off_answers_not_found() {
    let ctx = TestContext::new("mod_lists_off").await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    grant_admin_scopes(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let response = ctx
        .api
        .get(
            "/api/v1/admin/moderation_subscriptions",
            Some(&ctx.alice_token),
        )
        .await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    // And nothing is fetched by the scheduler.
    lists::run_scheduled(&ctx.state).await.unwrap();
}

#[tokio::test]
async fn subscriptions_are_validated_and_for_those_managing_federation() {
    let ctx = context("mod_lists_crud").await;
    let path = "/api/v1/admin/moderation_subscriptions";
    let refused = ctx
        .api
        .post_json(path, Some(&ctx.bob_token), &json!({"name": "x"}))
        .await;
    assert!(matches!(
        refused.status(),
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED
    ));
    for bad in [
        json!({"url": "https://list.example/l.csv", "priority": 1}),
        json!({"name": "n", "url": "ftp://list.example/", "priority": 1}),
        json!({"name": "n", "url": "https://list.example/l.csv", "priority": 2147483648_i64}),
        json!({"name": "n", "url": "https://list.example/l.csv", "priority": 1, "apply_conditions": "sometimes"}),
    ] {
        let response = ctx.api.post_json(path, Some(&ctx.alice_token), &bad).await;
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
    let id = subscribe(
        &ctx,
        "https://list.example/l.csv",
        json!({"apply_conditions": "always", "list_action": "reject"}),
    )
    .await;
    let shown: Value = ctx
        .api
        .get(&format!("{path}/{id}"), Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(shown["subscription"]["type"], "csv_list");
    assert_eq!(shown["subscription"]["apply_conditions"], "always");
    assert_eq!(shown["subscription"]["list_action"], "reject");
    assert_eq!(shown["advisories"], json!([]));

    let updated: Value = ctx
        .api
        .patch_json(
            &format!("{path}/{id}"),
            Some(&ctx.alice_token),
            &json!({"list_action": "", "apply_conditions": "safely", "name": "Renamed"}),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(updated["name"], "Renamed");
    assert_eq!(updated["list_action"], Value::Null);
    assert_eq!(updated["apply_conditions"], "safely");

    let response = ctx
        .api
        .delete(&format!("{path}/{id}"), &ctx.alice_token)
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let logged: Vec<String> = sqlx::query_scalar(
        "SELECT action FROM admin_action_logs WHERE target_type = 'ModerationSubscription' ORDER BY id",
    )
    .fetch_all(&ctx.db)
    .await
    .unwrap();
    assert_eq!(logged, ["create", "update", "destroy"]);
}

#[tokio::test]
async fn an_automatic_subscription_applies_and_retracts() {
    let ctx = context("mod_lists_auto").await;
    let (url, list) =
        list_server("#domain,#severity\nbad.example,suspend\nmeh.example,silence\n").await;
    let id: i64 = subscribe(&ctx, &url, json!({"apply_conditions": "always"}))
        .await
        .parse()
        .unwrap();

    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "bad.example").await, Some((1, Some(id))));
    assert_eq!(block_of(&ctx, "meh.example").await, Some((0, Some(id))));
    assert_eq!(suggestions(&ctx).await, json!([]));
    assert_eq!(logs_count(&ctx).await, 2);

    // Nothing changed, nothing is done again.
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(logs_count(&ctx).await, 2);

    // Audit log entries name what was automatic, and the subscription.
    let logs: Value = ctx
        .api
        .get(
            "/api/v1/admin/moderation_subscriptions/logs",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(
        logs[0]["template"],
        "Automatically blocked domain %{target}"
    );
    assert_eq!(logs[0]["moderation_subscription"]["name"], "Shared list");

    *list.lock().unwrap() = "#domain,#severity\nmeh.example,suspend\n".to_owned();
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "bad.example").await, None);
    assert_eq!(block_of(&ctx, "meh.example").await, Some((1, Some(id))));

    // Deleting the subscription retracts the rest of it.
    let response = ctx
        .api
        .delete(
            &format!("/api/v1/admin/moderation_subscriptions/{id}"),
            &ctx.alice_token,
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(block_of(&ctx, "meh.example").await, None);
}

#[tokio::test]
async fn an_automatic_subscription_leaves_manual_blocks_unless_told_otherwise() {
    let ctx = context("mod_lists_manual").await;
    sqlx::query(
        "INSERT INTO domain_blocks (domain, severity, created_at, updated_at)
         VALUES ('manual.example', 0, now(), now())",
    )
    .execute(&ctx.db)
    .await
    .unwrap();
    let (url, _list) = list_server("#domain,#severity\nmanual.example,suspend\n").await;
    let id: i64 = subscribe(&ctx, &url, json!({"apply_conditions": "always"}))
        .await
        .parse()
        .unwrap();
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "manual.example").await, Some((0, None)));
    assert_eq!(suggestions(&ctx).await[0]["target_key"], "manual.example");

    ctx.api
        .patch_json(
            &format!("/api/v1/admin/moderation_subscriptions/{id}"),
            Some(&ctx.alice_token),
            &json!({"override_unattributed": true}),
        )
        .await;
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "manual.example").await, Some((1, Some(id))));
}

#[tokio::test]
async fn a_safe_subscription_suggests_what_would_break_follows() {
    let ctx = context("mod_lists_safe").await;
    let remote_id: i64 = 987_654_321;
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, inbox_url, actor_type, created_at, updated_at)
           VALUES ($1, 'friend', 'friends.example', '', '', 'https://friends.example/friend',
                   'https://friends.example/friend', 'https://friends.example/inbox', 'Person', now(), now())"#,
    )
    .bind(remote_id)
    .execute(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(ctx.alice_id.parse::<i64>().unwrap())
    .bind(remote_id)
    .execute(&ctx.db)
    .await
    .unwrap();
    let (url, _list) = list_server("friends.example\nstrangers.example\n").await;
    subscribe(&ctx, &url, json!({"apply_conditions": "safely"})).await;
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert!(block_of(&ctx, "friends.example").await.is_none());
    assert!(block_of(&ctx, "strangers.example").await.is_some());
    let waiting = suggestions(&ctx).await;
    assert_eq!(waiting.as_array().unwrap().len(), 1);
    assert_eq!(waiting[0]["target_key"], "friends.example");
}

#[tokio::test]
async fn suggestions_are_mailed_confirmed_applied_and_dismissed() {
    let ctx = context("mod_lists_suggest").await;
    let (url, _list) =
        list_server("#domain,#severity\nbad.example,suspend\nmeh.example,limit\n").await;
    subscribe(&ctx, &url, json!({"apply_conditions": "never"})).await;
    // The digest's summary waits until it is due, as the admin digest tests
    // have it: run at once, it raced the look at what is held below, and
    // sometimes mailed and took the suggestions first.
    ctx.state.jobs.set_mode(eunha::jobs::Mode::Durable);
    lists::run_scheduled(&ctx.state).await.unwrap();

    assert!(block_of(&ctx, "bad.example").await.is_none());
    // Suggestions are not urgent: they wait for alice's staff alert digest.
    let alice: i64 = ctx.alice_id.parse().unwrap();
    assert_eq!(
        eunha::email::admin_digest::held(&ctx.state, alice).await,
        vec![eunha::email::admin_digest::Alert::ModerationSuggestions]
    );
    ctx.state.jobs.set_mode(eunha::jobs::Mode::Immediate);
    let waiting = suggestions(&ctx).await;
    assert_eq!(waiting.as_array().unwrap().len(), 2);
    assert_eq!(waiting[0]["target_key"], "bad.example");
    assert_eq!(waiting[0]["current_state"], "accept");
    assert_eq!(waiting[0]["suggestions"][0]["state"], "mailed");
    assert_eq!(waiting[0]["advisories"][0]["action"], "reject");

    let id = waiting[0]["suggestions"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let apply = format!("/api/v1/admin/moderation_suggestions/{id}/apply");
    let asked: Value = ctx
        .api
        .post_json(&apply, Some(&ctx.alice_token), &json!({}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(asked["result"], "reject_confirmation_required");
    assert!(block_of(&ctx, "bad.example").await.is_none());
    let done: Value = ctx
        .api
        .post_json(&apply, Some(&ctx.alice_token), &json!({"confirm": true}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(done["result"], "applied");
    assert_eq!(block_of(&ctx, "bad.example").await.map(|b| b.0), Some(1));

    let id = waiting[1]["suggestions"][0]["id"].as_str().unwrap();
    let response = ctx
        .api
        .delete(
            &format!("/api/v1/admin/moderation_suggestions/{id}"),
            &ctx.alice_token,
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(suggestions(&ctx).await, json!([]));

    // A dismissed suggestion stays so when the list is read again.
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(suggestions(&ctx).await, json!([]));
}

#[tokio::test]
async fn suggestions_are_applied_together_but_for_those_to_decide_on() {
    let ctx = context("mod_lists_apply_all").await;
    // Blocked harder already, so its limit would be a downgrade.
    sqlx::query(
        "INSERT INTO domain_blocks (domain, severity, created_at, updated_at)
         VALUES ('harder.example', 1, now(), now())",
    )
    .execute(&ctx.db)
    .await
    .unwrap();
    // Alice follows someone on friends.example.
    let friend: i64 = sqlx::query_scalar(
        "INSERT INTO accounts (username, domain, uri, url, created_at, updated_at)
         VALUES ('friend', 'friends.example', 'https://friends.example/u/friend',
                 'https://friends.example/@friend', now(), now()) RETURNING id",
    )
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(ctx.alice_id.parse::<i64>().unwrap())
    .bind(friend)
    .execute(&ctx.db)
    .await
    .unwrap();
    let (first, _a) = list_server(
        "#domain,#severity\nbad.example,suspend\nmeh.example,limit\nharder.example,limit\n\
         friends.example,suspend\nboth.example,suspend\nunseen.example,suspend\n\
         dismissed.example,suspend\n",
    )
    .await;
    let (second, _b) = list_server("#domain,#severity\nboth.example,limit\n").await;
    subscribe(&ctx, &first, json!({"apply_conditions": "never"})).await;
    subscribe(&ctx, &second, json!({"apply_conditions": "never"})).await;
    lists::run_scheduled(&ctx.state).await.unwrap();

    let waiting = suggestions(&ctx).await;
    let waiting = waiting.as_array().unwrap();
    let id_of = |domain: &str| {
        let target = waiting.iter().find(|t| t["target_key"] == domain).unwrap();
        target["suggestions"][0]["id"].as_str().unwrap().to_owned()
    };
    for target in waiting {
        assert_eq!(
            target["has_follows"],
            target["target_key"] == "friends.example"
        );
    }
    let dismissed = id_of("dismissed.example");
    ctx.api
        .delete(
            &format!("/api/v1/admin/moderation_suggestions/{dismissed}"),
            &ctx.alice_token,
        )
        .await;
    let unseen = id_of("unseen.example");
    let ids: Vec<&str> = waiting
        .iter()
        .flat_map(|t| t["suggestions"].as_array().unwrap())
        .map(|s| s["id"].as_str().unwrap())
        .filter(|id| *id != unseen)
        .collect();

    let path = "/api/v1/admin/moderation_suggestions/apply";
    let refused = ctx
        .api
        .post_json(path, Some(&ctx.bob_token), &json!({"ids": ids}))
        .await;
    assert!(matches!(
        refused.status(),
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED
    ));
    let done: Value = ctx
        .api
        .post_json(path, Some(&ctx.alice_token), &json!({"ids": ids}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(done, json!({"applied": 2}));
    assert_eq!(block_of(&ctx, "bad.example").await.map(|b| b.0), Some(1));
    assert_eq!(block_of(&ctx, "meh.example").await.map(|b| b.0), Some(0));
    assert_eq!(block_of(&ctx, "harder.example").await, Some((1, None)));
    for left in [
        "friends.example",
        "both.example",
        "unseen.example",
        "dismissed.example",
    ] {
        assert!(block_of(&ctx, left).await.is_none(), "{left}");
    }
    let logged: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM admin_action_logs
         WHERE account_id = $1 AND target_type = 'DomainBlock'",
    )
    .bind(ctx.alice_id.parse::<i64>().unwrap())
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(logged, 2);

    let done: Value = ctx
        .api
        .post_json(
            path,
            Some(&ctx.alice_token),
            &json!({"ids": ids, "break_follows": true}),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(done, json!({"applied": 1}));
    assert_eq!(
        block_of(&ctx, "friends.example").await.map(|b| b.0),
        Some(1)
    );
    let left = suggestions(&ctx).await;
    let left: Vec<&str> = left
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["target_key"].as_str().unwrap())
        .collect();
    assert_eq!(left, ["both.example", "harder.example", "unseen.example"]);
}

/// The admin client's list says which list or moderator each block came from;
/// Mastodon's own answer stays as it is (`domain-block-origins`).
#[tokio::test]
async fn the_block_list_says_where_each_block_came_from() {
    let ctx = context("mod_lists_origins").await;
    let (url, _body) = list_server("#domain,#severity\nlisted.example,limit\n").await;
    let subscription = subscribe(
        &ctx,
        &url,
        json!({"apply_conditions": "always", "name": "Some list"}),
    )
    .await;
    lists::run_scheduled(&ctx.state).await.unwrap();
    ctx.api
        .post_json(
            "/api/v1/admin/domain_blocks",
            Some(&ctx.alice_token),
            &json!({"domain": "manual.example", "severity": "silence"}),
        )
        .await;
    sqlx::query(
        "INSERT INTO domain_blocks (domain, severity, created_at, updated_at)
         VALUES ('unlogged.example', 0, now(), now())",
    )
    .execute(&ctx.db)
    .await
    .unwrap();

    let list = async |query: &str| -> Vec<Value> {
        ctx.api
            .get(
                &format!("/api/v1/admin/domain_blocks{query}"),
                Some(&ctx.alice_token),
            )
            .await
            .json()
            .await
            .unwrap()
    };
    let of = |blocks: &[Value], domain: &str| {
        blocks
            .iter()
            .find(|b| b["domain"] == domain)
            .unwrap()
            .clone()
    };
    let blocks = list("?with_origins=true").await;
    let listed = of(&blocks, "listed.example");
    assert_eq!(
        listed["moderation_subscription"],
        json!({"id": subscription, "name": "Some list"})
    );
    // The subscription made it by itself, not a moderator.
    assert_eq!(listed["created_by"], Value::Null);
    let manual = of(&blocks, "manual.example");
    assert_eq!(manual["moderation_subscription"], Value::Null);
    assert_eq!(manual["created_by"]["id"], ctx.alice_id.as_str());
    let unlogged = of(&blocks, "unlogged.example");
    assert_eq!(unlogged["moderation_subscription"], Value::Null);
    assert_eq!(unlogged["created_by"], Value::Null);

    // A moderator's change of severity takes the block from the subscription,
    // but it still came from there.
    let id = listed["id"].as_str().unwrap();
    ctx.api
        .patch_json(
            &format!("/api/v1/admin/domain_blocks/{id}"),
            Some(&ctx.alice_token),
            &json!({"severity": "noop"}),
        )
        .await;
    assert_eq!(block_of(&ctx, "listed.example").await, Some((2, None)));
    let blocks = list("?with_origins=true").await;
    assert_eq!(
        of(&blocks, "listed.example")["moderation_subscription"]["id"],
        subscription.as_str()
    );

    let plain = of(&list("").await, "manual.example");
    assert!(plain.get("created_by").is_none());
    assert!(plain.get("moderation_subscription").is_none());
}

#[tokio::test]
async fn a_manual_retraction_is_suggested_and_a_downgrade_confirmed() {
    let ctx = context("mod_lists_retract").await;
    let (url, list) = list_server("#domain,#severity\nbad.example,suspend\n").await;
    let id: i64 = subscribe(
        &ctx,
        &url,
        json!({"apply_conditions": "always", "retract_automatically": false}),
    )
    .await
    .parse()
    .unwrap();
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "bad.example").await, Some((1, Some(id))));

    // Not downgraded automatically, since this does not retract automatically.
    *list.lock().unwrap() = "#domain,#severity\nbad.example,limit\n".to_owned();
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "bad.example").await, Some((1, Some(id))));
    let waiting = suggestions(&ctx).await;
    assert_eq!(waiting[0]["current_state"], "reject");
    let suggestion = waiting[0]["suggestions"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let apply = format!("/api/v1/admin/moderation_suggestions/{suggestion}/apply");
    let asked: Value = ctx
        .api
        .post_json(&apply, Some(&ctx.alice_token), &json!({}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(asked["result"], "downgrade_confirmation_required");
    let done: Value = ctx
        .api
        .post_json(
            &apply,
            Some(&ctx.alice_token),
            &json!({"confirm_downgrade": true}),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(done["result"], "applied");
    assert_eq!(block_of(&ctx, "bad.example").await.map(|b| b.0), Some(0));

    // Taken off the list, it waits for someone to retract it.
    *list.lock().unwrap() = "#domain,#severity\nother.example,limit\n".to_owned();
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert!(block_of(&ctx, "bad.example").await.is_some());
    let waiting = suggestions(&ctx).await;
    let retraction = waiting
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["target_key"] == "bad.example")
        .unwrap();
    let entry = retraction["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["action"] == "retract")
        .unwrap();
    let id = entry["id"].as_str().unwrap();
    let done: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/admin/moderation_suggestions/{id}/apply"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(done["result"], "retracted");
    assert!(block_of(&ctx, "bad.example").await.is_none());
}

#[tokio::test]
async fn the_lower_priority_number_wins() {
    let ctx = context("mod_lists_priority").await;
    let (first, _a) = list_server("#domain,#severity\nboth.example,silence\n").await;
    let (second, _b) = list_server("#domain,#severity\nboth.example,suspend\n").await;
    let winner: i64 = subscribe(
        &ctx,
        &first,
        json!({"priority": 1, "apply_conditions": "never"}),
    )
    .await
    .parse()
    .unwrap();
    let other = subscribe(
        &ctx,
        &second,
        json!({"priority": 2, "apply_conditions": "always"}),
    )
    .await;
    lists::run_scheduled(&ctx.state).await.unwrap();
    // The lower-priority list conflicts with the winner's, so it only suggests.
    assert!(block_of(&ctx, "both.example").await.is_none());
    let waiting = suggestions(&ctx).await;
    let advisories = waiting[0]["advisories"].as_array().unwrap();
    assert_eq!(advisories[0]["subscription"]["id"], winner.to_string());
    assert_eq!(advisories[1]["subscription"]["id"], other);
}

#[tokio::test]
async fn a_list_that_cannot_be_read_changes_nothing() {
    let ctx = context("mod_lists_failed").await;
    let (url, _list) = list_server("#domain,#severity\nbad.example,limit\n").await;
    let id: i64 = subscribe(&ctx, &url, json!({})).await.parse().unwrap();
    lists::run_scheduled(&ctx.state).await.unwrap();
    let before: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM moderation_subscription_advisories WHERE moderation_subscription_id = $1",
    )
    .bind(id)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(before, 1);
    sqlx::query("UPDATE moderation_subscriptions SET url = $1 WHERE id = $2")
        .bind(format!("{url}/missing"))
        .bind(id)
        .execute(&ctx.db)
        .await
        .unwrap();
    let subscription = lists::find(&ctx.state, id).await.unwrap().unwrap();
    assert!(!lists::sync(&ctx.state, &subscription).await);
    let after: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM moderation_subscription_advisories WHERE moderation_subscription_id = $1",
    )
    .bind(id)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(after, 1);
}

/// A FIRES server with one dataset, whose snapshot the test can change.
async fn fires_server(items: Value) -> (String, Arc<Mutex<Value>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let list = Arc::new(Mutex::new(items));
    let context = json!([
        "https://www.w3.org/ns/activitystreams",
        "https://fires.fedimod.org/context/fires.jsonld"
    ]);
    let dataset = json!({
        "@context": context,
        "type": "Dataset",
        "name": "Trusted dataset",
        "endpoints": {"snapshot": format!("{base}/datasets/1/snapshot")},
    });
    let served = list.clone();
    let app = axum::Router::new()
        .route(
            "/datasets/1",
            axum::routing::get(move || async move { axum::Json(dataset) }),
        )
        .route(
            "/datasets/1/snapshot",
            axum::routing::get(move || async move {
                let items = served.lock().unwrap().clone();
                axum::Json(json!({
                    "totalItems": items.as_array().unwrap().len(),
                    "orderedItems": items,
                }))
            }),
        )
        .route(
            "/labels/spam",
            axum::routing::get(|| async {
                axum::Json(json!({"type": "fires:Label", "name": "Spam"}))
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, list)
}

fn recommendation(base: &str, domain: &str, policy: &str) -> Value {
    json!({
        "type": "Recommendation",
        "entityKind": "domain",
        "entityKey": domain,
        "recommendedPolicy": policy,
        "labels": [format!("{base}/labels/spam")],
    })
}

async fn preflight(ctx: &TestContext, url: &str) -> Value {
    let response = ctx
        .api
        .post_json(
            "/api/v1/admin/moderation_subscriptions/preflight",
            Some(&ctx.alice_token),
            &json!({"url": url}),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    response.json().await.unwrap()
}

#[tokio::test]
async fn a_fires_dataset_is_applied_explained_and_retracted() {
    let ctx = context("mod_lists_fires").await;
    let (base, list) = fires_server(json!([])).await;
    *list.lock().unwrap() = json!([
        recommendation(&base, "bad.example", "drop"),
        recommendation(&base, "meh.example", "filter"),
    ]);
    let url = format!("{base}/datasets/1");
    let found = preflight(&ctx, &url).await;
    assert_eq!(found["type"], "json");
    assert_eq!(found["name"], "Trusted dataset");
    assert_eq!(found["entries_count"], 2);
    assert_eq!(found["error"], Value::Null);

    let id: i64 = subscribe(
        &ctx,
        &url,
        json!({"type": "json", "apply_conditions": "always"}),
    )
    .await
    .parse()
    .unwrap();
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "bad.example").await, Some((1, Some(id))));
    assert_eq!(block_of(&ctx, "meh.example").await, Some((0, Some(id))));
    let shown: Value = ctx
        .api
        .get(
            &format!("/api/v1/admin/moderation_subscriptions/{id}"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(shown["advisories"][0]["labels"], json!(["Spam"]));

    *list.lock().unwrap() = json!([
        {"type": "Retraction", "entityKind": "domain", "entityKey": "bad.example"},
        recommendation(&base, "meh.example", "filter"),
    ]);
    lists::run_scheduled(&ctx.state).await.unwrap();
    assert_eq!(block_of(&ctx, "bad.example").await, None);
    assert_eq!(block_of(&ctx, "meh.example").await, Some((0, Some(id))));
}

#[tokio::test]
async fn a_preflight_says_what_a_url_holds() {
    let ctx = context("mod_lists_preflight").await;
    // Served as plain text, as code hosts serve a CSV file.
    let (url, list) = list_server("#domain,#severity\nbad.example,suspend\n").await;
    let found = preflight(&ctx, &url).await;
    assert_eq!(found["type"], "csv_list");
    assert_eq!(found["entries_count"], 1);
    assert_eq!(found["error"], Value::Null);
    list.lock().unwrap().clear();

    let missing = preflight(&ctx, &url.replace("list.csv", "gone.csv")).await;
    assert_eq!(missing["type"], "csv_list");
    assert_eq!(missing["error"], "unable_to_fetch");

    let (base, _) = fires_server(json!([])).await;
    let label = preflight(&ctx, &format!("{base}/labels/spam")).await;
    assert_eq!(label["type"], "json");
    assert_eq!(label["error"], "incompatible_json");

    let refused = ctx
        .api
        .post_json(
            "/api/v1/admin/moderation_subscriptions/preflight",
            Some(&ctx.alice_token),
            &json!({"url": "ftp://list.example/"}),
        )
        .await;
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn a_declared_list_only_suggests_and_goes_with_its_declaration() {
    use eunha::moderation::declared_lists;
    let (url, _list) =
        list_server("#domain,#severity,#public_comment\nbad.example,suspend,Spam\n").await;
    let declared = url.clone();
    let ctx = TestContext::with_config("mod_lists_declared", move |config| {
        config.allowed_private_networks = vec!["127.0.0.0/8".into()];
        config.instance.experimental_features = vec!["moderation_subscriptions".into()];
        config.instance.moderation_lists = vec![eunha::config::DeclaredModerationList {
            url: declared,
            name: Some("Host's list".into()),
            format: Default::default(),
        }];
    })
    .await;
    make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    grant_admin_scopes(&ctx.db, ctx.alice_id.parse().unwrap()).await;

    declared_lists::reconcile(&ctx.state).await.unwrap();
    declared_lists::reconcile(&ctx.state).await.unwrap();
    let path = "/api/v1/admin/moderation_subscriptions";
    let all: Value = ctx
        .api
        .get(path, Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(all.as_array().unwrap().len(), 1);
    assert_eq!(all[0]["name"], "Host's list");
    assert_eq!(all[0]["declared"], true);
    assert_eq!(all[0]["apply_conditions"], "never");
    assert_eq!(all[0]["retract_automatically"], false);

    // Read at once, and suggested with its reason rather than applied.
    assert!(block_of(&ctx, "bad.example").await.is_none());
    let waiting = suggestions(&ctx).await;
    assert_eq!(waiting[0]["target_key"], "bad.example");
    assert_eq!(waiting[0]["advisories"][0]["comment"], "Spam");

    let id = all[0]["id"].as_str().unwrap();
    let refused = ctx
        .api
        .delete(&format!("{path}/{id}"), &ctx.alice_token)
        .await;
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // A block the staff made of it outlives the declaration.
    let suggestion = waiting[0]["suggestions"][0]["id"].as_str().unwrap();
    ctx.api
        .post_json(
            &format!("/api/v1/admin/moderation_suggestions/{suggestion}/apply"),
            Some(&ctx.alice_token),
            &json!({"confirm": true}),
        )
        .await;
    let mut state = ctx.state.clone();
    let mut instance = (*state.instance).clone();
    instance.moderation_lists.clear();
    state.instance = Arc::new(instance);
    declared_lists::reconcile(&state).await.unwrap();
    assert_eq!(block_of(&ctx, "bad.example").await, Some((1, None)));
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM moderation_subscriptions")
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
}
