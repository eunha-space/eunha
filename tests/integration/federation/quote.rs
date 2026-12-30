//! End-to-end FEP-044f quote consent handshake across two eunha instances.
//!
//! Two real servers (separate databases + domains) talk through their actual
//! HTTP inbox / authorization endpoints. The test plays the network, relaying
//! the activities one server emits to the other's inbox. Because the test
//! domains are unreachable (`*.c2s-test.invalid`), each side is cross-seeded
//! with the other's account/status so no outbound fetch is required.

use reqwest::StatusCode;
use serde_json::{json, Value};
use sqlx::PgPool;

use crate::helpers::TestContext;

/// Insert a remote account into `db`, returning its local id.
async fn seed_remote_account(db: &PgPool, username: &str, domain: &str) -> (i64, String) {
    let uri = format!("https://{domain}/users/{username}");
    let inbox = format!("{uri}/inbox");
    let id = sqlx::query_scalar!(
        r#"INSERT INTO accounts
             (id, username, domain, display_name, note, url, uri, public_key,
              inbox_url, outbox_url, shared_inbox_url, discoverable, protocol, created_at, updated_at)
           VALUES ($1,$2,$3,$2,'',$4::text,$4::text,'remote-key',$5,$4::text||'/outbox',''::text,true, 1, now(), now())
           RETURNING id"#,
        eunha::db::snowflake::next_id(),
        username,
        domain,
        uri,
        inbox,
    )
    .fetch_one(db)
    .await
    .unwrap();
    (id, uri)
}

