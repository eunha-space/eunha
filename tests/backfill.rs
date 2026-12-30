//! Backfilling a remote account's latest posts from its outbox when someone
//! here follows it first (`backfill-on-first-follow`) or a member opens its
//! profile (`backfill-on-visit`), against a fake remote
//! server that records every request eunha makes to it.
//!
//! A test binary of its own because it has to let eunha fetch from 127.0.0.1.
//! The SSRF guard's allowlist is process-wide and set once, so granting it in
//! the main suite would grant it to every test there.

// Test servers have no tenant span to keep.
#![allow(clippy::disallowed_methods)]

#[allow(dead_code)]
#[path = "integration/helpers.rs"]
mod helpers;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::extract::State;
use axum::http::Uri;
use axum::Router;
use reqwest::StatusCode;
use serde_json::{json, Value};

use helpers::TestContext;

const AS: &str = "https://www.w3.org/ns/activitystreams";
const PUBLIC: &str = "https://www.w3.org/ns/activitystreams#Public";

/// A remote server: documents by path, and every path asked for.
#[derive(Clone, Default)]
struct Remote {
    documents: Arc<Mutex<HashMap<String, Value>>>,
    requests: Arc<Mutex<Vec<String>>>,
    /// How long each answer takes.
    delay: Arc<Mutex<std::time::Duration>>,
    /// Requests being answered now, and the most there were at once.
    at_once: Arc<Mutex<(usize, usize)>>,
}

impl Remote {
    fn put(&self, path: &str, document: Value) {
        self.documents
            .lock()
            .unwrap()
            .insert(path.to_owned(), document);
    }

    fn requests(&self) -> Vec<String> {
        self.requests.lock().unwrap().clone()
    }

    fn forget_requests(&self) {
        self.requests.lock().unwrap().clear();
    }
}

