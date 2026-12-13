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
}

type Shared = Arc<Mutex<Provider>>;

struct FakeProvider {
    issuer: String,
    shared: Shared,
}

fn jwt(key: &rsa::RsaPrivateKey, claims: &serde_json::Value) -> String {
    use rsa::signature::{SignatureEncoding as _, Signer as _};
    let header = B64.encode(br#"{"alg":"RS256","typ":"JWT","kid":"k1"}"#);
    let payload = B64.encode(serde_json::to_vec(claims).unwrap());
    let input = format!("{header}.{payload}");
    let signer = rsa::pkcs1v15::SigningKey::<sha2::Sha256>::new(key.clone());
    format!(
        "{input}.{}",
        B64.encode(signer.sign(input.as_bytes()).to_bytes())
    )
}

async fn spawn_provider() -> FakeProvider {
    let (pem, _) = ojak::sig::signature::generate_rsa_keypair(&mut rand::rand_core::UnwrapErr(
        rand::rngs::SysRng,
    ))
    .unwrap();
    let key = rsa::RsaPrivateKey::from_pkcs8_pem(&pem).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let issuer = format!("http://{}", listener.local_addr().unwrap());
    let shared: Shared = Arc::new(Mutex::new(Provider {
        issuer: issuer.clone(),
        ..Default::default()
    }));

    let public = rsa::RsaPublicKey::from(&key);
    let jwks = serde_json::json!({ "keys": [{
        "kty": "RSA", "use": "sig", "alg": "RS256", "kid": "k1",
        "n": B64.encode(public.n().to_bytes_be()),
        "e": B64.encode(public.e().to_bytes_be()),
    }]});
    let token_key = key;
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
        .route("/jwks", get(move || async move { Json(jwks) }))
        .route(
            "/token",
            post(
                move |State(shared): State<Shared>,
                      headers: HeaderMap,
                      Form(form): Form<std::collections::HashMap<String, String>>| {
                    let key = token_key.clone();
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
                            &key,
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
    provider.shared.lock().unwrap().claims = claims;
    let started = ctx
        .api
        .http
        .post(ctx.api.url("/auth/auth/openid_connect"))
        .header("host", &ctx.api.host)
        .form(&[("return_to", "/settings/profile")])
        .send()
        .await
        .unwrap();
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
        .header("cookie", cookie)
        .send()
        .await
        .unwrap()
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
    let again = sign_in(
        &ctx,
        &provider,
        serde_json::json!({
            "sub": "0190f3a2-uuid",
            "preferred_username": "new-name",
            "email": "me@example.com",
            "email_verified": true,
        }),
    )
    .await;
    assert_eq!(again.status(), StatusCode::FOUND);
    let (username, url): (String, String) =
        sqlx::query_as("SELECT username, url FROM accounts WHERE id = $1")
            .bind(account_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(username, "new-name");
    assert!(url.ends_with("/@new-name"), "{url}");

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
}