/// Insert a remote status into `db`, returning its local id.
async fn seed_remote_status(db: &PgPool, account_id: i64, uri: &str) -> i64 {
    sqlx::query_scalar!(
        r#"INSERT INTO statuses (id, account_id, text, visibility, uri, quote_approval_policy, created_at, updated_at)
           VALUES ($1, $2, 'remote post', 0, $3, 131072, now(), now())
           RETURNING id"#,
        eunha::db::snowflake::next_id(),
        account_id,
        uri,
    )
    .fetch_one(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn test_quote_consent_handshake_between_instances() {
    // Instance B hosts the quoted author (bob); instance A hosts the quoter (alice).
    let a = TestContext::new("qfed-a").await;
    let b = TestContext::new("qfed-b").await;

    // ── B: bob publishes a public status to be quoted ──────────────────────────
    let s: Value = b
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&b.alice_token),
            &json!({"status": "quote me", "visibility": "public"}),
        )
        .await
        .json()
        .await
        .unwrap();
    // B matches incoming QuoteRequests against the stored uri, and that is what
    // it federates, so read it from B's own DB.
    let s_id: i64 = s["id"].as_str().unwrap().parse().unwrap();
    let s_uri: String = sqlx::query_scalar!("SELECT uri FROM statuses WHERE id = $1", s_id)
        .fetch_one(&b.db)
        .await
        .unwrap()
        .expect("local status must have a stored uri");
    // The API's `uri` used to come from a process-wide domain, set by whichever
    // instance in the process started first. Two instances share this process.
    assert!(
        s["uri"]
            .as_str()
            .is_some_and(|uri| uri.starts_with(&format!("https://{}/", b.domain))),
        "B's API must name B's own domain, not another instance's in the same process: {}",
        s["uri"],
    );
    // b.alice is the author on instance B; treat it as "bob" for clarity.
    let bob_uri = format!("https://{}/users/alice", b.domain);

    // ── A: cross-seed bob + his status, then alice quotes it ───────────────────
    let (bob_in_a, _) = seed_remote_account(&a.db, "alice", &b.domain).await;
    let s_in_a = seed_remote_status(&a.db, bob_in_a, &s_uri).await;
    // bob signs the Accept he later sends to A, so A must know bob's public key.
    let (bob_priv, bob_pub) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    sqlx::query!(
        "UPDATE accounts SET public_key = $2 WHERE id = $1",
        bob_in_a,
        bob_pub
    )
    .execute(&a.db)
    .await
    .unwrap();

    let quote_post: Value = a
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&a.alice_token),
            &json!({"status": "great post!", "visibility": "public", "quoted_status_id": s_in_a.to_string()}),
        )
        .await
        .json()
        .await
        .unwrap();
    // As for bob's status above: the stored uri is what A federates, and the
    // API's must name A, not B.
    assert!(
        quote_post["uri"]
            .as_str()
            .is_some_and(|uri| uri.starts_with(&format!("https://{}/", a.domain))),
        "A's API must name A's own domain, not another instance's in the same process: {}",
        quote_post["uri"],
    );
    let quote_post_id: i64 = quote_post["id"].as_str().unwrap().parse().unwrap();
    let quote_post_uri: String =
        sqlx::query_scalar!("SELECT uri FROM statuses WHERE id = $1", quote_post_id)
            .fetch_one(&a.db)
            .await
            .unwrap()
            .expect("local status must have a stored uri");
    let alice_uri = format!("https://{}/users/alice", a.domain);

    // A recorded the quote as pending with a QuoteRequest activity_uri.
    let (activity_uri, state): (Option<String>, i32) = sqlx::query!(
        r#"SELECT q.activity_uri, q.state
           FROM quotes q JOIN statuses s ON s.id = q.status_id
           WHERE s.uri = $1"#,
        quote_post_uri,
    )
    .fetch_one(&a.db)
    .await
    .map(|r| (r.activity_uri, r.state))
    .unwrap();
    assert_eq!(state, 0, "quote of a remote post should start pending");
    let activity_uri =
        activity_uri.expect("pending remote quote must carry a QuoteRequest activity_uri");

    // ── Relay the QuoteRequest to B's inbox ────────────────────────────────────
    // Cross-seed alice + her quote post on B so it needs no outbound fetch.
    let (alice_in_b, _) = seed_remote_account(&b.db, "alice-remote", &a.domain).await;
    // Override the seeded uri to alice's real actor uri so resolution matches,
    // and store alice's public key so B can verify her signed QuoteRequest.
    let (alice_priv, alice_pub) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    sqlx::query!(
        "UPDATE accounts SET uri = $2, url = $2, public_key = $3 WHERE id = $1",
        alice_in_b,
        alice_uri,
        alice_pub,
    )
    .execute(&b.db)
    .await
    .unwrap();
    let quote_post_in_b = seed_remote_status(&b.db, alice_in_b, &quote_post_uri).await;
    // B took alice's Create of the quote post, and recorded the quote it
    // makes pending: a quote of a local post waits for its QuoteRequest
    // (`VerifyQuoteService` returns early for a local quoted author).
    let bob_in_b: i64 = b.alice_id.parse().unwrap();
    sqlx::query!(
        r#"INSERT INTO quotes (id, status_id, quoted_status_id, account_id, quoted_account_id, state, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 0, now(), now())"#,
        eunha::db::snowflake::next_id(),
        quote_post_in_b,
        s_id,
        alice_in_b,
        bob_in_b,
    )
    .execute(&b.db)
    .await
    .unwrap();

    // Bob signs on B with the key A knows him by, so that what B sends for
    // him verifies on A.
    eunha::federation::keypair::replace_local(
        &b.state,
        b.alice_id.parse::<i64>().unwrap(),
        &bob_priv,
        &bob_pub,
    )
    .await
    .unwrap();

    let quote_request = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": activity_uri,
        "type": "QuoteRequest",
        "actor": alice_uri,
        "object": s_uri,
        "instrument": quote_post_uri,
    });
    let resp = b
        .api
        .post_signed(
            "/inbox",
            &quote_request,
            &format!("{alice_uri}#main-key"),
            &alice_priv,
        )
        .await;
    assert_eq!(
        resp.status(),
        StatusCode::ACCEPTED,
        "B should accept the QuoteRequest"
    );

    // B accepted the quote. A local quoted author's stamp is named, not
    // stored (`validates :approval_uri, absence: true, if: -> {
    // quoted_account&.local? }`), and the quoted author is mentioned silently
    // in the quote post (`ensure_quoted_access`).
    let (accepted_state, stored_approval): (i32, Option<String>) = sqlx::query!(
        "SELECT state, approval_uri FROM quotes WHERE status_id = $1",
        quote_post_in_b,
    )
    .fetch_one(&b.db)
    .await
    .map(|r| (r.state, r.approval_uri))
    .unwrap();
    assert_eq!(accepted_state, 1);
    assert_eq!(stored_approval, None);
    let silent: bool = sqlx::query_scalar!(
        "SELECT silent FROM mentions WHERE status_id = $1 AND account_id = $2",
        quote_post_in_b,
        bob_in_b,
    )
    .fetch_one(&b.db)
    .await
    .unwrap();
    assert!(silent, "the quoted author is mentioned silently");

    // The Accept went to alice's own inbox, with the QuoteRequest it answers
    // and the stamp it grants (`AcceptQuoteRequestSerializer`).
    let accept: Value = sqlx::query_scalar(
        r#"SELECT payload->'activity' FROM eunha.ojak_queue
           WHERE payload->'activity'->>'type' = 'Accept' AND payload->>'inbox' = $1"#,
    )
    .bind(format!("https://{}/users/alice-remote/inbox", a.domain))
    .fetch_one(&b.db)
    .await
    .unwrap();
    assert_eq!(accept["actor"].as_str(), Some(bob_uri.as_str()));
    assert_eq!(accept["object"]["type"], "QuoteRequest");
    assert_eq!(accept["object"]["id"].as_str(), Some(activity_uri.as_str()));
    assert_eq!(accept["object"]["actor"].as_str(), Some(alice_uri.as_str()));
    assert_eq!(accept["object"]["object"].as_str(), Some(s_uri.as_str()));
    assert_eq!(
        accept["object"]["instrument"].as_str(),
        Some(quote_post_uri.as_str())
    );
    let approval_uri = accept["result"].as_str().unwrap().to_owned();
    assert!(
        approval_uri.starts_with(&format!("{bob_uri}/quote_authorizations/")),
        "approval should point at a QuoteAuthorization: {approval_uri}",
    );

    // Bob hears that alice quoted him, about the Quote itself.
    let notified: Option<String> = sqlx::query_scalar!(
        r#"SELECT activity_type FROM notifications WHERE account_id = $1 AND "type" = 'quote'"#,
        bob_in_b,
    )
    .fetch_optional(&b.db)
    .await
    .unwrap();
    assert_eq!(notified.as_deref(), Some("Quote"));

    // And it counts. Mastodon's `Quote#increment_counter_caches!` runs
    // `return unless accepted?`, so accepting is exactly when the quoted post's
    // count should rise — whether the quote came from a local client or, as
    // here, from another instance.
    let quotes_count: Option<i64> = sqlx::query_scalar!(
        r#"SELECT ss.quotes_count FROM status_stats ss
           JOIN statuses s ON s.id = ss.status_id
           WHERE s.uri = $1"#,
        s_uri,
    )
    .fetch_optional(&b.db)
    .await
    .unwrap();
    assert_eq!(
        quotes_count,
        Some(1),
        "accepting a federated quote must count it on the quoted post"
    );

    // The QuoteAuthorization stamp is fetchable on B and well-formed.
    let auth_path = approval_uri
        .strip_prefix(&format!("https://{}", b.domain))
        .unwrap();
    let auth: Value = b.api.ap_get(auth_path, None).await.json().await.unwrap();
    assert_eq!(auth["type"].as_str(), Some("QuoteAuthorization"));
    assert_eq!(auth["id"].as_str(), Some(approval_uri.as_str()));
    assert_eq!(
        auth["@context"][1]["QuoteAuthorization"],
        "https://w3id.org/fep/044f#QuoteAuthorization"
    );
    assert_eq!(auth["interactionTarget"].as_str(), Some(s_uri.as_str()));
    assert_eq!(
        auth["interactingObject"].as_str(),
        Some(quote_post_uri.as_str())
    );
    assert_eq!(auth["attributedTo"].as_str(), Some(bob_uri.as_str()));

    // ── Relay B's Accept back to A's inbox ─────────────────────────────────────
    let accept = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{bob_uri}#accepts/quote_requests/1"),
        "type": "Accept",
        "actor": bob_uri,
        "to": alice_uri,
        "object": activity_uri,
        "result": approval_uri,
    });
    let resp = a
        .api
        .post_signed("/inbox", &accept, &format!("{bob_uri}#main-key"), &bob_priv)
        .await;
    assert_eq!(
        resp.status(),
        StatusCode::ACCEPTED,
        "A should accept the Accept"
    );

    // A's quote is now accepted and carries the approval URI from B.
    let (final_state, final_approval): (i32, Option<String>) = sqlx::query!(
        r#"SELECT q.state, q.approval_uri
           FROM quotes q JOIN statuses s ON s.id = q.status_id
           WHERE s.uri = $1"#,
        quote_post_uri,
    )
    .fetch_one(&a.db)
    .await
    .map(|r| (r.state, r.approval_uri))
    .unwrap();
    assert_eq!(
        final_state, 1,
        "A's quote should be accepted after B's Accept"
    );
    assert_eq!(final_approval.as_deref(), Some(approval_uri.as_str()));

    // ── B: bob cannot take his post out of the quote ───────────────────────────
    let resp = b
        .api
        .post_json(
            &format!("/api/v1/statuses/{s_id}/quotes/{quote_post_in_b}/revoke"),
            Some(&b.alice_token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    assert_eq!(quote_state(&b, quote_post_in_b).await, 1);

    // ── On Mastodon he can: the stamp's Delete, as it would send it ────────────
    let delete = json!({
        "@context": auth["@context"],
        "id": format!("{approval_uri}#delete"),
        "type": "Delete",
        "actor": bob_uri,
        "to": ["https://www.w3.org/ns/activitystreams#Public"],
        "object": {
            "id": approval_uri,
            "type": "QuoteAuthorization",
            "attributedTo": bob_uri,
            "interactingObject": quote_post_uri,
            "interactionTarget": s_uri,
        },
    });

    // ── Relay the Delete to A ──────────────────────────────────────────────────
    let resp = a
        .api
        .post_signed("/inbox", &delete, &format!("{bob_uri}#main-key"), &bob_priv)
        .await;
    assert_eq!(resp.status(), StatusCode::ACCEPTED);

    // `Delete#revoke_quote`: A's quote is revoked, its stamp forgotten.
    let (a_state, a_approval): (i32, Option<String>) = sqlx::query!(
        r#"SELECT q.state, q.approval_uri
           FROM quotes q JOIN statuses s ON s.id = q.status_id
           WHERE s.uri = $1"#,
        quote_post_uri,
    )
    .fetch_one(&a.db)
    .await
    .map(|r| (r.state, r.approval_uri))
    .unwrap();
    assert_eq!(a_state, 3, "A's quote is revoked by the stamp's Delete");
    assert_eq!(a_approval, None);
    // And the post no longer claims a stamp when A serves it.
    let note_path = quote_post_uri
        .strip_prefix(&format!("https://{}", a.domain))
        .unwrap();
    let note: Value = a.api.ap_get(note_path, None).await.json().await.unwrap();
    assert_eq!(note["quote"].as_str(), Some(s_uri.as_str()));
    assert!(note.get("quoteAuthorization").is_none());
    // Which is for Mastodon's readers. Here the quote stays.
    let quoting: i64 = sqlx::query_scalar("SELECT id FROM statuses WHERE uri = $1")
        .bind(&quote_post_uri)
        .fetch_one(&a.db)
        .await
        .unwrap();
    let shown = shown_to(&a, &a.alice_token, quoting).await;
    assert_eq!(shown["quote"]["state"], "accepted");
    assert_eq!(
        shown["quote"]["quoted_status"]["uri"].as_str(),
        Some(s_uri.as_str())
    );
}

// ── The rest of a quote's life ───────────────────────────────────────────────

/// A remote account with a key, known here as Mastodon would know it.
async fn seed_remote_with_key(
    ctx: &TestContext,
    username: &str,
    domain: &str,
) -> (i64, String, String) {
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

/// Give `account_id` a key, and return its public half.
async fn give_key(ctx: &TestContext, account_id: i64) -> String {
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, account_id, &priv_pem, &pub_pem)
        .await
        .unwrap();
    pub_pem
}

async fn follow(ctx: &TestContext, follower: i64, target: i64) {
    sqlx::query(
        "INSERT INTO follows (id, account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, $3, now(), now())",
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(follower)
    .bind(target)
    .execute(&ctx.db)
    .await
    .unwrap();
}

/// The activities of `kind` queued for `inbox`, oldest first.
async fn queued_for(ctx: &TestContext, kind: &str, inbox: &str) -> Vec<Value> {
    sqlx::query_scalar(
        "SELECT payload->'activity' FROM eunha.ojak_queue
         WHERE payload->'activity'->>'type' = $1 AND payload->>'inbox' = $2
         ORDER BY id",
    )
    .bind(kind)
    .bind(inbox)
    .fetch_all(&ctx.db)
    .await
    .unwrap()
}

async fn quote_state(ctx: &TestContext, status_id: i64) -> i32 {
    sqlx::query_scalar("SELECT state FROM quotes WHERE status_id = $1")
        .bind(status_id)
        .fetch_one(&ctx.db)
        .await
        .unwrap()
}

async fn quotes_count(ctx: &TestContext, status_id: i64) -> i64 {
    sqlx::query_scalar(
        "SELECT COALESCE((SELECT quotes_count FROM status_stats WHERE status_id = $1), 0)",
    )
    .bind(status_id)
    .fetch_one(&ctx.db)
    .await
    .unwrap()
}

/// A local quote of a local post: the quoted author hears of it, about the
/// Quote; is mentioned silently in it, and stays so through an edit; and
/// cannot take their post out of it.
#[tokio::test]
async fn test_a_local_quote_is_notified_and_cannot_be_revoked() {
    let ctx = TestContext::new("quote-local-life").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    give_key(&ctx, alice_id).await;
    let (nina_id, nina_uri, _) = seed_remote_with_key(&ctx, "nina", "nina.invalid").await;
    follow(&ctx, nina_id, alice_id).await;

    let original = ctx
        .api
        .post_status(&ctx.alice_token, "quote me", "public")
        .await;
    let original_id: i64 = original["id"].as_str().unwrap().parse().unwrap();
    let quote: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({"status": "bob quotes", "quoted_status_id": original_id.to_string(), "visibility": "public"}),
        )
        .await
        .json()
        .await
        .unwrap();
    let quote_id: i64 = quote["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(quote_state(&ctx, quote_id).await, 1);
    assert_eq!(quotes_count(&ctx, original_id).await, 1);

    // `notify_quoted_account!`, about the Quote.
    let activity_type: String = sqlx::query_scalar(
        r#"SELECT activity_type FROM notifications WHERE account_id = $1 AND "type" = 'quote'"#,
    )
    .bind(alice_id)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(activity_type, "Quote");
    let notifications: Vec<Value> = ctx
        .api
        .get(
            "/api/v1/notifications?types[]=quote",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(notifications.len(), 1);
    assert_eq!(notifications[0]["type"], "quote");
    assert_eq!(
        notifications[0]["account"]["id"].as_str(),
        Some(ctx.bob_id.as_str())
    );
    assert_eq!(
        notifications[0]["status"]["id"].as_str(),
        Some(quote_id.to_string().as_str())
    );

    // `ensure_quoted_access`, which an edit leaves alone.
    let silent = |db: sqlx::PgPool| async move {
        sqlx::query_scalar::<_, bool>(
            "SELECT silent FROM mentions WHERE status_id = $1 AND account_id = $2",
        )
        .bind(quote_id)
        .bind(alice_id)
        .fetch_optional(&db)
        .await
        .unwrap()
    };
    assert_eq!(silent(ctx.db.clone()).await, Some(true));
    let resp = ctx
        .api
        .put_json(
            &format!("/api/v1/statuses/{quote_id}"),
            Some(&ctx.bob_token),
            &json!({"status": "bob quotes, edited"}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(silent(ctx.db.clone()).await, Some(true));

    // An edit of the quoted post tells the quoter, and a second edit replaces
    // the first word of it rather than adding to it.
    for text in ["quote me, edited", "quote me, edited again"] {
        let resp = ctx
            .api
            .put_json(
                &format!("/api/v1/statuses/{original_id}"),
                Some(&ctx.alice_token),
                &json!({"status": text}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::OK);
    }
    let quoted_updates: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM notifications
           WHERE account_id = $1 AND "type" = 'quoted_update' AND activity_type = 'Status' AND activity_id = $2"#,
    )
    .bind(bob_id)
    .bind(quote_id)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(quoted_updates, 1);

    // Neither the quoted author nor the quoter may revoke it.
    for token in [&ctx.alice_token, &ctx.bob_token] {
        let resp = ctx
            .api
            .post_json(
                &format!("/api/v1/statuses/{original_id}/quotes/{quote_id}/revoke"),
                Some(token),
                &json!({}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }
    assert_eq!(quote_state(&ctx, quote_id).await, 1);
    assert_eq!(quotes_count(&ctx, original_id).await, 1);
    let deletes = queued_for(&ctx, "Delete", &format!("{nina_uri}/inbox")).await;
    assert!(deletes.is_empty(), "{deletes:?}");
    let status = shown_to(&ctx, &ctx.bob_token, quote_id).await;
    assert_eq!(status["quote"]["quoted_status"]["id"], original["id"]);
}

/// Deleting a quote of a local post revokes it first (`RemoveStatusService`
/// calls `RevokeQuoteService`), so the servers that saw the quoted post hear
/// the stamp is gone.
#[tokio::test]
async fn test_deleting_a_quote_of_a_local_post_revokes_it() {
    let ctx = TestContext::new("quote-delete-revokes").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    let alice_pub = give_key(&ctx, alice_id).await;
    give_key(&ctx, bob_id).await;
    let (nina_id, nina_uri, _) = seed_remote_with_key(&ctx, "nina", "nina.invalid").await;
    follow(&ctx, nina_id, alice_id).await;

    let original = ctx
        .api
        .post_status(&ctx.alice_token, "quote me", "public")
        .await;
    let original_id: i64 = original["id"].as_str().unwrap().parse().unwrap();
    let quote: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({"status": "bob quotes", "quoted_status_id": original_id.to_string(), "visibility": "public"}),
        )
        .await
        .json()
        .await
        .unwrap();
    let quote_id: i64 = quote["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(quotes_count(&ctx, original_id).await, 1);

    let resp = ctx
        .api
        .delete(&format!("/api/v1/statuses/{quote_id}"), &ctx.bob_token)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    // Revoked, then destroyed with its status, which counts it down no
    // further.
    let quotes: i64 = sqlx::query_scalar("SELECT count(*) FROM quotes WHERE status_id = $1")
        .bind(quote_id)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(quotes, 0);
    assert_eq!(
        quotes_count(&ctx, original_id).await,
        0,
        "counted down once"
    );
    let deletes = queued_for(&ctx, "Delete", &format!("{nina_uri}/inbox")).await;
    // In alice's name, signed whatever the mode (`always_sign`).
    let delete = deletes
        .iter()
        .find(|d| d["object"]["type"] == "QuoteAuthorization")
        .unwrap_or_else(|| panic!("{deletes:?}"));
    let alice_uri = format!("https://{}/users/alice", ctx.domain);
    let stamp = format!("{alice_uri}/quote_authorizations/");
    assert!(delete["id"].as_str().unwrap().starts_with(&stamp));
    assert!(delete["id"].as_str().unwrap().ends_with("#delete"));
    assert_eq!(delete["actor"].as_str(), Some(alice_uri.as_str()));
    assert_eq!(delete["object"]["type"], "QuoteAuthorization");
    assert_eq!(
        delete["object"]["attributedTo"].as_str(),
        Some(alice_uri.as_str())
    );
    assert_eq!(
        delete["@context"][1]["interactingObject"],
        json!({"@id": "gts:interactingObject", "@type": "@id"})
    );
    ojak::sig::linked_data::verify(
        &ojak_jsonld::Registry::bundled(),
        delete,
        &alice_pub,
        chrono::Utc::now().timestamp(),
    )
    .expect("alice's Linked Data signature");
}

/// A remote post's quote waits for its stamp: one of a local post is pending
/// until its author's `QuoteRequest` is accepted, a self-quote is accepted
/// at once, a quote of a post that is gone is `deleted`, and one whose stamp
/// cannot be fetched for now stays pending. The quoted author's answers,
/// `Accept` and `Reject`, move a quote of ours as Mastodon has them.
#[tokio::test]
async fn test_remote_quotes_wait_for_their_stamp() {
    let ctx = TestContext::new("quote-remote-verify").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    give_key(&ctx, alice_id).await;
    let alice_uri = format!("https://{}/users/alice", ctx.domain);
    let (carol_id, carol_uri, carol_key) =
        seed_remote_with_key(&ctx, "carol", "carol.invalid").await;

    let original = ctx
        .api
        .post_status(&ctx.alice_token, "quote me", "public")
        .await;
    let original_id: i64 = original["id"].as_str().unwrap().parse().unwrap();
    let original_uri: String = sqlx::query_scalar("SELECT uri FROM statuses WHERE id = $1")
        .bind(original_id)
        .fetch_one(&ctx.db)
        .await
        .unwrap();

    let create = |n: u32, quote: Value, extra: Value| {
        let mut note = json!({
            "id": format!("{carol_uri}/statuses/{n}"),
            "type": "Note",
            "attributedTo": carol_uri,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "cc": [alice_uri],
            "content": "carol quotes",
            "quote": quote,
        });
        for (k, v) in extra.as_object().unwrap() {
            note[k] = v.clone();
        }
        json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{carol_uri}/statuses/{n}/activity"),
            "type": "Create",
            "actor": carol_uri,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "cc": [alice_uri],
            "object": note,
        })
    };
    let post = |activity: Value| {
        let api = &ctx.api;
        let key = carol_key.clone();
        let key_id = format!("{carol_uri}#main-key");
        async move {
            let resp = api.post_signed("/inbox", &activity, &key_id, &key).await;
            assert!(resp.status().is_success(), "{}", resp.status());
        }
    };
    let status_of = |n: u32| {
        let db = ctx.db.clone();
        let uri = format!("{carol_uri}/statuses/{n}");
        async move {
            sqlx::query_scalar::<_, i64>("SELECT id FROM statuses WHERE uri = $1")
                .bind(uri)
                .fetch_one(&db)
                .await
                .unwrap()
        }
    };

    // A quote of alice's post: pending, uncounted, unannounced.
    post(create(1, json!(original_uri), json!({}))).await;
    let quoting = status_of(1).await;
    assert_eq!(quote_state(&ctx, quoting).await, 0);
    assert_eq!(quotes_count(&ctx, original_id).await, 0);
    let notified: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM notifications WHERE account_id = $1 AND "type" = 'quote'"#,
    )
    .bind(alice_id)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(notified, 0);
    let api_status: Value = ctx
        .api
        .get(
            &format!("/api/v1/statuses/{quoting}"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    // Shown all the same: alice's post is public.
    assert_eq!(api_status["quote"]["state"], "accepted");

    // A QuoteRequest named on another host than its sender is not carol's
    // (whether it is turned away at the door or ignored inside).
    let request = |id: String| {
        json!({
            "@context": ["https://www.w3.org/ns/activitystreams", {"QuoteRequest": "https://w3id.org/fep/044f#QuoteRequest"}],
            "id": id,
            "type": "QuoteRequest",
            "actor": carol_uri,
            "object": original_uri,
            "instrument": format!("{carol_uri}/statuses/1"),
        })
    };
    ctx.api
        .post_signed(
            "/inbox",
            &request("https://elsewhere.invalid/quote_requests/1".into()),
            &format!("{carol_uri}#main-key"),
            &carol_key,
        )
        .await;
    assert_eq!(quote_state(&ctx, quoting).await, 0);

    // Carol asks: accepted, counted, announced, answered at her own inbox.
    post(request(format!("{carol_uri}/quote_requests/1"))).await;
    assert_eq!(quote_state(&ctx, quoting).await, 1);
    assert_eq!(quotes_count(&ctx, original_id).await, 1);
    let accepts = queued_for(&ctx, "Accept", &format!("{carol_uri}/inbox")).await;
    assert_eq!(accepts.len(), 1);
    assert_eq!(accepts[0]["object"]["type"], "QuoteRequest");
    assert_eq!(
        accepts[0]["object"]["id"].as_str(),
        Some(format!("{carol_uri}/quote_requests/1").as_str())
    );
    let notified: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM notifications WHERE account_id = $1 AND "type" = 'quote' AND activity_type = 'Quote'"#,
    )
    .bind(alice_id)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(notified, 1);

    // A self-quote is accepted at once (`fast_track_approval!`).
    let carols_own =
        seed_remote_status(&ctx.db, carol_id, &format!("{carol_uri}/statuses/100")).await;
    post(create(
        2,
        json!(format!("{carol_uri}/statuses/100")),
        json!({}),
    ))
    .await;
    assert_eq!(quote_state(&ctx, status_of(2).await).await, 1);
    assert_eq!(quotes_count(&ctx, carols_own).await, 1);

    // A quote of a post that is gone.
    post(create(3, json!({"type": "Tombstone"}), json!({}))).await;
    let api_status: Value = ctx
        .api
        .get(
            &format!("/api/v1/statuses/{}", status_of(3).await),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(api_status["quote"]["state"], "deleted");

    // A quote of someone else's post whose stamp cannot be fetched now.
    let (dave_id, dave_uri, dave_key) = seed_remote_with_key(&ctx, "dave", "dave.invalid").await;
    seed_remote_status(&ctx.db, dave_id, &format!("{dave_uri}/statuses/7")).await;
    post(create(
        4,
        json!(format!("{dave_uri}/statuses/7")),
        json!({"quoteAuthorization": format!("{dave_uri}/quote_authorizations/9")}),
    ))
    .await;
    assert_eq!(quote_state(&ctx, status_of(4).await).await, 0);

    // ── Answers to a QuoteRequest of ours ──────────────────────────────────────
    let dave_post: i64 = sqlx::query_scalar("SELECT id FROM statuses WHERE uri = $1")
        .bind(format!("{dave_uri}/statuses/7"))
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    let ours: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "alice quotes dave", "quoted_status_id": dave_post.to_string(), "visibility": "public"}),
        )
        .await
        .json()
        .await
        .unwrap();
    let ours: i64 = ours["id"].as_str().unwrap().parse().unwrap();
    let request_id: String =
        sqlx::query_scalar("SELECT activity_uri FROM quotes WHERE status_id = $1")
            .bind(ours)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert!(request_id.starts_with(&format!("{alice_uri}/quote_requests/")));
    // Asked at dave's own inbox.
    let requests = queued_for(&ctx, "QuoteRequest", &format!("{dave_uri}/inbox")).await;
    assert_eq!(requests.len(), 1);

    let answer = |kind: &str, result: Option<String>| {
        let mut activity = json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{dave_uri}#{kind}/{}", eunha::db::snowflake::next_id()),
            "type": kind,
            "actor": dave_uri,
            "object": request_id,
        });
        if let Some(result) = result {
            activity["result"] = json!(result);
        }
        let api = &ctx.api;
        let key = dave_key.clone();
        let key_id = format!("{dave_uri}#main-key");
        async move {
            let resp = api.post_signed("/inbox", &activity, &key_id, &key).await;
            assert!(resp.status().is_success(), "{}", resp.status());
        }
    };
    // A stamp on another host than dave's is not his to give.
    answer("Accept", Some("https://elsewhere.invalid/stamps/1".into())).await;
    assert_eq!(quote_state(&ctx, ours).await, 0);
    // hackers.pub names its Accept after the request, so the Accept's id is
    // on our server, and embeds the request. Mastodon processes it.
    let accept = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{request_id}#accept"),
        "type": "Accept",
        "actor": dave_uri,
        "object": {
            "id": request_id,
            "type": "QuoteRequest",
            "actor": alice_uri,
            "object": format!("{dave_uri}/statuses/7"),
        },
        "result": format!("{dave_uri}/quote_authorizations/1"),
    });
    let resp = ctx
        .api
        .post_signed(
            "/inbox",
            &accept,
            &format!("{dave_uri}#main-key"),
            &dave_key,
        )
        .await;
    assert!(resp.status().is_success(), "{}", resp.status());
    assert_eq!(quote_state(&ctx, ours).await, 1);
    assert_eq!(quotes_count(&ctx, dave_post).await, 1);

    // A second quote, rejected while pending, takes one off the count all the
    // same: `Quote#update_counter_caches!` subtracts on any change to a state
    // other than accepted.
    let second: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "alice quotes dave again", "quoted_status_id": dave_post.to_string(), "visibility": "public"}),
        )
        .await
        .json()
        .await
        .unwrap();
    let second: i64 = second["id"].as_str().unwrap().parse().unwrap();
    let second_request: String =
        sqlx::query_scalar("SELECT activity_uri FROM quotes WHERE status_id = $1")
            .bind(second)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    // Mastodon names every Reject of a QuoteRequest an account sends alike
    // (`{actor}#rejects/quote_requests/`, after a quote id that is nil); each
    // is heard all the same.
    let reject = |object: String| {
        let api = &ctx.api;
        let key = dave_key.clone();
        let key_id = format!("{dave_uri}#main-key");
        let activity = json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{dave_uri}#rejects/quote_requests/"),
            "type": "Reject",
            "actor": dave_uri,
            "object": object,
        });
        async move {
            let resp = api.post_signed("/inbox", &activity, &key_id, &key).await;
            assert!(resp.status().is_success(), "{}", resp.status());
        }
    };
    reject(second_request).await;
    assert_eq!(quote_state(&ctx, second).await, 2);
    assert_eq!(quotes_count(&ctx, dave_post).await, 0);

    // A Reject after all: an accepted quote is revoked, and its stamp
    // forgotten. The count is already at its floor.
    reject(request_id.clone()).await;
    assert_eq!(quote_state(&ctx, ours).await, 3);
    assert_eq!(quotes_count(&ctx, dave_post).await, 0);
    let approval: Option<String> =
        sqlx::query_scalar("SELECT approval_uri FROM quotes WHERE status_id = $1")
            .bind(ours)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(approval, None);
}

