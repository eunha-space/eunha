//! Signing in through an OpenID Connect provider (api::account::oidc),
//! against a provider served here.

use std::sync::{Arc, Mutex};

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode as AxumStatus},
    response::IntoResponse,
    routing::{get, post},
    Form, Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine as _};
use reqwest::StatusCode;
use rsa::{pkcs8::DecodePrivateKey as _, traits::PublicKeyParts as _};
use sha2::Digest as _;

use crate::helpers::TestContext;

const CLIENT_ID: &str = "eunha-client";
const CLIENT_SECRET: &str = "the-secret";

/// What the provider knows: who signs in next, and the request in flight.
#[derive(Default)]
struct Provider {
    issuer: String,
    /// The user info claims of whoever signs in.
    claims: serde_json::Value,
    nonce: String,
    challenge: String,
    /// The key ID tokens are signed with, the only one the keys list.
    kid: String,
    key: Option<rsa::RsaPrivateKey>,
    /// How many times the keys were fetched.
    jwks_fetches: usize,
}

type Shared = Arc<Mutex<Provider>>;

struct FakeProvider {
    issuer: String,
    shared: Shared,
}

fn new_key() -> rsa::RsaPrivateKey {
    let (pem, _) = ojak::sig::signature::generate_rsa_keypair(&mut rand::rand_core::UnwrapErr(
        rand::rngs::SysRng,
    ))
    .unwrap();
    rsa::RsaPrivateKey::from_pkcs8_pem(&pem).unwrap()
}

impl FakeProvider {
    /// Sign with a new key from now on, and list only it.
    fn rotate(&self, kid: &str) {
        let mut shared = self.shared.lock().unwrap();
        shared.kid = kid.to_owned();
        shared.key = Some(new_key());
    }

    fn jwks_fetches(&self) -> usize {
        self.shared.lock().unwrap().jwks_fetches
    }
}

fn jwt(key: &rsa::RsaPrivateKey, kid: &str, claims: &serde_json::Value) -> String {
    use rsa::signature::{SignatureEncoding as _, Signer as _};
    let header = B64.encode(
        serde_json::to_vec(&serde_json::json!({ "alg": "RS256", "typ": "JWT", "kid": kid }))
            .unwrap(),
    );
    let payload = B64.encode(serde_json::to_vec(claims).unwrap());
    let input = format!("{header}.{payload}");
    let signer = rsa::pkcs1v15::SigningKey::<sha2::Sha256>::new(key.clone());
    format!(
        "{input}.{}",
        B64.encode(signer.sign(input.as_bytes()).to_bytes())
    )
}

