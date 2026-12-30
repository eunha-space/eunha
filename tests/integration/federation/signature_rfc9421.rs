//! RFC 9421 HTTP Message Signatures on what arrives.
//!
//! A peer that has moved on from the cavage draft still reaches this
//! instance. Sending in the other scheme when a peer refuses the first is
//! Ojak's, and tested there.

use serde_json::json;

/// An inbound activity signed with RFC 9421 is accepted, so a peer that has
/// stopped sending cavage signatures can still reach this instance.
#[tokio::test]
async fn test_inbound_rfc9421_activity_is_accepted() {
    use crate::helpers::TestContext;

    let ctx = TestContext::new("rfc9421-in").await;
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let uri = "https://remote.invalid/users/kim";
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key, inbox_url, outbox_url, protocol, created_at, updated_at)
           VALUES ($1, 'kim', 'remote.invalid', 'Kim', '', $2, $2, $3, $2 || '/inbox', $2 || '/outbox', 1, now(), now())"#,
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(uri)
    .bind(&pub_pem)
    .execute(&ctx.db)
    .await
    .unwrap();

    let activity = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{uri}#update-1"),
        "type": "Update",
        "actor": uri,
        "object": {
            "id": uri,
            "type": "Person",
            "preferredUsername": "kim",
            "name": "Kim, updated",
            "inbox": format!("{uri}/inbox"),
        },
    });

    let resp = ctx
        .api
        .post_signed_rfc9421("/inbox", &activity, &format!("{uri}#main-key"), &priv_pem)
        .await;
    assert!(
        resp.status().is_success(),
        "an RFC 9421 signed activity should be accepted, got {}",
        resp.status()
    );

    let display_name: String =
        sqlx::query_scalar("SELECT display_name FROM accounts WHERE uri = $1")
            .bind(uri)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(display_name, "Kim, updated");
}

/// A body swapped after signing is rejected: the signature covers the digest,
/// and the digest covers the body.
#[tokio::test]
async fn test_inbound_rfc9421_rejects_a_swapped_body() {
    use crate::helpers::TestContext;

    let ctx = TestContext::new("rfc9421-swap").await;
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let uri = "https://remote.invalid/users/lee";
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key, inbox_url, outbox_url, protocol, created_at, updated_at)
           VALUES ($1, 'lee', 'remote.invalid', 'Lee', '', $2, $2, $3, $2 || '/inbox', $2 || '/outbox', 1, now(), now())"#,
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(uri)
    .bind(&pub_pem)
    .execute(&ctx.db)
    .await
    .unwrap();

    let signed_body = json!({"id": format!("{uri}#u"), "type": "Update", "actor": uri,
                             "object": {"id": uri, "type": "Person", "name": "signed"}});
    let signed = ojak::sig::rfc9421::sign_request(
        "post",
        &format!("https://{}/inbox", ctx.api.host),
        Some(&serde_json::to_vec(&signed_body).unwrap()),
        &format!("{uri}#main-key"),
        &ojak::sig::rfc9421::SigningKey::RsaPem(&priv_pem),
        chrono::Utc::now().timestamp(),
    )
    .unwrap();

    let swapped = json!({"id": format!("{uri}#u"), "type": "Update", "actor": uri,
                         "object": {"id": uri, "type": "Person", "name": "swapped"}});
    let resp = ctx
        .api
        .http
        .post(ctx.api.url("/inbox"))
        .header("host", &ctx.api.host)
        .header("signature-input", signed.signature_input)
        .header("signature", signed.signature)
        .header("content-digest", signed.content_digest.unwrap())
        .header("content-type", "application/activity+json")
        .body(serde_json::to_vec(&swapped).unwrap())
        .send()
        .await
        .unwrap();

    assert_eq!(
        resp.status().as_u16(),
        401,
        "a body the signature does not cover must be rejected"
    );
}