/// A QuoteRequest that may not quote is rejected, at the asker's own inbox,
/// under the id Mastodon gives every such Reject.
#[tokio::test]
async fn test_a_quote_request_that_may_not_quote_is_rejected() {
    let ctx = TestContext::new("quote-request-reject").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    give_key(&ctx, alice_id).await;
    let (_, carol_uri, carol_key) = seed_remote_with_key(&ctx, "carol", "carol.invalid").await;
    let post: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "nobody may quote", "visibility": "public", "quote_approval_policy": "nobody"}),
        )
        .await
        .json()
        .await
        .unwrap();
    let post_uri: String = sqlx::query_scalar("SELECT uri FROM statuses WHERE id = $1")
        .bind(post["id"].as_str().unwrap().parse::<i64>().unwrap())
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    let request = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{carol_uri}/quote_requests/1"),
        "type": "QuoteRequest",
        "actor": carol_uri,
        "object": post_uri,
        "instrument": format!("{carol_uri}/statuses/1"),
    });
    let resp = ctx
        .api
        .post_signed(
            "/inbox",
            &request,
            &format!("{carol_uri}#main-key"),
            &carol_key,
        )
        .await;
    assert!(resp.status().is_success());
    let rejects = queued_for(&ctx, "Reject", &format!("{carol_uri}/inbox")).await;
    assert_eq!(rejects.len(), 1);
    let reject = &rejects[0];
    let prefix = format!("https://{}/users/alice#rejects/quote_requests/", ctx.domain);
    let id = reject["id"].as_str().unwrap();
    assert_eq!(id, prefix, "named after the unsaved quote, whose id is nil");
    assert_eq!(reject["object"]["type"], "QuoteRequest");
    assert_eq!(reject["object"]["id"], request["id"]);
    assert_eq!(reject["object"]["object"].as_str(), Some(post_uri.as_str()));
}

