use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::{seed_user, TestContext};
use sqlx::Executor as _;

/// Public timeline must only contain statuses with visibility == "public".
#[tokio::test]
async fn test_public_timeline_only_shows_public() {
    let ctx = TestContext::new("pub-timeline").await;

    let pub_s = ctx
        .api
        .post_status(&ctx.alice_token, "public post", "public")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "unlisted post", "unlisted")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "private post", "private")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "direct post", "direct")
        .await;

    let pub_id = pub_s["id"].as_str().unwrap();
    let timeline = ctx.api.public_timeline().await;

    for status in &timeline {
        let vis = status["visibility"].as_str().unwrap();
        assert_eq!(
            vis, "public",
            "public timeline contained status with visibility={vis}"
        );
    }
    assert!(
        timeline.iter().any(|s| s["id"].as_str() == Some(pub_id)),
        "public status not found in public timeline"
    );
}

/// Statuses embedded in a timeline carry real account stats (followers_count,
/// following_count, statuses_count) and status stats (reblogs_count,
/// favourites_count), matching Mastodon — not hard-coded zeros.
#[tokio::test]
async fn test_public_timeline_embeds_real_stats() {
    let ctx = TestContext::new("timeline-stats").await;

    // Bob follows Alice: Alice gains 1 follower, Bob gains 1 following.
    ctx.api.follow(&ctx.bob_token, &ctx.alice_id).await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "stat-bearing post", "public")
        .await;
    let id = status["id"].as_str().unwrap().to_string();

    // Bob favourites and reblogs it.
    ctx.api
        .post_json(
            &format!("/api/v1/statuses/{id}/favourite"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    ctx.api
        .post_json(
            &format!("/api/v1/statuses/{id}/reblog"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;

    let timeline = ctx.api.public_timeline().await;
    let status = timeline
        .iter()
        .find(|s| s["id"].as_str() == Some(id.as_str()))
        .expect("posted status not found in public timeline");

    assert_eq!(
        status["favourites_count"].as_i64(),
        Some(1),
        "embedded status should report its favourites_count"
    );
    assert_eq!(
        status["reblogs_count"].as_i64(),
        Some(1),
        "embedded status should report its reblogs_count"
    );

    let account = &status["account"];
    assert_eq!(
        account["followers_count"].as_i64(),
        Some(1),
        "embedded account should report its followers_count"
    );
    assert_eq!(
        account["statuses_count"].as_i64(),
        Some(1),
        "embedded account should report its statuses_count"
    );
}

/// Timeline serialization must normalize stored boost-of-boost rows to a
/// single-level reblog, matching Mastodon and the official iOS client's model.
#[tokio::test]
async fn test_account_timeline_normalizes_nested_reblogs() {
    let ctx = TestContext::new("timeline-nested-reblog").await;

    let original = ctx
        .api
        .post_status(&ctx.alice_token, "original for nested boost", "public")
        .await;
    let original_id = original["id"].as_str().unwrap().to_string();

    let bob_boost: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{original_id}/reblog"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    let bob_boost_id: i64 = bob_boost["id"].as_str().unwrap().parse().unwrap();

    let nested_boost_id = eunha::db::snowflake::next_id();
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    sqlx::query(
        r#"INSERT INTO statuses
             (id, account_id, text, visibility, reblog_of_id, local, created_at, updated_at)
           VALUES ($1, $2, '', 0, $3, true, now(), now())"#,
    )
    .bind(nested_boost_id)
    .bind(bob_id)
    .bind(bob_boost_id)
    .execute(&ctx.db)
    .await
    .unwrap();

    let timeline: Value = ctx
        .api
        .get(
            &format!("/api/v1/accounts/{}/statuses", ctx.bob_id),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    let timeline = timeline.as_array().unwrap();
    let nested_boost_id_string = nested_boost_id.to_string();
    let nested = timeline
        .iter()
        .find(|s| s["id"].as_str() == Some(nested_boost_id_string.as_str()))
        .expect("nested boost not found in account timeline");

    assert_eq!(nested["reblog"]["id"].as_str(), Some(original_id.as_str()));
    assert!(
        nested["reblog"]["reblog"].is_null(),
        "timeline must not return reblog.reblog for a boost"
    );
}

/// A local status (and boost) with a NULL stored `uri` must serialize the
/// canonical ActivityPub URI computed from the account, matching Mastodon's
/// `TagManager#uri_for` — never a bare snowflake id. A bare-id `uri` crashes
/// the official iOS client when it renders the timeline.
#[tokio::test]
async fn test_local_status_uri_never_bare_id() {
    let ctx = TestContext::new("timeline-local-uri").await;

    let original = ctx
        .api
        .post_status(&ctx.alice_token, "boost me", "public")
        .await;
    let original_id: i64 = original["id"].as_str().unwrap().parse().unwrap();

    // A local boost inserted without a `uri` (as freshly-created boosts are).
    let boost_id = eunha::db::snowflake::next_id();
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    sqlx::query(
        r#"INSERT INTO statuses
             (id, account_id, text, visibility, reblog_of_id, local, created_at, updated_at)
           VALUES ($1, $2, '', 0, $3, true, now(), now())"#,
    )
    .bind(boost_id)
    .bind(bob_id)
    .bind(original_id)
    .execute(&ctx.db)
    .await
    .unwrap();

    let timeline: Value = ctx
        .api
        .get(
            &format!("/api/v1/accounts/{}/statuses", ctx.bob_id),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    let timeline = timeline.as_array().unwrap();

    let boost_id_string = boost_id.to_string();
    let boost = timeline
        .iter()
        .find(|s| s["id"].as_str() == Some(boost_id_string.as_str()))
        .expect("boost not found in account timeline");

    let uri = boost["uri"].as_str().unwrap();
    assert_ne!(uri, boost_id_string, "boost uri must not be the bare id");
    assert!(
        uri.contains("/users/") && uri.ends_with(&format!("/statuses/{boost_id}/activity")),
        "boost uri should be the canonical AP activity uri, got {uri}"
    );

    // The boosted (regular) local status uses the non-activity form.
    let inner_uri = boost["reblog"]["uri"].as_str().unwrap();
    assert!(
        inner_uri.ends_with(&format!("/statuses/{original_id}")),
        "boosted status uri should be the canonical AP uri, got {inner_uri}"
    );
}

/// Unlisted statuses must not appear on the public timeline.
#[tokio::test]
async fn test_unlisted_absent_from_public_timeline() {
    let ctx = TestContext::new("unlisted-timeline").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "unlisted post visible", "unlisted")
        .await;
    let id = status["id"].as_str().unwrap().to_string();

    let timeline = ctx.api.public_timeline().await;
    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        !ids.contains(&id.as_str()),
        "unlisted status appeared in public timeline"
    );
}

/// Home timeline includes all visibility levels from followed accounts.
#[tokio::test]
async fn test_home_timeline_shows_all_visibility_from_follows() {
    let ctx = TestContext::new("home-visibility").await;

    // Alice follows Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Bob posts in every visibility.
    let pub_s = ctx
        .api
        .post_status(&ctx.bob_token, "bob public", "public")
        .await;
    let unl_s = ctx
        .api
        .post_status(&ctx.bob_token, "bob unlisted", "unlisted")
        .await;
    let prv_s = ctx
        .api
        .post_status(&ctx.bob_token, "bob private", "private")
        .await;

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        ids.contains(&pub_s["id"].as_str().unwrap()),
        "public status missing from home timeline"
    );
    assert!(
        ids.contains(&unl_s["id"].as_str().unwrap()),
        "unlisted status missing from home timeline"
    );
    assert!(
        ids.contains(&prv_s["id"].as_str().unwrap()),
        "private status missing from home timeline for accepted follower"
    );
}

/// Home timeline must not include posts from accounts Alice doesn't follow.
#[tokio::test]
async fn test_home_timeline_excludes_non_followed_accounts() {
    let ctx = TestContext::new("home-exclude").await;

    // Bob posts but Alice does NOT follow him.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "bob public unfollowed", "public")
        .await;
    let id = status["id"].as_str().unwrap().to_string();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        !ids.contains(&id.as_str()),
        "non-followed account's post appeared in home timeline"
    );
}

/// Unfollowing strips the ex-followee's posts from the home feed (Mastodon
/// UnfollowService → `UnmergeWorker` → FeedManager#unmerge_from_home).
#[tokio::test]
async fn test_unfollow_removes_posts_from_home_timeline() {
    let ctx = TestContext::new("home-unmerge").await;

    // Alice follows Bob; Bob posts; the fan-out puts it in Alice's feed.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "bob before unfollow", "public")
        .await;
    let id = status["id"].as_str().unwrap().to_string();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        ids.contains(&id.as_str()),
        "followed account's post should be in home timeline"
    );

    // Alice unfollows Bob.
    let resp = ctx
        .api
        .post_json(
            &format!("/api/v1/accounts/{}/unfollow", ctx.bob_id),
            Some(&ctx.alice_token),
            &serde_json::json!({}),
        )
        .await;
    assert_eq!(resp.status().as_u16(), 200);

    // Bob's post must no longer appear in the cached home feed.
    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        !ids.contains(&id.as_str()),
        "ex-followee's post lingered in home timeline after unfollow"
    );
}