async fn serve(State(remote): State<Remote>, uri: Uri) -> axum::response::Response {
    use axum::response::IntoResponse;
    remote.requests.lock().unwrap().push(uri.path().to_owned());
    {
        let mut at_once = remote.at_once.lock().unwrap();
        at_once.0 += 1;
        at_once.1 = at_once.1.max(at_once.0);
    }
    let delay = *remote.delay.lock().unwrap();
    tokio::time::sleep(delay).await;
    remote.at_once.lock().unwrap().0 -= 1;
    match remote.documents.lock().unwrap().get(uri.path()) {
        // A web page rather than an ActivityPub document.
        Some(Value::String(html)) => {
            ([("content-type", "text/html")], html.clone()).into_response()
        }
        Some(document) => (
            [("content-type", "application/activity+json")],
            document.to_string(),
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn spawn_remote(remote: &Remote) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(serve).with_state(remote.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

/// A remote account on `base`, known here and served there: its id, URI and
/// private key.
async fn account(
    ctx: &TestContext,
    remote: &Remote,
    base: &str,
    username: &str,
) -> (i64, String, String) {
    let (private_pem, public_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let uri = format!("{base}/users/{username}");
    let domain = base.trim_start_matches("http://");
    let id = eunha::db::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key,
                                 inbox_url, outbox_url, shared_inbox_url, followers_url,
                                 protocol, last_webfingered_at, created_at, updated_at)
           VALUES ($1, $2, $3, $2, '', $4, $4, $5, $4 || '/inbox', $4 || '/outbox',
                   $6 || '/inbox', $4 || '/followers', 1, now(), now(), now())"#,
    )
    .bind(id)
    .bind(username)
    .bind(domain)
    .bind(&uri)
    .bind(&public_pem)
    .bind(base)
    .execute(&ctx.db)
    .await
    .unwrap();
    remote.put(
        &format!("/users/{username}"),
        json!({
            "@context": [AS, "https://w3id.org/security/v1"],
            "id": uri,
            "type": "Person",
            "preferredUsername": username,
            "name": username,
            "inbox": format!("{uri}/inbox"),
            "outbox": format!("{uri}/outbox"),
            "followers": format!("{uri}/followers"),
            "endpoints": {"sharedInbox": format!("{base}/inbox")},
            "publicKey": {"id": format!("{uri}#main-key"), "owner": uri, "publicKeyPem": public_pem},
        }),
    );
    (id, uri, private_pem)
}

async fn give_key(ctx: &TestContext, account_id: i64) {
    let (private_pem, public_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, account_id, &private_pem, &public_pem)
        .await
        .unwrap();
}

/// A public note by `actor`, written ten days ago, each a minute after the
/// one before.
fn note(actor: &str, n: usize) -> Value {
    json!({
        "id": format!("{actor}/statuses/{n}"),
        "type": "Note",
        "attributedTo": actor,
        "to": [PUBLIC],
        "cc": [format!("{actor}/followers")],
        // About as long as a post's HTML usually is.
        "content": format!("<p>Post number {n}. {}</p>", "Lorem ipsum dolor sit amet. ".repeat(12)),
        "published": (chrono::Utc::now() - chrono::Duration::days(10)
            + chrono::Duration::minutes(n as i64))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string(),
        "url": format!("{actor}/statuses/{n}"),
    })
}

fn create(actor: &str, object: Value) -> Value {
    let id = object
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_else(|| object.as_str().unwrap());
    json!({
        "id": format!("{id}/activity"),
        "type": "Create",
        "actor": actor,
        "published": "2026-12-01T00:00:00Z",
        "to": [PUBLIC],
        "object": object,
    })
}

/// Serves `actor`'s outbox as Mastodon does: the collection, and pages of
/// `per_page` `Create`s with their notes embedded, newest first.
fn serve_outbox(remote: &Remote, actor: &str, path: &str, posts: usize, per_page: usize) {
    let pages = posts.div_ceil(per_page);
    remote.put(
        &format!("{path}/outbox"),
        json!({
            "@context": AS,
            "id": format!("{actor}/outbox"),
            "type": "OrderedCollection",
            "totalItems": posts,
            "first": format!("{actor}/outbox/page/1"),
        }),
    );
    for page in 1..=pages {
        let items: Vec<Value> = (0..per_page)
            .map(|i| (page - 1) * per_page + i)
            .filter(|n| *n < posts)
            .map(|n| create(actor, note(actor, posts - n)))
            .collect();
        let mut document = json!({
            "@context": [AS, {"sensitive": "as:sensitive"}],
            "id": format!("{actor}/outbox/page/{page}"),
            "type": "OrderedCollectionPage",
            "partOf": format!("{actor}/outbox"),
            "orderedItems": items,
        });
        if page < pages {
            document["next"] = json!(format!("{actor}/outbox/page/{}", page + 1));
        }
        remote.put(&format!("{path}/outbox/page/{page}"), document);
    }
}

async fn statuses_of(ctx: &TestContext, account_id: i64) -> Vec<String> {
    sqlx::query_scalar("SELECT uri FROM statuses WHERE account_id = $1 ORDER BY id DESC")
        .bind(account_id)
        .fetch_all(&ctx.db)
        .await
        .unwrap()
}

/// alice follows `target` and `target` accepts, as a remote server does.
async fn follow_and_accept(ctx: &TestContext, target_id: i64, target: &str, pem: &str) {
    ctx.api
        .follow(&ctx.alice_token, &target_id.to_string())
        .await;
    let follow_uri: String =
        sqlx::query_scalar("SELECT uri FROM follow_requests WHERE target_account_id = $1")
            .bind(target_id)
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    let status = ctx
        .api
        .post_signed(
            "/inbox",
            &json!({
                "@context": AS,
                "id": format!("{target}#accepts/1"),
                "type": "Accept",
                "actor": target,
                "object": follow_uri,
            }),
            &format!("{target}#main-key"),
            pem,
        )
        .await
        .status();
    assert!(status.is_success(), "{status}");
    ctx.state.jobs.settle().await;
}

async fn context(posts: usize) -> TestContext {
    TestContext::with_config("backfill", |config| {
        config.allowed_private_networks = vec!["127.0.0.0/8".into()];
        config.instance.backfill_posts = posts;
    })
    .await
}

#[tokio::test]
async fn a_first_follow_reads_the_latest_posts_and_no_accounts_or_posts_they_lead_to() {
    let ctx = context(20).await;
    let remote = Remote::default();
    let base = spawn_remote(&remote).await;
    let alice: i64 = ctx.alice_id.parse().unwrap();
    give_key(&ctx, alice).await;
    let (rob_id, rob, rob_pem) = account(&ctx, &remote, &base, "rob").await;
    let alice_uri = format!("https://{}/users/alice", ctx.state.instance.web_domain());

    // The first page has what a backfill passes over, and posts that lead
    // elsewhere; the posts after it are plain.
    let mut leads = note(&rob, 100);
    leads["content"] = json!(format!(
        "<p>@stranger @alice <a href=\"{base}/articles/1\">{base}/articles/1</a></p>"
    ));
    remote.put(
        "/articles/1",
        json!("<html><head><title>An article</title></head></html>"),
    );
    leads["tag"] = json!([
        {"type": "Mention", "href": format!("{base}/users/stranger"), "name": "@stranger"},
        {"type": "Mention", "href": alice_uri, "name": "@alice"},
    ]);
    leads["inReplyTo"] = json!(format!("{base}/users/zed/statuses/1"));
    leads["replies"] = json!(format!("{rob}/statuses/100/replies"));
    let by_iri = format!("{rob}/statuses/101");
    let mut by_iri_note = note(&rob, 101);
    by_iri_note["@context"] = json!(AS);
    remote.put("/users/rob/statuses/101", by_iri_note);
    let first_page = vec![
        create(&rob, leads),
        // A boost.
        json!({"id": format!("{rob}/statuses/102/activity"), "type": "Announce",
               "actor": rob, "object": "https://elsewhere.invalid/notes/1"}),
        // A post on another server.
        create(
            &rob,
            json!({"id": "https://elsewhere.invalid/notes/2", "type": "Note",
                            "attributedTo": rob, "content": "not rob's", "to": [PUBLIC]}),
        ),
        // Someone else's post.
        create(
            &format!("{base}/users/zed"),
            note(&format!("{base}/users/zed"), 7),
        ),
        // A post named only by its IRI, fetched.
        create(&rob, json!(by_iri)),
    ];
    serve_outbox(&remote, &rob, "/users/rob", 40, 10);
    let mut page = remote
        .documents
        .lock()
        .unwrap()
        .get("/users/rob/outbox/page/1")
        .cloned()
        .unwrap();
    let mut items = first_page;
    items.extend(
        page["orderedItems"]
            .as_array()
            .unwrap()
            .iter()
            .take(5)
            .cloned(),
    );
    page["orderedItems"] = json!(items);
    remote.put("/users/rob/outbox/page/1", page);

    follow_and_accept(&ctx, rob_id, &rob, &rob_pem).await;

    // Three pages, the outbox included: 7 of rob's own on the first (the
    // one that leads elsewhere, the one by IRI, 5 plain), 10 on the second.
    let stored = statuses_of(&ctx, rob_id).await;
    assert_eq!(stored.len(), 17, "{stored:#?}");
    assert!(stored.contains(&format!("{rob}/statuses/100")));
    assert!(stored.contains(&by_iri));
    assert!(!stored.iter().any(|uri| uri.contains("elsewhere.invalid")));

    let requests = remote.requests();
    for unwanted in [
        "/users/stranger",
        "/users/zed/statuses/1",
        "/users/rob/statuses/100/replies",
        "/users/rob/outbox/page/3",
    ] {
        assert!(
            !requests.iter().any(|path| path == unwanted),
            "{unwanted} was fetched: {requests:#?}"
        );
    }
    assert!(requests
        .iter()
        .any(|path| *path == "/users/rob/statuses/101"));

    // The link's card is fetched, not left for whoever opens the post.
    let card: Option<String> = sqlx::query_scalar(
        "SELECT pc.title FROM preview_cards pc
         JOIN preview_cards_statuses pcs ON pcs.preview_card_id = pc.id
         JOIN statuses s ON s.id = pcs.status_id
         WHERE s.uri = $1",
    )
    .bind(format!("{rob}/statuses/100"))
    .fetch_optional(&ctx.db)
    .await
    .unwrap();
    assert_eq!(card.as_deref(), Some("An article"));

    // Ten days old: in no feed, and alice is not notified of the mention,
    // which is stored.
    let notified: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM notifications WHERE account_id = $1 AND type = 'mention'",
    )
    .bind(alice)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(notified, 0);
    let mentioned: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM mentions m JOIN statuses s ON s.id = m.status_id
         WHERE s.uri = $1 AND m.account_id = $2",
    )
    .bind(format!("{rob}/statuses/100"))
    .bind(alice)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(mentioned, 1);

    // Again, nothing is new, and no post is fetched.
    remote.forget_requests();
    let again = eunha::federation::backfill::backfill(&ctx.state, rob_id)
        .await
        .unwrap();
    assert_eq!(again.stored, 0);
    assert_eq!(
        remote.requests(),
        vec![
            "/users/rob/outbox",
            "/users/rob/outbox/page/1",
            "/users/rob/outbox/page/2"
        ]
    );
}

/// Hackers' Pub names every post of an outbox by its IRI alone.
#[tokio::test]
async fn posts_named_by_iri_are_fetched_a_few_at_a_time() {
    let ctx = context(12).await;
    let remote = Remote::default();
    let base = spawn_remote(&remote).await;
    let (rob_id, rob, _) = account(&ctx, &remote, &base, "rob").await;
    let mut items = Vec::new();
    for n in (1..=15).rev() {
        let mut post = note(&rob, n);
        post["@context"] = json!(AS);
        remote.put(&format!("/users/rob/statuses/{n}"), post);
        items.push(create(&rob, json!(format!("{rob}/statuses/{n}"))));
    }
    // One that is gone keeps the others from nothing.
    remote
        .documents
        .lock()
        .unwrap()
        .remove("/users/rob/statuses/14");
    remote.put(
        "/users/rob/outbox",
        json!({
            "@context": AS,
            "id": format!("{rob}/outbox"),
            "type": "OrderedCollection",
            "orderedItems": items,
        }),
    );
    *remote.delay.lock().unwrap() = std::time::Duration::from_millis(100);

    let done = eunha::federation::backfill::backfill(&ctx.state, rob_id)
        .await
        .unwrap();

    assert_eq!((done.items, done.stored), (12, 11));
    let expected: Vec<String> = (4..=15)
        .rev()
        .filter(|n| *n != 14)
        .map(|n| format!("{rob}/statuses/{n}"))
        .collect();
    assert_eq!(statuses_of(&ctx, rob_id).await, expected);
    let most = remote.at_once.lock().unwrap().1;
    assert!((2..=6).contains(&most), "{most} at once");
}

#[tokio::test]
async fn only_the_first_follower_here_sets_it_off() {
    let ctx = context(20).await;
    let remote = Remote::default();
    let base = spawn_remote(&remote).await;
    let alice: i64 = ctx.alice_id.parse().unwrap();
    give_key(&ctx, alice).await;
    let (rob_id, rob, rob_pem) = account(&ctx, &remote, &base, "rob").await;
    serve_outbox(&remote, &rob, "/users/rob", 5, 10);
    // bob already follows rob.
    let bob: i64 = ctx.bob_id.parse().unwrap();
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(bob)
    .bind(rob_id)
    .execute(&ctx.db)
    .await
    .unwrap();

    follow_and_accept(&ctx, rob_id, &rob, &rob_pem).await;

    assert!(statuses_of(&ctx, rob_id).await.is_empty());
    assert!(!remote
        .requests()
        .iter()
        .any(|path| path.contains("/outbox")));
}

#[tokio::test]
async fn nought_turns_it_off() {
    let ctx = context(0).await;
    let remote = Remote::default();
    let base = spawn_remote(&remote).await;
    give_key(&ctx, ctx.alice_id.parse().unwrap()).await;
    let (rob_id, rob, rob_pem) = account(&ctx, &remote, &base, "rob").await;
    serve_outbox(&remote, &rob, "/users/rob", 5, 10);

    follow_and_accept(&ctx, rob_id, &rob, &rob_pem).await;
    let statuses = format!("/api/v1/accounts/{rob_id}/statuses");
    let response = ctx.api.get(&statuses, Some(&ctx.alice_token)).await;
    assert!(!response.headers().contains_key("mastodon-async-refresh"));
    ctx.state.jobs.settle().await;

    assert!(statuses_of(&ctx, rob_id).await.is_empty());
    assert!(!remote
        .requests()
        .iter()
        .any(|path| path.contains("/outbox")));
}

#[tokio::test]
async fn a_member_opening_a_profile_reads_its_latest_posts_once_an_hour() {
    let ctx = context(20).await;
    let remote = Remote::default();
    let base = spawn_remote(&remote).await;
    let (rob_id, rob, _) = account(&ctx, &remote, &base, "rob").await;
    serve_outbox(&remote, &rob, "/users/rob", 5, 10);
    let statuses = format!("/api/v1/accounts/{rob_id}/statuses");
    let alice = Some(ctx.alice_token.as_str());
    let get = async |more: &str, token: Option<&str>| {
        let response = ctx.api.get(&format!("{statuses}{more}"), token).await;
        assert_eq!(response.status(), StatusCode::OK);
        let header = response
            .headers()
            .get("mastodon-async-refresh")
            .map(|value| value.to_str().unwrap().to_owned());
        ctx.state.jobs.settle().await;
        (header, response.json::<Value>().await.unwrap())
    };

    // Not for a visitor, the pinned posts or an older page.
    assert_eq!(get("", None).await.0, None);
    assert_eq!(get("?pinned=true", alice).await.0, None);
    assert_eq!(get("?max_id=5", alice).await.0, None);
    assert!(remote.requests().is_empty());

    let (header, _) = get("", alice).await;
    let header = header.expect("the backfill is announced");
    assert!(header.ends_with("retry=2, result_count=0"), "{header}");
    let id = header.split('"').nth(1).unwrap();
    let refresh: Value = ctx
        .api
        .get(&format!("/api/v1_alpha/async_refreshes/{id}"), alice)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(refresh["async_refresh"]["status"], "finished");
    assert_eq!(refresh["async_refresh"]["result_count"], 5);
    let outbox_reads = || {
        let requests = remote.requests();
        requests.iter().filter(|p| p.ends_with("/outbox")).count()
    };
    assert_eq!(outbox_reads(), 1);

    // The next visit within the hour finds them and asks for nothing.
    let (header, posts) = get("", alice).await;
    assert_eq!(header, None);
    assert_eq!(posts.as_array().unwrap().len(), 5);
    assert_eq!(posts[0]["uri"], json!(format!("{rob}/statuses/5")));
    assert_eq!(outbox_reads(), 1);
}

#[tokio::test]
async fn scrolling_past_what_was_read_reads_on() {
    let ctx = context(5).await;
    let remote = Remote::default();
    let base = spawn_remote(&remote).await;
    let (rob_id, rob, _) = account(&ctx, &remote, &base, "rob").await;
    serve_outbox(&remote, &rob, "/users/rob", 25, 10);
    let get = async |max_id: Option<&str>| {
        let more = max_id.map(|id| format!("&max_id={id}")).unwrap_or_default();
        let path = format!("/api/v1/accounts/{rob_id}/statuses?limit=40{more}");
        let response = ctx.api.get(&path, Some(&ctx.alice_token)).await;
        let header = |name: &str| {
            let value = response.headers().get(name)?;
            Some(value.to_str().unwrap().to_owned())
        };
        let refresh = header("mastodon-async-refresh");
        let complete_to = header("eunha-posts-complete-to");
        ctx.state.jobs.settle().await;
        let posts: Vec<Value> = response.json().await.unwrap();
        (refresh, complete_to, posts)
    };
    let id = |post: &Value| post["id"].as_str().unwrap().to_owned();

    // The latest five, half a page; opening it again reads no further.
    get(None).await;
    let (refresh, complete_to, posts) = get(None).await;
    assert_eq!((refresh, posts.len()), (None, 5));
    let last = id(&posts[4]);
    assert_eq!(complete_to.as_ref(), Some(&last));

    // Past them, the page they were on is read to its end, then the others.
    let mut last = last;
    for expected in [5, 10, 5] {
        let (refresh, _, posts) = get(Some(&last)).await;
        assert!(refresh.is_some());
        assert!(posts.is_empty());
        let (_, _, posts) = get(Some(&last)).await;
        assert_eq!(posts.len(), expected);
        last = id(posts.last().unwrap());
    }
    // The outbox has ended, and all of it is here.
    let (refresh, complete_to, posts) = get(Some(&last)).await;
    assert_eq!((refresh, complete_to, posts.len()), (None, None, 0));
    assert_eq!(statuses_of(&ctx, rob_id).await.len(), 25);
    let reads = remote
        .requests()
        .iter()
        .filter(|p| p.contains("/outbox/"))
        .count();
    assert_eq!(reads, 4);

    // A later visit meets what was read before, and keeps its place.
    let (_, before, _) = get(None).await;
    eunha::federation::backfill::backfill(&ctx.state, rob_id)
        .await
        .unwrap();
    let (_, after, _) = get(None).await;
    assert_eq!((before, after), (None, None));
}

/// What a backfill costs: run with
/// `cargo test --test backfill -- --ignored --nocapture measure`.
#[tokio::test]
#[ignore]
async fn measure() {
    const ACCOUNTS: usize = 50;
    for posts in [20, 40] {
        let ctx = context(posts).await;
        let remote = Remote::default();
        let base = spawn_remote(&remote).await;
        give_key(&ctx, ctx.alice_id.parse().unwrap()).await;
        let mut ids = Vec::new();
        for n in 0..ACCOUNTS {
            let name = format!("user{n}");
            let (id, uri, _) = account(&ctx, &remote, &base, &name).await;
            serve_outbox(&remote, &uri, &format!("/users/{name}"), 60, 20);
            ids.push(id);
        }
        // Signed on behalf of alice, as after a follow.
        for id in &ids {
            sqlx::query(
                "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
                 VALUES ($1, $2, now(), now())",
            )
            .bind(ctx.alice_id.parse::<i64>().unwrap())
            .bind(id)
            .execute(&ctx.db)
            .await
            .unwrap();
        }
        let size = || async {
            sqlx::query_scalar::<_, i64>("SELECT pg_database_size(current_database())")
                .fetch_one(&ctx.db)
                .await
                .unwrap()
        };
        let before = size().await;
        remote.forget_requests();
        let mut times = Vec::new();
        let mut stored = 0;
        for id in &ids {
            let start = Instant::now();
            let done = eunha::federation::backfill::backfill(&ctx.state, *id)
                .await
                .unwrap();
            times.push(start.elapsed().as_secs_f64() * 1000.0);
            stored += done.stored;
        }
        sqlx::query("VACUUM ANALYZE statuses")
            .execute(&ctx.db)
            .await
            .unwrap();
        let after = size().await;
        let heap: i64 = sqlx::query_scalar(
            "SELECT coalesce(sum(pg_column_size(s.*)), 0)::bigint FROM statuses s
             JOIN accounts a ON a.id = s.account_id WHERE a.domain IS NOT NULL",
        )
        .fetch_one(&ctx.db)
        .await
        .unwrap();
        times.sort_by(f64::total_cmp);
        let requests = remote.requests().len();
        eprintln!(
            "backfill_posts = {posts}: {ACCOUNTS} accounts, {stored} posts stored, \
             {requests} requests ({:.1} per account), \
             median {:.1} ms, p95 {:.1} ms per account, \
             database grew {} KiB ({:.0} B per post; status rows alone {:.0} B per post)",
            requests as f64 / ACCOUNTS as f64,
            times[ACCOUNTS / 2],
            times[ACCOUNTS * 95 / 100],
            (after - before) / 1024,
            (after - before) as f64 / stored as f64,
            heap as f64 / stored as f64,
        );
    }
}