// ── Forwarding (`ActivityPub::Forwarder`) ────────────────────────────────────

/// A signed `Delete` of a remote post is passed on to the followers of the
/// local accounts that boosted it, signed by the booster; one without a
/// Linked Data signature is not (`forwardable?`).
#[tokio::test]
async fn test_a_signed_delete_is_forwarded_to_the_boosters_followers() {
    let ctx = TestContext::new("forward-delete").await;
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    give_key(&ctx, bob_id).await;
    let (carol_id, carol_uri, carol_key) =
        seed_remote_with_key(&ctx, "carol", "carol.invalid").await;
    let (nina_id, nina_uri, _) = seed_remote_with_key(&ctx, "nina", "nina.invalid").await;
    follow(&ctx, nina_id, bob_id).await;

    let signed_post =
        seed_remote_status(&ctx.db, carol_id, &format!("{carol_uri}/statuses/1")).await;
    let unsigned_post =
        seed_remote_status(&ctx.db, carol_id, &format!("{carol_uri}/statuses/2")).await;
    for post in [signed_post, unsigned_post] {
        let resp = ctx
            .api
            .post_json(
                &format!("/api/v1/statuses/{post}/reblog"),
                Some(&ctx.bob_token),
                &json!({}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::OK);
    }

    let delete = |n: u32| {
        json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{carol_uri}/statuses/{n}#delete"),
            "type": "Delete",
            "actor": carol_uri,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "object": {"id": format!("{carol_uri}/statuses/{n}"), "type": "Tombstone"},
        })
    };
    let now = chrono::Utc::now().timestamp();
    let signed = ojak::sig::linked_data::sign(
        &ojak_jsonld::Registry::bundled(),
        &delete(1),
        &format!("{carol_uri}#main-key"),
        &ojak::sig::PrivateKey::from_pem(&carol_key).unwrap(),
        now,
        now + 3600,
    )
    .unwrap();
    for activity in [signed, delete(2)] {
        let resp = ctx
            .api
            .post_signed(
                "/inbox",
                &activity,
                &format!("{carol_uri}#main-key"),
                &carol_key,
            )
            .await;
        assert!(resp.status().is_success(), "{}", resp.status());
    }

    let forwarded = queued_for(&ctx, "Delete", &format!("{nina_uri}/inbox")).await;
    assert_eq!(forwarded.len(), 1, "{forwarded:?}");
    assert_eq!(
        forwarded[0]["id"].as_str(),
        Some(format!("{carol_uri}/statuses/1#delete").as_str())
    );
    assert_eq!(forwarded[0]["signature"]["type"], "RsaSignature2017");
    let signer: String = sqlx::query_scalar(
        "SELECT payload->>'sender' FROM eunha.ojak_queue
         WHERE payload->'activity'->>'type' = 'Delete' AND payload->>'inbox' = $1",
    )
    .bind(format!("{nina_uri}/inbox"))
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    // `ActivityPub::LowPriorityDeliveryWorker`: the `pull` lane, nine tries.
    let (queue, max_attempts): (String, Option<String>) = sqlx::query_as(
        "SELECT queue, payload->>'max_attempts' FROM eunha.ojak_queue
         WHERE payload->'activity'->>'type' = 'Delete' AND payload->>'inbox' = $1",
    )
    .bind(format!("{nina_uri}/inbox"))
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(queue, eunha::federation::delivery::LOW_PRIORITY_QUEUE);
    assert_eq!(max_attempts.as_deref(), Some("9"));
    assert_eq!(
        signer,
        format!("https://{}/users/bob#main-key", ctx.domain),
        "signed by the booster"
    );
}