async fn spawn_provider() -> FakeProvider {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let issuer = format!("http://{}", listener.local_addr().unwrap());
    let shared: Shared = Arc::new(Mutex::new(Provider {
        issuer: issuer.clone(),
        kid: "k1".into(),
        key: Some(new_key()),
        ..Default::default()
    }));

    let app = Router::new()
        .route(
            "/.well-known/openid-configuration",
            get(|State(shared): State<Shared>| async move {
                let issuer = shared.lock().unwrap().issuer.clone();
                Json(serde_json::json!({
                    "issuer": issuer,
                    "authorization_endpoint": format!("{issuer}/authorize"),
                    "token_endpoint": format!("{issuer}/token"),
                    "userinfo_endpoint": format!("{issuer}/userinfo"),
                    "jwks_uri": format!("{issuer}/jwks"),
                    "response_types_supported": ["code"],
                    "subject_types_supported": ["public"],
                    "id_token_signing_alg_values_supported": ["RS256"],
                }))
            }),
        )
        .route(
            "/jwks",
            get(|State(shared): State<Shared>| async move {
                let mut provider = shared.lock().unwrap();
                provider.jwks_fetches += 1;
                let public = rsa::RsaPublicKey::from(provider.key.as_ref().unwrap());
                Json(serde_json::json!({ "keys": [{
                    "kty": "RSA", "use": "sig", "alg": "RS256", "kid": provider.kid,
                    "n": B64.encode(public.n().to_bytes_be()),
                    "e": B64.encode(public.e().to_bytes_be()),
                }]}))
            }),
        )
        .route(
            "/token",
            post(
                move |State(shared): State<Shared>,
                      headers: HeaderMap,
                      Form(form): Form<std::collections::HashMap<String, String>>| {
                    async move {
                        let basic = format!(
                            "Basic {}",
                            base64::engine::general_purpose::STANDARD
                                .encode(format!("{CLIENT_ID}:{CLIENT_SECRET}"))
                        );
                        if headers.get("authorization").and_then(|v| v.to_str().ok())
                            != Some(basic.as_str())
                        {
                            return (AxumStatus::UNAUTHORIZED, "client").into_response();
                        }
                        let provider = shared.lock().unwrap();
                        let verifier = form.get("code_verifier").cloned().unwrap_or_default();
                        let challenge = B64.encode(sha2::Sha256::digest(verifier.as_bytes()));
                        if form.get("code").map(String::as_str) != Some("the-code")
                            || challenge != provider.challenge
                        {
                            return (
                                AxumStatus::BAD_REQUEST,
                                Json(serde_json::json!({
                                    "error": "invalid_grant"
                                })),
                            )
                                .into_response();
                        }
                        let now = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap()
                            .as_secs();
                        let id_token = jwt(
                            provider.key.as_ref().unwrap(),
                            &provider.kid,
                            &serde_json::json!({
                                "iss": provider.issuer,
                                "aud": CLIENT_ID,
                                "sub": provider.claims["sub"],
                                "iat": now,
                                "exp": now + 300,
                                "nonce": provider.nonce,
                            }),
                        );
                        Json(serde_json::json!({
                            "access_token": "the-access-token",
                            "token_type": "Bearer",
                            "expires_in": 3600,
                            "id_token": id_token,
                        }))
                        .into_response()
                    }
                },
            ),
        )
        .route(
            "/userinfo",
            get(
                |State(shared): State<Shared>, headers: HeaderMap| async move {
                    if headers.get("authorization").and_then(|v| v.to_str().ok())
                        != Some("Bearer the-access-token")
                    {
                        return AxumStatus::UNAUTHORIZED.into_response();
                    }
                    Json(shared.lock().unwrap().claims.clone()).into_response()
                },
            ),
        )
        .with_state(shared.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    FakeProvider { issuer, shared }
}

async fn context(label: &str, provider: &FakeProvider, only: bool) -> TestContext {
    let issuer = provider.issuer.clone();
    TestContext::with_instance_config(label, move |instance| {
        instance.oidc = eunha::config::OidcConfig {
            enabled: true,
            display_name: Some("Naru".into()),
            issuer,
            client_id: CLIENT_ID.into(),
            client_secret: CLIENT_SECRET.into(),
            username_claim: Some("preferred_username".into()),
            only,
            one_click: only,
            ..Default::default()
        };
    })
    .await
}

/// One sign-in through the provider as `claims`: the start, the provider's
/// answer, and the callback's response.
async fn sign_in(
    ctx: &TestContext,
    provider: &FakeProvider,
    claims: serde_json::Value,
) -> reqwest::Response {
    sign_in_from(ctx, provider, claims, Some("/settings/profile")).await
}

/// `sign_in`, started with `return_to`, or with none.
async fn sign_in_from(
    ctx: &TestContext,
    provider: &FakeProvider,
    claims: serde_json::Value,
    return_to: Option<&str>,
) -> reqwest::Response {
    sign_in_with(ctx, provider, claims, return_to, None, None).await
}

/// `sign_in_from`, with the `account_session` cookie of a browser signed in
/// here sent when the sign-in starts and when it comes back.
async fn sign_in_with(
    ctx: &TestContext,
    provider: &FakeProvider,
    claims: serde_json::Value,
    return_to: Option<&str>,
    start_session: Option<&str>,
    callback_session: Option<&str>,
) -> reqwest::Response {
    provider.shared.lock().unwrap().claims = claims;
    let form: Vec<(&str, &str)> = return_to.map(|to| ("return_to", to)).into_iter().collect();
    let mut start = ctx
        .api
        .http
        .post(ctx.api.url("/auth/auth/openid_connect"))
        .header("host", &ctx.api.host)
        .form(&form);
    if let Some(session) = start_session {
        start = start.header("cookie", session);
    }
    let started = start.send().await.unwrap();
    assert_eq!(started.status(), StatusCode::FOUND);
    let cookie = started
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find(|v| v.starts_with("oidc_state="))
        .map(|v| v.split(';').next().unwrap().to_owned())
        .expect("a state cookie");
    let location = url::Url::parse(started.headers()["location"].to_str().unwrap()).unwrap();
    assert!(location
        .as_str()
        .starts_with(&format!("{}/authorize?", provider.issuer)));
    let query: std::collections::HashMap<_, _> = location.query_pairs().into_owned().collect();
    assert_eq!(query["client_id"], CLIENT_ID);
    assert_eq!(query["code_challenge_method"], "S256");
    assert!(query["scope"].split(' ').any(|s| s == "openid"));
    {
        let mut shared = provider.shared.lock().unwrap();
        shared.nonce = query["nonce"].clone();
        shared.challenge = query["code_challenge"].clone();
    }
    ctx.api
        .http
        .get(ctx.api.url(&format!(
            "/auth/auth/openid_connect/callback?code=the-code&state={}",
            urlencoding::encode(&query["state"])
        )))
        .header("host", &ctx.api.host)
        .header("accept-language", "ko-KR,ko;q=0.9,en;q=0.8")
        .header(
            "cookie",
            match callback_session {
                Some(session) => format!("{cookie}; {session}"),
                None => cookie,
            },
        )
        .send()
        .await
        .unwrap()
}

/// Mail is in `users.locale`, which a sign-up through the provider takes from
/// the browser, and a sign-in fills in where there is none.
#[tokio::test]
async fn test_signing_in_keeps_the_browsers_language() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-locale", &provider, true).await;
    let claims = serde_json::json!({
        "sub": "0190f3a2-uuid",
        "preferred_username": "my-site",
        "email": "me@example.com",
        "email_verified": true,
    });
    for (saved, kept) in [(None, "ko"), (Some(""), "ko"), (Some("en"), "en")] {
        if let Some(saved) = saved {
            sqlx::query("UPDATE users SET locale = $1 WHERE email = 'me@example.com'")
                .bind(saved)
                .execute(&ctx.db)
                .await
                .unwrap();
        }
        let response = sign_in(&ctx, &provider, claims.clone()).await;
        assert_eq!(response.status(), StatusCode::FOUND);
        let locale: Option<String> =
            sqlx::query_scalar("SELECT locale FROM users WHERE email = 'me@example.com'")
                .fetch_one(&ctx.db)
                .await
                .unwrap();
        assert_eq!(locale.as_deref(), Some(kept), "with {saved:?} saved");
    }
}

