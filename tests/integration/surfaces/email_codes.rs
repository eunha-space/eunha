//! The six-digit codes mailed beside each link that proves an address
//! (`eunha::email::codes`, the `email-verification-codes` divergence): typed
//! in, they do what the link does, and wrong ones are held back.

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::{set_setting, user_id_for, TestContext};

const PASSWORD: &str = "testpassword123";

/// The code a mail carries, which its subject ends with too.
fn code_in(mail: &eunha::email::SentMail) -> String {
    let marker = "font-family:monospace\">";
    let start = mail.html.find(marker).expect("a code in the mail") + marker.len();
    let shown = mail.html[start..start + 6].to_owned();
    assert!(shown.bytes().all(|b| b.is_ascii_digit()), "{shown}");
    assert!(
        mail.subject.ends_with(&format!(": {shown}")),
        "{}",
        mail.subject
    );
    shown
}

/// Another six digits than `code`.
fn not(code: &str) -> String {
    let n: u32 = code.parse().unwrap();
    format!("{:06}", (n + 1) % 1_000_000)
}

async fn html_post(ctx: &TestContext, path: &str, form: &[(&str, &str)]) -> reqwest::Response {
    ctx.api
        .http
        .post(ctx.api.url(path))
        .header("host", &ctx.api.host)
        .header("accept", "text/html")
        .form(form)
        .send()
        .await
        .unwrap()
}

/// How many mails to `email` have `subject` in theirs.
fn mails_to(ctx: &TestContext, email: &str, subject: &str) -> usize {
    ctx.sent_to(email)
        .iter()
        .filter(|m| m.subject.contains(subject))
        .count()
}