/// A remote author's `Delete` of a quote stamp is passed on to the followers
/// of local accounts that boosted the quoting post when it carries a Linked
/// Data signature or an FEP-8b32 proof (`forwardable_json`), and not when it
/// carries neither, where Mastodon would send `null`.
#[tokio::test]
async fn test_a_stamp_delete_is_forwarded_to_the_boosters_followers() {
    let ctx = TestContext::new("forward-stamp").await;
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    give_key(&ctx, bob_id).await;
    let (carol_id, carol_uri, _) = seed_remote_with_key(&ctx, "carol", "carol.invalid").await;
    let (dave_id, dave_uri, dave_key) = seed_remote_with_key(&ctx, "dave", "dave.invalid").await;
    let (nina_id, nina_uri, _) = seed_remote_with_key(&ctx, "nina", "nina.invalid").await;
    follow(&ctx, nina_id, bob_id).await;
    let daves = seed_remote_status(&ctx.db, dave_id, &format!("{dave_uri}/statuses/7")).await;

    // Unsigned, then with a proof.
    for (n, proof) in [
        (1, None),
        (
            2,
            Some(json!({
                "type": "DataIntegrityProof",
                "cryptosuite": "eddsa-jcs-2022",
                "verificationMethod": format!("{dave_uri}#ed25519-key"),
                "proofPurpose": "assertionMethod",
                "proofValue": "z5x",
                "created": "2026-11-01T00:00:00Z",
            })),
        ),
    ] {
        let carols =
            seed_remote_status(&ctx.db, carol_id, &format!("{carol_uri}/statuses/{n}")).await;
        let stamp = format!("{dave_uri}/quote_authorizations/{n}");
        sqlx::query(
            r#"INSERT INTO quotes (id, status_id, quoted_status_id, account_id, quoted_account_id, state, approval_uri, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, 1, $6, now(), now())"#,
        )
        .bind(eunha::db::snowflake::next_id())
        .bind(carols)
        .bind(daves)
        .bind(carol_id)
        .bind(dave_id)
        .bind(&stamp)
        .execute(&ctx.db)
        .await
        .unwrap();
        let resp = ctx
            .api
            .post_json(
                &format!("/api/v1/statuses/{carols}/reblog"),
                Some(&ctx.bob_token),
                &json!({}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::OK);

        let mut delete = json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{stamp}#delete"),
            "type": "Delete",
            "actor": dave_uri,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "object": {
                "id": stamp,
                "type": "QuoteAuthorization",
                "attributedTo": dave_uri,
                "interactingObject": format!("{carol_uri}/statuses/{n}"),
                "interactionTarget": format!("{dave_uri}/statuses/7"),
            },
        });
        if let Some(proof) = &proof {
            delete["proof"] = proof.clone();
        }
        let resp = ctx
            .api
            .post_signed(
                "/inbox",
                &delete,
                &format!("{dave_uri}#main-key"),
                &dave_key,
            )
            .await;
        assert!(resp.status().is_success(), "{}", resp.status());
        assert_eq!(quote_state(&ctx, carols).await, 3);
        let forwarded: Vec<Value> = queued_for(&ctx, "Delete", &format!("{nina_uri}/inbox"))
            .await
            .into_iter()
            .filter(|d| d["id"] == delete["id"])
            .collect();
        if proof.is_some() {
            assert_eq!(forwarded, vec![delete], "forwarded as it arrived");
        } else {
            assert!(forwarded.is_empty(), "{forwarded:?}");
        }
    }
}

/// A local quote of a local post names it as `TagManager#uri_for` does: by
/// the URI computed under its author's id scheme, never the stored `uri`
/// column (empty for an imported post, or stale).
#[tokio::test]
async fn test_a_local_quote_names_its_post_by_its_computed_uri() {
    let ctx = TestContext::new("quote-note-local-uri").await;
    let original = ctx
        .api
        .post_status(&ctx.alice_token, "quote me", "public")
        .await;
    let original_id = original["id"].as_str().unwrap();
    let quote: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({"status": "bob quotes", "quoted_status_id": original_id, "visibility": "public"}),
        )
        .await
        .json()
        .await
        .unwrap();
    sqlx::query("UPDATE statuses SET uri = 'https://stale.invalid/x' WHERE id = $1")
        .bind(original_id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();

    let note_path = quote["uri"]
        .as_str()
        .unwrap()
        .strip_prefix(&format!("https://{}", ctx.domain))
        .unwrap()
        .to_owned();
    let note: Value = ctx.api.ap_get(&note_path, None).await.json().await.unwrap();
    let expected = original["uri"].as_str().unwrap();
    assert_eq!(note["quote"].as_str(), Some(expected), "{note}");
    assert_eq!(note["quoteUri"].as_str(), Some(expected), "{note}");
    assert_eq!(note["_misskey_quote"].as_str(), Some(expected), "{note}");
}

/// A local post, by alice with a key, and the remote carol: a Create of
/// carol's post quoting it and the QuoteRequest for it, ready to send.
struct Requested {
    ctx: TestContext,
    alice_id: i64,
    original_uri: String,
    carol_uri: String,
    carol_key: String,
}