/// A remote account's Ed25519 key, stored from its actor's `assertionMethod`,
/// verifies what it signs: RFC 9421 requests, and activities with an
/// integrity proof. Nothing is fetched for it, since `remote.invalid` is
/// nowhere. A revoked one verifies nothing.
#[tokio::test]
async fn test_a_stored_ed25519_key_verifies_without_a_fetch() {
    use crate::helpers::TestContext;
    use ojak::sig::integrity;

    let ctx = TestContext::new("ed25519-known").await;
    let pem = integrity::generate_ed25519_key(&mut rand::rand_core::UnwrapErr(rand::rngs::SysRng))
        .unwrap();
    let (seed, public) = integrity::parse_ed25519_key(&pem).unwrap();
    let uri = "https://remote.invalid/users/ed";
    let key_id = format!("{uri}#ed25519-key");
    let account_id = eunha::db::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key, inbox_url, outbox_url, protocol, created_at, updated_at)
           VALUES ($1, 'ed', 'remote.invalid', 'Ed', '', $2, $2, '', $2 || '/inbox', $2 || '/outbox', 1, now(), now())"#,
    )
    .bind(account_id)
    .bind(uri)
    .execute(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO keypairs (id, account_id, uri, type, public_key, created_at, updated_at)
         VALUES ($1, $2, $3, 1, $4, now(), now())",
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(account_id)
    .bind(&key_id)
    .bind(eunha::fasp::keys::public_key_to_pem(&public))
    .execute(&ctx.db)
    .await
    .unwrap();

    let update = |name: &str| {
        json!({
            "@context": [
                "https://www.w3.org/ns/activitystreams",
                "https://w3id.org/security/data-integrity/v1",
            ],
            "id": format!("{uri}#{name}"),
            "type": "Update",
            "actor": uri,
            "object": {
                "id": uri,
                "type": "Person",
                "preferredUsername": "ed",
                "name": name,
                "inbox": format!("{uri}/inbox"),
                "assertionMethod": [{
                    "id": key_id,
                    "type": "Multikey",
                    "controller": uri,
                    "publicKeyMultibase": integrity::encode_ed25519_multikey(&public),
                }],
            },
        })
    };
    let sign = |activity: &serde_json::Value| {
        ojak::sig::rfc9421::sign_request(
            "post",
            &format!("https://{}/inbox", ctx.api.host),
            Some(&serde_json::to_vec(activity).unwrap()),
            &key_id,
            &ojak::sig::rfc9421::SigningKey::Ed25519(&seed),
            chrono::Utc::now().timestamp(),
        )
        .unwrap()
    };
    let post = async |activity: &serde_json::Value, signed: bool| {
        let mut request = ctx
            .api
            .http
            .post(format!("{}/inbox", ctx.api.base_url))
            .header("host", &ctx.api.host)
            .header("content-type", "application/activity+json");
        if signed {
            let signed = sign(activity);
            request = request
                .header("signature-input", signed.signature_input)
                .header("signature", signed.signature)
                .header("content-digest", signed.content_digest.unwrap());
        }
        let body = serde_json::to_vec(activity).unwrap();
        let answer = request.body(body).send().await.unwrap();
        (answer.status().as_u16(), answer.text().await.unwrap())
    };
    let name = async || -> String {
        sqlx::query_scalar("SELECT display_name FROM accounts WHERE id = $1")
            .bind(account_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap()
    };

    let (status, why) = post(&update("signed"), true).await;
    assert_eq!(status, 202, "{why}");
    assert_eq!(name().await, "signed");

    let proven = |activity: serde_json::Value| {
        integrity::sign_object_integrity_proof(
            &activity,
            &key_id,
            &seed,
            chrono::Utc::now().timestamp(),
        )
        .unwrap()
    };
    let (status, why) = post(&proven(update("proven")), false).await;
    assert_eq!(status, 202, "{why}");
    assert_eq!(name().await, "proven");

    sqlx::query("UPDATE keypairs SET revoked = true WHERE account_id = $1")
        .bind(account_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    assert_eq!(post(&update("revoked"), true).await.0, 401);
    assert_eq!(name().await, "proven");
}