/// Home timeline hides a followee's reply to an account the viewer doesn't
/// follow, but keeps replies to followed accounts and self-replies — matching
/// Mastodon's FeedManager#filter_from_home reply rule.
#[tokio::test]
async fn test_home_timeline_reply_filtering() {
    let ctx = TestContext::new("home-reply-filter").await;

    // Carol is a third account Alice does NOT follow.
    let (_carol_id, carol_token) = crate::helpers::seed_user(
        &ctx.db,
        &ctx.domain,
        "carolreply",
        "carolreply@test.invalid",
    )
    .await;

    // Alice follows Bob (only).
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Carol posts; Bob replies to Carol (Alice doesn't follow Carol → hidden).
    let carol_status = ctx
        .api
        .post_status(&carol_token, "carol root", "public")
        .await;
    let carol_status_id = carol_status["id"].as_str().unwrap();
    let bob_reply_to_carol: Value = ctx.api.post_json(
        "/api/v1/statuses",
        Some(&ctx.bob_token),
        &json!({ "status": "bob to carol", "in_reply_to_id": carol_status_id, "visibility": "public" }),
    ).await.json().await.unwrap();
    let hidden_id = bob_reply_to_carol["id"].as_str().unwrap();

    // Bob self-replies to his own post (should show).
    let bob_root = ctx
        .api
        .post_status(&ctx.bob_token, "bob root", "public")
        .await;
    let bob_root_id = bob_root["id"].as_str().unwrap();
    let bob_self_reply: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({ "status": "bob self", "in_reply_to_id": bob_root_id, "visibility": "public" }),
        )
        .await
        .json()
        .await
        .unwrap();
    let self_reply_id = bob_self_reply["id"].as_str().unwrap();

    // Bob replies to Alice (reply-to-me should show).
    let alice_root = ctx
        .api
        .post_status(&ctx.alice_token, "alice root", "public")
        .await;
    let alice_root_id = alice_root["id"].as_str().unwrap();
    let bob_reply_to_alice: Value = ctx.api.post_json(
        "/api/v1/statuses",
        Some(&ctx.bob_token),
        &json!({ "status": "bob to alice", "in_reply_to_id": alice_root_id, "visibility": "public" }),
    ).await.json().await.unwrap();
    let reply_to_me_id = bob_reply_to_alice["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        !ids.contains(&hidden_id),
        "reply to a non-followed account should be hidden"
    );
    assert!(ids.contains(&self_reply_id), "self-reply should appear");
    assert!(ids.contains(&reply_to_me_id), "reply to me should appear");
}

/// Same reply rule via the fan-out path: with the home feed already warm, a new
/// reply to a non-followed account is not inserted, while a self-reply is.
#[tokio::test]
async fn test_home_timeline_reply_filtering_on_fanout() {
    let ctx = TestContext::new("home-reply-fanout").await;

    let (_carol_id, carol_token) = crate::helpers::seed_user(
        &ctx.db,
        &ctx.domain,
        "carolfanout",
        "carolfanout@test.invalid",
    )
    .await;
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Warm Alice's home feed so subsequent posts arrive via fan-out.
    ctx.api.home_timeline(&ctx.alice_token).await;

    let carol_status = ctx
        .api
        .post_status(&carol_token, "carol root 2", "public")
        .await;
    let carol_status_id = carol_status["id"].as_str().unwrap();
    let bob_reply_to_carol: Value = ctx.api.post_json(
        "/api/v1/statuses",
        Some(&ctx.bob_token),
        &json!({ "status": "bob to carol 2", "in_reply_to_id": carol_status_id, "visibility": "public" }),
    ).await.json().await.unwrap();
    let hidden_id = bob_reply_to_carol["id"].as_str().unwrap();

    let bob_root = ctx
        .api
        .post_status(&ctx.bob_token, "bob root 2", "public")
        .await;
    let bob_root_id = bob_root["id"].as_str().unwrap();
    let bob_self_reply: Value = ctx.api.post_json(
        "/api/v1/statuses",
        Some(&ctx.bob_token),
        &json!({ "status": "bob self 2", "in_reply_to_id": bob_root_id, "visibility": "public" }),
    ).await.json().await.unwrap();
    let self_reply_id = bob_self_reply["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        !ids.contains(&hidden_id),
        "fan-out: reply to non-followed account should be hidden"
    );
    assert!(
        ids.contains(&self_reply_id),
        "fan-out: self-reply should appear"
    );
}

/// eunha's thread rule, after X (`divergences.toml`, `self-reply-home-feed`):
/// a followee's reply to their own post reaches the home feed only as the
/// continuation of a thread that is wholly theirs and addresses nobody the
/// viewer doesn't follow, while a reply that mentions the viewer reaches
/// them whomever it answers. `warm` sends the posts through the fan-out;
/// otherwise the feed is built from them afterwards.
async fn check_thread_rule(name: &str, warm: bool) {
    let ctx = TestContext::new(name).await;
    let (_carol_id, carol_token) = crate::helpers::seed_user(
        &ctx.db,
        &ctx.domain,
        &format!("carol{}", if warm { "w" } else { "c" }),
        &format!("carol{}@test.invalid", if warm { "w" } else { "c" }),
    )
    .await;
    let carol = format!("carol{}", if warm { "w" } else { "c" });
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    if warm {
        ctx.api.home_timeline(&ctx.alice_token).await;
    }
    let reply = |token: String, text: String, to: String| {
        let ctx = &ctx;
        async move {
            let posted: Value = ctx
                .api
                .post_json(
                    "/api/v1/statuses",
                    Some(&token),
                    &json!({ "status": text, "in_reply_to_id": to, "visibility": "public" }),
                )
                .await
                .json()
                .await
                .unwrap();
            posted["id"].as_str().unwrap().to_owned()
        }
    };

    // A thread of Bob's own: every post of it goes in.
    let root = ctx
        .api
        .post_status(&ctx.bob_token, "a thread 1/3", "public")
        .await;
    let root_id = root["id"].as_str().unwrap().to_owned();
    let second = reply(ctx.bob_token.clone(), "2/3".into(), root_id).await;
    let third = reply(ctx.bob_token.clone(), "3/3".into(), second.clone()).await;

    // Bob answers Carol, then adds to his own answer: both stay out.
    let carols = ctx
        .api
        .post_status(&carol_token, "carol asks", "public")
        .await;
    let answer = reply(
        ctx.bob_token.clone(),
        format!("@{carol} an answer"),
        carols["id"].as_str().unwrap().to_owned(),
    )
    .await;
    let addendum = reply(
        ctx.bob_token.clone(),
        "and another thing".into(),
        answer.clone(),
    )
    .await;

    // Bob continues a post of his own by talking to Carol, as a reply into a
    // group's thread mentions the group: it stays out.
    let own = ctx
        .api
        .post_status(&ctx.bob_token, "a fresh post", "public")
        .await;
    let to_carol = reply(
        ctx.bob_token.clone(),
        format!("@{carol} what do you think?"),
        own["id"].as_str().unwrap().to_owned(),
    )
    .await;

    // Bob's thread names Carol, and each reply keeps the mention Mastodon's
    // composer fills in: it is still a thread of his own, and goes in.
    let naming = ctx
        .api
        .post_status(
            &ctx.bob_token,
            &format!("a great talk by @{carol}"),
            "public",
        )
        .await;
    let carried = reply(
        ctx.bob_token.clone(),
        format!("@{carol} more on it"),
        naming["id"].as_str().unwrap().to_owned(),
    )
    .await;

    // A thread sent to a group is the group's conversation: it stays out.
    let (club_id, _) = crate::helpers::seed_user(
        &ctx.db,
        &ctx.domain,
        &format!("club{}", if warm { "w" } else { "c" }),
        &format!("club{}@test.invalid", if warm { "w" } else { "c" }),
    )
    .await;
    sqlx::query("UPDATE accounts SET actor_type = 'Group' WHERE id = $1")
        .bind(club_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    let club = format!("club{}", if warm { "w" } else { "c" });
    let to_club = ctx
        .api
        .post_status(&ctx.bob_token, &format!("news for @{club}"), "public")
        .await;
    let in_club = reply(
        ctx.bob_token.clone(),
        format!("@{club} and more"),
        to_club["id"].as_str().unwrap().to_owned(),
    )
    .await;

    // Bob answers Carol, mentioning Alice: it goes in.
    let mentioning = reply(
        ctx.bob_token.clone(),
        format!("@{carol} @alice see this"),
        carols["id"].as_str().unwrap().to_owned(),
    )
    .await;

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        ids.contains(&second.as_str()),
        "{name}: a thread's second post"
    );
    assert!(
        ids.contains(&third.as_str()),
        "{name}: a thread's third post"
    );
    assert!(
        !ids.contains(&answer.as_str()),
        "{name}: an answer to Carol"
    );
    assert!(
        !ids.contains(&addendum.as_str()),
        "{name}: a self-reply in Carol's thread"
    );
    assert!(
        !ids.contains(&to_carol.as_str()),
        "{name}: a self-reply addressing Carol"
    );
    assert!(
        ids.contains(&mentioning.as_str()),
        "{name}: a reply mentioning Alice"
    );
    assert!(
        ids.contains(&carried.as_str()),
        "{name}: a reply keeping its thread's mention"
    );
    assert!(
        !ids.contains(&in_club.as_str()),
        "{name}: a reply in a group's thread"
    );
}

#[tokio::test]
async fn test_home_timeline_thread_rule() {
    check_thread_rule("home-thread-rule", false).await;
}

