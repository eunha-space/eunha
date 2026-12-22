//! Followers-only posts that never leave this server (`eunha::server_only`,
//! the `server-only-posts` divergence): every way another server could be sent
//! one, fetch one or hear of one is tried.

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::{seed_user, TestContext};

/// What every server-only post here says, and nothing else does.
const SECRET: &str = "zanzibar";

struct Remote {
    id: i64,
    key_id: String,
    pem: String,
}

async fn remote(ctx: &TestContext, username: &str, domain: &str) -> Remote {
    let (pem, public) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let uri = format!("https://{domain}/users/{username}");
    let id = eunha::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key, inbox_url, outbox_url, protocol, created_at, updated_at)
           VALUES ($1, $2, $3, $2, '', $4, $4, $5, $4 || '/inbox', $4 || '/outbox', 1, now(), now())"#,
    )
    .bind(id)
    .bind(username)
    .bind(domain)
    .bind(&uri)
    .bind(&public)
    .execute(&ctx.db)
    .await
    .unwrap();
    Remote {
        id,
        key_id: format!("{uri}#main-key"),
        pem,
    }
}

async fn give_key(ctx: &TestContext, account_id: i64) {
    let (private, public) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, account_id, &private, &public)
        .await
        .unwrap();
}

async fn follow(ctx: &TestContext, follower: i64, target: i64) {
    sqlx::query(
        "INSERT INTO follows (id, account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, $3, now(), now())",
    )
    .bind(eunha::snowflake::next_id())
    .bind(follower)
    .bind(target)
    .execute(&ctx.db)
    .await
    .unwrap();
}

/// Everything queued for another server, as text.
async fn outgoing(ctx: &TestContext) -> Vec<String> {
    sqlx::query_scalar("SELECT payload::text FROM eunha.ojak_queue ORDER BY id")
        .fetch_all(&ctx.db)
        .await
        .unwrap()
}

/// That nothing queued says what the post does, or names it.
async fn assert_nothing_left(ctx: &TestContext, id: &str, after: &str) {
    for payload in outgoing(ctx).await {
        assert!(
            !payload.contains(SECRET) && !payload.contains(id),
            "after {after}: {payload}"
        );
    }
}

async fn post(ctx: &TestContext, token: &str, body: Value) -> Value {
    let resp = ctx
        .api
        .post_json("/api/v1/statuses", Some(token), &body)
        .await;
    assert_eq!(resp.status(), StatusCode::OK, "{body}");
    resp.json().await.unwrap()
}

async fn act(ctx: &TestContext, token: &str, id: &str, action: &str) {
    let resp = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{id}/{action}"),
            Some(token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK, "{action}");
}

fn id_of(status: &Value) -> String {
    status["id"].as_str().unwrap().to_owned()
}

/// Alice, with a key, followed by bob here and by olga elsewhere.
async fn alice_with_followers(ctx: &TestContext) -> Remote {
    let alice: i64 = ctx.alice_id.parse().unwrap();
    let bob: i64 = ctx.bob_id.parse().unwrap();
    give_key(ctx, alice).await;
    give_key(ctx, bob).await;
    let olga = remote(ctx, "olga", "olga.invalid").await;
    follow(ctx, olga.id, alice).await;
    follow(ctx, bob, alice).await;
    olga
}

