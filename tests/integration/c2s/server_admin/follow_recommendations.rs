//! Follow suggestions from Mastodon's sources, and
//! `Admin::FollowRecommendationsController`.

use super::*;

const MANAGE_TAXONOMIES: i64 = 1 << 8;

async fn discoverable(ctx: &TestContext, account_id: i64) {
    sqlx::query("UPDATE accounts SET discoverable = true WHERE id = $1")
        .bind(account_id)
        .execute(&ctx.db)
        .await
        .unwrap();
}

async fn suggested(ctx: &TestContext) -> Vec<Value> {
    json_ok(
        ctx.api
            .get("/api/v2/suggestions", Some(&ctx.alice_token))
            .await,
    )
    .await
    .as_array()
    .unwrap()
    .clone()
}

fn find<'a>(suggestions: &'a [Value], id: &str) -> Option<&'a Value> {
    suggestions.iter().find(|s| s["account"]["id"] == id)
}

/// Suggestions come from the featured accounts, friends of friends, and the
/// global recommendations the daily refresh computes, each with its source;
/// a moderator suppresses an account from the recommendations.
#[tokio::test]
async fn test_follow_recommendations() {
    let ctx = TestContext::new("srv-follow-recs").await;
    let (carol, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let (dave, dave_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "dave", "dave@test.invalid").await;
    discoverable(&ctx, carol).await;
    discoverable(&ctx, dave).await;

    // Alice follows bob, who follows carol: carol is a friend of a friend.
    // Bob shows whom he follows; Mastodon's query passes over an account
    // whose `hide_collections` is unset as well as one that hides them.
    sqlx::query("UPDATE accounts SET hide_collections = false WHERE id = $1")
        .bind(id(&ctx.bob_id))
        .execute(&ctx.db)
        .await
        .unwrap();
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    ctx.api.follow(&ctx.bob_token, &carol.to_string()).await;
    let carol_id = carol.to_string();
    // Until she has written something anyone can read, there is nothing to
    // follow her for (`empty-accounts-not-suggested`).
    assert!(find(&suggested(&ctx).await, &carol_id).is_none());
    ctx.api
        .post_status(&carol_token, "for followers", "private")
        .await;
    assert!(find(&suggested(&ctx).await, &carol_id).is_none());
    // Nor is there while all she writes is addressed to someone: a post that
    // opens with a mention, one that continues it, and a reply.
    let addressed = ctx
        .api
        .post_status(&carol_token, "@dave hello", "public")
        .await;
    let to_dave = ctx.api.post_status(&dave_token, "hi", "public").await;
    for parent in [&addressed, &to_dave] {
        json_ok(
            ctx.api
                .post_json(
                    "/api/v1/statuses",
                    Some(&carol_token),
                    &json!({"status": "and", "in_reply_to_id": parent["id"]}),
                )
                .await,
        )
        .await;
    }
    assert!(find(&suggested(&ctx).await, &carol_id).is_none());
    // The directory's people, whom the web client shows for want of
    // suggestions, are left out the same way when asked for so.
    let directory = |query: &'static str| {
        let request = ctx.api.get(query, Some(&ctx.alice_token));
        async move {
            let listed = json_ok(request.await).await;
            let ids: Vec<String> = listed
                .as_array()
                .unwrap()
                .iter()
                .map(|a| a["id"].as_str().unwrap().to_owned())
                .collect();
            ids
        }
    };
    let listed = directory("/api/v1/directory?local=true").await;
    assert!(listed.contains(&carol_id));
    let listed = directory("/api/v1/directory?local=true&has_posts=true").await;
    assert!(!listed.contains(&carol_id));
    assert!(listed.contains(&dave.to_string()));
    // A mention further in leaves it a post to everyone.
    ctx.api
        .post_status(&carol_token, "hello @dave", "public")
        .await;
    let listed = directory("/api/v1/directory?local=true&has_posts=true").await;
    assert!(listed.contains(&carol_id));
    let found = suggested(&ctx).await;
    let carol_suggestion = find(&found, &carol_id).expect("carol is suggested");
    assert_eq!(carol_suggestion["sources"], json!(["friends_of_friends"]));
    assert_eq!(carol_suggestion["source"], "past_interactions");
    // Following someone takes them out of the suggestions.
    assert!(find(&found, &ctx.bob_id).is_none());

    // Five recently active people follow dave, who posts: the refresh
    // recommends him as most followed.
    ctx.api.post_status(&dave_token, "hello", "public").await;
    for (follower, token) in crate::helpers::crowd(&ctx, 5).await {
        ctx.api.follow(&token, &dave.to_string()).await;
        sqlx::query("UPDATE users SET current_sign_in_at = now() WHERE account_id = $1")
            .bind(follower)
            .execute(&ctx.db)
            .await
            .unwrap();
    }
    eunha::accounts::suggestions::refresh(&ctx.state)
        .await
        .unwrap();
    let dave_id = dave.to_string();
    let found = suggested(&ctx).await;
    let dave_suggestion = find(&found, &dave_id).expect("dave is recommended");
    assert_eq!(dave_suggestion["sources"], json!(["most_followed"]));
    assert_eq!(dave_suggestion["source"], "global");

    // The moderator's view, and suppressing him.
    give_role(&ctx, &ctx.bob_id, 10, MANAGE_TAXONOMIES).await;
    let recommended = json_ok(
        ctx.api
            .get("/api/v1/admin/follow_recommendations", Some(&ctx.bob_token))
            .await,
    )
    .await;
    assert_eq!(recommended[0]["account"]["id"], dave_id.as_str());
    assert_eq!(recommended[0]["reason"], json!(["most_followed"]));
    json_ok(
        ctx.api
            .post_json(
                "/api/v1/admin/follow_recommendations/suppress",
                Some(&ctx.bob_token),
                &json!({"account_ids": [dave_id]}),
            )
            .await,
    )
    .await;
    let recommended = json_ok(
        ctx.api
            .get("/api/v1/admin/follow_recommendations", Some(&ctx.bob_token))
            .await,
    )
    .await;
    assert_eq!(recommended, json!([]));
    let suppressed = json_ok(
        ctx.api
            .get(
                "/api/v1/admin/follow_recommendations?status=suppressed",
                Some(&ctx.bob_token),
            )
            .await,
    )
    .await;
    assert_eq!(suppressed[0]["account"]["id"], dave_id.as_str());
    assert_eq!(suppressed[0]["suppressed"], true);
    assert!(find(&suggested(&ctx).await, &dave_id).is_none());

    json_ok(
        ctx.api
            .post_json(
                "/api/v1/admin/follow_recommendations/unsuppress",
                Some(&ctx.bob_token),
                &json!({"account_ids": [dave_id]}),
            )
            .await,
    )
    .await;
    assert!(find(&suggested(&ctx).await, &dave_id).is_some());
    assert!(logs(&ctx).await.is_empty());
}