#[tokio::test]
async fn test_home_timeline_thread_rule_on_fanout() {
    check_thread_rule("home-thread-rule-fanout", true).await;
}

/// An orphan reply — a reply whose parent (and thus in_reply_to_account_id) is
/// unknown, as produced when a followed remote account replies to a stranger
/// whose post we don't have — must not leak into the home timeline. Mastodon
/// filters `status.reply? && in_reply_to_account_id.nil?`.
#[tokio::test]
async fn test_home_timeline_hides_orphan_reply() {
    let ctx = TestContext::new("home-orphan-reply").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Simulate a federated reply-to-unknown-parent: reply = true but no
    // in_reply_to_id / in_reply_to_account_id.
    let bob_id_num: i64 = ctx.bob_id.parse().unwrap();
    let orphan_id = eunha::db::snowflake::next_id();
    sqlx::query!(
        r#"INSERT INTO statuses
             (id, account_id, text, spoiler_text, visibility, sensitive, reply,
              in_reply_to_id, in_reply_to_account_id, local, created_at, updated_at)
           VALUES ($1, $2, 'orphan reply to a stranger', '', 0, false, true,
                   NULL, NULL, false, now(), now())"#,
        orphan_id,
        bob_id_num,
    )
    .execute(&ctx.db)
    .await
    .unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    let orphan = orphan_id.to_string();
    assert!(
        !ids.contains(&orphan.as_str()),
        "orphan reply must not appear in home timeline"
    );
}

/// A poll-only status (no caption, no media) appears in the home and public
/// timelines — the "non-empty" filter must treat a poll as content.
#[tokio::test]
async fn test_poll_only_status_appears_in_timelines() {
    let ctx = TestContext::new("poll-timelines").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    let status: Value = ctx.api.post_json(
        "/api/v1/statuses",
        Some(&ctx.bob_token),
        &json!({ "status": "which?", "poll": { "options": ["A", "B"], "expires_in": 86400 }, "visibility": "public" }),
    ).await.json().await.unwrap();
    let id = status["id"].as_str().unwrap().to_string();
    // A local post needs text; a remote one may be a poll alone.
    sqlx::query("UPDATE statuses SET text = '' WHERE id = $1")
        .bind(id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        home.iter().any(|s| s["id"].as_str() == Some(id.as_str())),
        "poll-only status should appear in the home timeline",
    );

    let public = ctx.api.public_timeline().await;
    assert!(
        public.iter().any(|s| s["id"].as_str() == Some(id.as_str())),
        "poll-only status should appear in the public timeline",
    );
}

/// A follow restricted to specific languages hides the followee's posts in
/// other languages from the home timeline (Mastodon crutches[:languages]).
#[tokio::test]
async fn test_home_timeline_per_follow_language_filter() {
    let ctx = TestContext::new("home-lang-filter").await;

    // Alice follows Bob, but only wants his English posts.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/follow", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({ "languages": ["en"] }),
        )
        .await;

    let en_status: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({ "status": "hello", "language": "en", "visibility": "public" }),
        )
        .await
        .json()
        .await
        .unwrap();
    let en_id = en_status["id"].as_str().unwrap();

    let ja_status: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({ "status": "こんにちは", "language": "ja", "visibility": "public" }),
        )
        .await
        .json()
        .await
        .unwrap();
    let ja_id = ja_status["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        ids.contains(&en_id),
        "English post should appear for an en-restricted follow"
    );
    assert!(
        !ids.contains(&ja_id),
        "Japanese post should be filtered by the en-only follow"
    );
}

/// Same per-follow language filter via the warm fan-out path.
#[tokio::test]
async fn test_home_timeline_per_follow_language_filter_on_fanout() {
    let ctx = TestContext::new("home-lang-fanout").await;

    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/follow", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({ "languages": ["en"] }),
        )
        .await;

    // Warm the feed so later posts arrive via fan-out.
    ctx.api.home_timeline(&ctx.alice_token).await;

    let en_status: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({ "status": "hello 2", "language": "en", "visibility": "public" }),
        )
        .await
        .json()
        .await
        .unwrap();
    let en_id = en_status["id"].as_str().unwrap();
    let ja_status: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({ "status": "やあ", "language": "ja", "visibility": "public" }),
        )
        .await
        .json()
        .await
        .unwrap();
    let ja_id = ja_status["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(ids.contains(&en_id), "fan-out: English post should appear");
    assert!(
        !ids.contains(&ja_id),
        "fan-out: Japanese post should be filtered"
    );
}

/// A boost of a muted account is hidden from the home timeline — the mute
/// filter must also apply to the reblogged status's author (Mastodon
/// filter_from_home checks mutes on reblog.account_id).
#[tokio::test]
async fn test_home_timeline_hides_boost_of_muted_account() {
    let ctx = TestContext::new("home-mute-boost").await;

    let (carol_id, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carolmute", "carolmute@test.invalid")
            .await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    // Alice mutes Carol.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{carol_id}/mute"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Carol posts; Bob boosts it.
    let carol_status = ctx
        .api
        .post_status(&carol_token, "muted carol post", "public")
        .await;
    let carol_status_id = carol_status["id"].as_str().unwrap();
    let boost: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{carol_status_id}/reblog"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    let boost_id = boost["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        !ids.contains(&boost_id),
        "a boost of a muted account must not appear in home"
    );
    assert!(
        !ids.contains(&carol_status_id),
        "the muted account's post must not appear either"
    );
}

/// Own posts always appear on the home timeline regardless of visibility.
#[tokio::test]
async fn test_home_timeline_shows_own_posts_all_visibility() {
    let ctx = TestContext::new("home-own").await;

    let pub_s = ctx
        .api
        .post_status(&ctx.alice_token, "own public", "public")
        .await;
    let prv_s = ctx
        .api
        .post_status(&ctx.alice_token, "own private", "private")
        .await;
    let dir_s = ctx
        .api
        .post_status(&ctx.alice_token, "own direct", "direct")
        .await;

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(ids.contains(&pub_s["id"].as_str().unwrap()));
    assert!(ids.contains(&prv_s["id"].as_str().unwrap()));
    assert!(ids.contains(&dir_s["id"].as_str().unwrap()));
}

/// GET /api/v1/timelines/home without a token → 401.
#[tokio::test]
async fn test_home_timeline_requires_auth() {
    let ctx = TestContext::new("auth-home").await;

    let resp = ctx.api.get("/api/v1/timelines/home", None).await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

/// The federated public timeline must be scoped to the requesting instance.
///
/// Regression test: previously the query omitted the `instance_id` filter when
/// `?local=false`, causing every instance's statuses to bleed into every other
/// instance's timeline.
#[tokio::test]
async fn test_public_timeline_scoped_to_instance() {
    let ctx_a = TestContext::new("scope-a").await;
    let ctx_b = TestContext::new("scope-b").await;

    // Post publicly on instance B.
    let b_status = ctx_b
        .api
        .post_status(&ctx_b.alice_token, "from instance B only", "public")
        .await;
    let b_id = b_status["id"].as_str().unwrap().to_string();

    // Also post on instance A so the timeline is non-empty.
    let a_status = ctx_a
        .api
        .post_status(&ctx_a.alice_token, "from instance A only", "public")
        .await;
    let a_id = a_status["id"].as_str().unwrap().to_string();

    // Federated timeline (no ?local) for instance A.
    let timeline: Vec<Value> = ctx_a
        .api
        .get("/api/v1/timelines/public", Some(&ctx_a.alice_token))
        .await
        .json()
        .await
        .unwrap();

    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        ids.contains(&a_id.as_str()),
        "instance A's own status not found in its federated timeline"
    );
    assert!(
        !ids.contains(&b_id.as_str()),
        "instance B's status leaked into instance A's federated timeline"
    );
}

#[tokio::test]
async fn test_public_timeline_max_id_pagination() {
    let ctx = TestContext::new("paginate-max").await;

    let s1 = ctx
        .api
        .post_status(&ctx.alice_token, "paginate-a", "public")
        .await;
    let s2 = ctx
        .api
        .post_status(&ctx.alice_token, "paginate-b", "public")
        .await;
    let s3 = ctx
        .api
        .post_status(&ctx.alice_token, "paginate-c", "public")
        .await;

    let s2_id = s2["id"].as_str().unwrap();
    let s1_id = s1["id"].as_str().unwrap();
    let s3_id = s3["id"].as_str().unwrap();

    // max_id=s2 should return only s1 (older), not s2 or s3.
    let timeline: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/timelines/public?local=true&max_id={s2_id}"),
            None,
        )
        .await
        .json()
        .await
        .unwrap();

    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(ids.contains(&s1_id), "s1 missing from max_id page");
    assert!(!ids.contains(&s2_id), "s2 should not appear with max_id=s2");
    assert!(!ids.contains(&s3_id), "s3 should not appear with max_id=s2");
}

/// Paginated response includes a Link header with rel="next" and rel="prev".
#[tokio::test]
async fn test_public_timeline_link_header() {
    let ctx = TestContext::new("paginate-link").await;

    // Post enough statuses to trigger pagination.
    for i in 0..5 {
        ctx.api
            .post_status(&ctx.alice_token, &format!("link-header-test {i}"), "public")
            .await;
    }

    let resp = ctx
        .api
        .get("/api/v1/timelines/public?local=true&limit=2", None)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);

    let link = resp
        .headers()
        .get("link")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(
        link.contains("rel=\"next\""),
        "Link header missing rel=next: {link}"
    );
    assert!(
        link.contains("rel=\"prev\""),
        "Link header missing rel=prev: {link}"
    );
}

