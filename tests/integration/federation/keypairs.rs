//! Local signing keys, in both the places Mastodon has kept them.
//!
//! Mastodon 4.7.0 moved them from `accounts.private_key` into the `keypairs`
//! table, encrypted at rest. eunha has to read either, move one to the other,
//! and leave rows a Mastodon pointed at the same database could still use.

use eunha::federation::keypair;

use crate::helpers::TestContext;

/// A database from before Mastodon 5.0: the column back, and a key in it.
async fn seed_legacy_key(ctx: &TestContext, account_id: i64) -> String {
    let (private_key, public_key) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    sqlx::query("ALTER TABLE public.accounts ADD COLUMN private_key text")
        .execute(&ctx.db)
        .await
        .unwrap();
    sqlx::query("DELETE FROM keypairs WHERE account_id = $1")
        .bind(account_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    sqlx::query("UPDATE public.accounts SET private_key = $2, public_key = $3 WHERE id = $1")
        .bind(account_id)
        .bind(&private_key)
        .bind(&public_key)
        .execute(&ctx.db)
        .await
        .unwrap();
    private_key
}

/// Upstream's `migrate_local_account_keypairs`, which `eunha migrate` runs before
/// the column goes: the key moves, the old columns are emptied, and what lands
/// in `keypairs` is encrypted rather than a PEM.
#[tokio::test]
async fn test_migrate_moves_local_keys_and_encrypts_them() {
    let ctx = TestContext::new("kp-migrate").await;
    let account_id: i64 = ctx.alice_id.parse().unwrap();
    let private_key = seed_legacy_key(&ctx, account_id).await;

    let moved = keypair::move_legacy_keys(&ctx.db, ctx.state.encryptor.as_ref())
        .await
        .unwrap();
    assert_eq!(moved, 1);

    let stored = sqlx::query!(
        "SELECT private_key, public_key, local_fragment, type FROM keypairs WHERE account_id = $1",
        account_id,
    )
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    let sealed = stored.private_key.unwrap();
    assert!(
        !sealed.contains("PRIVATE KEY"),
        "the private key should not be stored in the clear"
    );
    assert!(
        sealed.contains("\"p\":") && sealed.contains("\"iv\":"),
        "expected a Rails encrypted message, got {sealed}"
    );
    assert_eq!(stored.local_fragment.as_deref(), Some("#main-key"));
    assert_eq!(stored.r#type, 0, "RSA");

    let legacy: (Option<String>, String) =
        sqlx::query_as("SELECT private_key, public_key FROM public.accounts WHERE id = $1")
            .bind(account_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(legacy, (None, String::new()));

    // The key still comes back, and it is the same one.
    let loaded = keypair::signing_key(&ctx.state, account_id).await.unwrap();
    assert_eq!(loaded.private_key, private_key);

    // Running twice moves nothing the second time.
    let moved = keypair::move_legacy_keys(&ctx.db, ctx.state.encryptor.as_ref())
        .await
        .unwrap();
    assert_eq!(moved, 0);
}

/// Dropping the column loses whatever key is still in it, and a private key
/// cannot be got back. Without secrets to encrypt it with, the move refuses and
/// leaves it alone.
#[tokio::test]
async fn test_a_key_with_nothing_to_encrypt_it_is_not_given_up() {
    let ctx = TestContext::new("kp-no-secrets").await;
    let account_id: i64 = ctx.alice_id.parse().unwrap();
    let private_key = seed_legacy_key(&ctx, account_id).await;

    let error = keypair::move_legacy_keys(&ctx.db, None).await.unwrap_err();
    assert!(error.to_string().contains("active_record_encryption"));

    let kept: Option<String> =
        sqlx::query_scalar("SELECT private_key FROM public.accounts WHERE id = $1")
            .bind(account_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(kept.as_deref(), Some(private_key.as_str()));
}

/// With the column gone, as on any migrated database, there is nothing to do.
#[tokio::test]
async fn test_move_does_nothing_once_the_column_is_gone() {
    let ctx = TestContext::new("kp-no-column").await;
    assert_eq!(keypair::move_legacy_keys(&ctx.db, None).await.unwrap(), 0);
}

/// A revoked key is not offered for signing, matching the model's `usable`
/// scope, and the account falls back to whatever else it has.
#[tokio::test]
async fn test_revoked_keypair_is_not_used() {
    let ctx = TestContext::new("kp-revoked").await;
    let account_id: i64 = ctx.alice_id.parse().unwrap();
    seed_legacy_key(&ctx, account_id).await;
    keypair::move_legacy_keys(&ctx.db, ctx.state.encryptor.as_ref())
        .await
        .unwrap();

    sqlx::query!(
        "UPDATE keypairs SET revoked = true WHERE account_id = $1",
        account_id,
    )
    .execute(&ctx.db)
    .await
    .unwrap();

    assert!(!keypair::has_signing_key(&ctx.state, account_id)
        .await
        .unwrap());
    assert!(keypair::signing_key(&ctx.state, account_id).await.is_err());
}

/// The actor document advertises the public key from wherever it lives, so a
/// remote server can still verify what this one signs.
#[tokio::test]
async fn test_actor_document_serves_the_moved_public_key() {
    let ctx = TestContext::new("kp-actor").await;
    let account_id: i64 = ctx.alice_id.parse().unwrap();
    seed_legacy_key(&ctx, account_id).await;
    let public_key = keypair::public_key(&ctx.state, account_id)
        .await
        .unwrap()
        .unwrap();

    keypair::move_legacy_keys(&ctx.db, ctx.state.encryptor.as_ref())
        .await
        .unwrap();

    let resp = ctx
        .api
        .ap_get(&format!("/ap/users/{account_id}"), None)
        .await;
    let actor: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(
        actor["publicKey"]["publicKeyPem"].as_str(),
        Some(public_key.as_str()),
        "the actor document lost its key when it moved"
    );
}

/// The keys an instance runs with are checked against a sample of what the
/// database holds, so that keys from somewhere other than its Mastodon are
/// found when it starts, not by members whose TOTP stops working.
#[tokio::test]
async fn test_encryption_keys_are_checked_against_what_the_database_holds() {
    use eunha::crypto::{encryption_keys, rails_encryption::Encryptor};

    let ctx = TestContext::new("kp-key-check").await;
    let encryptor = ctx.state.encryptor.clone().unwrap();
    let account_id: i64 = ctx.alice_id.parse().unwrap();
    let (private_key, public_key) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    keypair::store_local(&ctx.state, account_id, &private_key, &public_key)
        .await
        .unwrap();
    // TOTP set up under the instance's own keys.
    sqlx::query("UPDATE users SET otp_secret = $2 WHERE account_id = $1")
        .bind(account_id)
        .bind(
            encryptor
                .encrypt("IHUBLWKL7QCXUFA5ESRZYSV3YDUS2HPSDTY3TSBTFRSMZAKJEHLQ")
                .unwrap(),
        )
        .execute(&ctx.db)
        .await
        .unwrap();

    let checks = encryption_keys::check(&ctx.db, &encryptor).await.unwrap();
    assert!(
        checks
            .iter()
            .all(|check| check.checked > 0 && check.failed == 0),
        "{checks:?}"
    );
    assert!(encryption_keys::check_and_report(&ctx.db, &encryptor)
        .await
        .is_empty());

    // The same database under keys it was never sealed with.
    let other = Encryptor::new("not-this-instances-primary-key", "nor-its-salt");
    let checks = encryption_keys::check(&ctx.db, &other).await.unwrap();
    for check in &checks {
        assert_eq!(check.failed, check.checked, "{check:?}");
    }
    let problems = encryption_keys::check_and_report(&ctx.db, &other).await;
    assert_eq!(problems.len(), 2, "{problems:?}");
    assert!(problems.iter().any(|p| p.contains("`users.otp_secret`")));
    assert!(problems
        .iter()
        .any(|p| p.contains("`keypairs.private_key`")));
}