/// Suppressing an account keeps it out of friends of friends, a provider's
/// recommendations and the directory's stand-ins for suggestions, but not out
/// of the directory or the accounts an administrator named
/// (`suppressed-from-every-source`).
#[tokio::test]
async fn test_suppressed_from_every_source() {
    let ctx = TestContext::with_config("srv-follow-recs-suppressed", |config| {
        config.instance.experimental_features = vec!["fasp".into()];
    })
    .await;
    let (carol, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    discoverable(&ctx, carol).await;
    ctx.api.post_status(&carol_token, "hello", "public").await;
    let rita = remote_account(&ctx, "rita").await;
    let rex = remote_account(&ctx, "rex").await;

    // Carol is a friend of a friend, a provider recommended rita to alice,
    // and the administrator features rex.
    sqlx::query("UPDATE accounts SET hide_collections = false WHERE id = $1")
        .bind(id(&ctx.bob_id))
        .execute(&ctx.db)
        .await
        .unwrap();
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    ctx.api.follow(&ctx.bob_token, &carol.to_string()).await;
    sqlx::query(
        "INSERT INTO fasp_follow_recommendations
             (requesting_account_id, recommended_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(id(&ctx.alice_id))
    .bind(rita)
    .execute(&ctx.db)
    .await
    .unwrap();
    crate::helpers::set_setting(&ctx.db, "bootstrap_timeline_accounts", "rex@remote.example").await;

    let sources = |found: &[Value], account: i64| {
        find(found, &account.to_string()).map(|s| s["sources"].clone())
    };
    let carol_id = carol.to_string();
    let carol_id = carol_id.as_str();
    let listed = |query: &'static str| {
        let request = ctx.api.get(query, Some(&ctx.alice_token));
        async move {
            json_ok(request.await)
                .await
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a["id"] == carol_id)
        }
    };
    const DIRECTORY: &str = "/api/v1/directory?local=true";
    const STAND_INS: &str = "/api/v1/directory?local=true&has_posts=true";
    let found = suggested(&ctx).await;
    assert_eq!(sources(&found, carol), Some(json!(["friends_of_friends"])));
    assert_eq!(sources(&found, rita), Some(json!(["fasp"])));
    assert_eq!(sources(&found, rex), Some(json!(["featured"])));
    assert!(listed(DIRECTORY).await);
    assert!(listed(STAND_INS).await);

    give_role(&ctx, &ctx.bob_id, 10, MANAGE_TAXONOMIES).await;
    let ids = json!({"account_ids": [carol.to_string(), rita.to_string(), rex.to_string()]});
    json_ok(
        ctx.api
            .post_json(
                "/api/v1/admin/follow_recommendations/suppress",
                Some(&ctx.bob_token),
                &ids,
            )
            .await,
    )
    .await;
    let found = suggested(&ctx).await;
    assert_eq!(sources(&found, carol), None, "no friend of a friend");
    assert_eq!(sources(&found, rita), None, "no provider's recommendation");
    assert_eq!(sources(&found, rex), Some(json!(["featured"])));
    assert!(listed(DIRECTORY).await, "the directory still lists her");
    assert!(!listed(STAND_INS).await);

    json_ok(
        ctx.api
            .post_json(
                "/api/v1/admin/follow_recommendations/unsuppress",
                Some(&ctx.bob_token),
                &ids,
            )
            .await,
    )
    .await;
    let found = suggested(&ctx).await;
    assert!(sources(&found, carol).is_some());
    assert!(sources(&found, rita).is_some());
    assert!(listed(STAND_INS).await);
}

/// A discoverable remote account on `remote.example`, with the stats
/// `friends_of_friends` joins.
async fn remote_account(ctx: &TestContext, username: &str) -> i64 {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO accounts (id, username, domain, uri, url, discoverable, protocol, created_at, updated_at)
         VALUES (timestamp_id('accounts'), $1, 'remote.example', 'https://remote.example/users/' || $1,
                 'https://remote.example/@' || $1, true, 1, now(), now())
         RETURNING id",
    )
    .bind(username)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO account_stats (account_id, statuses_count, created_at, updated_at)
         VALUES ($1, 1, now(), now())",
    )
    .bind(id)
    .execute(&ctx.db)
    .await
    .unwrap();
    id
}