/// since_id returns statuses newer than the given id (exclusive).
#[tokio::test]
async fn test_public_timeline_since_id_pagination() {
    let ctx = TestContext::new("paginate-since").await;

    let s1 = ctx
        .api
        .post_status(&ctx.alice_token, "since-a", "public")
        .await;
    let s2 = ctx
        .api
        .post_status(&ctx.alice_token, "since-b", "public")
        .await;
    let s3 = ctx
        .api
        .post_status(&ctx.alice_token, "since-c", "public")
        .await;

    let s1_id = s1["id"].as_str().unwrap();
    let s2_id = s2["id"].as_str().unwrap();
    let s3_id = s3["id"].as_str().unwrap();

    let timeline: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/timelines/public?local=true&since_id={s1_id}"),
            None,
        )
        .await
        .json()
        .await
        .unwrap();

    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(ids.contains(&s2_id), "s2 missing from since_id page");
    assert!(ids.contains(&s3_id), "s3 missing from since_id page");
    assert!(
        !ids.contains(&s1_id),
        "s1 should not appear with since_id=s1"
    );
}

/// GET /api/v1/timelines/tag/:hashtag returns statuses tagged with that hashtag.
#[tokio::test]
async fn test_tag_timeline() {
    let ctx = TestContext::new("tag-timeline").await;

    let tagged = ctx
        .api
        .post_status(&ctx.alice_token, "This has #tagtest456 in it", "public")
        .await;
    let tagged_id = tagged["id"].as_str().unwrap();

    let timeline: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/tag/tagtest456", None)
        .await
        .json()
        .await
        .unwrap();

    assert!(
        timeline.iter().any(|s| s["id"].as_str() == Some(tagged_id)),
        "tagged status not in tag timeline",
    );
}

/// Tag timeline hides statuses from muted accounts (authenticated viewer).
#[tokio::test]
async fn test_tag_timeline_hides_muted_accounts() {
    let ctx = TestContext::new("tag-tl-muted").await;

    let status = ctx
        .api
        .post_status(&ctx.bob_token, "mute-me post #mutedtag77", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // Status visible before mute.
    let before: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/tag/mutedtag77", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        before.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "bob's tagged status should appear in tag timeline before mute",
    );

    // Alice mutes Bob.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/mute", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/tag/mutedtag77", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !after.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "muted account's statuses should be hidden from tag timeline",
    );
}

/// Tag timeline any[] returns statuses that contain the primary tag AND at least one of the any tags.
#[tokio::test]
async fn test_tag_timeline_any_filter() {
    let ctx = TestContext::new("tag-any").await;

    // Status with both tags.
    let both = ctx
        .api
        .post_status(&ctx.alice_token, "has #anyfilter and #secondary", "public")
        .await;
    let both_id = both["id"].as_str().unwrap();

    // Status with only the primary tag.
    let primary_only = ctx
        .api
        .post_status(&ctx.alice_token, "has #anyfilter only", "public")
        .await;
    let primary_only_id = primary_only["id"].as_str().unwrap();

    // any[]=secondary → only status with both tags.
    let timeline: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/tag/anyfilter?any[]=secondary", None)
        .await
        .json()
        .await
        .unwrap();

    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        ids.contains(&both_id),
        "status with both tags should be in any[] result"
    );
    assert!(
        !ids.contains(&primary_only_id),
        "status with only primary tag should be excluded by any[]"
    );
}

/// Tag timeline all[] returns only statuses that contain ALL of the specified additional tags.
#[tokio::test]
async fn test_tag_timeline_all_filter() {
    let ctx = TestContext::new("tag-all").await;

    // Status with primary tag and both required tags.
    let both = ctx
        .api
        .post_status(
            &ctx.alice_token,
            "has #allfilter #required1 #required2",
            "public",
        )
        .await;
    let both_id = both["id"].as_str().unwrap();

    // Status with primary tag and only one required tag.
    let partial = ctx
        .api
        .post_status(&ctx.alice_token, "has #allfilter #required1 only", "public")
        .await;
    let partial_id = partial["id"].as_str().unwrap();

    // all[]=required1&all[]=required2 → only status with both additional tags.
    let timeline: Vec<Value> = ctx
        .api
        .get(
            "/api/v1/timelines/tag/allfilter?all[]=required1&all[]=required2",
            None,
        )
        .await
        .json()
        .await
        .unwrap();

    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        ids.contains(&both_id),
        "status with all required tags should be in result"
    );
    assert!(
        !ids.contains(&partial_id),
        "status missing a required tag should be excluded by all[]"
    );
}

/// Tag timeline none[] excludes statuses that contain any of the none tags.
#[tokio::test]
async fn test_tag_timeline_none_filter() {
    let ctx = TestContext::new("tag-none").await;

    // Status with both the primary tag and a banned tag.
    let with_banned = ctx
        .api
        .post_status(&ctx.alice_token, "has #nonefilter and #banned", "public")
        .await;
    let with_banned_id = with_banned["id"].as_str().unwrap();

    // Status with only the primary tag.
    let clean = ctx
        .api
        .post_status(&ctx.alice_token, "has #nonefilter only", "public")
        .await;
    let clean_id = clean["id"].as_str().unwrap();

    // none[]=banned → only the clean status.
    let timeline: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/tag/nonefilter?none[]=banned", None)
        .await
        .json()
        .await
        .unwrap();

    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        ids.contains(&clean_id),
        "status without banned tag should appear"
    );
    assert!(
        !ids.contains(&with_banned_id),
        "status with banned tag should be excluded by none[]"
    );
}

/// A reblog by a followed account appears in the home timeline.
#[tokio::test]
async fn test_reblog_appears_in_home_timeline() {
    let ctx = TestContext::new("home-reblog").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Someone alice does not follow: a boost of her own recent post would
    // be left out (`aggregate_reblogs`), as it is on Mastodon.
    let (_, carol_token) = seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let alice_status = ctx
        .api
        .post_status(&carol_token, "carol original for reblog", "public")
        .await;
    let alice_status_id = alice_status["id"].as_str().unwrap();

    let reblog: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{alice_status_id}/reblog"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    let reblog_id = reblog["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        home.iter().any(|s| s["id"].as_str() == Some(reblog_id)),
        "Bob's reblog should appear in Alice's home timeline",
    );
}

// ── min_id pagination ──────────────────────────────────────────────────────────

/// Public timeline: min_id returns the statuses just *after* that id, newest first.
#[tokio::test]
async fn test_public_timeline_min_id_pagination() {
    let ctx = TestContext::new("pub-min-id").await;

    let s1 = ctx
        .api
        .post_status(&ctx.alice_token, "public min_id 1", "public")
        .await;
    let s2 = ctx
        .api
        .post_status(&ctx.alice_token, "public min_id 2", "public")
        .await;
    let s3 = ctx
        .api
        .post_status(&ctx.alice_token, "public min_id 3", "public")
        .await;

    let min_id = s1["id"].as_str().unwrap();

    let resp = ctx
        .api
        .get(
            &format!("/api/v1/timelines/public?local=true&min_id={min_id}"),
            None,
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let timeline: Vec<Value> = resp.json().await.unwrap();
    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        !ids.contains(&min_id),
        "min_id anchor itself should not appear"
    );
    assert!(
        ids.contains(&s2["id"].as_str().unwrap()),
        "s2 should appear after min_id"
    );
    assert!(
        ids.contains(&s3["id"].as_str().unwrap()),
        "s3 should appear after min_id"
    );

    // Newest first, as `to_a_paginated_by_id` turns a `min_id` page around.
    let s2_pos = ids
        .iter()
        .position(|&id| id == s2["id"].as_str().unwrap())
        .unwrap();
    let s3_pos = ids
        .iter()
        .position(|&id| id == s3["id"].as_str().unwrap())
        .unwrap();
    assert!(s3_pos < s2_pos, "min_id results should be newest first");
}

/// Home timeline: min_id returns the statuses just after that id, newest first.
#[tokio::test]
async fn test_home_timeline_min_id_pagination() {
    let ctx = TestContext::new("home-min-id").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    let s1 = ctx
        .api
        .post_status(&ctx.bob_token, "home min_id 1", "public")
        .await;
    let s2 = ctx
        .api
        .post_status(&ctx.bob_token, "home min_id 2", "public")
        .await;
    let s3 = ctx
        .api
        .post_status(&ctx.bob_token, "home min_id 3", "public")
        .await;

    let min_id = s1["id"].as_str().unwrap();

    let resp = ctx
        .api
        .get(
            &format!("/api/v1/timelines/home?min_id={min_id}"),
            Some(&ctx.alice_token),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let timeline: Vec<Value> = resp.json().await.unwrap();
    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        !ids.contains(&min_id),
        "min_id anchor itself should not appear"
    );
    assert!(
        ids.contains(&s2["id"].as_str().unwrap()),
        "s2 should appear"
    );
    assert!(
        ids.contains(&s3["id"].as_str().unwrap()),
        "s3 should appear"
    );

    let s2_pos = ids
        .iter()
        .position(|&id| id == s2["id"].as_str().unwrap())
        .unwrap();
    let s3_pos = ids
        .iter()
        .position(|&id| id == s3["id"].as_str().unwrap())
        .unwrap();
    assert!(
        s3_pos < s2_pos,
        "home min_id results should be newest first"
    );
}

