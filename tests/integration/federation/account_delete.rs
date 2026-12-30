//! Account deletion over the wire: the `Delete(actor)` we send when a local
//! account is deleted, and the one we act on when a remote account is.

use reqwest::StatusCode;
use serde_json::json;

use crate::helpers::TestContext;

/// Seed a remote ActivityPub account with a real keypair so it can sign.
async fn seed_remote(ctx: &TestContext, username: &str, domain: &str) -> (i64, String, String) {
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let uri = format!("https://{domain}/users/{username}");
    let id = eunha::db::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key, inbox_url, outbox_url, protocol, created_at, updated_at)
           VALUES ($1, $2, $3, $2, '', $4, $4, $5, $4 || '/inbox', $4 || '/outbox', 1, now(), now())"#,
    )
    .bind(id)
    .bind(username)
    .bind(domain)
    .bind(&uri)
    .bind(&pub_pem)
    .execute(&ctx.db)
    .await
    .unwrap();
    (id, uri, priv_pem)
}

/// Deleting a local account enqueues a `Delete(actor)` for the inboxes we know
/// of, addressed to the public collection (`ActivityPub::DeleteActorSerializer`).
#[tokio::test]
async fn test_self_deletion_federates_delete_actor() {
    let ctx = TestContext::new("del-federate").await;
    seed_remote(&ctx, "carol", "remote.invalid").await;
    // Only an account with a signing key federates.
    eunha::federation::keypair::replace_local(
        &ctx.state,
        ctx.alice_id.parse::<i64>().unwrap(),
        "test-private-key",
        "",
    )
    .await
    .unwrap();

    let resp = ctx
        .api
        .http
        .delete(ctx.api.url("/api/v1/accounts"))
        .header("host", &ctx.api.host)
        .bearer_auth(&ctx.alice_token)
        .json(&json!({"username": "alice", "password": "testpassword123"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let job: (serde_json::Value, String) = sqlx::query_as(
        r#"SELECT payload->'activity', payload->>'inbox' FROM eunha.ojak_queue
           WHERE queue IN ('delivery', 'delivery-priority') AND payload->'activity'->>'type' = 'Delete'"#,
    )
    .fetch_one(&ctx.db)
    .await
    .expect("a Delete(actor) delivery should be enqueued");

    let actor = format!("https://{}/users/alice", ctx.domain);
    assert_eq!(job.0["actor"].as_str(), Some(actor.as_str()));
    assert_eq!(job.0["object"].as_str(), Some(actor.as_str()));
    assert_eq!(
        job.0["id"].as_str(),
        Some(format!("{actor}#delete").as_str())
    );
    assert_eq!(
        job.0["to"][0].as_str(),
        Some("https://www.w3.org/ns/activitystreams#Public"),
    );
    assert_eq!(job.1, "https://remote.invalid/users/carol/inbox");
}

/// The account's `account_reach_filters` row, as Mastodon's
/// `Account#prepare_reach_filter` makes it for an account created while actor
/// fetches must be signed.
async fn give_reach_filter(ctx: &TestContext, account_id: i64, salt: &str) {
    sqlx::query(
        "INSERT INTO account_reach_filters (account_id, salt, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(account_id)
    .bind(salt)
    .execute(&ctx.db)
    .await
    .unwrap();
}

async fn reach_filter(
    ctx: &TestContext,
    account_id: i64,
) -> Option<eunha::accounts::reach_filter::ReachFilter> {
    let row: Option<(String, bool, Option<Vec<u8>>)> = sqlx::query_as(
        "SELECT salt, saturated, bloom_filter FROM account_reach_filters WHERE account_id = $1",
    )
    .bind(account_id)
    .fetch_optional(&ctx.db)
    .await
    .unwrap();
    row.map(|(salt, saturated, bytes)| {
        eunha::accounts::reach_filter::ReachFilter::load(salt, saturated, bytes.as_deref()).unwrap()
    })
}

async fn delete_inboxes(ctx: &TestContext) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT payload->>'inbox' FROM eunha.ojak_queue
         WHERE queue IN ('delivery', 'delivery-priority')
           AND payload->'activity'->>'type' = 'Delete'
         ORDER BY payload->>'inbox'",
    )
    .fetch_all(&ctx.db)
    .await
    .unwrap()
}

/// A limited federation instance (signed actor fetches required) with
/// alice, who can sign, and the domains given allowed.
async fn limited(name: &str, domains: &[&str]) -> (TestContext, i64) {
    let ctx = TestContext::with_instance(name, |instance| {
        instance.limited_federation_mode = true;
    })
    .await;
    for domain in domains {
        sqlx::query(
            "INSERT INTO domain_allows (domain, created_at, updated_at) VALUES ($1, now(), now())",
        )
        .bind(domain)
        .execute(&ctx.db)
        .await
        .unwrap();
    }
    let alice_id = ctx.alice_id.parse::<i64>().unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, alice_id, "test-private-key", "")
        .await
        .unwrap();
    (ctx, alice_id)
}

async fn follow(ctx: &TestContext, follower_id: i64, target_id: i64) {
    sqlx::query(
        "INSERT INTO follows (id, account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, $3, now(), now())",
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(follower_id)
    .bind(target_id)
    .execute(&ctx.db)
    .await
    .unwrap();
}

/// Where every actor fetch is signed, as in limited federation mode, signed
/// fetches go into the account's reach filter, in Mastodon's format, and
/// narrow the fan-out, with followers still receiving the Delete. The
/// deletion takes the filter.
#[tokio::test]
async fn test_deletion_reaches_signed_fetchers_and_followers() {
    let (ctx, alice_id) = limited(
        "del-reach",
        &["fetcher.invalid", "follower.invalid", "unreached.invalid"],
    )
    .await;
    give_reach_filter(&ctx, alice_id, "test").await;
    let (_, fetcher, pem) = seed_remote(&ctx, "carol", "fetcher.invalid").await;
    let (follower_id, follower, _) = seed_remote(&ctx, "dave", "follower.invalid").await;
    seed_remote(&ctx, "eve", "unreached.invalid").await;
    follow(&ctx, follower_id, alice_id).await;

    for _ in 0..2 {
        let response = ctx
            .api
            .ap_get_signed("/users/alice", &format!("{fetcher}#main-key"), &pem)
            .await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    let filter = reach_filter(&ctx, alice_id).await.unwrap();
    assert_eq!(filter.salt, "test");
    assert_eq!(filter.filters.len(), 1);
    assert_eq!(
        (filter.filters[0].size(), filter.filters[0].hashes()),
        (959, 14)
    );
    assert!(filter.include("fetcher.invalid"));
    assert!(!filter.include("unreached.invalid"));
    // The bits Mastodon's `bloom_fit` sets for `test:fetcher.invalid`, once.
    let mut expected = eunha::accounts::reach_filter::ReachFilter {
        salt: "test".into(),
        saturated: false,
        filters: vec![],
    };
    expected.add(["fetcher.invalid"]);
    assert_eq!(filter, expected);

    eunha::accounts::deletion::call(&ctx.state, alice_id, Default::default())
        .await
        .unwrap();
    assert_eq!(
        delete_inboxes(&ctx).await,
        [format!("{fetcher}/inbox"), format!("{follower}/inbox")]
    );
    assert_eq!(reach_filter(&ctx, alice_id).await, None);
}

/// A filter Mastodon wrote, with hosts a Mastodon process queued in Redis
/// and had not folded in yet, narrows eunha's deletion as it would have
/// Mastodon's; an empty one leaves only followers.
#[tokio::test]
async fn test_deletion_reads_mastodon_reach_filters() {
    let (ctx, alice_id) = limited(
        "del-reach-mastodon",
        &["fetched.invalid", "queued.invalid", "unreached.invalid"],
    )
    .await;
    let (_, fetched, _) = seed_remote(&ctx, "carol", "fetched.invalid").await;
    let (_, queued, _) = seed_remote(&ctx, "dave", "queued.invalid").await;
    seed_remote(&ctx, "eve", "unreached.invalid").await;

    let mut filter = eunha::accounts::reach_filter::ReachFilter {
        salt: "Ab3x".into(),
        saturated: false,
        filters: vec![],
    };
    filter.add(["fetched.invalid"]);
    let filter_id: i64 = sqlx::query_scalar(
        "INSERT INTO account_reach_filters (account_id, salt, bloom_filter, created_at, updated_at)
         VALUES ($1, $2, $3, now(), now()) RETURNING id",
    )
    .bind(alice_id)
    .bind(&filter.salt)
    .bind(filter.dump())
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    let key = ctx
        .state
        .redis_keys
        .key(format!("account_reach:{filter_id}:to_add"));
    let mut redis = ctx.state.redis_coordination.clone();
    let () = redis::cmd("SADD")
        .arg(&key)
        .arg("queued.invalid")
        .query_async(&mut redis)
        .await
        .unwrap();

    eunha::accounts::deletion::call(&ctx.state, alice_id, Default::default())
        .await
        .unwrap();
    assert_eq!(
        delete_inboxes(&ctx).await,
        [format!("{fetched}/inbox"), format!("{queued}/inbox")]
    );
    let left: i64 = redis::cmd("SCARD")
        .arg(&key)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(left, 0);

    // An empty filter: nobody fetched bob, so only his follower hears.
    let bob_id = ctx.bob_id.parse::<i64>().unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, bob_id, "test-private-key", "")
        .await
        .unwrap();
    let (follower_id, follower, _) = seed_remote(&ctx, "frank", "fetched.invalid").await;
    follow(&ctx, follower_id, bob_id).await;
    give_reach_filter(&ctx, bob_id, "zz99").await;
    sqlx::query("DELETE FROM eunha.ojak_queue")
        .execute(&ctx.db)
        .await
        .unwrap();
    eunha::accounts::deletion::call(&ctx.state, bob_id, Default::default())
        .await
        .unwrap();
    assert_eq!(delete_inboxes(&ctx).await, [format!("{follower}/inbox")]);
}

/// While actor fetches need not be signed, a fetch deletes the account's
/// filter (`record_reach_for`), and its deletion goes to every inbox.
#[tokio::test]
async fn test_an_unsigned_fetch_deletes_the_reach_filter() {
    let ctx = TestContext::new("del-reach-unsigned").await;
    let alice_id = ctx.alice_id.parse::<i64>().unwrap();
    give_reach_filter(&ctx, alice_id, "test").await;
    let response = ctx.api.ap_get("/users/alice", None).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(reach_filter(&ctx, alice_id).await, None);
}

/// `Account#prepare_reach_filter`: a local account made while actor fetches
/// must be signed starts with an empty filter; one made otherwise has none.
#[tokio::test]
async fn test_new_accounts_get_a_reach_filter_only_when_fetches_are_signed() {
    let ctx = TestContext::new("reach-filter-create").await;
    for (username, signed) in [("signed", true), ("unsigned", false)] {
        let created = eunha::accounts::create_local(
            &ctx.db,
            ctx.state.encryptor.as_ref(),
            ctx.state.instance.web_domain(),
            eunha::accounts::NewLocalUser {
                username,
                email: &format!("{username}@test.invalid"),
                password_hash: "",
                role_id: None,
                approved: true,
                disabled: false,
                invite_id: None,
                locale: None,
                app_id: None,
                sign_up_ip: None,
                invite_request: None,
                time_zone: None,
                confirmed: true,
                confirmation_token: None,
                account_id: None,
            },
            signed,
        )
        .await
        .unwrap();
        let filter = reach_filter(&ctx, created.account_id).await;
        assert_eq!(filter.is_some(), signed, "{username}");
        if let Some(filter) = filter {
            assert!(!filter.saturated && filter.filters.is_empty());
            assert_eq!(filter.salt.len(), 4);
        }
    }
}

/// An inbound `Delete(actor)` purges the remote account outright
/// (`ActivityPub::Activity::Delete#delete_person`).
#[tokio::test]
async fn test_inbound_delete_actor_purges_remote_account() {
    let ctx = TestContext::new("del-inbound").await;
    let (remote_id, remote_uri, priv_pem) = seed_remote(&ctx, "dave", "remote.invalid").await;

    // A status by the remote account, so we can see its content go too.
    sqlx::query(
        r#"INSERT INTO statuses (id, account_id, text, spoiler_text, visibility, uri, url, local, created_at, updated_at)
           VALUES ($1, $2, 'remote post', '', 0, $3, $3, false, now(), now())"#,
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(remote_id)
    .bind(format!("{remote_uri}/statuses/1"))
    .execute(&ctx.db)
    .await
    .unwrap();

    let delete = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{remote_uri}#delete"),
        "type": "Delete",
        "actor": remote_uri,
        "object": remote_uri,
    });
    let resp = ctx
        .api
        .post_signed(
            "/inbox",
            &delete,
            &format!("{remote_uri}#main-key"),
            &priv_pem,
        )
        .await;
    assert!(
        resp.status().is_success(),
        "Delete(actor) should be accepted, got {}",
        resp.status(),
    );

    let account_exists: Option<i64> = sqlx::query_scalar("SELECT id FROM accounts WHERE id = $1")
        .bind(remote_id)
        .fetch_optional(&ctx.db)
        .await
        .unwrap();
    assert!(
        account_exists.is_none(),
        "the remote account record should be purged, not just suspended"
    );
    let statuses: i64 = sqlx::query_scalar("SELECT count(*) FROM statuses WHERE account_id = $1")
        .bind(remote_id)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(statuses, 0, "its statuses should be gone");
}

/// A signed fetch that comes for the filter as the account's deletion takes
/// it, to choose where the `Delete` goes, is answered `410 Gone`: its server
/// may not be among them (`account-reach-recorded-as-served`).
#[tokio::test]
async fn test_a_fetch_racing_the_deletion_is_gone() {
    let (ctx, alice_id) = limited("del-reach-race", &["fetcher.invalid"]).await;
    give_reach_filter(&ctx, alice_id, "test").await;
    let (_, fetcher, pem) = seed_remote(&ctx, "carol", "fetcher.invalid").await;

    // Stand in for the deletion: hold the row's lock, then delete it.
    let mut tx = ctx.db.begin().await.unwrap();
    sqlx::query("SELECT id FROM account_reach_filters WHERE account_id = $1 FOR UPDATE")
        .bind(alice_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    let key_id = format!("{fetcher}#main-key");
    let fetch = ctx.api.ap_get_signed("/users/alice", &key_id, &pem);
    let deletion = async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        sqlx::query("DELETE FROM account_reach_filters WHERE account_id = $1")
            .bind(alice_id)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    };
    let (response, ()) = tokio::join!(fetch, deletion);
    assert_eq!(response.status(), StatusCode::GONE);
}

/// `eunha migrate` keeps each history eunha recorded in its own
/// `eunha.account_reach` that would still have narrowed a deletion as the
/// account's reach filter, before migration 047 drops the table.
#[tokio::test]
async fn test_legacy_reach_histories_become_filters() {
    let ctx = TestContext::new("reach-legacy").await;
    let alice_id = ctx.alice_id.parse::<i64>().unwrap();
    let bob_id = ctx.bob_id.parse::<i64>().unwrap();
    assert_eq!(
        eunha::accounts::reach_filter::convert_legacy(&ctx.db, true)
            .await
            .unwrap(),
        0,
        "the table is gone once migrated"
    );
    sqlx::query(
        "CREATE TABLE eunha.account_reach (
             account_id bigint PRIMARY KEY,
             inbox_hosts text[] DEFAULT ARRAY[]::text[],
             closed boolean NOT NULL DEFAULT false
         )",
    )
    .execute(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO eunha.account_reach (account_id, inbox_hosts, closed)
         VALUES ($1, ARRAY['a.invalid', 'B.invalid.'], false), ($2, NULL, false)",
    )
    .bind(alice_id)
    .bind(bob_id)
    .execute(&ctx.db)
    .await
    .unwrap();

    assert_eq!(
        eunha::accounts::reach_filter::convert_legacy(&ctx.db, false)
            .await
            .unwrap(),
        0,
        "nothing narrows unless actor fetches must be signed"
    );
    assert_eq!(
        eunha::accounts::reach_filter::convert_legacy(&ctx.db, true)
            .await
            .unwrap(),
        1
    );
    let filter = reach_filter(&ctx, alice_id).await.unwrap();
    assert!(filter.include("a.invalid") && filter.include("b.invalid"));
    assert!(!filter.include("c.invalid"));
    assert_eq!(reach_filter(&ctx, bob_id).await, None);
}