impl Requested {
    async fn new(label: &str) -> Self {
        let ctx = TestContext::new(label).await;
        let alice_id: i64 = ctx.alice_id.parse().unwrap();
        give_key(&ctx, alice_id).await;
        let (_, carol_uri, carol_key) = seed_remote_with_key(&ctx, "carol", "carol.invalid").await;
        let original = ctx
            .api
            .post_status(&ctx.alice_token, "quote me", "public")
            .await;
        let original_uri: String = sqlx::query_scalar("SELECT uri FROM statuses WHERE id = $1")
            .bind(original["id"].as_str().unwrap().parse::<i64>().unwrap())
            .fetch_one(&ctx.db)
            .await
            .unwrap();
        Self {
            ctx,
            alice_id,
            original_uri,
            carol_uri,
            carol_key,
        }
    }

    async fn send(&self, activity: &Value) {
        let resp = self
            .ctx
            .api
            .post_signed(
                "/inbox",
                activity,
                &format!("{}#main-key", self.carol_uri),
                &self.carol_key,
            )
            .await;
        assert!(resp.status().is_success(), "{}", resp.status());
    }

    /// Carol's post `n`, quoting alice's, as she creates it: addressed to
    /// alice, so that it is taken in.
    fn create(&self, n: u32) -> Value {
        let carol = &self.carol_uri;
        let alice = format!("https://{}/users/alice", self.ctx.domain);
        json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{carol}/statuses/{n}/activity"),
            "type": "Create",
            "actor": carol,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "cc": [alice],
            "object": {
                "id": format!("{carol}/statuses/{n}"),
                "type": "Note",
                "attributedTo": carol,
                "to": ["https://www.w3.org/ns/activitystreams#Public"],
                "cc": [alice],
                "content": "carol quotes",
                "quote": self.original_uri,
            },
        })
    }

    fn request(&self, instrument: &str) -> Value {
        json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{}/quote_requests/1", self.carol_uri),
            "type": "QuoteRequest",
            "actor": self.carol_uri,
            "object": self.original_uri,
            "instrument": instrument,
        })
    }

    async fn status(&self, n: u32) -> i64 {
        sqlx::query_scalar("SELECT id FROM statuses WHERE uri = $1")
            .bind(format!("{}/statuses/{n}", self.carol_uri))
            .fetch_one(&self.ctx.db)
            .await
            .unwrap()
    }
}

/// `QuoteRequest#accept_quote_request!` accepts, notifies and distributes
/// whether or not the Accept can be delivered: a quoter with no inbox is
/// quoted all the same.
#[tokio::test]
async fn test_a_quote_request_is_accepted_when_its_answer_cannot_be_sent() {
    let r = Requested::new("quote-request-no-inbox").await;
    sqlx::query("UPDATE accounts SET inbox_url = '' WHERE uri = $1")
        .bind(&r.carol_uri)
        .execute(&r.ctx.db)
        .await
        .unwrap();
    r.send(&r.create(1)).await;
    let quoting = r.status(1).await;
    r.send(&r.request(&format!("{}/statuses/1", r.carol_uri)))
        .await;
    assert_eq!(quote_state(&r.ctx, quoting).await, 1);
    let notified: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM notifications WHERE account_id = $1 AND "type" = 'quote'"#,
    )
    .bind(r.alice_id)
    .fetch_one(&r.ctx.db)
    .await
    .unwrap();
    assert_eq!(notified, 1);
}

/// A QuoteRequest whose instrument quotes nothing fails, as Mastodon's
/// raises calling `quote` on it, and is tried again.
#[tokio::test]
async fn test_a_quote_request_for_a_post_quoting_nothing_is_retried() {
    let r = Requested::new("quote-request-retried").await;
    let carol_id: i64 = sqlx::query_scalar("SELECT id FROM accounts WHERE uri = $1")
        .bind(&r.carol_uri)
        .fetch_one(&r.ctx.db)
        .await
        .unwrap();
    let plain = format!("{}/statuses/9", r.carol_uri);
    seed_remote_status(&r.ctx.db, carol_id, &plain).await;
    r.send(&r.request(&plain)).await;
    let queued: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM eunha.jobs WHERE kind = 'ActivityPub::ProcessingWorker'",
    )
    .fetch_one(&r.ctx.db)
    .await
    .unwrap();
    assert_eq!(queued, 1);
}

impl Requested {
    /// Carol's `Update` of her post `n` to `object`'s fields, edited at
    /// `updated`.
    fn update(&self, n: u32, updated: &str, fields: Value) -> Value {
        let carol = &self.carol_uri;
        let alice = format!("https://{}/users/alice", self.ctx.domain);
        let mut object = json!({
            "id": format!("{carol}/statuses/{n}"),
            "type": "Note",
            "attributedTo": carol,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "cc": [alice],
            "content": "carol quotes",
            "published": "2026-01-01T00:00:00Z",
            "updated": updated,
        });
        for (k, v) in fields.as_object().unwrap() {
            object[k] = v.clone();
        }
        json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{carol}/statuses/{n}#updates/{updated}"),
            "type": "Update",
            "actor": carol,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "object": object,
        })
    }
}

/// `update_quote!` creates a quote an edit adds with no state, so pending,
/// even when it is a `Tombstone`; only a replaced quote is created deleted.
#[tokio::test]
async fn test_a_quote_an_edit_adds_of_a_tombstone_is_pending() {
    let r = Requested::new("quote-edit-adds-tombstone").await;
    let mut create = r.create(1);
    create["object"].as_object_mut().unwrap().remove("quote");
    create["object"]["published"] = json!("2026-01-01T00:00:00Z");
    r.send(&create).await;
    let quoting = r.status(1).await;
    r.send(&r.update(
        1,
        "2026-01-02T00:00:00Z",
        json!({"quote": {"type": "Tombstone"}}),
    ))
    .await;
    assert_eq!(quote_state(&r.ctx, quoting).await, 0);
}

/// An edit that only drops its quote is significant (`@quote_changed`), as
/// Mastodon means it to be though it never is there: see the
/// `remote-edit-quote-change-significant` divergence. The post is marked
/// edited, the original and the new version go into its history, and whoever
/// boosted it is told of the update.
#[tokio::test]
async fn test_an_edit_that_only_changes_its_quote_is_significant() {
    let r = Requested::new("quote-edit-significant").await;
    let mut create = r.create(1);
    create["object"]["published"] = json!("2026-01-01T00:00:00Z");
    r.send(&create).await;
    let quoting = r.status(1).await;
    let resp = r
        .ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{quoting}/reblog"),
            Some(&r.ctx.bob_token),
            &json!({}),
        )
        .await;
    assert!(resp.status().is_success(), "{}", resp.status());
    r.send(&r.update(1, "2026-01-02T00:00:00Z", json!({})))
        .await;
    let quotes: i64 = sqlx::query_scalar("SELECT count(*) FROM quotes WHERE status_id = $1")
        .bind(quoting)
        .fetch_one(&r.ctx.db)
        .await
        .unwrap();
    assert_eq!(quotes, 0, "the edit took the quote away");
    let edited: bool =
        sqlx::query_scalar("SELECT edited_at IS NOT NULL FROM statuses WHERE id = $1")
            .bind(quoting)
            .fetch_one(&r.ctx.db)
            .await
            .unwrap();
    assert!(edited, "the post is marked edited");
    let edits: i64 = sqlx::query_scalar("SELECT count(*) FROM status_edits WHERE status_id = $1")
        .bind(quoting)
        .fetch_one(&r.ctx.db)
        .await
        .unwrap();
    assert_eq!(edits, 2, "the original and the edit");
    let updates: i64 =
        sqlx::query_scalar(r#"SELECT count(*) FROM notifications WHERE "type" = 'update'"#)
            .fetch_one(&r.ctx.db)
            .await
            .unwrap();
    assert_eq!(updates, 1);
}

/// Bob's quote, `visibility`, of the post `quoted`, as the API answers it.
async fn bob_quotes(ctx: &TestContext, quoted: i64, visibility: &str) -> Value {
    let resp = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({"status": "bob quotes", "quoted_status_id": quoted.to_string(), "visibility": visibility}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    resp.json().await.unwrap()
}

async fn shown_to(ctx: &TestContext, token: &str, status_id: i64) -> Value {
    ctx.api
        .get(&format!("/api/v1/statuses/{status_id}"), Some(token))
        .await
        .json()
        .await
        .unwrap()
}

/// How many mentions, silent ones included, `status_id` has.
async fn mentions(ctx: &TestContext, status_id: i64) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM mentions WHERE status_id = $1")
        .bind(status_id)
        .fetch_one(&ctx.db)
        .await
        .unwrap()
}