/// Tag timeline: min_id returns the statuses just after that id, newest first.
#[tokio::test]
async fn test_tag_timeline_min_id_pagination() {
    let ctx = TestContext::new("tag-min-id").await;

    let s1 = ctx
        .api
        .post_status(&ctx.alice_token, "tag min_id #minidtest 1", "public")
        .await;
    let s2 = ctx
        .api
        .post_status(&ctx.alice_token, "tag min_id #minidtest 2", "public")
        .await;
    let s3 = ctx
        .api
        .post_status(&ctx.alice_token, "tag min_id #minidtest 3", "public")
        .await;

    let min_id = s1["id"].as_str().unwrap();

    let resp = ctx
        .api
        .get(
            &format!("/api/v1/timelines/tag/minidtest?min_id={min_id}"),
            None,
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let timeline: Vec<Value> = resp.json().await.unwrap();
    let ids: Vec<&str> = timeline.iter().filter_map(|s| s["id"].as_str()).collect();

    assert!(
        !ids.contains(&min_id),
        "min_id anchor itself should not appear"
    );
    assert!(
        ids.contains(&s2["id"].as_str().unwrap()),
        "s2 should appear after tag min_id"
    );
    assert!(
        ids.contains(&s3["id"].as_str().unwrap()),
        "s3 should appear after tag min_id"
    );

    let s2_pos = ids
        .iter()
        .position(|&id| id == s2["id"].as_str().unwrap())
        .unwrap();
    let s3_pos = ids
        .iter()
        .position(|&id| id == s3["id"].as_str().unwrap())
        .unwrap();
    // `to_a_paginated_by_id` turns a `min_id` page around: newest first.
    assert!(s3_pos < s2_pos, "tag min_id results should be newest first");
}

/// Home timeline hides reblogs from accounts followed with show_reblogs=false.
#[tokio::test]
async fn test_home_timeline_hides_reblogs_when_show_reblogs_false() {
    let ctx = TestContext::new("home-no-reblogs").await;

    // Alice follows Bob with show_reblogs=false.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/follow", ctx.bob_id),
            Some(&ctx.alice_token),
            &serde_json::json!({"reblogs": false}),
        )
        .await;

    // Bob posts a status, then Alice reblogs it (Bob reblogs his own).
    let original = ctx
        .api
        .post_status(&ctx.alice_token, "original for reblog test", "public")
        .await;
    let original_id = original["id"].as_str().unwrap();

    // Bob reblogs alice's status.
    ctx.api
        .post_json(
            &format!("/api/v1/statuses/{original_id}/reblog"),
            Some(&ctx.bob_token),
            &serde_json::json!({}),
        )
        .await;

    // Alice's home timeline should not contain the reblog from Bob.
    let timeline: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    let has_bob_reblog = timeline
        .iter()
        .any(|s| s["account"]["id"].as_str() == Some(&ctx.bob_id) && s["reblog"].is_object());
    assert!(
        !has_bob_reblog,
        "reblog from bob should be hidden when show_reblogs=false"
    );
}

/// Home timeline hides statuses from muted accounts.
#[tokio::test]
async fn test_home_timeline_hides_muted_accounts() {
    let ctx = TestContext::new("home-muted").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    let status = ctx
        .api
        .post_status(&ctx.bob_token, "bob status before mute", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // Verify it appears before mute.
    let before: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        before.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "bob's status should appear before mute",
    );

    // Alice mutes Bob.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/mute", ctx.bob_id),
            Some(&ctx.alice_token),
            &serde_json::json!({}),
        )
        .await;

    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !after
            .iter()
            .any(|s| s["account"]["id"].as_str() == Some(&ctx.bob_id)),
        "bob's statuses should be hidden from home timeline after mute",
    );
}

/// Public timeline returns favourited=true for statuses already liked by the authenticated viewer.
#[tokio::test]
async fn test_public_timeline_viewer_context() {
    let ctx = TestContext::new("pub-tl-viewer").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "public for viewer context", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // Bob favourites it.
    ctx.api
        .post_json(
            &format!("/api/v1/statuses/{status_id}/favourite"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;

    // Fetch public timeline as Bob — the status should show favourited=true.
    let timeline: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/public", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();

    let found = timeline
        .iter()
        .find(|s| s["id"].as_str() == Some(status_id));
    assert!(found.is_some(), "status not found in public timeline");
    assert_eq!(
        found.unwrap()["favourited"].as_bool(),
        Some(true),
        "authenticated viewer should see favourited=true for a status they liked",
    );
}

/// Public statuses with a followed tag appear on the home timeline even from non-followed accounts.
#[tokio::test]
async fn test_home_timeline_includes_followed_tag_statuses() {
    let ctx = TestContext::new("home-tl-tag").await;

    // Alice follows #rustlang, Bob does not follow Alice.
    ctx.api
        .post_json(
            "/api/v1/tags/rustlang/follow",
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Bob posts a public status with #rustlang.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "I love #rustlang today", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // The status should appear on Alice's home timeline even though she doesn't follow Bob.
    let home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "status with followed tag should appear in home timeline",
    );
}

/// Authenticated viewer does not see blocked account's statuses on public timeline.
#[tokio::test]
async fn test_public_timeline_hides_blocked_accounts() {
    let ctx = TestContext::new("pub-tl-block").await;

    let status = ctx
        .api
        .post_status(&ctx.bob_token, "block-me-public post", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/block", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    let timeline: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/public", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !timeline.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "blocked account's statuses should be hidden from public timeline",
    );
}

/// Authenticated viewer does not see blocking account's statuses on public timeline.
#[tokio::test]
async fn test_public_timeline_hides_accounts_that_blocked_viewer() {
    let ctx = TestContext::new("pub-tl-blocked-by").await;

    let status = ctx
        .api
        .post_status(&ctx.bob_token, "bob-blocked-alice post", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // Bob blocks Alice.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/block", ctx.alice_id),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;

    let timeline: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/public", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !timeline.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "statuses from accounts that blocked the viewer should be hidden from public timeline",
    );
}

/// Statuses with a followed tag do NOT appear on home timeline if the account is muted.
#[tokio::test]
async fn test_home_timeline_followed_tag_muted_account_excluded() {
    let ctx = TestContext::new("home-tl-tag-mute").await;

    ctx.api
        .post_json(
            "/api/v1/tags/mutedtag42/follow",
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Alice mutes Bob.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/mute", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Bob posts a public status with #mutedtag42.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "muted but tagged #mutedtag42", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    let home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "muted account's status should not appear in home timeline even if it has a followed tag",
    );
}

/// A "hide" filter marks matching statuses in the home timeline; hiding them
/// is the client's to do, as on Mastodon.
#[tokio::test]
async fn test_home_timeline_marks_hide_filter_matches() {
    let ctx = TestContext::new("filter-hide-home").await;

    // Create a hide filter for the word "badword"
    let filter_resp: Value = ctx
        .api
        .post_json(
            "/api/v2/filters",
            Some(&ctx.alice_token),
            &json!({
                "title": "Hide bad words",
                "context": ["home"],
                "filter_action": "hide",
                "keywords_attributes": [{"keyword": "badword", "whole_word": false}]
            }),
        )
        .await
        .json()
        .await
        .unwrap();

    let filter_id = filter_resp["id"].as_str().unwrap();
    assert!(!filter_id.is_empty(), "filter should be created");

    // Bob posts a status containing "badword"
    ctx.api.follow(&ctx.bob_token, &ctx.alice_id).await;
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    let bad_status = ctx
        .api
        .post_status(&ctx.bob_token, "this has badword in it", "public")
        .await;
    let bad_id = bad_status["id"].as_str().unwrap();

    // Bob posts a clean status
    let clean_status = ctx
        .api
        .post_status(&ctx.bob_token, "this is fine", "public")
        .await;
    let clean_id = clean_status["id"].as_str().unwrap();

    let home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();

    // Mastodon leaves hiding to the client: the post comes back with the hide
    // filter in `filtered`.
    let bad = home
        .iter()
        .find(|s| s["id"].as_str() == Some(bad_id))
        .expect("a filtered post is still returned");
    assert_eq!(bad["filtered"][0]["filter"]["filter_action"], "hide");
    assert_eq!(bad["filtered"][0]["keyword_matches"], json!(["badword"]));
    let clean = home
        .iter()
        .find(|s| s["id"].as_str() == Some(clean_id))
        .expect("clean status should still appear in home timeline");
    assert!(clean["filtered"].as_array().is_none_or(Vec::is_empty));
}

/// A direct (DM) status from a followed account should NOT appear in the home
/// timeline unless the viewer is mentioned in it.
#[tokio::test]
async fn test_home_timeline_excludes_unaddressed_dms() {
    let ctx = TestContext::new("home-dm-filter").await;

    // Alice follows Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Bob sends a DM to himself (Alice is NOT mentioned).
    let dm = ctx
        .api
        .post_status(&ctx.bob_token, "private thought", "direct")
        .await;
    let dm_id = dm["id"].as_str().unwrap();

    let home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        !ids.contains(&dm_id),
        "DM not addressed to viewer should not appear in home timeline",
    );
}

/// A direct (DM) status mentioning the viewer should appear in their home timeline.
#[tokio::test]
async fn test_home_timeline_includes_addressed_dms() {
    let ctx = TestContext::new("home-dm-mention").await;

    // Alice follows Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Bob DMs Alice (mentions her).
    let dm = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({
                "status": "@alice hello",
                "visibility": "direct",
            }),
        )
        .await
        .json::<Value>()
        .await
        .unwrap();
    let dm_id = dm["id"].as_str().unwrap();

    let home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    let ids: Vec<&str> = home.iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(
        ids.contains(&dm_id),
        "DM addressed to viewer should appear in home timeline",
    );
}