#[tokio::test]
async fn test_signing_in_makes_links_and_renames_an_account() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-sign-in", &provider, false).await;

    let first = sign_in(
        &ctx,
        &provider,
        serde_json::json!({
            "sub": "0190f3a2-uuid",
            "preferred_username": "my-site",
            "name": "My Site",
            "email": "me@example.com",
            "email_verified": true,
        }),
    )
    .await;
    assert_eq!(
        first.status(),
        StatusCode::FOUND,
        "{:?}",
        first.text().await
    );
    assert_eq!(first.headers()["location"], "/settings/profile");
    assert!(crate::helpers::session_cookie_of(&first).is_some());

    let (account_id, display_name, confirmed): (i64, String, bool) = sqlx::query_as(
        "SELECT a.id, a.display_name, u.confirmed_at IS NOT NULL
         FROM accounts a JOIN users u ON u.account_id = a.id
         JOIN identities i ON i.user_id = u.id
         WHERE i.provider = 'openid_connect' AND i.uid = '0190f3a2-uuid'
           AND a.username = 'my-site' AND u.email = 'me@example.com'",
    )
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(display_name, "My Site");
    assert!(confirmed);
    let logins: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM login_activities
         WHERE authentication_method = 'omniauth' AND provider = 'openid_connect' AND success",
    )
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(logins, 1);

    // The provider renamed the person: the account follows, by its link.
    // Its display name, the person's own once the account is made, is not
    // taken from the provider again, whatever `name` says now.
    let again = sign_in(
        &ctx,
        &provider,
        serde_json::json!({
            "sub": "0190f3a2-uuid",
            "preferred_username": "new-name",
            "name": "A Site Retitled",
            "email": "me@example.com",
            "email_verified": true,
        }),
    )
    .await;
    assert_eq!(again.status(), StatusCode::FOUND);
    let (username, url, display_name): (String, String, String) =
        sqlx::query_as("SELECT username, url, display_name FROM accounts WHERE id = $1")
            .bind(account_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(username, "new-name");
    assert!(url.ends_with("/@new-name"), "{url}");
    assert_eq!(display_name, "My Site");

    // A name someone here has is no account, never a suffixed one.
    let taken = sign_in(
        &ctx,
        &provider,
        serde_json::json!({
            "sub": "someone-else",
            "preferred_username": "alice",
            "email": "other@example.com",
            "email_verified": true,
        }),
    )
    .await;
    assert_eq!(taken.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let made: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identities WHERE uid = 'someone-else'")
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(made, 0);
}

/// A provider that frees the name of an account it deletes can give it to a
/// new one: the account deleted here gives up its name and address, once its
/// deletion is done.
#[tokio::test]
async fn test_a_deleted_account_gives_up_its_username_and_address() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-reused", &provider, false).await;
    crate::helpers::make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let claims = |sub: &str| {
        serde_json::json!({
            "sub": sub,
            "preferred_username": "my-site",
            "email": "me@example.com",
            "email_verified": true,
        })
    };
    let account_of = async |sub: &str| -> Option<i64> {
        sqlx::query_scalar(
            "SELECT u.account_id FROM identities i JOIN users u ON u.id = i.user_id
             WHERE i.uid = $1",
        )
        .bind(sub)
        .fetch_optional(&ctx.db)
        .await
        .unwrap()
    };

    let first = sign_in(&ctx, &provider, claims("first")).await;
    assert_eq!(first.status(), StatusCode::FOUND);
    let old = account_of("first").await.unwrap();

    // A live account keeps its name, and so does one only suspended.
    let live = sign_in(&ctx, &provider, claims("second")).await;
    assert_eq!(live.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let suspended = ctx
        .api
        .post_json(
            &format!("/api/v1/admin/accounts/{old}/action"),
            Some(&ctx.alice_token),
            &serde_json::json!({ "type": "suspend" }),
        )
        .await;
    assert_eq!(suspended.status(), StatusCode::OK);
    let held = sign_in(&ctx, &provider, claims("second")).await;
    assert_eq!(held.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let deleted = ctx
        .api
        .http
        .delete(ctx.api.url(&format!("/api/v1/admin/accounts/{old}")))
        .header("host", &ctx.api.host)
        .bearer_auth(&ctx.alice_token)
        .send()
        .await
        .unwrap();
    assert_eq!(deleted.status(), StatusCode::OK);

    let second = sign_in(&ctx, &provider, claims("second")).await;
    assert_eq!(second.status(), StatusCode::FOUND);
    let new = account_of("second").await.unwrap();
    assert_ne!(new, old);
    let names: Vec<(i64, String, String, bool)> = sqlx::query_as(
        "SELECT a.id, a.username, u.email, a.suspended_at IS NOT NULL
         FROM accounts a JOIN users u ON u.account_id = a.id
         WHERE a.id = ANY($1) ORDER BY a.id = $2",
    )
    .bind(vec![old, new])
    .bind(new)
    .fetch_all(&ctx.db)
    .await
    .unwrap();
    assert_eq!(
        names,
        [
            (
                old,
                format!("deleted_{old}"),
                format!("deleted-{old}@deleted.invalid"),
                true
            ),
            (new, "my-site".into(), "me@example.com".into(), false),
        ]
    );
    let blocks: i64 = sqlx::query_scalar("SELECT count(*) FROM canonical_email_blocks")
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(blocks, 0);
    // The deleted account's identity is still refused.
    let first_again = sign_in(&ctx, &provider, claims("first")).await;
    assert_ne!(first_again.status(), StatusCode::FOUND);

    // One its owner deleted keeps only the name reserved, and gives it up too.
    sqlx::query("UPDATE accounts SET requested_deletion_at = now() WHERE id = $1")
        .bind(new)
        .execute(&ctx.db)
        .await
        .unwrap();
    sqlx::query("DELETE FROM users WHERE account_id = $1")
        .bind(new)
        .execute(&ctx.db)
        .await
        .unwrap();
    let third = sign_in(&ctx, &provider, claims("third")).await;
    assert_eq!(third.status(), StatusCode::FOUND);
    assert_ne!(account_of("third").await.unwrap(), new);
}

/// `DELETE /api/v1/admin/accounts/:id` with `release` keeps neither the
/// username nor the address, and gives up what an earlier deletion kept.
#[tokio::test]
async fn test_a_deletion_with_release_keeps_no_username_or_address() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-release", &provider, false).await;
    crate::helpers::make_admin(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    let delete = async |id: i64, query: &str| {
        ctx.api
            .http
            .delete(ctx.api.url(&format!("/api/v1/admin/accounts/{id}{query}")))
            .header("host", &ctx.api.host)
            .bearer_auth(&ctx.alice_token)
            .send()
            .await
            .unwrap()
            .status()
    };
    // The username, whether there is a user record, and the blocks on addresses.
    let kept = async |id: i64| -> (String, bool, i64) {
        sqlx::query_as(
            "SELECT username, EXISTS (SELECT 1 FROM users WHERE account_id = a.id),
                    (SELECT count(*) FROM canonical_email_blocks WHERE reference_account_id = a.id)
             FROM accounts a WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&ctx.db)
        .await
        .unwrap()
    };
    let mut ids = vec![];
    for name in ["leaver", "earlier"] {
        let claims = serde_json::json!({
            "sub": name,
            "preferred_username": name,
            "email": format!("{name}@example.com"),
            "email_verified": true,
        });
        let signed_in = sign_in(&ctx, &provider, claims).await;
        assert_eq!(signed_in.status(), StatusCode::FOUND);
        let user = linked_user(&ctx, name).await.unwrap();
        let id: i64 = sqlx::query_scalar("SELECT account_id FROM users WHERE id = $1")
            .bind(user)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
        // Not suspended: refused, and nothing is given up.
        assert_eq!(delete(id, "?release=true").await, StatusCode::FORBIDDEN);
        assert_eq!(kept(id).await, (name.into(), true, 0));
        let suspended = ctx
            .api
            .post_json(
                &format!("/api/v1/admin/accounts/{id}/action"),
                Some(&ctx.alice_token),
                &serde_json::json!({ "type": "suspend" }),
            )
            .await;
        assert_eq!(suspended.status(), StatusCode::OK);
        ids.push(id);
    }
    let [leaver, earlier] = ids[..] else {
        unreachable!()
    };

    assert_eq!(delete(leaver, "?release=true").await, StatusCode::OK);
    assert_eq!(kept(leaver).await, (format!("deleted_{leaver}"), false, 0));
    // Asked again, as when the answer was lost.
    assert_eq!(delete(leaver, "?release=true").await, StatusCode::OK);

    // Without it both stay, until they are asked for.
    assert_eq!(delete(earlier, "").await, StatusCode::OK);
    assert_eq!(kept(earlier).await, ("earlier".into(), true, 1));
    assert_eq!(delete(earlier, "").await, StatusCode::FORBIDDEN);
    // Still found by the username it keeps.
    let found = ctx
        .api
        .get(
            "/api/v1/accounts/lookup?acct=earlier",
            Some(&ctx.alice_token),
        )
        .await;
    assert_eq!(found.status(), StatusCode::OK);
    assert_eq!(delete(earlier, "?release=true").await, StatusCode::OK);
    assert_eq!(
        kept(earlier).await,
        (format!("deleted_{earlier}"), false, 0)
    );
}

/// The user an identity is linked to.
async fn linked_user(ctx: &TestContext, uid: &str) -> Option<i64> {
    sqlx::query_scalar(
        "SELECT user_id FROM identities WHERE provider = 'openid_connect' AND uid = $1",
    )
    .bind(uid)
    .fetch_optional(&ctx.db)
    .await
    .unwrap()
    .flatten()
}

#[tokio::test]
async fn test_a_signed_in_account_is_linked_to_the_provider() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-link", &provider, false).await;
    let (owner, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "owner", "owner@test.invalid").await;
    let owner_user = crate::helpers::user_id_for(&ctx.db, owner).await;
    let session =
        crate::helpers::account_session_cookie(&ctx.api, "owner@test.invalid", "testpassword123")
            .await;
    let claims = serde_json::json!({
        "sub": "owner-at-provider",
        "preferred_username": "owner",
        "email": "someone-else@example.com",
        "email_verified": true,
    });
    let users = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM users")
            .fetch_one(&ctx.db)
            .await
            .unwrap()
    };
    let before = users().await;

    // Signed in with a password, the owner signs in through the provider:
    // the identity joins the account, and no other account is made.
    let linking = sign_in_with(
        &ctx,
        &provider,
        claims.clone(),
        None,
        Some(&session),
        Some(&session),
    )
    .await;
    assert_eq!(
        linking.status(),
        StatusCode::FOUND,
        "{:?}",
        linking.text().await
    );
    assert_eq!(
        linked_user(&ctx, "owner-at-provider").await,
        Some(owner_user)
    );
    assert_eq!(users().await, before);

    // From then on the provider alone signs the owner in.
    let later = sign_in(&ctx, &provider, claims).await;
    assert_eq!(later.status(), StatusCode::FOUND);
    let session_user: i64 =
        sqlx::query_scalar("SELECT user_id FROM session_activations ORDER BY id DESC LIMIT 1")
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(session_user, owner_user);
}