/// With eunha's `local_suggestions_only` on, neither friends of friends, the
/// global recommendations nor a provider suggest a remote account; the
/// accounts `bootstrap_timeline_accounts` names still are, remote or not
/// (`local-suggestions-only`).
#[tokio::test]
async fn test_local_suggestions_only() {
    let ctx = TestContext::new("srv-follow-recs-local").await;
    let (carol, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    discoverable(&ctx, carol).await;
    ctx.api.post_status(&carol_token, "hello", "public").await;
    let remy = remote_account(&ctx, "remy").await;
    let rita = remote_account(&ctx, "rita").await;
    let rex = remote_account(&ctx, "rex").await;

    // Alice follows bob, who follows carol and remy: both are friends of a
    // friend.
    sqlx::query("UPDATE accounts SET hide_collections = false WHERE id = $1")
        .bind(id(&ctx.bob_id))
        .execute(&ctx.db)
        .await
        .unwrap();
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    ctx.api.follow(&ctx.bob_token, &carol.to_string()).await;
    sqlx::query(
        "INSERT INTO follows (id, account_id, target_account_id, created_at, updated_at)
         VALUES (timestamp_id('follows'), $1, $2, now(), now())",
    )
    .bind(id(&ctx.bob_id))
    .bind(remy)
    .execute(&ctx.db)
    .await
    .unwrap();
    // Rita is among the server's recommendations, as enough local members
    // following her would make her.
    sqlx::query(
        "INSERT INTO account_summaries (account_id, language, sensitive) VALUES ($1, 'en', false)",
    )
    .bind(rita)
    .execute(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO global_follow_recommendations (account_id, rank, reason)
         VALUES ($1, 1, ARRAY['most_followed'])",
    )
    .bind(rita)
    .execute(&ctx.db)
    .await
    .unwrap();
    // And the administrator features rex.
    crate::helpers::set_setting(&ctx.db, "bootstrap_timeline_accounts", "rex@remote.example").await;

    let sources = |found: &[Value], account: i64| {
        find(found, &account.to_string()).map(|s| s["sources"].clone())
    };
    let found = suggested(&ctx).await;
    assert_eq!(sources(&found, carol), Some(json!(["friends_of_friends"])));
    assert_eq!(sources(&found, remy), Some(json!(["friends_of_friends"])));
    assert_eq!(sources(&found, rita), Some(json!(["most_followed"])));
    assert_eq!(sources(&found, rex), Some(json!(["featured"])));

    // The administrator turns the setting on.
    make_admin(&ctx).await;
    json_ok(patch_settings(&ctx, json!({"local_suggestions_only": true})).await).await;
    let found = suggested(&ctx).await;
    assert_eq!(sources(&found, carol), Some(json!(["friends_of_friends"])));
    assert_eq!(sources(&found, remy), None, "no remote friend of a friend");
    assert_eq!(sources(&found, rita), None, "no remote recommendation");
    assert_eq!(sources(&found, rex), Some(json!(["featured"])));
    let v1 = json_ok(
        ctx.api
            .get("/api/v1/suggestions", Some(&ctx.alice_token))
            .await,
    )
    .await;
    let v1_ids: Vec<&str> = v1
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|a| a["id"].as_str())
        .collect();
    assert!(!v1_ids.contains(&remy.to_string().as_str()));
    assert!(!v1_ids.contains(&rita.to_string().as_str()));
}

