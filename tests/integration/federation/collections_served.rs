//! What Mastodon serves of an account and its posts beyond the actor and
//! the posts themselves: a post's replies, likes and shares, the thread it
//! started, the account's featured hashtags, the instance actor's outbox,
//! and what the actor document says of them.

use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::TestContext;

async fn post(ctx: &TestContext, token: &str, body: &Value) -> String {
    let resp = ctx
        .api
        .post_json("/api/v1/statuses", Some(token), body)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let status: Value = resp.json().await.unwrap();
    status["id"].as_str().expect("status id").to_string()
}

async fn ap(ctx: &TestContext, path: &str) -> Value {
    let resp = ctx.api.ap_get(path, None).await;
    let status = resp.status();
    let text = resp.text().await.unwrap();
    assert_eq!(status, StatusCode::OK, "{path}: {text}");
    serde_json::from_str(&text).unwrap_or_else(|_| panic!("{path} is not JSON: {text:.120}"))
}

/// `ActivityPub::RepliesController`: the author's own replies first, then
/// everyone else's, and a local reply embedded.
#[tokio::test]
async fn replies_are_the_authors_then_everyone_elses() {
    let ctx = TestContext::new("ap-replies").await;
    let id = post(
        &ctx,
        &ctx.alice_token,
        &json!({"status": "a thread", "visibility": "public"}),
    )
    .await;
    let own = post(
        &ctx,
        &ctx.alice_token,
        &json!({"status": "and more", "visibility": "public", "in_reply_to_id": id}),
    )
    .await;
    let other = post(
        &ctx,
        &ctx.bob_token,
        &json!({"status": "@alice hi", "visibility": "public", "in_reply_to_id": id}),
    )
    .await;
    // Not served: a private reply.
    post(
        &ctx,
        &ctx.bob_token,
        &json!({"status": "@alice psst", "visibility": "private", "in_reply_to_id": id}),
    )
    .await;

    let base = format!("https://{}/users/alice/statuses/{id}/replies", ctx.domain);
    let replies = ap(&ctx, &format!("/users/alice/statuses/{id}/replies")).await;
    assert_eq!(replies["id"].as_str(), Some(base.as_str()));
    assert_eq!(replies["type"].as_str(), Some("Collection"));
    let first = &replies["first"];
    assert_eq!(first["type"].as_str(), Some("CollectionPage"));
    assert_eq!(
        first["id"].as_str(),
        Some(format!("{base}?page=true").as_str())
    );
    assert_eq!(first["partOf"].as_str(), Some(base.as_str()));
    assert_eq!(
        first["next"].as_str(),
        Some(format!("{base}?only_other_accounts=true&page=true").as_str())
    );
    let items = first["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{first}");
    assert_eq!(
        items[0]["type"].as_str(),
        Some("Note"),
        "a local reply is embedded"
    );
    assert!(items[0]["id"]
        .as_str()
        .unwrap()
        .ends_with(&format!("/{own}")));

    let others = ap(
        &ctx,
        &format!("/users/alice/statuses/{id}/replies?only_other_accounts=true&page=true"),
    )
    .await;
    assert_eq!(others["type"].as_str(), Some("CollectionPage"));
    assert_eq!(
        others["id"].as_str(),
        Some(format!("{base}?only_other_accounts=true&page=true").as_str())
    );
    assert!(others.get("next").is_none(), "fewer than sixty: {others}");
    let items = others["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "the private reply is not there: {others}");
    assert!(items[0]["id"]
        .as_str()
        .unwrap()
        .ends_with(&format!("/{other}")));

    // The note names the collection it is served at.
    let note = ap(&ctx, &format!("/users/alice/statuses/{id}")).await;
    assert_eq!(note["replies"]["id"].as_str(), Some(base.as_str()));

    // A private post's replies are not there.
    let private = post(
        &ctx,
        &ctx.alice_token,
        &json!({"status": "mine", "visibility": "private"}),
    )
    .await;
    let resp = ctx
        .api
        .ap_get(&format!("/users/alice/statuses/{private}/replies"), None)
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    // Nor another account's post under this one.
    let resp = ctx
        .api
        .ap_get(&format!("/users/alice/statuses/{other}/replies"), None)
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

/// `ActivityPub::LikesController` and `SharesController` say how many, under
/// either scheme; eunha pages through who they are too (`listed-interactions`).
#[tokio::test]
async fn likes_and_shares_are_counted_and_named() {
    let ctx = TestContext::new("ap-likes").await;
    let id = post(
        &ctx,
        &ctx.alice_token,
        &json!({"status": "like me", "visibility": "public"}),
    )
    .await;
    for action in ["favourite", "reblog"] {
        let resp = ctx
            .api
            .post_json(
                &format!("/api/v1/statuses/{id}/{action}"),
                Some(&ctx.bob_token),
                &json!({}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::OK);
    }
    let post_uri = format!("https://{}/users/alice/statuses/{id}", ctx.domain);
    let bob = format!("https://{}/users/bob", ctx.domain);
    for (path, kind) in [("likes", "Like"), ("shares", "Announce")] {
        let doc = ap(&ctx, &format!("/users/alice/statuses/{id}/{path}")).await;
        assert_eq!(
            doc,
            json!({
                "@context": "https://www.w3.org/ns/activitystreams",
                "id": format!("{post_uri}/{path}"),
                "type": "Collection",
                "totalItems": 1,
                "first": format!("{post_uri}/{path}?page=true"),
            })
        );
        let page = ap(
            &ctx,
            &format!("/users/alice/statuses/{id}/{path}?page=true"),
        )
        .await;
        assert_eq!(page["type"], "CollectionPage");
        assert_eq!(page["partOf"], format!("{post_uri}/{path}"));
        assert!(page.get("next").is_none(), "{page}");
        let items = page["items"].as_array().unwrap();
        assert_eq!(items.len(), 1, "{page}");
        assert_eq!(items[0]["type"], kind);
        assert_eq!(items[0]["actor"], bob.as_str());
        assert_eq!(items[0]["object"], post_uri.as_str());
        // Under the numeric scheme too, named by the scheme the account uses.
        let doc = ap(
            &ctx,
            &format!("/ap/users/{}/statuses/{id}/{path}", ctx.alice_id),
        )
        .await;
        assert_eq!(doc["id"], format!("{post_uri}/{path}"));
    }

    // A plain like is no reaction; one with an emoji is listed as both.
    let path = format!("/users/alice/statuses/{id}/reactions");
    assert_eq!(ap(&ctx, &path).await["totalItems"], 0);
    let resp = ctx
        .api
        .put_json(
            &format!("/api/v1/pleroma/statuses/{id}/reactions/🎉"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(ap(&ctx, &path).await["totalItems"], 1);
    for path in ["reactions", "likes"] {
        let page = ap(
            &ctx,
            &format!("/users/alice/statuses/{id}/{path}?page=true"),
        )
        .await;
        assert_eq!(page["items"][0]["content"], "🎉", "{page}");
        assert_eq!(page["items"][0]["actor"], bob.as_str());
    }

    let note = ap(&ctx, &format!("/users/alice/statuses/{id}")).await;
    assert_eq!(note["emojiReactions"], format!("{post_uri}/reactions"));
    assert_eq!(
        note["likes"]["first"],
        format!("{post_uri}/likes?page=true")
    );
    assert_eq!(
        note["shares"]["first"],
        format!("{post_uri}/shares?page=true")
    );
}

/// `ActivityPub::ContextsController`: a thread started here, by the post
/// that started it.
#[tokio::test]
async fn a_thread_is_served_as_its_context() {
    let ctx = TestContext::new("ap-context").await;
    let id = post(
        &ctx,
        &ctx.alice_token,
        &json!({"status": "start", "visibility": "public"}),
    )
    .await;
    let reply = post(
        &ctx,
        &ctx.bob_token,
        &json!({"status": "@alice reply", "visibility": "unlisted", "in_reply_to_id": id}),
    )
    .await;

    let note = ap(&ctx, &format!("/users/alice/statuses/{id}")).await;
    let context = note["context"].as_str().expect("a context").to_owned();
    assert_eq!(
        context,
        format!("https://{}/contexts/{}-{id}", ctx.domain, ctx.alice_id)
    );
    let path = context.trim_start_matches(&format!("https://{}", ctx.domain));
    let doc = ap(&ctx, path).await;
    assert_eq!(doc["id"].as_str(), Some(context.as_str()));
    assert_eq!(doc["type"].as_str(), Some("Collection"));
    assert_eq!(
        doc["attributedTo"].as_str(),
        Some(format!("https://{}/users/alice", ctx.domain).as_str())
    );
    assert_eq!(doc["first"]["type"].as_str(), Some("CollectionPage"));
    assert_eq!(doc["first"]["partOf"].as_str(), Some(context.as_str()));
    let items: Vec<&str> = doc["first"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(items.len(), 2, "{doc}");
    assert!(items[1].ends_with(&format!("/statuses/{reply}")));

    let page = ap(&ctx, &format!("{path}/items?page=true")).await;
    assert_eq!(page["type"].as_str(), Some("CollectionPage"));
    assert_eq!(
        page["id"].as_str(),
        Some(format!("{context}/items?page=true").as_str())
    );
    assert_eq!(page["items"].as_array().map(Vec::len), Some(2));

    let resp = ctx.api.ap_get("/contexts/1-2", None).await;
    assert_eq!(
        resp.status(),
        StatusCode::INTERNAL_SERVER_ERROR,
        "as Mastodon fails on a conversation it does not find"
    );
}

/// The actor names what Mastodon's names, and its featured hashtags and
/// profile hashtags are served.
#[tokio::test]
async fn the_actor_names_its_hashtags_and_settings() {
    let ctx = TestContext::new("ap-actor-tags").await;
    let resp = ctx
        .api
        .patch_multipart(
            "/api/v1/accounts/update_credentials",
            &ctx.alice_token,
            &[
                ("note", "I like #Cats and #dogs"),
                ("attribution_domains[]", "https://Blog.example"),
            ],
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = ctx
        .api
        .post_json(
            "/api/v1/featured_tags",
            Some(&ctx.alice_token),
            &json!({"name": "#Cats"}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let featured: Value = resp.json().await.unwrap();
    assert_eq!(
        featured["name"].as_str(),
        Some("Cats"),
        "as it was featured"
    );

    let actor = ap(&ctx, "/users/alice").await;
    let base = format!("https://{}/users/alice", ctx.domain);
    assert_eq!(
        actor["webfinger"].as_str(),
        Some(format!("alice@{}", ctx.domain).as_str())
    );
    assert_eq!(
        actor["featuredTags"].as_str(),
        Some(format!("{base}/collections/tags").as_str())
    );
    assert_eq!(actor["memorial"], json!(false));
    assert_eq!(actor["showFeatured"], json!(true));
    assert_eq!(actor["showMedia"], json!(true));
    assert!(actor["showRepliesInMedia"].is_boolean());
    assert!(actor["published"].as_str().unwrap().ends_with("T00:00:00Z"));
    assert!(actor["interactionPolicy"]["canFeature"]["automaticApproval"].is_array());
    assert_eq!(actor["attributionDomains"], json!(["Blog.example"]));
    assert!(actor.get("movedTo").is_none(), "not moved: {actor}");
    let context = actor["@context"].as_array().unwrap();
    assert_eq!(context[2], "https://purl.archive.org/socialweb/webfinger");
    assert_eq!(context.last().unwrap()["Hashtag"], "as:Hashtag");
    let tags: Vec<&str> = actor["tag"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["type"] == "Hashtag")
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(tags, ["#cats", "#dogs"]);

    let collection = ap(&ctx, "/users/alice/collections/tags").await;
    assert_eq!(
        collection,
        json!({
            "@context": ["https://www.w3.org/ns/activitystreams", {"Hashtag": "as:Hashtag"}],
            "id": format!("{base}/collections/tags"),
            "type": "Collection",
            "totalItems": 1,
            "items": [{
                "type": "Hashtag",
                "href": format!("https://{}/@alice/tagged/cats", ctx.domain),
                "name": "#Cats",
            }],
        })
    );

    // A bio without them leaves the account none.
    ctx.api
        .patch_multipart(
            "/api/v1/accounts/update_credentials",
            &ctx.alice_token,
            &[("note", "nothing")],
        )
        .await;
    let actor = ap(&ctx, "/users/alice").await;
    assert!(
        !actor["tag"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["type"] == "Hashtag"),
        "{actor}"
    );
}

/// The instance actor's inbox and outbox are beneath it, as Mastodon's are.
#[tokio::test]
async fn the_instance_actor_has_its_own_outbox() {
    let ctx = TestContext::new("ap-instance-outbox").await;
    let actor = ap(&ctx, "/actor").await;
    let base = format!("https://{}/actor", ctx.domain);
    assert_eq!(
        actor["inbox"].as_str(),
        Some(format!("{base}/inbox").as_str())
    );
    assert_eq!(
        actor["outbox"].as_str(),
        Some(format!("{base}/outbox").as_str())
    );
    let outbox = ap(&ctx, "/actor/outbox").await;
    assert_eq!(
        outbox["id"].as_str(),
        Some(format!("{base}/outbox").as_str())
    );
    assert_eq!(outbox["type"].as_str(), Some("OrderedCollection"));
    assert_eq!(outbox["totalItems"], json!(0));
}

/// A preview card that named alice as its author from a domain she did not
/// list is hers once she lists it.
#[tokio::test]
async fn listing_an_attribution_domain_credits_its_cards() {
    let ctx = TestContext::new("ap-reattribution").await;
    let alice: i64 = ctx.alice_id.parse().unwrap();
    let card: i64 = sqlx::query_scalar(
        r#"INSERT INTO preview_cards (url, title, unverified_author_account_id, created_at, updated_at)
           VALUES ('https://news.blog.example/post', 'A post', $1, now(), now()) RETURNING id"#,
    )
    .bind(alice)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    let resp = ctx
        .api
        .patch_multipart(
            "/api/v1/accounts/update_credentials",
            &ctx.alice_token,
            &[("attribution_domains[]", "blog.example")],
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let (author, unverified): (Option<i64>, Option<i64>) = sqlx::query_as(
        "SELECT author_account_id, unverified_author_account_id FROM preview_cards WHERE id = $1",
    )
    .bind(card)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!((author, unverified), (Some(alice), None));
}

/// `CreateFeaturedTagService` and `RemoveFeaturedTagService`: an `Add` and a
/// `Remove` of the hashtag to everyone the account reaches, once.
#[tokio::test]
async fn featuring_a_hashtag_is_announced_to_followers() {
    let ctx = TestContext::new("ap-featured-tag-add").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, alice_id, "test-private-key", "")
        .await
        .unwrap();
    let remote_inbox = "https://remote.invalid/users/rob/inbox";
    let remote_id = eunha::db::snowflake::next_id();
    sqlx::query(
        "INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key, inbox_url, outbox_url, shared_inbox_url, protocol, created_at, updated_at)
         VALUES ($1, 'rob', 'remote.invalid', 'rob', '', $2, $2, 'k', $3, $2, '', 1, now(), now())",
    )
    .bind(remote_id)
    .bind("https://remote.invalid/users/rob")
    .bind(remote_inbox)
    .execute(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(remote_id)
    .bind(alice_id)
    .execute(&ctx.db)
    .await
    .unwrap();

    let delivered = |kind: &'static str| {
        let db = ctx.db.clone();
        async move {
            sqlx::query_scalar::<_, Value>(
                "SELECT payload->'activity' FROM eunha.ojak_queue
                 WHERE queue IN ('delivery', 'delivery-priority') AND payload->>'inbox' = $1
                   AND payload->'activity'->>'type' = $2",
            )
            .bind(remote_inbox)
            .bind(kind)
            .fetch_all(&db)
            .await
            .unwrap()
        }
    };

    for _ in 0..2 {
        let resp = ctx
            .api
            .post_json(
                "/api/v1/featured_tags",
                Some(&ctx.alice_token),
                &json!({"name": "Cats"}),
            )
            .await;
        assert_eq!(resp.status(), StatusCode::OK);
    }
    let adds = delivered("Add").await;
    assert_eq!(adds.len(), 1, "once, when it is new: {adds:?}");
    let base = format!("https://{}/users/alice", ctx.domain);
    assert_eq!(adds[0]["actor"].as_str(), Some(base.as_str()));
    assert_eq!(
        adds[0]["target"].as_str(),
        Some(format!("{base}/collections/featured").as_str())
    );
    assert_eq!(
        adds[0]["object"],
        json!({
            "type": "Hashtag",
            "href": format!("https://{}/@alice/tagged/cats", ctx.domain),
            "name": "#Cats",
        })
    );

    let resp = ctx
        .api
        .post_json(
            "/api/v1/tags/cats/unfeature",
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let removes = delivered("Remove").await;
    assert_eq!(removes.len(), 1, "{removes:?}");
    assert_eq!(removes[0]["object"]["name"].as_str(), Some("#Cats"));
}

/// The collections the status at `uri` links to, once they are `want`, or
/// what they are when they never become it.
async fn eventually_tagged(db: &sqlx::PgPool, uri: &str, want: Vec<i64>) {
    let tagged = || async {
        let mut ids: Vec<i64> = sqlx::query_scalar(
            r#"SELECT t.object_id FROM tagged_objects t JOIN statuses s ON s.id = t.status_id
               WHERE s.uri = $1 AND t.ap_type = 'FeaturedCollection'"#,
        )
        .bind(uri)
        .fetch_all(db)
        .await
        .unwrap();
        ids.sort_unstable();
        ids
    };
    for _ in 0..50 {
        if tagged().await == want {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(tagged().await, want);
}

/// `Create#process_tagged_collection` and
/// `ProcessStatusUpdateService#update_tagged_objects!`: the collections a
/// remote post's `FeaturedCollection` tags name are what it links to, and
/// an edit that no longer names one drops it.
#[tokio::test]
async fn a_remote_post_links_to_the_collections_it_tags() {
    let ctx = TestContext::new("ap-tagged-in").await;
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let rob = "https://remote.invalid/users/rob";
    let rob_id = eunha::db::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key,
                                 inbox_url, outbox_url, protocol, created_at, updated_at)
           VALUES ($1, 'rob', 'remote.invalid', 'rob', '', $2, $2, $3, $2 || '/inbox',
                   $2 || '/outbox', 1, now(), now())"#,
    )
    .bind(rob_id)
    .bind(rob)
    .bind(&pub_pem)
    .execute(&ctx.db)
    .await
    .unwrap();
    // Alice follows rob, so that his posts are taken in.
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(ctx.alice_id.parse::<i64>().unwrap())
    .bind(rob_id)
    .execute(&ctx.db)
    .await
    .unwrap();
    let remote_collection = "https://remote.invalid/collections/7";
    let remote_cid: i64 = sqlx::query_scalar(
        r#"INSERT INTO collections (account_id, name, uri, local, sensitive, discoverable, created_at, updated_at)
           VALUES ($1, 'Rob''s', $2, false, false, true, now(), now()) RETURNING id"#,
    )
    .bind(rob_id)
    .bind(remote_collection)
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    let mine: Value = ctx
        .api
        .post_json(
            "/api/v1/collections",
            Some(&ctx.alice_token),
            &json!({"name": "Alice's", "discoverable": true}),
        )
        .await
        .json()
        .await
        .unwrap();
    let local_cid: i64 = mine["collection"]["id"].as_str().unwrap().parse().unwrap();
    let local_collection = format!(
        "https://{}/ap/users/{}/collections/{local_cid}",
        ctx.domain, ctx.alice_id
    );

    let note_id = format!("{rob}/statuses/1");
    let note = |tags: Value, updated: Option<&str>| {
        let mut note = json!({
            "id": &note_id,
            "type": "Note",
            "attributedTo": rob,
            "to": ["https://www.w3.org/ns/activitystreams#Public"],
            "content": "<p>see these</p>",
            "published": "2026-01-01T00:00:00Z",
            "tag": tags,
        });
        if let Some(updated) = updated {
            note["updated"] = json!(updated);
        }
        note
    };
    let send = |activity: Value| {
        let api = &ctx.api;
        let pem = priv_pem.clone();
        async move {
            let resp = api
                .post_signed("/inbox", &activity, &format!("{rob}#main-key"), &pem)
                .await;
            assert!(resp.status().is_success(), "{}", resp.status());
        }
    };
    send(json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{rob}/statuses/1/activity"),
        "type": "Create",
        "actor": rob,
        "to": ["https://www.w3.org/ns/activitystreams#Public"],
        "object": note(
            json!([
                {"type": "FeaturedCollection", "id": remote_collection},
                {"type": "FeaturedCollection", "id": local_collection},
            ]),
            None,
        ),
    }))
    .await;
    let mut both = vec![remote_cid, local_cid];
    both.sort_unstable();
    eventually_tagged(&ctx.db, &note_id, both).await;

    send(json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{rob}/statuses/1#updates/1"),
        "type": "Update",
        "actor": rob,
        "to": ["https://www.w3.org/ns/activitystreams#Public"],
        "object": note(
            json!([{"type": "FeaturedCollection", "id": local_collection}]),
            Some("2026-01-02T00:00:00Z"),
        ),
    }))
    .await;
    eventually_tagged(&ctx.db, &note_id, vec![local_cid]).await;
}

/// `ActivityPub::NoteSerializer#virtual_tags` ends with the post's
/// `tagged_objects`' collections, each as `FeaturedCollectionSerializer`
/// writes one, and the context gains the terms that serializer declares.
#[tokio::test]
async fn a_notes_tagged_collections_are_among_its_tags() {
    let ctx = TestContext::new("ap-note-tagged-collection").await;
    let mine: Value = ctx
        .api
        .post_json(
            "/api/v1/collections",
            Some(&ctx.alice_token),
            &json!({"name": "Alice's", "discoverable": true}),
        )
        .await
        .json()
        .await
        .unwrap();
    let cid: i64 = mine["collection"]["id"].as_str().unwrap().parse().unwrap();
    let status: Value = ctx
        .api
        .post_status(&ctx.alice_token, "see this #hashtag", "public")
        .await;
    sqlx::query(
        "INSERT INTO tagged_objects (status_id, object_type, object_id, ap_type, created_at, updated_at)
         VALUES ($1, 'Collection', $2, 'FeaturedCollection', now(), now())",
    )
    .bind(status["id"].as_str().unwrap().parse::<i64>().unwrap())
    .bind(cid)
    .execute(&ctx.db)
    .await
    .unwrap();

    let uri = status["uri"].as_str().unwrap();
    let path = uri
        .strip_prefix(&format!("https://{}", ctx.domain))
        .unwrap();
    let note = ap(&ctx, path).await;
    let tags = note["tag"].as_array().unwrap();
    assert_eq!(tags.len(), 2, "{tags:?}");
    assert_eq!(tags[0]["type"], "Hashtag");
    let collection = &tags[1];
    assert_eq!(collection["type"], "FeaturedCollection");
    assert_eq!(
        collection["id"],
        json!(format!(
            "https://{}/ap/users/{}/collections/{cid}",
            ctx.domain, ctx.alice_id
        ))
    );
    assert_eq!(collection["name"], "Alice's");
    assert_eq!(collection["totalItems"], 0);
    let terms = note["@context"][1].as_object().unwrap();
    assert!(terms.contains_key("FeaturedCollection"), "{terms:?}");
    assert!(terms.contains_key("discoverable"), "{terms:?}");
}