#[tokio::test]
async fn test_a_sign_in_started_elsewhere_links_nothing() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-link-forged", &provider, false).await;
    let (owner, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "owner", "owner@test.invalid").await;
    let owner_user = crate::helpers::user_id_for(&ctx.db, owner).await;
    let session =
        crate::helpers::account_session_cookie(&ctx.api, "owner@test.invalid", "testpassword123")
            .await;

    // Started without the owner's session, as a form another site posts
    // starts it (`SameSite=Lax`): the identity makes its own account.
    let signed_in = sign_in_with(
        &ctx,
        &provider,
        serde_json::json!({
            "sub": "someone-at-provider",
            "preferred_username": "someone",
            "email": "someone@example.com",
            "email_verified": true,
        }),
        None,
        None,
        Some(&session),
    )
    .await;
    assert_eq!(signed_in.status(), StatusCode::FOUND);
    let linked = linked_user(&ctx, "someone-at-provider").await;
    assert!(linked.is_some());
    assert_ne!(linked, Some(owner_user));
}

async fn password_sign_in(ctx: &TestContext, email: &str) -> reqwest::Response {
    ctx.api
        .http
        .post(ctx.api.url("/account/login"))
        .header("host", &ctx.api.host)
        .form(&[("email", email), ("password", "testpassword123")])
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn test_only_takes_passwords_from_staff_alone() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-only-passwords", &provider, true).await;
    let (staff, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "staff", "staff@test.invalid").await;
    crate::helpers::make_admin(&ctx.db, staff).await;
    let (member, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "member", "member@test.invalid").await;
    let member_user = crate::helpers::user_id_for(&ctx.db, member).await;

    // The password form is there for staff to ask for, where `one_click`
    // otherwise goes straight to the provider.
    let page = ctx.api.get("/account/login?password=1", None).await;
    assert_eq!(page.status(), StatusCode::OK);
    assert!(page.text().await.unwrap().contains("name=\"password\""));

    // A member's right password signs nobody in: the provider decides.
    let refused = password_sign_in(&ctx, "member@test.invalid").await;
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(crate::helpers::session_cookie_of(&refused).is_none());
    assert!(refused.text().await.unwrap().contains("Only staff"));

    // Staff keep a way in while the provider is down.
    let staff_in = password_sign_in(&ctx, "staff@test.invalid").await;
    assert_eq!(staff_in.status(), StatusCode::SEE_OTHER);
    assert!(crate::helpers::session_cookie_of(&staff_in).is_some());

    // No reset is mailed to a member, and the answer is the same.
    for email in ["member@test.invalid", "staff@test.invalid"] {
        let asked = ctx
            .api
            .http
            .post(ctx.api.url("/auth/password"))
            .header("host", &ctx.api.host)
            .form(&[("email", email)])
            .send()
            .await
            .unwrap();
        assert_eq!(asked.status(), StatusCode::OK);
    }
    assert!(ctx
        .mail_to("staff@test.invalid", "Reset password instructions")
        .await
        .is_some());
    assert!(ctx.sent_to("member@test.invalid").is_empty());

    // Nor does a link mailed before `only` set a member's password.
    let token = "reset-token-before-only";
    sqlx::query(
        "UPDATE users SET reset_password_token = $1, reset_password_sent_at = now()
         WHERE id = $2",
    )
    .bind(hex::encode(sha2::Sha256::digest(token.as_bytes())))
    .bind(member_user)
    .execute(&ctx.db)
    .await
    .unwrap();
    let before: String = sqlx::query_scalar("SELECT encrypted_password FROM users WHERE id = $1")
        .bind(member_user)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    let reset = ctx
        .api
        .http
        .put(ctx.api.url("/auth/password"))
        .header("host", &ctx.api.host)
        .json(&serde_json::json!({
            "reset_password_token": token,
            "password": "a-brand-new-password",
            "password_confirmation": "a-brand-new-password",
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reset.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let after: String = sqlx::query_scalar("SELECT encrypted_password FROM users WHERE id = $1")
        .bind(member_user)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(before, after);
}

#[tokio::test]
async fn test_a_sign_in_going_nowhere_lands_on_the_web_client() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-root", &provider, false).await;
    let signed_in = sign_in_from(
        &ctx,
        &provider,
        serde_json::json!({
            "sub": "landing-uid",
            "preferred_username": "landing",
            "email": "landing@example.com",
            "email_verified": true,
        }),
        None,
    )
    .await;
    assert_eq!(signed_in.status(), StatusCode::FOUND);
    // `after_sign_in_path_for`'s `root_path`, not the account pages.
    assert_eq!(signed_in.headers()["location"], "/");
}

#[tokio::test]
async fn test_a_rotated_key_is_fetched_again() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-key-rotation", &provider, false).await;
    let claims = serde_json::json!({
        "sub": "rotating-uid",
        "preferred_username": "rotating",
        "email": "rotating@example.com",
        "email_verified": true,
    });

    let first = sign_in(&ctx, &provider, claims.clone()).await;
    assert_eq!(first.status(), StatusCode::FOUND);
    assert_eq!(provider.jwks_fetches(), 1);

    // The provider rotated its key within the hour the keys are kept: the
    // same sign-in fetches them again and goes through.
    provider.rotate("k2");
    let rotated = sign_in(&ctx, &provider, claims.clone()).await;
    assert_eq!(
        rotated.status(),
        StatusCode::FOUND,
        "{:?}",
        rotated.text().await
    );
    assert_eq!(provider.jwks_fetches(), 2);

    // A known key needs no fetch.
    let known = sign_in(&ctx, &provider, claims.clone()).await;
    assert_eq!(known.status(), StatusCode::FOUND);
    assert_eq!(provider.jwks_fetches(), 2);

    // Right after one refetch, another unknown key waits for the next.
    provider.rotate("k3");
    let soon = sign_in(&ctx, &provider, claims).await;
    assert_eq!(soon.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(provider.jwks_fetches(), 2);
}

#[tokio::test]
async fn test_a_callback_is_refused_without_its_browser() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-forged-callback", &provider, false).await;
    let forged = ctx
        .api
        .get(
            "/auth/auth/openid_connect/callback?code=the-code&state=guessed",
            None,
        )
        .await;
    assert_eq!(forged.status(), StatusCode::BAD_REQUEST);
    let accounts: i64 = sqlx::query_scalar("SELECT count(*) FROM identities")
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(accounts, 0);
}

#[tokio::test]
async fn test_the_sign_in_pages_offer_the_provider() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-pages", &provider, false).await;
    let page = ctx
        .api
        .get("/account/login", None)
        .await
        .text()
        .await
        .unwrap();
    assert!(page.contains("Sign in with Naru"));
    assert!(page.contains("name=\"password\""));

    // `OMNIAUTH_ONLY` with `ONE_CLICK_SSO_LOGIN`: straight to the provider,
    // and no one signs up here.
    let only = context("oidc-only", &provider, true).await;
    let login = only.api.get("/account/login", None).await;
    assert_eq!(login.status(), StatusCode::FOUND);
    assert!(login.headers()["location"]
        .to_str()
        .unwrap()
        .starts_with(&format!("{}/authorize?", provider.issuer)));
    let signup = only
        .sign_up(&serde_json::json!({
            "username": "newcomer",
            "email": "newcomer@example.com",
            "password": "a-long-password-1",
            "agreement": true,
            "locale": "en",
        }))
        .await;
    assert!(
        !signup.status().is_success(),
        "signed up: {}",
        signup.status()
    );

    // Not even with an invite good for use: `allowed_registration?` holds
    // `omniauth_only?` against the invite too, so the sign-up form sends the
    // browser home and the apps' invite lookup is refused.
    let code: String = sqlx::query_scalar(
        "INSERT INTO invites (code, user_id, created_at, updated_at)
         VALUES ('onlyinvite', (SELECT id FROM users WHERE account_id = $1), now(), now())
         RETURNING code",
    )
    .bind(only.alice_id.parse::<i64>().unwrap())
    .fetch_one(&only.db)
    .await
    .unwrap();
    let form = only
        .api
        .get(&format!("/auth/signup?invite={code}"), None)
        .await;
    assert_eq!(form.status(), StatusCode::FOUND);
    assert_eq!(form.headers()["location"], "/");
    let lookup = only.api.get(&format!("/invite/{code}.json"), None).await;
    assert_eq!(lookup.status(), StatusCode::FORBIDDEN);
    let invited = only
        .sign_up(&serde_json::json!({
            "username": "invited",
            "email": "invited@example.com",
            "password": "a-long-password-1",
            "agreement": true,
            "locale": "en",
            "invite_code": code,
        }))
        .await;
    assert!(
        !invited.status().is_success(),
        "signed up with an invite: {}",
        invited.status()
    );
    // Without `only`, the same invite opens the form.
    let (inviter, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "inviter", "inviter@test.invalid").await;
    sqlx::query(
        "INSERT INTO invites (code, user_id, created_at, updated_at)
         VALUES ('pagesinvite', (SELECT id FROM users WHERE account_id = $1), now(), now())",
    )
    .bind(inviter)
    .execute(&ctx.db)
    .await
    .unwrap();
    let form = ctx.api.get("/auth/signup?invite=pagesinvite", None).await;
    assert_eq!(form.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_another_account_at_the_provider_is_not_linked() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-link-switch", &provider, false).await;
    let (owner, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "owner", "owner@test.invalid").await;
    let owner_user = crate::helpers::user_id_for(&ctx.db, owner).await;
    let session =
        crate::helpers::account_session_cookie(&ctx.api, "owner@test.invalid", "testpassword123")
            .await;
    let first = serde_json::json!({
        "sub": "first-at-provider",
        "preferred_username": "owner",
        "email": "first@example.com",
        "email_verified": true,
    });
    let linking = sign_in_with(&ctx, &provider, first, None, Some(&session), Some(&session)).await;
    assert_eq!(linking.status(), StatusCode::FOUND);
    assert_eq!(
        linked_user(&ctx, "first-at-provider").await,
        Some(owner_user)
    );

    // Still signed in here as the owner, who has an identity at the provider
    // now, the person picks another of their accounts there: that is
    // switching accounts, and the other account gets one of its own here.
    let switching = sign_in_with(
        &ctx,
        &provider,
        serde_json::json!({
            "sub": "second-at-provider",
            "preferred_username": "second",
            "email": "second@example.com",
            "email_verified": true,
        }),
        None,
        Some(&session),
        Some(&session),
    )
    .await;
    assert_eq!(switching.status(), StatusCode::FOUND);
    let second = linked_user(&ctx, "second-at-provider").await;
    assert!(second.is_some());
    assert_ne!(second, Some(owner_user));
    let session_user: i64 =
        sqlx::query_scalar("SELECT user_id FROM session_activations ORDER BY id DESC LIMIT 1")
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(Some(session_user), second);
}

/// The `prompt` the browser is sent to the provider with, starting a sign-in
/// that returns to `return_to`.
async fn prompt_for(ctx: &TestContext, return_to: &str) -> Option<String> {
    let started = ctx
        .api
        .http
        .post(ctx.api.url("/auth/auth/openid_connect"))
        .header("host", &ctx.api.host)
        .form(&[("return_to", return_to)])
        .send()
        .await
        .unwrap();
    assert_eq!(started.status(), StatusCode::FOUND);
    let location = url::Url::parse(started.headers()["location"].to_str().unwrap()).unwrap();
    location
        .query_pairs()
        .find(|(key, _)| key == "prompt")
        .map(|(_, value)| value.into_owned())
}

#[tokio::test]
async fn test_adding_an_account_asks_the_provider_to_choose() {
    let provider = spawn_provider().await;
    let ctx = context("oidc-add-account", &provider, false).await;
    let authorize = "/oauth/authorize?client_id=app&redirect_uri=urn%3Aietf%3Awg%3Aoauth%3A2.0%3Aoob&response_type=code";

    // The web client's Add account asks with `force_login`: the provider is
    // to let the person choose, not answer for its current account.
    assert_eq!(
        prompt_for(&ctx, &format!("{authorize}&force_login=true"))
            .await
            .as_deref(),
        Some("select_account")
    );
    assert_eq!(prompt_for(&ctx, authorize).await, None);
    assert_eq!(
        prompt_for(&ctx, &format!("{authorize}&force_login=false")).await,
        None
    );
    assert_eq!(
        prompt_for(&ctx, "/settings/profile?force_login=true").await,
        None
    );

    // With one-click sign-in the authorization goes to the provider itself.
    let only = context("oidc-add-account-only", &provider, true).await;
    let app: serde_json::Value = only
        .api
        .post_json(
            "/api/v1/apps",
            None,
            &serde_json::json!({
                "client_name": "web",
                "redirect_uris": "https://client.example/cb",
                "scopes": "read",
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    let adding = only
        .api
        .http
        .get(only.api.url(&format!(
            "/oauth/authorize?client_id={}&redirect_uri={}&response_type=code&force_login=true",
            app["client_id"].as_str().unwrap(),
            urlencoding::encode("https://client.example/cb"),
        )))
        .header("host", &only.api.host)
        .send()
        .await
        .unwrap();
    assert_eq!(adding.status(), StatusCode::FOUND);
    let location = url::Url::parse(adding.headers()["location"].to_str().unwrap()).unwrap();
    assert!(location
        .as_str()
        .starts_with(&format!("{}/authorize?", provider.issuer)));
    assert!(location
        .query_pairs()
        .any(|(key, value)| key == "prompt" && value == "select_account"));
}

/// An application's authorization page, for the browser with `session`.
async fn authorization(
    ctx: &TestContext,
    session: &str,
    redirect_uri: &str,
    extra: &str,
) -> reqwest::Response {
    let app: serde_json::Value = ctx
        .api
        .post_json(
            "/api/v1/apps",
            None,
            &serde_json::json!({
                "client_name": "app",
                "redirect_uris": redirect_uri,
                "scopes": "read:notifications push",
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    ctx.api
        .http
        .get(ctx.api.url(&format!(
            "/oauth/authorize?client_id={}&redirect_uri={}&response_type=code&scope=read:notifications%20push{extra}",
            app["client_id"].as_str().unwrap(),
            urlencoding::encode(redirect_uri),
        )))
        .header("host", &ctx.api.host)
        .header("cookie", session)
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn test_the_only_provider_is_authorized_at_once() {
    let provider = spawn_provider().await;
    let claims = serde_json::json!({
        "sub": "member-at-provider",
        "preferred_username": "member",
        "email": "member@example.com",
        "email_verified": true,
    });
    let session_of = |response: &reqwest::Response| {
        response
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|v| v.starts_with("account_session="))
            .map(|v| v.split(';').next().unwrap().to_owned())
            .expect("a session")
    };
    let its_own = format!("{}/callback", provider.issuer);

    let only = context("oidc-own-app", &provider, true).await;
    let member = session_of(&sign_in(&only, &provider, claims.clone()).await);
    let answered = authorization(&only, &member, &its_own, "").await;
    assert_eq!(answered.status(), StatusCode::FOUND);
    let location = answered.headers()["location"].to_str().unwrap();
    assert!(
        location.starts_with(&format!("{its_own}?code=")),
        "{location}"
    );
    // Anyone else's application is asked about, and one that asks to be.
    for elsewhere in ["https://client.example/cb", "urn:ietf:wg:oauth:2.0:oob"] {
        let asked = authorization(&only, &member, elsewhere, "").await;
        assert_eq!(asked.status(), StatusCode::OK, "{elsewhere}");
    }
    let forced = authorization(&only, &member, &its_own, "&force_login=true").await;
    assert_ne!(
        forced
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .map(|to| to.starts_with(&its_own)),
        Some(true)
    );

    // Beside other ways in, the provider is one application of many.
    let beside = context("oidc-own-app-beside", &provider, false).await;
    let member = session_of(&sign_in(&beside, &provider, claims).await);
    let asked = authorization(&beside, &member, &its_own, "").await;
    assert_eq!(asked.status(), StatusCode::OK);
}

/// With the provider the only way in, no one signs up with an invite, so none
/// is made; with it beside the form, an invite is as good as ever.
#[tokio::test]
async fn test_no_invite_is_made_where_the_provider_is_the_only_way_in() {
    let provider = spawn_provider().await;
    for (label, only) in [("sso-invites-only", true), ("sso-invites-beside", false)] {
        let ctx = context(label, &provider, only).await;
        crate::helpers::set_setting(&ctx.db, "registrations_mode", "none").await;
        let instance: serde_json::Value = ctx
            .api
            .get("/api/v2/instance", None)
            .await
            .json()
            .await
            .unwrap();
        assert_eq!(instance["registrations"]["provider_only"], only);
        let made = ctx
            .api
            .post_json(
                "/api/v1/invites",
                Some(&ctx.alice_token),
                &serde_json::json!({}),
            )
            .await;
        let wanted = if only {
            StatusCode::FORBIDDEN
        } else {
            StatusCode::OK
        };
        assert_eq!(made.status(), wanted);
    }
}