/// Home timeline excludes statuses from blocked accounts (even via hashtag follows).
#[tokio::test]
async fn test_home_timeline_hides_blocked_accounts() {
    let ctx = TestContext::new("home-tl-blocked").await;

    // Alice follows Bob, and also follows #blocktest tag.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    ctx.api
        .post_json(
            "/api/v1/tags/blocktest/follow",
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Bob posts a public status with the followed tag.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "blocking test #blocktest", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // Verify the status appears before the block.
    let before: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        before.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "status should appear in home timeline before block"
    );

    // Alice blocks Bob.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/block", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Bob's status should no longer appear in Alice's home timeline.
    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !after
            .iter()
            .any(|s| s["account"]["id"].as_str() == Some(ctx.bob_id.as_str())),
        "blocked account's status should be hidden from home timeline"
    );
}

/// A boost of a blocked account's status does not appear in the home timeline.
#[tokio::test]
async fn test_home_timeline_hides_boosts_of_blocked_account() {
    let ctx = TestContext::new("home-tl-boost-blocked").await;

    // Seed a third user: Charlie.
    let (charlie_uuid, charlie_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "charlie", "charlie@test.invalid").await;
    let charlie_id = charlie_uuid.to_string();

    // Alice follows Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Charlie posts a public status.
    let charlie_status = ctx
        .api
        .post_status(&charlie_token, "charlies post to boost", "public")
        .await;
    let charlie_status_id = charlie_status["id"].as_str().unwrap();

    // Bob boosts Charlie's status.
    let boost: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{charlie_status_id}/reblog"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    let boost_id = boost["id"].as_str().unwrap();

    // Before block: Bob's boost should appear in Alice's home timeline.
    let before: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        before.iter().any(|s| s["id"].as_str() == Some(boost_id)),
        "Bob's boost should appear before Alice blocks Charlie"
    );

    // Alice blocks Charlie.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{charlie_id}/block"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // After block: the boost should be hidden even though it's from Bob (who is not blocked).
    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !after.iter().any(|s| s["id"].as_str() == Some(boost_id)),
        "boost of blocked account's status should be hidden from home timeline"
    );
}

/// Authenticated viewer does not see muted account's statuses on public timeline.
#[tokio::test]
async fn test_public_timeline_hides_muted_accounts() {
    let ctx = TestContext::new("pub-tl-muted").await;

    let status = ctx
        .api
        .post_status(&ctx.bob_token, "mute-me-public post", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // Status is visible before mute.
    let before: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/public", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        before.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "bob's status should appear in public timeline before mute",
    );

    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/mute", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/public", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !after.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "muted account's statuses should be hidden from public timeline",
    );
}

/// A "warn" filter in home context keeps the status but populates the filtered field.
#[tokio::test]
async fn test_home_timeline_warn_filter_annotates_status() {
    let ctx = TestContext::new("home-tl-warn").await;

    // Alice follows Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Alice creates a "home" warn filter for "warnableword".
    ctx.api
        .post_json(
            "/api/v2/filters",
            Some(&ctx.alice_token),
            &json!({
                "title": "Home warn filter",
                "context": ["home"],
                "filter_action": "warn",
                "keywords_attributes": [{"keyword": "warnableword", "whole_word": false}]
            }),
        )
        .await;

    // Bob posts a status containing the filtered word.
    let warned_status = ctx
        .api
        .post_status(&ctx.bob_token, "post about warnableword stuff", "public")
        .await;
    let warned_id = warned_status["id"].as_str().unwrap();

    let home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();

    let found = home.iter().find(|s| s["id"].as_str() == Some(warned_id));
    assert!(
        found.is_some(),
        "warned status should still appear in home timeline"
    );
    let filtered = found.unwrap()["filtered"].as_array().unwrap();
    assert!(
        !filtered.is_empty(),
        "warned status should have non-empty filtered array"
    );
    assert_eq!(
        filtered[0]["filter"]["filter_action"].as_str(),
        Some("warn"),
        "filtered entry should reference the warn filter",
    );
}

/// Statuses with reply=true and a NULL in_reply_to_id (parent hard-deleted, as in
/// Mastodon migrations) must not appear in the public timeline.
///
/// Regression: the old filter `in_reply_to_id IS NULL OR in_reply_to_account_id = account_id`
/// incorrectly included such statuses because after FK cascade in_reply_to_id becomes NULL.
/// The new filter uses the persistent `reply` boolean.
#[tokio::test]
async fn test_public_timeline_excludes_reply_with_deleted_parent() {
    let ctx = TestContext::new("pub-reply-deleted-parent").await;

    // Bob posts a public status that will become an "orphaned reply".
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "orphaned reply post", "public")
        .await;
    let status_id: i64 = status["id"].as_str().unwrap().parse().unwrap();

    // The status currently has reply=false and appears in the timeline.
    let before: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/public", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        before
            .iter()
            .any(|s| s["id"].as_str().map(|id| id.parse::<i64>().ok()) == Some(Some(status_id))),
        "status should appear in public timeline before reply flag is set",
    );

    // Simulate a migrated status whose parent was hard-deleted in Mastodon:
    // reply=true but in_reply_to_id=NULL (FK cascade already happened).
    ctx.db
        .execute(
            sqlx::query("UPDATE statuses SET reply = true, in_reply_to_id = NULL WHERE id = $1")
                .bind(status_id),
        )
        .await
        .unwrap();

    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/public", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !after
            .iter()
            .any(|s| s["id"].as_str().map(|id| id.parse::<i64>().ok()) == Some(Some(status_id))),
        "status with reply=true and deleted parent should be excluded from public timeline",
    );
}

// ── Fan-out tests ──────────────────────────────────────────────────────────────

/// Fan-out: a new status from a followed account is delivered to the
/// follower's feed.
#[tokio::test]
async fn test_fanout_delivers_new_status_to_a_followers_feed() {
    let ctx = TestContext::new("fanout-deliver").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    let status = ctx
        .api
        .post_status(&ctx.bob_token, "fanout test post", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "fan-out should deliver Bob's new post to Alice's feed",
    );
}

/// Fan-out removal: deleting a status removes it from all followers' feeds.
#[tokio::test]
async fn test_fanout_removes_deleted_status_from_feed() {
    let ctx = TestContext::new("fanout-remove").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Bob posts; fan-out delivers it to Alice.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "post to be deleted via fanout", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    let before = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        before.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "status should appear in Alice's feed after fan-out",
    );

    // Bob deletes; fan-out removal should remove it from Alice's feed.
    ctx.api
        .delete(&format!("/api/v1/statuses/{status_id}"), &ctx.bob_token)
        .await;

    let after = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        !after.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "deleted status should be removed from Alice's feed via fan-out removal",
    );
}

/// `MergeWorker` on follow: following someone after their posts were made
/// merges their recent posts into the feed.
#[tokio::test]
async fn test_follow_merges_recent_posts_into_the_feed() {
    let ctx = TestContext::new("fanout-backfill").await;

    // Bob posts before Alice follows him.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "post before alice follows", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(home.is_empty());

    // Alice follows Bob; the merge adds Bob's recent posts.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "the follow should merge Bob's pre-follow posts into Alice's feed",
    );
}

/// `push_to_home` skips a follower who has not signed in recently, and
/// reading the feed afterwards does not rebuild it: only a regeneration
/// would, and a first sign-in is not a return.
#[tokio::test]
async fn test_fanout_skips_a_follower_who_has_not_signed_in_recently() {
    let ctx = TestContext::new("fanout-uninit").await;

    // Alice follows Bob without a request of her own, so she has never
    // signed in.
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(ctx.alice_id.parse::<i64>().unwrap())
    .bind(ctx.bob_id.parse::<i64>().unwrap())
    .execute(&ctx.db)
    .await
    .unwrap();

    let status = ctx
        .api
        .post_status(&ctx.bob_token, "post to a follower away", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        !home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "the fan-out skipped Alice, and reading the feed did not fill it",
    );

    // Signed in now, she is fanned out to.
    let next = ctx
        .api
        .post_status(&ctx.bob_token, "post to a follower back", "public")
        .await;
    let next_id = next["id"].as_str().unwrap();
    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(home.iter().any(|s| s["id"].as_str() == Some(next_id)));
}

/// Hashtag fan-out: a public status with a followed tag reaches a non-follower's feed.
#[tokio::test]
async fn test_fanout_hashtag_delivers_to_a_tag_followers_feed() {
    let ctx = TestContext::new("fanout-hashtag").await;

    // Alice follows #fanouthashtag, not Bob.
    ctx.api
        .post_json(
            "/api/v1/tags/fanouthashtag/follow",
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Bob posts with the followed hashtag.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "testing #fanouthashtag delivery", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "hashtag fan-out should deliver Bob's public post to Alice's feed",
    );
}