/// Followers do not make an empty profile worth suggesting: a remote account
/// whose own server counts no posts is left out, and one named by the
/// administrator is suggested whatever it has.
#[tokio::test]
async fn test_empty_accounts_not_suggested() {
    let ctx = TestContext::new("srv-follow-recs-empty").await;
    let empty = remote_account(&ctx, "empty").await;
    let writer = remote_account(&ctx, "writer").await;
    let named = remote_account(&ctx, "named").await;
    for account in [empty, named] {
        sqlx::query("UPDATE account_stats SET statuses_count = 0 WHERE account_id = $1")
            .bind(account)
            .execute(&ctx.db)
            .await
            .unwrap();
    }
    for account in [empty, writer] {
        sqlx::query(
            "INSERT INTO account_summaries (account_id, language, sensitive) VALUES ($1, 'en', false)",
        )
        .bind(account)
        .execute(&ctx.db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO global_follow_recommendations (account_id, rank, reason)
             VALUES ($1, 1, ARRAY['most_followed'])",
        )
        .bind(account)
        .execute(&ctx.db)
        .await
        .unwrap();
    }
    crate::helpers::set_setting(
        &ctx.db,
        "bootstrap_timeline_accounts",
        "named@remote.example",
    )
    .await;

    let found = suggested(&ctx).await;
    assert!(find(&found, &empty.to_string()).is_none());
    assert!(find(&found, &writer.to_string()).is_some());
    assert!(find(&found, &named.to_string()).is_some());
}