/// The newest mail to `email` with `subject` in its subject, once there are
/// more than `before`. Mail goes through the job queue, so it is waited for.
async fn next_mail(
    ctx: &TestContext,
    email: &str,
    subject: &str,
    before: usize,
) -> Option<eunha::email::SentMail> {
    for _ in 0..50 {
        let mails: Vec<_> = ctx
            .sent_to(email)
            .into_iter()
            .filter(|m| m.subject.contains(subject))
            .collect();
        if mails.len() > before {
            return mails.into_iter().last();
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    None
}

/// Have alice's address changed to `email`, which mails her a code for it.
async fn change_address(ctx: &TestContext, email: &str) -> eunha::email::SentMail {
    let before = mails_to(ctx, email, "Confirm email for");
    let resp = ctx
        .api
        .put_json(
            "/api/eunha/v1/email",
            Some(&ctx.alice_token),
            &json!({ "email": email, "current_password": PASSWORD }),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    next_mail(ctx, email, "Confirm email for", before)
        .await
        .expect("the reconfirmation mail")
}

async fn alice_email(ctx: &TestContext) -> Value {
    ctx.api
        .get("/api/eunha/v1/email", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn test_a_code_confirms_as_the_link_does() {
    let ctx = TestContext::new("email-codes-confirm").await;
    let mail = change_address(&ctx, "alice.new@example.com").await;
    let code = code_in(&mail);
    // The link is still there, and the page that takes the code is named.
    assert!(mail.html.contains("/auth/confirm?token="));
    assert!(mail.html.contains("/auth/confirmation/code"));

    let page = ctx.api.get("/auth/confirmation/code", None).await;
    assert_eq!(page.status(), StatusCode::OK);
    assert!(page.text().await.unwrap().contains("name=\"code\""));

    // A wrong code changes nothing, and says so.
    let wrong = html_post(
        &ctx,
        "/auth/confirmation/code",
        &[("email", "alice.new@example.com"), ("code", &not(&code))],
    )
    .await;
    assert_eq!(wrong.status(), StatusCode::OK);
    assert!(wrong.text().await.unwrap().contains("wrong or has expired"));
    assert_eq!(alice_email(&ctx).await["email"], "alice@test.invalid");

    // The right one, typed with its space, makes the new address the address.
    let shown = format!("{} {}", &code[..3], &code[3..]);
    let right = html_post(
        &ctx,
        "/auth/confirmation/code",
        &[("email", "Alice.New@Example.com"), ("code", &shown)],
    )
    .await;
    assert!(right.status().is_redirection(), "{}", right.status());
    assert_eq!(right.headers()["location"], "/account/login?confirmed=1");
    let now = alice_email(&ctx).await;
    assert_eq!(now["email"], "alice.new@example.com");
    assert!(now["unconfirmed_email"].is_null());

    // It is spent, and so is the link beside it.
    let again = html_post(
        &ctx,
        "/auth/confirmation/code",
        &[("email", "alice.new@example.com"), ("code", &code)],
    )
    .await;
    assert!(again.text().await.unwrap().contains("wrong or has expired"));
    let token: Option<String> =
        sqlx::query_scalar("SELECT confirmation_token FROM users WHERE account_id = $1")
            .bind(ctx.alice_id.parse::<i64>().unwrap())
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert!(token.is_none());
}

#[tokio::test]
async fn test_following_the_link_spends_the_code() {
    let ctx = TestContext::new("email-codes-link").await;
    let mail = change_address(&ctx, "alice.new@example.com").await;
    let code = code_in(&mail);
    let token: String =
        sqlx::query_scalar("SELECT confirmation_token FROM users WHERE account_id = $1")
            .bind(ctx.alice_id.parse::<i64>().unwrap())
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    ctx.api
        .get(&format!("/auth/confirm?token={token}"), None)
        .await;
    assert_eq!(alice_email(&ctx).await["email"], "alice.new@example.com");
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM eunha.email_codes")
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
    let late = html_post(
        &ctx,
        "/auth/confirmation/code",
        &[("email", "alice.new@example.com"), ("code", &code)],
    )
    .await;
    assert!(late.text().await.unwrap().contains("wrong or has expired"));
}

/// A code proves the address it was mailed to and no other: once another
/// address awaits confirmation, the first one's code is refused.
#[tokio::test]
async fn test_a_code_proves_only_its_address() {
    let ctx = TestContext::new("email-codes-address").await;
    let first = code_in(&change_address(&ctx, "first@example.com").await);
    let second = code_in(&change_address(&ctx, "second@example.com").await);
    for (email, code) in [
        ("first@example.com", first.as_str()),
        ("second@example.com", first.as_str()),
    ] {
        let resp = html_post(
            &ctx,
            "/auth/confirmation/code",
            &[("email", email), ("code", code)],
        )
        .await;
        assert!(resp.text().await.unwrap().contains("wrong or has expired"));
    }
    assert_eq!(alice_email(&ctx).await["email"], "alice@test.invalid");
    let resp = html_post(
        &ctx,
        "/auth/confirmation/code",
        &[("email", "second@example.com"), ("code", &second)],
    )
    .await;
    assert!(resp.status().is_redirection());
    assert_eq!(alice_email(&ctx).await["email"], "second@example.com");
}

/// The settings page takes the code for a changed address from the member
/// signed in, without the address: a wrong code is refused, and the right one
/// confirms the address and answers the addresses as they now are.
#[tokio::test]
async fn test_the_settings_page_takes_the_code() {
    let ctx = TestContext::new("email-codes-settings").await;
    let code = code_in(&change_address(&ctx, "alice.new@example.com").await);
    let path = "/api/eunha/v1/email/confirmation";
    let resp = ctx
        .api
        .post_json(path, None, &json!({ "code": code }))
        .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    let resp = ctx
        .api
        .post_json(path, Some(&ctx.alice_token), &json!({ "code": not(&code) }))
        .await;
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["locked"], false);
    assert_eq!(alice_email(&ctx).await["email"], "alice@test.invalid");

    // Grouped as one might type it off the mail.
    let typed = format!("{} {}", &code[..3], &code[3..]);
    let resp = ctx
        .api
        .post_json(path, Some(&ctx.alice_token), &json!({ "code": typed }))
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["email"], "alice.new@example.com");
    assert!(body["unconfirmed_email"].is_null());

    // Spent with the confirmation.
    let resp = ctx
        .api
        .post_json(path, Some(&ctx.alice_token), &json!({ "code": code }))
        .await;
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

/// Five wrong entries spend a code; twenty in a day refuse every code for the
/// account, a new one included, while the link keeps working.
#[tokio::test]
async fn test_wrong_codes_are_held_back() {
    let ctx = TestContext::new("email-codes-limits").await;
    let code = code_in(&change_address(&ctx, "alice.new@example.com").await);
    let wrong = not(&code);
    for _ in 0..eunha::email::codes::MAX_FAILURES {
        html_post(
            &ctx,
            "/auth/confirmation/code",
            &[("email", "alice.new@example.com"), ("code", &wrong)],
        )
        .await;
    }
    let spent = html_post(
        &ctx,
        "/auth/confirmation/code",
        &[("email", "alice.new@example.com"), ("code", &code)],
    )
    .await;
    assert!(spent.text().await.unwrap().contains("wrong or has expired"));
    assert_eq!(alice_email(&ctx).await["email"], "alice@test.invalid");

    // Asking again does not start the count over.
    let code = code_in(&change_address(&ctx, "alice.new@example.com").await);
    let user_id = user_id_for(&ctx.db, ctx.alice_id.parse().unwrap()).await;
    sqlx::query("UPDATE eunha.email_codes SET window_failures = $1 WHERE subject_id = $2")
        .bind(eunha::email::codes::MAX_WINDOW_FAILURES)
        .bind(user_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    let locked = html_post(
        &ctx,
        "/auth/confirmation/code",
        &[("email", "alice.new@example.com"), ("code", &code)],
    )
    .await;
    assert!(locked
        .text()
        .await
        .unwrap()
        .contains("Too many wrong codes"));
    assert_eq!(alice_email(&ctx).await["email"], "alice@test.invalid");

    let token: String = sqlx::query_scalar("SELECT confirmation_token FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    ctx.api
        .get(&format!("/auth/confirm?token={token}"), None)
        .await;
    assert_eq!(alice_email(&ctx).await["email"], "alice.new@example.com");
}

#[tokio::test]
async fn test_a_reset_code_leads_to_the_new_password_form() {
    let ctx = TestContext::new("email-codes-reset").await;
    // The answer asks for the code, whether or not the address has an account.
    for email in ["alice@test.invalid", "nobody@test.invalid"] {
        let answer = html_post(&ctx, "/auth/password", &[("email", email)]).await;
        assert_eq!(answer.status(), StatusCode::OK);
        // The template escapes `/` in attributes as `&#x2f;`.
        let page = answer.text().await.unwrap().replace("&#x2f;", "/");
        assert!(page.contains("If your email address exists in our database"));
        assert!(page.contains("action=\"/auth/password/code\""));
        assert!(page.contains(&format!("name=\"email\" value=\"{email}\"")));
    }
    let mail = ctx
        .mail_to("alice@test.invalid", "Reset password instructions")
        .await
        .expect("the reset mail");
    let code = code_in(&mail);
    assert!(mail
        .html
        .contains("/auth/password/edit?reset_password_token="));
    assert!(mail.html.contains("/auth/password/code"));

    let wrong = html_post(
        &ctx,
        "/auth/password/code",
        &[("email", "alice@test.invalid"), ("code", &not(&code))],
    )
    .await;
    assert!(wrong.text().await.unwrap().contains("wrong or has expired"));

    let right = html_post(
        &ctx,
        "/auth/password/code",
        &[("email", "alice@test.invalid"), ("code", &code)],
    )
    .await;
    assert_eq!(right.status(), StatusCode::OK);
    let form = right.text().await.unwrap();
    let marker = "name=\"reset_password_token\" value=\"";
    let start = form.find(marker).expect("the new password form") + marker.len();
    let token = &form[start..start + form[start..].find('"').unwrap()];
    let set = html_post(
        &ctx,
        "/auth/password/edit",
        &[
            ("reset_password_token", token),
            ("password", "a-new-password"),
            ("password_confirmation", "a-new-password"),
        ],
    )
    .await;
    assert_eq!(set.status(), StatusCode::OK);
    assert!(set
        .text()
        .await
        .unwrap()
        .contains("Your password has been changed successfully."));
}

#[tokio::test]
async fn test_a_reset_code_for_an_api_client() {
    let ctx = TestContext::new("email-codes-reset-api").await;
    ctx.api
        .post_form("/auth/password", None, &[("email", "alice@test.invalid")])
        .await;
    let mail = ctx
        .mail_to("alice@test.invalid", "Reset password instructions")
        .await
        .expect("the reset mail");
    let code = code_in(&mail);
    let wrong = ctx
        .api
        .post_form(
            "/auth/password/code",
            None,
            &[("email", "alice@test.invalid"), ("code", &not(&code))],
        )
        .await;
    assert_eq!(wrong.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let right: Value = ctx
        .api
        .post_form(
            "/auth/password/code",
            None,
            &[("email", "alice@test.invalid"), ("code", &code)],
        )
        .await
        .json()
        .await
        .unwrap();
    let token = right["reset_password_token"].as_str().expect("a token");
    let set = ctx
        .api
        .post_form(
            "/auth/password/edit",
            None,
            &[
                ("reset_password_token", token),
                ("password", "a-new-password"),
                ("password_confirmation", "a-new-password"),
            ],
        )
        .await;
    assert_eq!(set.status(), StatusCode::OK);
}

const MANAGE_EMAIL_SUBSCRIPTIONS: i64 = 1 << 22;

/// Everything alice needs to be subscribed to.
async fn offer(ctx: &TestContext) -> i64 {
    let alice: i64 = ctx.alice_id.parse().unwrap();
    set_setting(&ctx.db, "email_subscriptions", "true").await;
    let role_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO user_roles (id, name, position, permissions, highlighted, created_at, updated_at)
         VALUES ($1, 'Newsletters', 10, $2, false, now(), now()) RETURNING id",
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(MANAGE_EMAIL_SUBSCRIPTIONS)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE users SET role_id = $1,
                settings = jsonb_set(COALESCE(NULLIF(settings, '')::jsonb, '{}'),
                                     '{email_subscriptions}', 'true'::jsonb)::text
         WHERE account_id = $2",
    )
    .bind(role_id)
    .bind(alice)
    .execute(&ctx.db)
    .await
    .unwrap();
    alice
}

async fn subscribe(ctx: &TestContext, account_id: i64, email: &str) -> eunha::email::SentMail {
    let before = mails_to(ctx, email, "");
    let resp = ctx
        .api
        .post_json(
            &format!("/api/v1/accounts/{account_id}/email_subscriptions"),
            None,
            &json!({ "email": email }),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    next_mail(ctx, email, "", before)
        .await
        .expect("the confirmation mail")
}

async fn confirmed(ctx: &TestContext, email: &str) -> bool {
    sqlx::query_scalar("SELECT confirmed_at IS NOT NULL FROM email_subscriptions WHERE email = $1")
        .bind(email)
        .fetch_one(&ctx.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn test_a_subscription_is_confirmed_by_its_code_on_the_profile() {
    let ctx = TestContext::new("email-codes-sub-form").await;
    let alice = offer(&ctx).await;
    let mail = subscribe(&ctx, alice, "reader@example.com").await;
    let code = code_in(&mail);
    assert!(mail
        .html
        .contains("/email_subscriptions/confirmation?confirmation_token="));
    assert!(mail
        .html
        .contains("/email_subscriptions/confirmation/code?id="));

    let path = format!("/api/eunha/v1/accounts/{alice}/email_subscriptions/confirmation");
    // Wrong, or for an address not subscribed: the same answer.
    for (email, code) in [
        ("reader@example.com", not(&code)),
        ("someone@example.com", code.clone()),
    ] {
        let resp = ctx
            .api
            .post_json(&path, None, &json!({ "email": email, "code": code }))
            .await;
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["locked"], false);
    }
    assert!(!confirmed(&ctx, "reader@example.com").await);

    let resp = ctx
        .api
        .post_json(
            &path,
            None,
            &json!({ "email": " Reader@Example.com ", "code": code }),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(confirmed(&ctx, "reader@example.com").await);
}

#[tokio::test]
async fn test_a_subscription_is_confirmed_by_its_code_on_the_page_the_mail_names() {
    let ctx = TestContext::new("email-codes-sub-page").await;
    let alice = offer(&ctx).await;
    let mail = subscribe(&ctx, alice, "reader@example.com").await;
    let code = code_in(&mail);
    let id: i64 =
        sqlx::query_scalar("SELECT id FROM email_subscriptions WHERE email = 'reader@example.com'")
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    let page = ctx
        .api
        .get(
            &format!("/email_subscriptions/confirmation/code?id={id}"),
            None,
        )
        .await;
    assert_eq!(page.status(), StatusCode::OK);
    assert!(page.text().await.unwrap().contains("name=\"code\""));

    let id = id.to_string();
    let wrong = html_post(
        &ctx,
        "/email_subscriptions/confirmation/code",
        &[("id", &id), ("code", &not(&code))],
    )
    .await;
    assert!(wrong.text().await.unwrap().contains("wrong or has expired"));
    let right = html_post(
        &ctx,
        "/email_subscriptions/confirmation/code",
        &[("id", &id), ("code", &code)],
    )
    .await;
    assert_eq!(right.status(), StatusCode::OK);
    let page = right.text().await.unwrap();
    assert!(page.contains("You&#x27;re signed up") || page.contains("You're signed up"));
    assert!(page.contains("/unsubscribe?token="));
    assert!(confirmed(&ctx, "reader@example.com").await);
}