// ── Mastodon fan_out_on_write_service_spec translations ───────────────────────

/// Translated from Mastodon's fan_out_on_write_service_spec:
/// "adds status to home feed of author and followers and does not broadcast"
/// for visibility=private.
///
/// Private status (visibility="private") fans out to ALL followers —
/// even those who aren't mentioned in the post.
#[tokio::test]
async fn test_fanout_private_status_reaches_all_followers() {
    let ctx = TestContext::new("fanout-private").await;

    // Both Alice and Carol seed a third user so we have three participants.
    let (carol_id, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let carol_id = carol_id.to_string();

    // Alice and Carol both follow Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/follow", ctx.bob_id),
            Some(&carol_token),
            &json!({}),
        )
        .await;

    // Initialize both feeds.
    let _ = ctx.api.home_timeline(&ctx.alice_token).await;
    let _ = ctx
        .api
        .get("/api/v1/timelines/home", Some(&carol_token))
        .await;

    // Bob posts a private status (no explicit mentions — neither Alice nor Carol).
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "private thought", "private")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // Both followers should see it in their home timelines.
    let alice_home = ctx.api.home_timeline(&ctx.alice_token).await;
    let carol_home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&carol_token))
        .await
        .json()
        .await
        .unwrap();

    assert!(
        alice_home
            .iter()
            .any(|s| s["id"].as_str() == Some(status_id)),
        "private status should appear in Alice's home feed (follower, not mentioned)",
    );
    assert!(
        carol_home
            .iter()
            .any(|s| s["id"].as_str() == Some(status_id)),
        "private status should appear in Carol's home feed (follower, not mentioned)",
    );

    // Bob's own home timeline also contains it.
    let bob_home = ctx.api.home_timeline(&ctx.bob_token).await;
    assert!(
        bob_home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "author should see their own private status in their home feed",
    );
    let _ = carol_id; // suppress unused warning
}

/// Translated from Mastodon's fan_out_on_write_service_spec:
/// "is added to the home feed of its author and mentioned followers and does not broadcast"
/// for visibility=direct.
///
/// A direct message fans out only to the AUTHOR and explicitly MENTIONED followers;
/// a follower who is not mentioned must not receive it.
#[tokio::test]
async fn test_fanout_direct_status_only_reaches_mentioned_followers() {
    let ctx = TestContext::new("fanout-direct-vis").await;

    let (carol_id, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let carol_id = carol_id.to_string();

    // Alice and Carol both follow Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/follow", ctx.bob_id),
            Some(&carol_token),
            &json!({}),
        )
        .await;

    // Initialize all three feeds.
    let _ = ctx.api.home_timeline(&ctx.alice_token).await;
    let _ = ctx.api.home_timeline(&ctx.bob_token).await;
    let _ = ctx
        .api
        .get("/api/v1/timelines/home", Some(&carol_token))
        .await;

    // Bob sends a DM that mentions Alice but NOT Carol.
    let dm = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({ "status": "@alice hello direct", "visibility": "direct" }),
        )
        .await
        .json::<Value>()
        .await
        .unwrap();
    let dm_id = dm["id"].as_str().unwrap();

    // Alice (mentioned) should see it.
    let alice_home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        alice_home.iter().any(|s| s["id"].as_str() == Some(dm_id)),
        "direct message should appear in mentioned Alice's home feed",
    );

    // Carol (follower but not mentioned) must NOT see it.
    let carol_home: Vec<Value> = ctx
        .api
        .get("/api/v1/timelines/home", Some(&carol_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !carol_home.iter().any(|s| s["id"].as_str() == Some(dm_id)),
        "direct message must not appear in non-mentioned Carol's home feed",
    );

    // Bob (author) sees his own DM.
    let bob_home = ctx.api.home_timeline(&ctx.bob_token).await;
    assert!(
        bob_home.iter().any(|s| s["id"].as_str() == Some(dm_id)),
        "author should see their own direct message in their home feed",
    );
    let _ = carol_id;
}

/// Translated from Mastodon's feed_manager_spec:
/// "returns true for post from followee on exclusive list"
///
/// When an account is a member of an exclusive list owned by the viewer,
/// their statuses are filtered from the viewer's home timeline.
#[tokio::test]
async fn test_home_timeline_excludes_statuses_from_exclusive_list_members() {
    let ctx = TestContext::new("exclusive-list").await;

    // Alice follows Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Alice creates an exclusive list and adds Bob to it.
    let list: Value = ctx
        .api
        .post_json(
            "/api/v1/lists",
            Some(&ctx.alice_token),
            &json!({ "title": "Exclusive", "exclusive": true }),
        )
        .await
        .json()
        .await
        .unwrap();
    let list_id = list["id"].as_str().unwrap();

    ctx.api
        .post_json(
            &format!("/api/v1/lists/{list_id}/accounts"),
            Some(&ctx.alice_token),
            &json!({ "account_ids": [ctx.bob_id] }),
        )
        .await;

    // Bob posts a public status.
    let status = ctx
        .api
        .post_status(&ctx.bob_token, "exclusive list post", "public")
        .await;
    let status_id = status["id"].as_str().unwrap();

    // The status should NOT appear in Alice's home timeline.
    let home = ctx.api.home_timeline(&ctx.alice_token).await;
    assert!(
        !home.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "status from account in exclusive list should be excluded from home timeline",
    );

    // But it SHOULD appear in Alice's list timeline.
    let list_tl: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/timelines/list/{list_id}"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(
        list_tl.iter().any(|s| s["id"].as_str() == Some(status_id)),
        "status from account in exclusive list should appear in the list timeline",
    );
}

// ── Fan-out vs regeneration ────────────────────────────────────────────────────
//
// A home feed is written two ways: by the fan-out as statuses are posted, and
// by `RegenerationWorker` (`FeedManager#populate_home`) when a returning user's
// feed is rebuilt. These tests read the feed the fan-out wrote, then drop it
// and regenerate it, and compare: the two agree, except where Mastodon's do
// not — a regeneration reads only public, unlisted and private statuses of
// the accounts followed, so neither direct messages nor followed hashtags'
// statuses come back.

fn extract_ids(timeline: &[Value]) -> std::collections::HashSet<String> {
    timeline
        .iter()
        .filter_map(|s| s["id"].as_str().map(str::to_owned))
        .collect()
}

/// Alice's home timeline after her feed was dropped, as the vacuum drops it,
/// and regenerated.
async fn regenerated_home(ctx: &TestContext) -> Vec<Value> {
    let alice: i64 = ctx.alice_id.parse().unwrap();
    let mut redis = ctx.state.redis.clone();
    eunha::feed::delete_home_feed(&mut redis, &ctx.state.redis_keys, alice).await;
    eunha::feed::home::regenerate(&ctx.state, alice).await;
    ctx.api.home_timeline(&ctx.alice_token).await
}

/// Own posts and followed accounts' posts come back from a regeneration.
#[tokio::test]
async fn test_fanned_out_and_regenerated_home_timelines_agree_on_followed_posts() {
    let ctx = TestContext::new("parity-basic").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    ctx.api
        .post_status(&ctx.bob_token, "parity post 1", "public")
        .await;
    ctx.api
        .post_status(&ctx.bob_token, "parity post 2", "public")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "alice own post", "public")
        .await;

    let fanned = extract_ids(&ctx.api.home_timeline(&ctx.alice_token).await);
    assert_eq!(fanned.len(), 3, "the fan-out delivered all three");

    let regenerated = extract_ids(&regenerated_home(&ctx).await);
    assert_eq!(fanned, regenerated);
}