/// Another server's account of whose posts this one has a few, each opening
/// with a mention, is suggested while its own server counts more, and no
/// longer once all of them, or twenty, are here.
#[tokio::test]
async fn test_remote_accounts_that_only_mention_not_suggested() {
    let ctx = TestContext::new("srv-follow-recs-mentions").await;
    let account = remote_account(&ctx, "mentioner").await;
    sqlx::query("UPDATE accounts SET hide_collections = false WHERE id = $1")
        .bind(id(&ctx.bob_id))
        .execute(&ctx.db)
        .await
        .unwrap();
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    sqlx::query(
        "INSERT INTO follows (id, account_id, target_account_id, created_at, updated_at)
         VALUES (timestamp_id('follows'), $1, $2, now(), now())",
    )
    .bind(id(&ctx.bob_id))
    .bind(account)
    .execute(&ctx.db)
    .await
    .unwrap();
    let post = |text: &'static str, mentions: bool| {
        let db = ctx.db.clone();
        let bob = id(&ctx.bob_id);
        async move {
            let status: i64 = sqlx::query_scalar(
                "INSERT INTO statuses (id, account_id, text, visibility, local, uri, created_at, updated_at)
                 VALUES (timestamp_id('statuses'), $1, $2, 0, false,
                         'https://remote.example/posts/' || gen_random_uuid(), now(), now())
                 RETURNING id",
            )
            .bind(account)
            .bind(text)
            .fetch_one(&db)
            .await
            .unwrap();
            if mentions {
                sqlx::query(
                    "INSERT INTO mentions (status_id, account_id, created_at, updated_at)
                     VALUES ($1, $2, now(), now())",
                )
                .bind(status)
                .bind(bob)
                .execute(&db)
                .await
                .unwrap();
            }
        }
    };
    let count = |posts: i64| {
        let db = ctx.db.clone();
        async move {
            sqlx::query("UPDATE account_stats SET statuses_count = $2 WHERE account_id = $1")
                .bind(account)
                .bind(posts)
                .execute(&db)
                .await
                .unwrap();
        }
    };
    const MENTION: &str = r#"<p><span class="h-card"><a href="https://local.example/@bob" class="u-url mention">@<span>bob</span></a></span> hi</p>"#;
    let account_id = account.to_string();

    post(MENTION, true).await;
    count(500).await;
    assert!(find(&suggested(&ctx).await, &account_id).is_some());
    count(1).await;
    assert!(find(&suggested(&ctx).await, &account_id).is_none());
    count(500).await;
    for _ in 0..19 {
        post(MENTION, true).await;
    }
    assert!(find(&suggested(&ctx).await, &account_id).is_none());
    post("<p>hello, everyone</p>", false).await;
    assert!(find(&suggested(&ctx).await, &account_id).is_some());
}

/// An account is recommended for its interactions once five people boosted or
/// favourited its posts, however often each did, and its own boosts do not
/// count (`interactions-counted-by-person`).
#[tokio::test]
async fn test_interactions_counted_by_person() {
    let ctx = TestContext::new("srv-follow-recs-people").await;
    let (carol, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    discoverable(&ctx, carol).await;
    let mut posts = vec![];
    for n in 0..6 {
        let post = ctx
            .api
            .post_status(&carol_token, &format!("post {n}"), "public")
            .await;
        posts.push(post["id"].as_str().unwrap().to_owned());
    }
    let act = async |token: &str, post: &str, action: &str| {
        let path = format!("/api/v1/statuses/{post}/{action}");
        json_ok(ctx.api.post_json(&path, Some(token), &json!({})).await).await
    };
    let reasons = || async {
        eunha::accounts::suggestions::refresh(&ctx.state)
            .await
            .unwrap();
        sqlx::query_as::<_, (f64, Vec<String>)>(
            "SELECT rank::float8, reason FROM global_follow_recommendations WHERE account_id = $1",
        )
        .bind(carol)
        .fetch_optional(&ctx.db)
        .await
        .unwrap()
    };

    // One person boosts and favourites everything, and carol boosts herself.
    let crowd = crate::helpers::crowd(&ctx, 5).await;
    for post in &posts {
        act(&crowd[0].1, post, "reblog").await;
        act(&crowd[0].1, post, "favourite").await;
    }
    act(&carol_token, &posts[0], "reblog").await;
    assert_eq!(reasons().await, None);

    // With three more, by a boost or a favourite, there are four.
    act(&crowd[1].1, &posts[0], "reblog").await;
    act(&crowd[2].1, &posts[1], "favourite").await;
    act(&crowd[3].1, &posts[2], "favourite").await;
    assert_eq!(reasons().await, None);

    // The fifth makes the recommendation, ranked by the five of them.
    act(&crowd[4].1, &posts[3], "reblog").await;
    let (rank, reason) = reasons().await.expect("carol is recommended");
    assert_eq!(reason, ["most_interactions"]);
    assert!((rank - 5.0 / 6.0).abs() < 1e-9, "{rank}");
}