/// A followers-only quote of a local post its author lets anyone quote is
/// embedded, and its author neither sees it nor hears of it: the
/// `followers-only-posts-followers-alone` divergence. Mastodon followers are given
/// the author's stamp, which the policy already grants.
#[tokio::test]
async fn test_a_followers_only_quote_is_shown_without_telling_the_author() {
    let ctx = TestContext::new("quote-unasked-local").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    give_key(&ctx, alice_id).await;
    give_key(&ctx, bob_id).await;
    let (nina_id, nina_uri, _) = seed_remote_with_key(&ctx, "nina", "nina.invalid").await;
    follow(&ctx, nina_id, bob_id).await;
    let (olga_id, olga_uri, _) = seed_remote_with_key(&ctx, "olga", "olga.invalid").await;
    follow(&ctx, olga_id, alice_id).await;
    let original = ctx
        .api
        .post_status(&ctx.alice_token, "quote me", "public")
        .await;
    let original_id: i64 = original["id"].as_str().unwrap().parse().unwrap();

    let quote = bob_quotes(&ctx, original_id, "private").await;
    let quote_id: i64 = quote["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(quote["quote"]["state"], "accepted");
    assert_eq!(quote["quote"]["quoted_status"]["id"], original["id"]);

    // Nothing lets alice see it, or says that it is there.
    assert_eq!(mentions(&ctx, quote_id).await, 0);
    let resp = ctx
        .api
        .get(
            &format!("/api/v1/statuses/{quote_id}"),
            Some(&ctx.alice_token),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    let notified: i64 =
        sqlx::query_scalar("SELECT count(*) FROM notifications WHERE account_id = $1")
            .bind(alice_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(notified, 0);
    assert_eq!(quotes_count(&ctx, original_id).await, 0);
    let listed: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/statuses/{original_id}/quotes"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(listed.is_empty(), "{listed:?}");

    // Bob's follower elsewhere is given a stamp, and it is served.
    let creates = queued_for(&ctx, "Create", &format!("{nina_uri}/inbox")).await;
    assert_eq!(creates.len(), 1, "{creates:?}");
    let stamp = creates[0]["object"]["quoteAuthorization"]
        .as_str()
        .expect("a stamp");
    let path = stamp
        .strip_prefix(&format!("https://{}", ctx.domain))
        .unwrap();
    let served: Value = ctx.api.ap_get(path, None).await.json().await.unwrap();
    assert_eq!(served["type"], "QuoteAuthorization");
    assert_eq!(
        served["interactingObject"], creates[0]["object"]["id"],
        "{served}"
    );

    // Deleting it tells no one who only follows alice.
    let resp = ctx
        .api
        .delete(&format!("/api/v1/statuses/{quote_id}"), &ctx.bob_token)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(queued_for(&ctx, "Delete", &format!("{olga_uri}/inbox"))
        .await
        .is_empty());
}

/// A followers-only quote of a remote post is shown at once, and its author's
/// server is sent nothing: not the QuoteRequest, the post, an edit of it nor
/// its deletion. A public one is asked for, for
/// Mastodon's readers, and shown without waiting.
#[tokio::test]
async fn test_a_followers_only_quote_of_a_remote_post_is_not_asked_for() {
    let ctx = TestContext::new("quote-unasked-remote").await;
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    give_key(&ctx, bob_id).await;
    let (remy_id, remy_uri, _) = seed_remote_with_key(&ctx, "remy", "remy.invalid").await;
    let remy_inbox = format!("{remy_uri}/inbox");
    let quoted = seed_remote_status(&ctx.db, remy_id, &format!("{remy_uri}/statuses/1")).await;
    let sent = |ctx: &TestContext| {
        let (db, inbox) = (ctx.db.clone(), remy_inbox.clone());
        async move {
            sqlx::query_scalar::<_, String>(
                "SELECT payload->'activity'->>'type' FROM eunha.ojak_queue
                 WHERE payload->>'inbox' = $1 ORDER BY id",
            )
            .bind(inbox)
            .fetch_all(&db)
            .await
            .unwrap()
        }
    };

    let quote = bob_quotes(&ctx, quoted, "private").await;
    let quote_id: i64 = quote["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(quote["quote"]["state"], "accepted");
    assert_eq!(
        quote["quote"]["quoted_status"]["id"].as_str(),
        Some(quoted.to_string().as_str())
    );
    assert_eq!(mentions(&ctx, quote_id).await, 0);
    let resp = ctx
        .api
        .put_json(
            &format!("/api/v1/statuses/{quote_id}"),
            Some(&ctx.bob_token),
            &json!({"status": "bob quotes, edited"}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = ctx
        .api
        .delete(&format!("/api/v1/statuses/{quote_id}"), &ctx.bob_token)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(sent(&ctx).await, Vec::<String>::new());

    let public = bob_quotes(&ctx, quoted, "public").await;
    assert_eq!(public["quote"]["state"], "accepted");
    assert!(sent(&ctx).await.contains(&"QuoteRequest".to_owned()));
}

/// A public post is quoted whatever its author's policy, and a followers-only
/// quote of it is never asked for, reviewed or not. Neither refusing nor
/// revoking it hides the quote. The
/// `public-posts-quoted-without-approval` divergence.
#[tokio::test]
async fn test_a_public_post_is_quoted_whatever_its_policy() {
    let ctx = TestContext::new("quote-any-policy").await;
    give_key(&ctx, ctx.bob_id.parse().unwrap()).await;
    let (remy_id, remy_uri, _) = seed_remote_with_key(&ctx, "remy", "remy.invalid").await;
    let quoted = seed_remote_status(&ctx.db, remy_id, &format!("{remy_uri}/statuses/1")).await;
    let inbox = format!("{remy_uri}/inbox");
    // No one; followers; anyone, by hand; a policy we cannot read.
    for policy in [0, 4 << 16, 2, 1] {
        sqlx::query("UPDATE statuses SET quote_approval_policy = $2 WHERE id = $1")
            .bind(quoted)
            .bind(policy)
            .execute(&ctx.db)
            .await
            .unwrap();
        let before = queued_for(&ctx, "QuoteRequest", &inbox).await.len();
        let private = bob_quotes(&ctx, quoted, "private").await;
        assert_eq!(private["quote"]["state"], "accepted", "policy {policy}");
        let private_id: i64 = private["id"].as_str().unwrap().parse().unwrap();
        assert_eq!(mentions(&ctx, private_id).await, 0);
        assert_eq!(
            queued_for(&ctx, "QuoteRequest", &inbox).await.len(),
            before,
            "policy {policy}"
        );

        let public = bob_quotes(&ctx, quoted, "public").await;
        assert_eq!(public["quote"]["state"], "accepted", "policy {policy}");
        assert_eq!(
            public["quote"]["quoted_status"]["quote_approval"]["current_user"],
            "automatic"
        );
        // One who has already said no is not asked.
        let asked = queued_for(&ctx, "QuoteRequest", &inbox).await.len() - before;
        assert_eq!(asked, usize::from(policy & 0xFFFF != 0), "policy {policy}");
    }

    // Refused, or revoked on their own server.
    let public = bob_quotes(&ctx, quoted, "public").await;
    let id: i64 = public["id"].as_str().unwrap().parse().unwrap();
    for state in [2, 3] {
        sqlx::query("UPDATE quotes SET state = $2 WHERE status_id = $1")
            .bind(id)
            .bind(state)
            .execute(&ctx.db)
            .await
            .unwrap();
        let shown = shown_to(&ctx, &ctx.bob_token, id).await;
        assert_eq!(shown["quote"]["state"], "accepted", "state {state}");
        assert!(shown["quote"]["quoted_status"].is_object());
    }
}

/// An author who lets no one quote is quoted all the same, and blocking the
/// quoter, before the author's approval or after, takes nothing out of a
/// quote already made: not for the quoter, others, or readers signed out. It
/// does stop a new one. No stamp says that the author approved.
#[tokio::test]
async fn test_a_block_leaves_the_quotes_already_made() {
    let ctx = TestContext::new("quote-outlives-block").await;
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    give_key(&ctx, bob_id).await;
    let (nina_id, nina_uri, _) = seed_remote_with_key(&ctx, "nina", "nina.invalid").await;
    follow(&ctx, nina_id, bob_id).await;
    let (_, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let mut quotes = Vec::new();
    let mut originals = Vec::new();
    for policy in ["nobody", "public"] {
        let original: Value = ctx
            .api
            .post_json(
                "/api/v1/statuses",
                Some(&ctx.alice_token),
                &json!({"status": "mine", "visibility": "public", "quote_approval_policy": policy}),
            )
            .await
            .json()
            .await
            .unwrap();
        let original_id: i64 = original["id"].as_str().unwrap().parse().unwrap();
        let quote = bob_quotes(&ctx, original_id, "public").await;
        quotes.push(quote["id"].as_str().unwrap().parse::<i64>().unwrap());
        originals.push(original_id);
    }
    let creates = queued_for(&ctx, "Create", &format!("{nina_uri}/inbox")).await;
    let stamped = creates
        .iter()
        .filter(|c| c["object"].get("quoteAuthorization").is_some())
        .count();
    assert_eq!((creates.len(), stamped), (2, 1), "{creates:?}");
    let notifications: Vec<Value> = ctx
        .api
        .get(
            "/api/v1/notifications?types[]=quote",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(notifications.len(), 2);

    let resp = ctx
        .api
        .post_json(
            &format!("/api/v1/accounts/{bob_id}/block"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    for (quote, original) in quotes.iter().zip(&originals) {
        for token in [Some(&ctx.bob_token), Some(&carol_token), None] {
            let status: Value = ctx
                .api
                .get(
                    &format!("/api/v1/statuses/{quote}"),
                    token.map(|t| t.as_str()),
                )
                .await
                .json()
                .await
                .unwrap();
            assert_eq!(status["quote"]["state"], "accepted", "{status}");
            assert_eq!(
                status["quote"]["quoted_status"]["id"].as_str(),
                Some(original.to_string().as_str())
            );
        }
    }
    let again = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({"status": "again", "quoted_status_id": originals[1].to_string(), "visibility": "public"}),
        )
        .await;
    assert_eq!(again.status(), StatusCode::NOT_FOUND);
}

/// A remote followers-only post that quotes with no stamp is embedded for its
/// followers here, which is how one eunha shows another's unasked quotes. The
/// local author quoted is told nothing, and cannot see it.
#[tokio::test]
async fn test_a_remote_followers_only_quote_needs_no_stamp() {
    let r = Requested::new("quote-unasked-inbound").await;
    let bob_id: i64 = r.ctx.bob_id.parse().unwrap();
    let carol_id: i64 = sqlx::query_scalar("SELECT id FROM accounts WHERE uri = $1")
        .bind(&r.carol_uri)
        .fetch_one(&r.ctx.db)
        .await
        .unwrap();
    let followers = format!("{}/followers", r.carol_uri);
    sqlx::query("UPDATE accounts SET followers_url = $2 WHERE id = $1")
        .bind(carol_id)
        .bind(&followers)
        .execute(&r.ctx.db)
        .await
        .unwrap();
    follow(&r.ctx, bob_id, carol_id).await;
    let mut create = r.create(1);
    for part in ["/to", "/object/to"] {
        *create.pointer_mut(part).unwrap() = json!([followers]);
    }
    for part in ["/cc", "/object/cc"] {
        *create.pointer_mut(part).unwrap() = json!([]);
    }
    r.send(&create).await;
    let quoting = r.status(1).await;
    assert_eq!(quote_state(&r.ctx, quoting).await, 0);
    let seen = shown_to(&r.ctx, &r.ctx.bob_token, quoting).await;
    assert_eq!(seen["quote"]["state"], "accepted", "{seen}");
    assert!(seen["quote"]["quoted_status"].is_object());

    let resp = r
        .ctx
        .api
        .get(
            &format!("/api/v1/statuses/{quoting}"),
            Some(&r.ctx.alice_token),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    let notified: i64 =
        sqlx::query_scalar("SELECT count(*) FROM notifications WHERE account_id = $1")
            .bind(r.alice_id)
            .fetch_one(&r.ctx.db)
            .await
            .unwrap();
    assert_eq!(notified, 0);
}

/// A followers-only post reaches followers alone, though it names others: the
/// `followers-only-posts-followers-alone` divergence. Each way another member
/// or server could come by it is tried, the silent mention an old quote left
/// among them.
#[tokio::test]
async fn test_a_followers_only_post_never_reaches_who_does_not_follow() {
    let ctx = TestContext::new("private-followers-alone").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    let bob_id: i64 = ctx.bob_id.parse().unwrap();
    give_key(&ctx, bob_id).await;
    // On one server, olga follows bob and nina does not; on another, no one.
    let (nina_id, nina_uri, _) = seed_remote_with_key(&ctx, "nina", "shared.invalid").await;
    let (olga_id, olga_uri, _) = seed_remote_with_key(&ctx, "olga", "shared.invalid").await;
    let (_, remy_uri, _) = seed_remote_with_key(&ctx, "remy", "remy.invalid").await;
    follow(&ctx, olga_id, bob_id).await;
    let post: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &json!({
                "status": "@alice @nina@shared.invalid @remy@remy.invalid zanzibar",
                "visibility": "private",
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    let id = post["id"].as_str().unwrap().to_owned();
    let post_id: i64 = id.parse().unwrap();
    assert_eq!(mentions(&ctx, post_id).await, 3);
    let edit = ctx
        .api
        .put_json(
            &format!("/api/v1/statuses/{id}"),
            Some(&ctx.bob_token),
            &json!({"status": "@alice @nina@shared.invalid @remy@remy.invalid zanzibar again"}),
        )
        .await;
    assert_eq!(edit.status(), StatusCode::OK);

    // Other servers: only the one with a follower, which is not told of nina.
    for uri in [&remy_uri, &nina_uri] {
        for kind in ["Create", "Update"] {
            let sent = queued_for(&ctx, kind, &format!("{uri}/inbox")).await;
            assert!(sent.is_empty(), "{kind} to {uri}: {sent:?}");
        }
    }
    for kind in ["Create", "Update"] {
        let sent = queued_for(&ctx, kind, &format!("{olga_uri}/inbox")).await;
        assert_eq!(sent.len(), 1, "{kind}");
        for part in ["/to", "/cc", "/object/to", "/object/cc", "/object/tag"] {
            let part = sent[0]
                .pointer(part)
                .cloned()
                .unwrap_or_default()
                .to_string();
            assert!(!part.contains("nina") && !part.contains("remy"), "{part}");
            assert!(!part.contains("/users/alice"), "{part}");
        }
    }

    // Alice, by every way in.
    let empty = |path: String| {
        let (api, token) = (&ctx.api, &ctx.alice_token);
        async move {
            let body = api.get(&path, Some(token)).await.text().await.unwrap();
            assert!(!body.contains("zanzibar"), "{path}: {body}");
        }
    };
    let everywhere = || {
        [
            format!("/api/v1/statuses/{id}"),
            format!("/api/v1/statuses/{id}/context"),
            format!("/api/v1/statuses/{id}/history"),
            format!("/api/v1/statuses?id[]={id}"),
            format!("/api/v1/accounts/{bob_id}/statuses"),
            "/api/v1/notifications?include_filtered=true".to_owned(),
            "/api/v2/notifications?include_filtered=true".to_owned(),
            "/api/v1/notifications/requests".to_owned(),
            "/api/v1/timelines/home".to_owned(),
            "/api/v1/timelines/home?exclude_reblogs=true".to_owned(),
            "/api/v1/bookmarks".to_owned(),
            "/api/v1/favourites".to_owned(),
            "/api/v1/conversations".to_owned(),
            "/api/v2/search?q=zanzibar&type=statuses".to_owned(),
        ]
    };
    for path in everywhere() {
        empty(path).await;
    }
    let notified: i64 =
        sqlx::query_scalar("SELECT count(*) FROM notifications WHERE account_id = $1")
            .bind(alice_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(notified, 0);
    for action in ["favourite", "bookmark", "reblog"] {
        let resp = ctx
            .api
            .post_json(
                &format!("/api/v1/statuses/{id}/{action}"),
                Some(&ctx.alice_token),
                &json!({}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{action}");
    }
    // The silent mention an old quote made grants nothing either.
    sqlx::query("UPDATE mentions SET silent = true WHERE status_id = $1")
        .bind(post_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    empty(format!("/api/v1/statuses/{id}")).await;
    // Nor does having been quoted in it, the quote accepted.
    let original = ctx
        .api
        .post_status(&ctx.alice_token, "quote me", "public")
        .await;
    let original_id = original["id"].as_str().unwrap();
    sqlx::query(
        "INSERT INTO quotes (id, status_id, account_id, quoted_status_id, quoted_account_id, state, legacy, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 1, false, now(), now())",
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(post_id)
    .bind(bob_id)
    .bind(original_id.parse::<i64>().unwrap())
    .bind(alice_id)
    .execute(&ctx.db)
    .await
    .unwrap();
    empty(format!("/api/v1/statuses/{original_id}/quotes")).await;
    sqlx::query("UPDATE mentions SET silent = false WHERE status_id = $1")
        .bind(post_id)
        .execute(&ctx.db)
        .await
        .unwrap();

    // A follower sees it, and keeps nothing of it on ceasing to follow: not
    // what they bookmarked, nor a notification or a feed that holds it.
    follow(&ctx, alice_id, bob_id).await;
    let seen = shown_to(&ctx, &ctx.alice_token, post_id).await;
    assert!(seen["content"].as_str().unwrap().contains("zanzibar"));
    for action in ["favourite", "bookmark"] {
        let resp = ctx
            .api
            .post_json(
                &format!("/api/v1/statuses/{id}/{action}"),
                Some(&ctx.alice_token),
                &json!({}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::OK, "{action}");
    }
    let again = ctx
        .api
        .post_status(&ctx.bob_token, "@alice zanzibar once more", "private")
        .await;
    assert!(again["id"].is_string());
    let heard: String = ctx
        .api
        .get("/api/v1/notifications", Some(&ctx.alice_token))
        .await
        .text()
        .await
        .unwrap();
    assert!(heard.contains("zanzibar"), "{heard}");
    sqlx::query("DELETE FROM follows WHERE account_id = $1 AND target_account_id = $2")
        .bind(alice_id)
        .bind(bob_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    for path in everywhere() {
        empty(path).await;
    }
    let _ = nina_id;
}