/// A muted account's posts are absent either way.
#[tokio::test]
async fn test_fanned_out_and_regenerated_home_timelines_agree_with_muted_accounts() {
    let ctx = TestContext::new("parity-mute").await;

    let (carol_id, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{carol_id}/follow"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Alice mutes Carol.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{carol_id}/mute"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Both Bob and Carol post.
    let bob_status = ctx
        .api
        .post_status(&ctx.bob_token, "bob parity post", "public")
        .await;
    let carol_status = ctx
        .api
        .post_status(&carol_token, "carol muted post", "public")
        .await;
    let bob_status_id = bob_status["id"].as_str().unwrap().to_owned();
    let carol_status_id = carol_status["id"].as_str().unwrap().to_owned();

    let fanned = extract_ids(&ctx.api.home_timeline(&ctx.alice_token).await);
    assert!(fanned.contains(&bob_status_id));
    assert!(!fanned.contains(&carol_status_id), "Carol is muted");

    let regenerated = extract_ids(&regenerated_home(&ctx).await);
    assert_eq!(fanned, regenerated);
}

/// A followed hashtag's status from an account not followed is fanned out,
/// and does not come back from a regeneration, which reads only the accounts
/// followed.
#[tokio::test]
async fn test_a_followed_hashtags_status_is_fanned_out_but_not_regenerated() {
    let ctx = TestContext::new("parity-hashtag").await;

    // Alice follows #paritytest but NOT Bob.
    ctx.api
        .post_json(
            "/api/v1/tags/paritytest/follow",
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    let tagged = ctx
        .api
        .post_status(&ctx.bob_token, "tagged #paritytest post", "public")
        .await;
    let tagged_id = tagged["id"].as_str().unwrap().to_owned();

    let fanned = extract_ids(&ctx.api.home_timeline(&ctx.alice_token).await);
    assert!(
        fanned.contains(&tagged_id),
        "the fan-out delivers a followed hashtag's status"
    );

    let regenerated = extract_ids(&regenerated_home(&ctx).await);
    assert!(!regenerated.contains(&tagged_id));
}

/// Public, unlisted and private statuses of an account followed come back
/// from a regeneration.
#[tokio::test]
async fn test_fanned_out_and_regenerated_home_timelines_agree_on_visibility() {
    let ctx = TestContext::new("parity-visibility").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Bob posts in every visibility.
    let pub_s = ctx
        .api
        .post_status(&ctx.bob_token, "parity public", "public")
        .await;
    let unl_s = ctx
        .api
        .post_status(&ctx.bob_token, "parity unlisted", "unlisted")
        .await;
    let prv_s = ctx
        .api
        .post_status(&ctx.bob_token, "parity private", "private")
        .await;
    let pub_id = pub_s["id"].as_str().unwrap().to_owned();
    let unl_id = unl_s["id"].as_str().unwrap().to_owned();
    let prv_id = prv_s["id"].as_str().unwrap().to_owned();

    let fanned = extract_ids(&ctx.api.home_timeline(&ctx.alice_token).await);
    assert!(fanned.contains(&pub_id), "public status fanned out");
    assert!(fanned.contains(&unl_id), "unlisted status fanned out");
    assert!(fanned.contains(&prv_id), "private status fanned out");

    let regenerated = extract_ids(&regenerated_home(&ctx).await);
    assert_eq!(fanned, regenerated);
}

/// A direct message to the viewer is fanned out to them, and one to no one
/// else is not; neither comes back from a regeneration, which reads no
/// direct messages.
#[tokio::test]
async fn test_a_direct_message_is_fanned_out_but_not_regenerated() {
    let ctx = TestContext::new("parity-direct").await;

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // Bob sends a DM to Alice (mentioned) and one to himself (not to Alice).
    let addressed = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({ "status": "@alice hello dm parity", "visibility": "direct" }),
        )
        .await
        .json::<Value>()
        .await
        .unwrap();
    let addressed_id = addressed["id"].as_str().unwrap().to_owned();

    let unaddressed = ctx
        .api
        .post_status(&ctx.bob_token, "private dm to self", "direct")
        .await;
    let unaddressed_id = unaddressed["id"].as_str().unwrap().to_owned();

    let fanned = extract_ids(&ctx.api.home_timeline(&ctx.alice_token).await);
    assert!(
        fanned.contains(&addressed_id),
        "a DM addressed to the viewer is fanned out to them"
    );
    assert!(
        !fanned.contains(&unaddressed_id),
        "an unaddressed DM is not"
    );

    let regenerated = extract_ids(&regenerated_home(&ctx).await);
    assert!(!regenerated.contains(&addressed_id));
    assert!(!regenerated.contains(&unaddressed_id));
}

/// GET /api/v1/timelines/list/:id returns 404 when list belongs to a different user.
#[tokio::test]
async fn test_list_timeline_wrong_user_returns_404() {
    let ctx = TestContext::new("list-tl-wrong-user").await;

    // Alice creates a list.
    let list_resp = ctx
        .api
        .post_json(
            "/api/v1/lists",
            Some(&ctx.alice_token),
            &serde_json::json!({"title": "Alice's list"}),
        )
        .await;
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list: Value = list_resp.json().await.unwrap();
    let list_id = list["id"].as_str().unwrap();

    // Bob tries to access Alice's list timeline — should get 404.
    let resp = ctx
        .api
        .get(
            &format!("/api/v1/timelines/list/{list_id}"),
            Some(&ctx.bob_token),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

/// `to_a_paginated_by_id`: a `min_id` page is the `limit` posts just past the
/// anchor, not the newest ones, and it reads newest first. A client catching
/// up page by page gets no gap.
#[tokio::test]
async fn test_min_id_page_is_the_one_just_past_the_anchor() {
    let ctx = TestContext::new("min-id-window").await;
    let mut ids = vec![];
    for i in 0..5 {
        let s = ctx
            .api
            .post_status(&ctx.alice_token, &format!("window {i}"), "public")
            .await;
        ids.push(s["id"].as_str().unwrap().to_owned());
    }
    for path in [
        format!(
            "/api/v1/timelines/public?local=true&limit=2&min_id={}",
            ids[0]
        ),
        format!(
            "/api/v1/accounts/{}/statuses?limit=2&min_id={}",
            ctx.alice_id, ids[0]
        ),
    ] {
        let page: Vec<Value> = ctx
            .api
            .get(&path, Some(&ctx.bob_token))
            .await
            .json()
            .await
            .unwrap();
        let got: Vec<&str> = page.iter().filter_map(|s| s["id"].as_str()).collect();
        assert_eq!(got, vec![ids[2].as_str(), ids[1].as_str()], "{path}");
    }
}

/// `with_above` sends the posts the web client draws above a reply with the
/// reply itself; without it the entity is Mastodon's.
#[tokio::test]
async fn test_home_timeline_with_above() {
    let ctx = TestContext::new("home-with-above").await;
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    // A thread of Bob's, oldest first.
    let mut thread: Vec<String> = vec![];
    for i in 0..5 {
        let mut body = json!({ "status": format!("post {i}"), "visibility": "public" });
        if let Some(parent) = thread.last() {
            body["in_reply_to_id"] = json!(parent);
        }
        let post: Value = ctx
            .api
            .post_json("/api/v1/statuses", Some(&ctx.bob_token), &body)
            .await
            .json()
            .await
            .unwrap();
        thread.push(post["id"].as_str().unwrap().to_owned());
    }
    let get = |path: String| {
        let ctx = &ctx;
        async move {
            let posts: Vec<Value> = ctx
                .api
                .get(&path, Some(&ctx.alice_token))
                .await
                .json()
                .await
                .unwrap();
            posts
        }
    };
    let ids = |posts: &Value| -> Vec<String> {
        let posts = posts.as_array().unwrap();
        posts
            .iter()
            .map(|p| p["id"].as_str().unwrap().to_owned())
            .collect()
    };

    let plain = get("/api/v1/timelines/home?limit=2".into()).await;
    assert!(plain.iter().all(|s| s.get("above").is_none()));

    // The newest two: the older has the first post and its parent above it,
    // and the newest continues a post already here.
    let home = get("/api/v1/timelines/home?limit=2&with_above=true".into()).await;
    assert_eq!(home[0]["id"], json!(thread[4]));
    assert!(home[0].get("above").is_none());
    assert_eq!(home[1]["id"], json!(thread[3]));
    assert_eq!(
        ids(&home[1]["above"]["posts"]),
        [thread[0].clone(), thread[2].clone()]
    );
    assert_eq!(home[1]["above"]["skipped"], json!([thread[1]]));

    // A post by itself, as the client asks for one that was streamed to it.
    let alone = get(format!(
        "/api/v1/statuses?id[]={}&with_above=true",
        thread[1]
    ))
    .await;
    assert_eq!(ids(&alone[0]["above"]["posts"]), [thread[0].clone()]);
    assert_eq!(alone[0]["above"]["skipped"], json!([]));

    // What the viewer may not see is not there, whoever answers it.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/mute", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    let reply: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({ "status": "a reply", "in_reply_to_id": thread[4] }),
        )
        .await
        .json()
        .await
        .unwrap();
    let alone = get(format!(
        "/api/v1/statuses?id[]={}&with_above=true",
        reply["id"].as_str().unwrap()
    ))
    .await;
    assert_eq!(alone[0]["above"], json!({ "posts": [], "skipped": [] }));
}

/// `exclude_following` leaves the posts of accounts the viewer follows out of
/// the public timelines, and the viewer's own, in either direction of paging.
#[tokio::test]
async fn test_public_timeline_exclude_following() {
    let ctx = TestContext::new("pub-tl-not-following").await;
    let followed = ctx
        .api
        .post_status(&ctx.bob_token, "by someone followed", "public")
        .await;
    let own = ctx
        .api
        .post_status(&ctx.alice_token, "by the viewer", "public")
        .await;
    let (followed, own) = (followed["id"].clone(), own["id"].clone());

    let ids = |query: &'static str, token: Option<String>| {
        let api = &ctx.api;
        async move {
            let page: Vec<Value> = api
                .get(
                    &format!("/api/v1/timelines/public?local=true{query}"),
                    token.as_deref(),
                )
                .await
                .json()
                .await
                .unwrap();
            page.iter().map(|s| s["id"].clone()).collect::<Vec<_>>()
        }
    };
    let alice = || Some(ctx.alice_token.clone());

    // Nobody is followed yet.
    let page = ids("&exclude_following=true", alice()).await;
    assert!(page.contains(&followed) && !page.contains(&own));

    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;
    for query in [
        "&exclude_following=true",
        "&exclude_following=true&min_id=1",
    ] {
        let page = ids(query, alice()).await;
        assert!(!page.contains(&followed), "{query}");
        assert!(!page.contains(&own), "{query}");
    }
    // Mastodon's own answer, for whoever does not ask, and for visitors.
    for (query, token) in [("", alice()), ("&exclude_following=true", None)] {
        let page = ids(query, token).await;
        assert!(page.contains(&followed) && page.contains(&own), "{query}");
    }
}