/// Whatever its author does with it, nothing is queued for another server,
/// not for one of its followers or one it mentions; an ordinary
/// followers-only post shows that the same steps send something otherwise.
#[tokio::test]
async fn nothing_of_one_is_sent() {
    let ctx = TestContext::new("server-only-sent").await;
    let olga = alice_with_followers(&ctx).await;

    for local_only in [true, false] {
        let before = outgoing(&ctx).await.len();
        let word = if local_only { SECRET } else { "ordinary" };
        let status = post(
            &ctx,
            &ctx.alice_token,
            json!({
                "status": format!("{word} @olga@olga.invalid @bob"),
                "visibility": "private",
                "local_only": local_only,
                "poll": {"options": ["a", "b"], "expires_in": 3600},
            }),
        )
        .await;
        let id = id_of(&status);
        assert_eq!(status["visibility"], "private");
        assert_eq!(
            status.get("local_only"),
            local_only.then_some(&json!(true)),
            "absent from any other post"
        );

        let edited = ctx
            .api
            .put_json(
                &format!("/api/v1/statuses/{id}"),
                Some(&ctx.alice_token),
                &json!({
                    "status": format!("{word} again @olga@olga.invalid"),
                    "poll": {"options": ["a", "b"], "expires_in": 3600},
                }),
            )
            .await;
        assert_eq!(edited.status(), StatusCode::OK);
        for action in ["pin", "unpin", "reblog", "unreblog", "reblog"] {
            act(&ctx, &ctx.alice_token, &id, action).await;
        }
        act(&ctx, &ctx.bob_token, &id, "favourite").await;
        // A vote has the poll sent again.
        let poll = status["poll"]["id"].as_str().unwrap();
        let voted = ctx
            .api
            .post_json(
                &format!("/api/v1/polls/{poll}/votes"),
                Some(&ctx.bob_token),
                &json!({"choices": [0]}),
            )
            .await;
        assert_eq!(voted.status(), StatusCode::OK);
        eunha::jobs::drain(&ctx.state).await.unwrap();
        // Even had another server's account come by it.
        sqlx::query(
            "INSERT INTO favourites (id, account_id, status_id, created_at, updated_at)
             VALUES ($1, $2, $3, now(), now())",
        )
        .bind(eunha::snowflake::next_id())
        .bind(olga.id)
        .bind(id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();
        let deleted = ctx
            .api
            .delete(&format!("/api/v1/statuses/{id}"), &ctx.alice_token)
            .await;
        assert_eq!(deleted.status(), StatusCode::OK);
        eunha::jobs::drain(&ctx.state).await.unwrap();

        if local_only {
            assert_nothing_left(&ctx, &id, "everything").await;
            assert_eq!(outgoing(&ctx).await.len(), before, "nothing at all");
        } else {
            let sent = outgoing(&ctx).await.join("\n");
            for kind in ["Create", "Update", "Announce", "Add", "Remove", "Delete"] {
                assert!(
                    sent.contains(&format!("\"type\": \"{kind}\"")),
                    "{kind} of an ordinary one"
                );
            }
        }
    }
}

/// Another server's follower who asks for it, signed, is told what a stranger
/// is of a post that does not exist; and no collection or count has it.
#[tokio::test]
async fn nothing_of_one_is_served() {
    let ctx = TestContext::new("server-only-served").await;
    let olga = alice_with_followers(&ctx).await;
    let count = || async {
        let account: Value = ctx
            .api
            .get(&format!("/api/v1/accounts/{}", ctx.alice_id), None)
            .await
            .json()
            .await
            .unwrap();
        (
            account["statuses_count"].clone(),
            account["last_status_at"].clone(),
        )
    };
    let before = count().await;
    let status = post(
        &ctx,
        &ctx.alice_token,
        json!({"status": SECRET, "visibility": "private", "local_only": true}),
    )
    .await;
    let id = id_of(&status);
    act(&ctx, &ctx.alice_token, &id, "pin").await;
    let boost: Value = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{id}/reblog"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    let boost = id_of(&boost);

    let signed = |path: String| {
        let (api, olga) = (&ctx.api, &olga);
        async move { api.ap_get_signed(&path, &olga.key_id, &olga.pem).await }
    };
    for actor in [
        "/users/alice".to_owned(),
        format!("/ap/users/{}", ctx.alice_id),
    ] {
        for id in [&id, &boost] {
            for suffix in ["", "/activity", "/replies", "/likes", "/shares"] {
                let path = format!("{actor}/statuses/{id}{suffix}");
                assert_eq!(
                    signed(path.clone()).await.status(),
                    StatusCode::NOT_FOUND,
                    "{path}"
                );
                assert_eq!(
                    ctx.api.ap_get(&path, None).await.status(),
                    StatusCode::NOT_FOUND,
                    "unsigned {path}"
                );
            }
        }
        for path in ["/outbox", "/outbox?page=true", "/collections/featured"] {
            let resp = signed(format!("{actor}{path}")).await;
            assert_eq!(resp.status(), StatusCode::OK, "{path}");
            let body = resp.text().await.unwrap();
            assert!(!body.contains(&id) && !body.contains(&boost), "{body}");
            assert!(!body.contains(SECRET), "{body}");
        }
    }
    // Its thread is answered as one that is not there.
    for suffix in ["", "/items"] {
        let its = signed(format!("/contexts/{}-{id}{suffix}", ctx.alice_id)).await;
        let none = signed(format!("/contexts/{}-1{suffix}", ctx.alice_id)).await;
        assert_eq!(its.status(), none.status(), "{suffix}");
        assert_eq!(its.text().await.unwrap(), none.text().await.unwrap());
    }
    // Nor by its page, which anyone may open.
    for path in [format!("/@alice/{id}"), format!("/api/v1/statuses/{id}")] {
        let body = ctx.api.get(&path, None).await.text().await.unwrap();
        assert!(!body.contains(SECRET), "{path}");
    }
    assert_eq!(count().await, before, "nor counted");
    eunha::tootctl::cache::recount_account(&ctx.db, ctx.alice_id.parse().unwrap())
        .await
        .unwrap();
    assert_eq!(count().await, before, "nor when counted again");

    // Its going uncounts nothing.
    ctx.api
        .post_status(&ctx.alice_token, "hello", "public")
        .await;
    let one = count().await;
    ctx.api
        .delete(&format!("/api/v1/statuses/{id}"), &ctx.alice_token)
        .await;
    eunha::jobs::drain(&ctx.state).await.unwrap();
    assert_eq!(count().await, one);
}

/// A post that answers or quotes one, and does leave, does not name it.
#[tokio::test]
async fn a_post_that_leaves_does_not_name_one() {
    let ctx = TestContext::new("server-only-named").await;
    let olga = alice_with_followers(&ctx).await;
    let bob: i64 = ctx.bob_id.parse().unwrap();
    follow(&ctx, olga.id, bob).await;
    let status = post(
        &ctx,
        &ctx.alice_token,
        json!({"status": SECRET, "visibility": "private", "local_only": true}),
    )
    .await;
    let id = id_of(&status);

    // Left to itself, a followers-only answer stays too.
    let kept = post(
        &ctx,
        &ctx.bob_token,
        json!({"status": "so I hear", "visibility": "private", "in_reply_to_id": id}),
    )
    .await;
    assert_eq!(kept["local_only"], true);
    assert!(outgoing(&ctx).await.is_empty());

    for (visibility, local_only) in [("public", None), ("private", Some(false))] {
        let before = outgoing(&ctx).await.len();
        let answer = post(
            &ctx,
            &ctx.bob_token,
            json!({
                "status": "quite", "visibility": visibility, "in_reply_to_id": id,
                "local_only": local_only,
            }),
        )
        .await;
        assert!(answer.get("local_only").is_none());
        assert_eq!(answer["in_reply_to_id"], json!(id), "here it is an answer");
        assert!(outgoing(&ctx).await.len() > before, "it is sent");
        assert_nothing_left(&ctx, &id, visibility).await;
        let note: Value = ctx
            .api
            .ap_get_signed(
                &format!("/users/bob/statuses/{}", id_of(&answer)),
                &olga.key_id,
                &olga.pem,
            )
            .await
            .json()
            .await
            .unwrap();
        assert_eq!(note["content"], "<p>quite</p>");
        assert!(!note.to_string().contains(&id), "{note}");
    }

    // Quoting one's own keeps the quote here, whatever is asked for.
    for asked in [
        json!({"visibility": "public"}),
        json!({"visibility": "private", "local_only": false}),
    ] {
        let before = outgoing(&ctx).await.len();
        let mut body = asked.clone();
        body["status"] = json!("as I said");
        body["quoted_status_id"] = json!(id);
        let quote = post(&ctx, &ctx.alice_token, body).await;
        assert_eq!(quote["local_only"], true, "{asked}");
        assert_eq!(quote["visibility"], "private", "{asked}");
        assert_eq!(outgoing(&ctx).await.len(), before, "{asked}");
    }
    // A direct message that quotes one leaves, and does not say what it quotes.
    let message = post(
        &ctx,
        &ctx.alice_token,
        json!({
            "status": "@olga@olga.invalid look", "visibility": "direct",
            "quoted_status_id": id,
        }),
    )
    .await;
    assert_nothing_left(&ctx, &id, "a message that quotes it").await;
    let resp = ctx
        .api
        .ap_get_signed(
            &format!("/users/alice/statuses/{}", id_of(&message)),
            &olga.key_id,
            &olga.pem,
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let note: Value = resp.json().await.unwrap();
    assert!(note.get("quote").is_none(), "{note}");
    assert!(!note.to_string().contains(&id), "{note}");
}

/// Here it is a followers-only post like any other: bob, who follows alice,
/// has it in his home feed, also once that is filled again; carol, who does
/// not, has it nowhere.
#[tokio::test]
async fn local_followers_see_one() {
    let ctx = TestContext::new("server-only-here").await;
    alice_with_followers(&ctx).await;
    sqlx::query("UPDATE users SET current_sign_in_at = now()")
        .execute(&ctx.db)
        .await
        .unwrap();
    let (_, carol) = seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let status = post(
        &ctx,
        &ctx.alice_token,
        json!({"status": SECRET, "visibility": "private", "local_only": true}),
    )
    .await;
    let id = id_of(&status);
    // Bob has been here lately, which is whom the fan-out is for, and it is
    // not waited for.
    for _ in 0..50 {
        if !ctx.api.home_timeline(&ctx.bob_token).await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    for path in [
        format!("/api/v1/statuses/{id}"),
        format!("/api/v1/accounts/{}/statuses", ctx.alice_id),
        "/api/v1/timelines/home".to_owned(),
    ] {
        let seen = ctx.api.get(&path, Some(&ctx.bob_token)).await;
        let seen = seen.text().await.unwrap();
        assert!(seen.contains(SECRET), "{path}: {seen}");
        assert!(seen.contains("\"local_only\":true"), "{path}: {seen}");
        let hidden = ctx.api.get(&path, Some(&carol)).await;
        assert!(!hidden.text().await.unwrap().contains(SECRET), "{path}");
    }

    // A feed filled from scratch, already full with another's posts, takes in
    // only who has posted since its oldest: alice has, though her public
    // counts do not say so.
    let bob: i64 = ctx.bob_id.parse().unwrap();
    sqlx::query(
        "INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key, created_at, updated_at)
         VALUES (1000, 'dave', 'dave.invalid', 'dave', '', '', 'https://dave.invalid/dave', '', now(), now())",
    )
    .execute(&ctx.db)
    .await
    .unwrap();
    follow(&ctx, bob, 1000).await;
    sqlx::query(
        "INSERT INTO statuses (id, account_id, text, visibility, uri, created_at, updated_at)
         SELECT $1::bigint - (600000 - n::bigint * 1000) * 65536, 1000, 'filler', 0, 'https://dave.invalid/' || n, now(), now()
         FROM generate_series(1, 400) n",
    )
    .bind(id.parse::<i64>().unwrap())
    .execute(&ctx.db)
    .await
    .unwrap();
    let mut redis = ctx.state.redis.clone();
    let keys = &ctx.state.redis_keys;
    eunha::feed::populate_home(&mut redis, keys, &ctx.db, bob).await;
    let home = ctx.api.home_timeline(&ctx.bob_token).await;
    assert_eq!(home[0]["id"], json!(id), "refilled");
}

/// Only a followers-only post can be one, and the default makes any
/// followers-only post one that does not say otherwise, scheduled or not.
#[tokio::test]
async fn who_asks_for_one_and_who_has_it_by_default() {
    let ctx = TestContext::new("server-only-asked").await;
    alice_with_followers(&ctx).await;
    for visibility in ["public", "unlisted", "direct"] {
        let resp = ctx
            .api
            .post_json(
                "/api/v1/statuses",
                Some(&ctx.alice_token),
                &json!({"status": SECRET, "visibility": visibility, "local_only": true}),
            )
            .await;
        assert_eq!(
            resp.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "{visibility}"
        );
    }
    let alone = post(
        &ctx,
        &ctx.alice_token,
        json!({"status": SECRET, "local_only": true}),
    )
    .await;
    assert_eq!(alone["visibility"], "private", "the only one it can be");

    // Scheduled while it is asked for, and published as it was asked.
    let at = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    let scheduled = post(
        &ctx,
        &ctx.alice_token,
        json!({"status": SECRET, "local_only": true, "scheduled_at": at}),
    )
    .await;
    assert_eq!(scheduled["params"]["local_only"], true);
    assert_eq!(scheduled["params"]["visibility"], "private");
    sqlx::query("UPDATE scheduled_statuses SET scheduled_at = now() - interval '1 minute'")
        .execute(&ctx.db)
        .await
        .unwrap();
    eunha::background::publish_due_statuses(&ctx.state)
        .await
        .unwrap();
    let published: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/accounts/{}/statuses", ctx.alice_id),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(published.len(), 2);
    assert!(published.iter().all(|s| s["local_only"] == true));
    assert!(outgoing(&ctx).await.is_empty(), "none has left");
    // An ordinary one, published once the default below is set.
    let ordinary = post(
        &ctx,
        &ctx.alice_token,
        json!({"status": "as planned", "visibility": "private", "scheduled_at": at}),
    )
    .await;
    assert!(ordinary["params"].get("local_only").is_none(), "{ordinary}");

    // The default, which a client that knows nothing of it obeys too.
    let saved: Value = ctx
        .api
        .patch_json(
            "/api/v1/accounts/update_credentials",
            Some(&ctx.alice_token),
            &json!({"source": {"privacy": "private", "local_only": true}}),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(saved["source"]["local_only"], true);
    outgoing_cleared(&ctx).await;
    for body in [
        json!({"status": SECRET}),
        json!({"status": SECRET, "visibility": "private"}),
    ] {
        assert_eq!(post(&ctx, &ctx.alice_token, body).await["local_only"], true);
    }
    assert!(outgoing(&ctx).await.is_empty(), "none has left");
    for body in [
        json!({"status": "to all", "visibility": "public"}),
        json!({"status": "to followers", "visibility": "private", "local_only": false}),
    ] {
        let status = post(&ctx, &ctx.alice_token, body).await;
        assert!(status.get("local_only").is_none(), "{status}");
    }
    assert!(!outgoing(&ctx).await.is_empty(), "those are sent");

    outgoing_cleared(&ctx).await;
    sqlx::query("UPDATE scheduled_statuses SET scheduled_at = now() - interval '1 minute'")
        .execute(&ctx.db)
        .await
        .unwrap();
    eunha::background::publish_due_statuses(&ctx.state)
        .await
        .unwrap();
    assert!(
        outgoing(&ctx).await.join("").contains("as planned"),
        "settled before the default was"
    );
}

/// The profile's own `Update`, which saving the default sends.
async fn outgoing_cleared(ctx: &TestContext) {
    eunha::jobs::drain(&ctx.state).await.unwrap();
    sqlx::query("DELETE FROM eunha.ojak_queue")
        .execute(&ctx.db)
        .await
        .unwrap();
}

/// A webhook's address is another server's: it is told of a public post, and
/// not of a server-only one, nor what a report of its author says of it.
#[tokio::test]
async fn no_webhook_is_told_of_one() {
    use std::sync::{Arc, Mutex};
    let ctx = TestContext::reaching_loopback("server-only-webhook").await;
    alice_with_followers(&ctx).await;
    let received: Arc<Mutex<Vec<String>>> = Arc::default();
    let sink = received.clone();
    let app = axum::Router::new().route(
        "/hook",
        axum::routing::post(move |body: String| {
            let sink = sink.clone();
            async move {
                sink.lock().unwrap().push(body);
                "ok"
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    sqlx::query(
        "INSERT INTO webhooks (url, events, secret, enabled, created_at, updated_at)
         VALUES ($1, '{status.created,status.updated,report.created}', 'a-long-enough-secret', true, now(), now())",
    )
    .bind(format!("http://{addr}/hook"))
    .execute(&ctx.db)
    .await
    .unwrap();

    let status = post(
        &ctx,
        &ctx.alice_token,
        json!({"status": SECRET, "visibility": "private", "local_only": true}),
    )
    .await;
    let id = id_of(&status);
    ctx.api
        .put_json(
            &format!("/api/v1/statuses/{id}"),
            Some(&ctx.alice_token),
            &json!({"status": format!("{SECRET} again")}),
        )
        .await;
    let open = id_of(
        &ctx.api
            .post_status(&ctx.alice_token, "open", "public")
            .await,
    );
    let reported = ctx
        .api
        .post_json(
            "/api/v1/reports",
            Some(&ctx.bob_token),
            &json!({"account_id": ctx.alice_id, "status_ids": [id, open]}),
        )
        .await;
    assert_eq!(reported.status(), StatusCode::OK);
    let told = || received.lock().unwrap().join("\n");
    for _ in 0..100 {
        if told().contains("report.created") && told().contains("status.created") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let told = told();
    assert!(told.contains("report.created") && told.contains("status.created"));
    assert!(told.contains(&open));
    assert!(!told.contains(&id) && !told.contains(SECRET), "{told}");
}

/// The author's own archive has it.
#[tokio::test]
async fn the_authors_archive_has_one() {
    let ctx = TestContext::new("server-only-archive").await;
    post(
        &ctx,
        &ctx.alice_token,
        json!({"status": SECRET, "visibility": "private", "local_only": true}),
    )
    .await;
    let resp = ctx
        .api
        .post_json("/api/eunha/v1/backups", Some(&ctx.alice_token), &json!({}))
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let backup: Value = resp.json().await.unwrap();
    let id: i64 = backup["id"].as_str().unwrap().parse().unwrap();
    let file: String = sqlx::query_scalar("SELECT dump_file_name FROM backups WHERE id = $1")
        .bind(id)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    let key = format!(
        "backups/dumps/{}/original/{file}",
        eunha::media::int_to_path(id)
    );
    let bytes = ctx.state.storage.get(&key).await.unwrap();
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes.to_vec())).unwrap();
    let outbox: Value = serde_json::from_reader(zip.by_name("outbox.json").unwrap()).unwrap();
    let items = outbox["orderedItems"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert!(items[0].to_string().contains(SECRET), "{outbox}");
}
