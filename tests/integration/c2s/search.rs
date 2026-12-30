use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::TestContext;

/// Search by username finds the matching account.
#[tokio::test]
async fn test_search_accounts() {
    let ctx = TestContext::new("search-acct").await;

    let resp = ctx
        .api
        .get(
            "/api/v2/search?q=alice&type=accounts",
            Some(&ctx.alice_token),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = resp.json().await.unwrap();

    let accounts = body["accounts"].as_array().unwrap();
    assert!(accounts
        .iter()
        .any(|a| a["username"].as_str() == Some("alice")));
}

/// Deliberate divergence: literal database post search without Elasticsearch.
#[tokio::test]
async fn test_search_statuses_without_elasticsearch() {
    let ctx = TestContext::new("search-status").await;
    let post = ctx
        .api
        .post_status(&ctx.alice_token, "UniqueTerm12345 100%_done", "private")
        .await;
    ctx.api
        .post_status(&ctx.alice_token, "100XYZQdone", "public")
        .await;
    for path in [
        "/api/v2/search?q=uniqueterm12345&type=statuses",
        "/api/v2/search?q=uniqueterm12345",
        "/api/v2/search?q=100%25_done&type=statuses",
    ] {
        let resp = ctx.api.get(path, Some(&ctx.alice_token)).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["statuses"].as_array().unwrap().len(), 1, "{path}");
        assert_eq!(body["statuses"][0]["id"], post["id"], "{path}");
    }
    for token in [None, Some(ctx.bob_token.as_str())] {
        let body: Value = ctx
            .api
            .get("/api/v2/search?q=uniqueterm12345&type=statuses", token)
            .await
            .json()
            .await
            .unwrap();
        assert!(body["statuses"].as_array().unwrap().is_empty());
    }
    for query in ["100X_done", "100%25Xdone"] {
        let body: Value = ctx
            .api
            .get(
                &format!("/api/v2/search?q={query}&type=statuses"),
                Some(&ctx.alice_token),
            )
            .await
            .json()
            .await
            .unwrap();
        assert!(body["statuses"].as_array().unwrap().is_empty());
    }
    let body: Value = ctx
        .api
        .get(
            "/api/v2/search?q=uniqueterm12345&type=statuses&offset=1",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(body["statuses"].as_array().unwrap().is_empty());
}

/// Public search respects opt-in and filters muted authors before pagination.
#[tokio::test]
async fn test_search_database_post_scope_and_filters() {
    let ctx = TestContext::new("search-db-scope").await;
    let own = ctx
        .api
        .post_status(&ctx.alice_token, "scopeterm999", "public")
        .await;
    let other = ctx
        .api
        .post_status(&ctx.bob_token, "scopeterm999", "public")
        .await;
    sqlx::query("UPDATE accounts SET indexable = false WHERE id = $1")
        .bind(ctx.bob_id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();
    let path = "/api/v2/search?q=scopeterm999&type=statuses&limit=1";
    let body: Value = ctx
        .api
        .get(path, Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(body["statuses"][0]["id"], own["id"]);
    sqlx::query("UPDATE accounts SET indexable = true WHERE id = $1")
        .bind(ctx.bob_id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();
    let body: Value = ctx
        .api
        .get(path, Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(body["statuses"][0]["id"], other["id"]);
    let response = ctx
        .api
        .post_json(
            &format!("/api/v1/accounts/{}/mute", ctx.bob_id),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = ctx
        .api
        .get(path, Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(body["statuses"][0]["id"], own["id"]);
}

/// Words of two Korean, Chinese or Japanese letters are found by their index,
/// and just the same without it. `ensure` builds both and drops both.
#[tokio::test]
async fn test_search_finds_words_of_two_letters() {
    use eunha::search::index::{ensure, Ensured, PAIRS, TRIGRAMS};

    let ctx = TestContext::new("search-pairs").await;
    let mut ids = Vec::new();
    for text in [
        "은하수를 건너",
        "작은 은하 하수구",
        "銀河鉄道 AI",
        "은 하나",
        "Milky way 100%",
    ] {
        let post = ctx.api.post_status(&ctx.alice_token, text, "public").await;
        ids.push(post["id"].as_str().unwrap().to_string());
    }
    let warned = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "hidden", "spoiler_text": "은하 이야기"}),
        )
        .await;
    let warned: Value = warned.json().await.unwrap();
    ids.push(warned["id"].as_str().unwrap().to_string());
    let expected: [(&str, &[usize]); 9] = [
        ("은하", &[5, 1, 0]),
        ("은하수", &[0]),
        // Both pairs are in the second post, but not the words in a row.
        ("은하 하수", &[1]),
        ("하수 은하", &[]),
        ("銀河", &[2]),
        ("ai", &[2]),
        ("은하%", &[]),
        ("0%", &[4]),
        ("milky", &[4]),
    ];

    for built in [false, true, false] {
        let done = ensure(&ctx.db, built).await.unwrap();
        if built {
            assert!(done.contains(&Ensured::Built(PAIRS)), "{done:?}");
            assert!(ensure(&ctx.db, true)
                .await
                .unwrap()
                .iter()
                .all(|again| matches!(again, Ensured::Unavailable(TRIGRAMS, _))));
        }
        for (query, posts) in &expected {
            let posts: Vec<&String> = posts.iter().map(|&i| &ids[i]).collect();
            let found = posts_found(&ctx, &ctx.alice_token, query, "").await;
            assert_eq!(found.iter().collect::<Vec<_>>(), posts, "{query} {built}");
        }
    }
}

/// The ids of the posts a search finds, in order.
async fn posts_found(ctx: &TestContext, token: &str, query: &str, more: &str) -> Vec<String> {
    let query = urlencoding::encode(query);
    let resp = ctx
        .api
        .get(
            &format!("/api/v2/search?q={query}&type=statuses{more}"),
            Some(token),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK, "{query}{more}");
    let body: Value = resp.json().await.unwrap();
    body["statuses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap().to_string())
        .collect()
}

/// Deliberate divergence: a search for a word finds the public posts tagged
/// with it, as the hashtag's timeline does, whether or not their author is
/// `indexable`. An untagged post still needs that.
#[tokio::test]
async fn test_search_finds_posts_by_hashtag() {
    let ctx = TestContext::new("search-by-tag").await;
    let post = async |text: &str, visibility: &str| {
        ctx.api.post_status(&ctx.bob_token, text, visibility).await["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let tagged = post("그림 친구 구해요 #연친소", "public").await;
    let both = post("#연친소 #그림", "public").await;
    post("연친소 하고 싶다", "public").await;
    post("조용히 #연친소", "unlisted").await;
    post("우리끼리 #연친소", "private").await;
    post("비슷한 말 #연친소2", "public").await;
    // Another server's post has the `#` and the name in separate elements.
    sqlx::query("UPDATE statuses SET text = $1 WHERE id = $2")
        .bind("<p><a href=\"https://remote.example/tags/x\">#<span>연친소</span></a></p>")
        .bind(tagged.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();
    sqlx::query("UPDATE accounts SET indexable = false WHERE id = $1")
        .bind(ctx.bob_id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();

    let alice = ctx.alice_token.as_str();
    let timeline: Value = ctx
        .api
        .get(
            &format!("/api/v1/timelines/tag/{}", urlencoding::encode("연친소")),
            Some(alice),
        )
        .await
        .json()
        .await
        .unwrap();
    let timeline: Vec<&str> = timeline
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(timeline, [both.as_str(), tagged.as_str()]);
    for query in ["연친소", "#연친소", "＃연친소"] {
        assert_eq!(
            posts_found(&ctx, alice, query, "").await,
            timeline,
            "{query}"
        );
    }

    // Several words are a post tagged with every one of them.
    for query in ["연친소 그림", "#그림 #연친소"] {
        assert_eq!(posts_found(&ctx, alice, query, "").await, [both.as_str()]);
    }
    assert!(posts_found(&ctx, alice, "연친소 없는말", "")
        .await
        .is_empty());

    // Pages go on where the last ended.
    let page = posts_found(&ctx, alice, "연친소", "&limit=1").await;
    assert_eq!(page, [both.as_str()]);
    let page = posts_found(&ctx, alice, "연친소", "&limit=1&offset=1").await;
    assert_eq!(page, [tagged.as_str()]);
    let page = posts_found(&ctx, alice, "연친소", &format!("&max_id={both}")).await;
    assert_eq!(page, [tagged.as_str()]);
    let by_alice = format!("&account_id={}", ctx.alice_id);
    assert!(posts_found(&ctx, alice, "연친소", &by_alice)
        .await
        .is_empty());

    // The moderators keep a hashtag out of searches, or its feed closed.
    sqlx::query("UPDATE tags SET listable = false WHERE name = '연친소'")
        .execute(&ctx.db)
        .await
        .unwrap();
    assert!(posts_found(&ctx, alice, "연친소", "").await.is_empty());
    sqlx::query("UPDATE tags SET listable = NULL WHERE name = '연친소'")
        .execute(&ctx.db)
        .await
        .unwrap();
    assert_eq!(posts_found(&ctx, alice, "연친소", "").await, timeline);

    // A mute hides them, as it does the posts found by their text.
    ctx.api
        .post_json(
            &format!("/api/v1/accounts/{}/mute", ctx.bob_id),
            Some(alice),
            &json!({}),
        )
        .await;
    assert!(posts_found(&ctx, alice, "연친소", "").await.is_empty());
}

/// Deliberate divergence: no search finds a direct message, for whoever wrote
/// it or received it, and it takes no place on a page.
#[tokio::test]
async fn test_search_leaves_out_direct_messages() {
    let ctx = TestContext::new("search-direct").await;
    let (alice, bob) = (ctx.alice_token.as_str(), ctx.bob_token.as_str());
    let post = ctx
        .api
        .post_status(alice, "@bob quokka777 in the open #wombat777", "private")
        .await;
    let post = post["id"].as_str().unwrap();
    let mut messages = vec![];
    for (from, text) in [
        (alice, "@bob quokka777 between us #wombat777"),
        (bob, "@alice quokka777 indeed #wombat777"),
        (alice, "quokka777 a note to myself #wombat777"),
    ] {
        let message = ctx.api.post_status(from, text, "direct").await;
        assert_eq!(message["visibility"], "direct", "{message}");
        messages.push(message);
    }
    let warned: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(alice),
            &json!({
                "status": "@bob hidden",
                "spoiler_text": "quokka777",
                "visibility": "direct",
            }),
        )
        .await
        .json()
        .await
        .unwrap();
    // Nor one kept, which a post would be found by.
    for kept in [&messages[0], &warned] {
        for action in ["favourite", "bookmark"] {
            let path = format!("/api/v1/statuses/{}/{action}", kept["id"].as_str().unwrap());
            let resp = ctx.api.post_json(&path, Some(bob), &json!({})).await;
            assert_eq!(resp.status(), StatusCode::OK, "{action}");
        }
    }

    // By text, by hashtag, by account, and on a page of one.
    let of_alice = format!("&account_id={}", ctx.alice_id);
    for query in ["quokka777", "wombat777", "#wombat777"] {
        for more in ["", "&limit=1", of_alice.as_str()] {
            assert_eq!(
                posts_found(&ctx, alice, query, more).await,
                [post],
                "{query}{more}"
            );
        }
        let of_bob = format!("&account_id={}", ctx.bob_id);
        for token in [alice, bob] {
            assert!(
                posts_found(&ctx, token, query, &of_bob).await.is_empty(),
                "{query}"
            );
        }
    }
    let body: Value = ctx
        .api
        .get("/api/v2/search?q=quokka777&resolve=true", Some(alice))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(body["statuses"].as_array().unwrap().len(), 1, "{body}");

    // Its address is a link to it, for the two of them alone.
    let url = messages[0]["url"].as_str().unwrap();
    let path = format!("/api/v2/search?q={url}&resolve=true");
    for token in [alice, bob] {
        let body: Value = ctx.api.get(&path, Some(token)).await.json().await.unwrap();
        assert_eq!(body["statuses"][0]["id"], messages[0]["id"], "{body}");
    }
    let (_, carol) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@example.com").await;
    let body: Value = ctx.api.get(&path, Some(&carol)).await.json().await.unwrap();
    assert!(body["statuses"].as_array().unwrap().is_empty(), "{body}");
}

/// Deliberate divergence: no search names a hashtag that only direct messages
/// have, until a post has it, and again once that is deleted.
#[tokio::test]
async fn test_search_names_no_hashtag_of_direct_messages() {
    let ctx = TestContext::new("search-direct-tag").await;
    let (alice, bob) = (ctx.alice_token.as_str(), ctx.bob_token.as_str());
    let names = async |token: Option<&str>, query: &str| -> Vec<String> {
        let more = if token.is_some() { "&limit=1" } else { "" };
        let path = format!("/api/v2/search?q={query}&type=hashtags{more}");
        let body: Value = ctx.api.get(&path, token).await.json().await.unwrap();
        body["hashtags"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect()
    };
    let nobody: [&str; 0] = [];
    for text in ["@bob #numbat7 one", "@bob #numbat7 two"] {
        ctx.api.post_status(alice, text, "direct").await;
    }
    // Following it is nobody else's business either.
    ctx.api
        .post_json("/api/v1/tags/numbat7/follow", Some(alice), &json!({}))
        .await;
    for token in [None, Some(alice), Some(bob)] {
        for query in ["numb", "numbat7", "%23numbat7"] {
            assert_eq!(names(token, query).await, nobody, "{query}");
        }
    }
    let suggested = async || -> Value {
        ctx.api
            .get("/api/v1/featured_tags/suggestions", Some(alice))
            .await
            .json()
            .await
            .unwrap()
    };
    assert_eq!(suggested().await, json!([]));

    // It takes no place on a page.
    ctx.api
        .post_status(bob, "a #numbat77 in the open", "public")
        .await;
    for token in [None, Some(alice)] {
        assert_eq!(names(token, "numb").await, ["numbat77"]);
    }

    let mut open = vec![];
    for text in ["#numbat7 here", "#numbat7 there"] {
        open.push(ctx.api.post_status(alice, text, "unlisted").await);
    }
    assert_eq!(names(Some(bob), "numb").await, ["numbat7"]);
    assert_eq!(suggested().await[0]["name"], "numbat7");
    for post in open {
        let path = format!("/api/v1/statuses/{}", post["id"].as_str().unwrap());
        let resp = ctx.api.delete(&path, alice).await;
        assert_eq!(resp.status(), StatusCode::OK);
    }
    assert_eq!(names(Some(bob), "numb").await, ["numbat77"]);

    // A moderator may let it in all the same.
    sqlx::query("UPDATE tags SET listable = true WHERE name = 'numbat7'")
        .execute(&ctx.db)
        .await
        .unwrap();
    assert_eq!(names(Some(bob), "numb").await, ["numbat7"]);
}

/// A post from another server limited to some people is in no conversation, so
/// whoever it mentions still finds it.
#[tokio::test]
async fn test_search_finds_a_limited_post() {
    let ctx = TestContext::new("search-limited").await;
    let post = ctx
        .api
        .post_status(&ctx.alice_token, "@bob numbat777", "direct")
        .await;
    let id = post["id"].as_str().unwrap();
    assert!(posts_found(&ctx, &ctx.bob_token, "numbat777", "")
        .await
        .is_empty());
    sqlx::query("UPDATE statuses SET visibility = 4 WHERE id = $1")
        .bind(id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();
    assert_eq!(
        posts_found(&ctx, &ctx.bob_token, "numbat777", "").await,
        [id]
    );
}

/// A hashtag feed closed to the searcher does not open through a search.
#[tokio::test]
async fn test_search_by_hashtag_respects_feed_access() {
    let ctx = TestContext::new("search-tag-access").await;
    ctx.api
        .post_status(&ctx.bob_token, "a #closedfeed999 post", "public")
        .await;
    sqlx::query("UPDATE accounts SET indexable = false WHERE id = $1")
        .bind(ctx.bob_id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();
    crate::helpers::set_setting(&ctx.db, "local_topic_feed_access", "disabled").await;
    assert!(posts_found(&ctx, &ctx.alice_token, "closedfeed999", "")
        .await
        .is_empty());
    assert_eq!(
        posts_found(&ctx, &ctx.bob_token, "closedfeed999", "")
            .await
            .len(),
        1,
        "the author still finds their own"
    );
}

/// Search without a type param returns accounts, statuses, and hashtags.
#[tokio::test]
async fn test_search_all_types() {
    let ctx = TestContext::new("search-all").await;

    ctx.api
        .post_status(&ctx.alice_token, "searching #alltype999 here", "public")
        .await;

    let body: Value = ctx
        .api
        .get("/api/v2/search?q=alltype999", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();

    for key in ["accounts", "statuses", "hashtags", "collections"] {
        assert!(body[key].is_array(), "{key} missing from search result");
    }
    assert_eq!(body["hashtags"][0]["name"], "alltype999");
}

/// `params.require(:q)`: a missing or blank query is a 400, and
/// `require_valid_pagination_options!` refuses a negative limit or offset.
#[tokio::test]
async fn test_search_parameter_validation() {
    let ctx = TestContext::new("search-params").await;

    for path in [
        "/api/v2/search",
        "/api/v2/search?q=",
        "/api/v2/search?q=%20%20",
        "/api/v2/search?q=alice&limit=-1",
        "/api/v2/search?q=alice&type=accounts&offset=-1",
    ] {
        let resp = ctx.api.get(path, Some(&ctx.alice_token)).await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{path}");
    }

    // `limit=0` is a valid request for nothing.
    let body: Value = ctx
        .api
        .get("/api/v2/search?q=alice&limit=0", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(body["accounts"].as_array().unwrap().is_empty());
}

/// `SearchService`: the offset applies only to a search of one type — a
/// mixed search always starts from the first result.
#[tokio::test]
async fn test_search_offset_needs_a_type() {
    let ctx = TestContext::new("search-offset").await;

    let mixed: Value = ctx
        .api
        .get("/api/v2/search?q=alice&offset=5", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        mixed["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["username"] == "alice"),
        "an untyped search ignores the offset: {mixed}",
    );

    let typed: Value = ctx
        .api
        .get(
            "/api/v2/search?q=alice&type=accounts&offset=5",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(
        typed["accounts"].as_array().unwrap().is_empty(),
        "a typed search pages past what there is: {typed}",
    );
}

/// People of the same rank are in one order on every page, so that going on
/// from page to page brings each of them once.
#[tokio::test]
async fn test_search_account_pages_neither_repeat_nor_skip() {
    let ctx = TestContext::new("search-ties").await;
    let ids: Vec<i64> = sqlx::query_scalar(
        "INSERT INTO accounts (username, domain, created_at, updated_at) \
         SELECT 'tiedrank' || lpad(n::text, 2, '0'), 'ties.example', now(), now() \
         FROM generate_series(1, 45) AS n RETURNING id",
    )
    .fetch_all(&ctx.db)
    .await
    .unwrap();
    let mut expected: Vec<String> = ids.iter().map(i64::to_string).collect();
    expected.sort_by_key(|id| id.parse::<i64>().unwrap());

    let mut found: Vec<String> = vec![];
    for offset in (0..50).step_by(10) {
        let page: Value = ctx
            .api
            .get(
                &format!("/api/v2/search?q=tiedrank&type=accounts&limit=10&offset={offset}"),
                Some(&ctx.alice_token),
            )
            .await
            .json()
            .await
            .unwrap();
        found.extend(
            page["accounts"]
                .as_array()
                .unwrap()
                .iter()
                .map(|a| a["id"].as_str().unwrap().to_string()),
        );
    }
    assert_eq!(found, expected);
}

/// `AccountSearchService::MIN_QUERY_LENGTH`: an anonymous query shorter than
/// three characters ranks nothing, a signed-in one does, and anonymous
/// `following` is ignored rather than refused.
#[tokio::test]
async fn test_search_accounts_anonymous_rules() {
    let ctx = TestContext::new("search-anon-acct").await;

    let anon: Value = ctx
        .api
        .get("/api/v2/search?q=al&type=accounts", None)
        .await
        .json()
        .await
        .unwrap();
    assert!(anon["accounts"].as_array().unwrap().is_empty(), "{anon}");

    let signed_in: Value = ctx
        .api
        .get("/api/v2/search?q=al&type=accounts", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        signed_in["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["username"] == "alice"),
        "{signed_in}",
    );

    let resp = ctx
        .api
        .get("/api/v2/search?q=alice&type=accounts&following=true", None)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["accounts"][0]["username"], "alice");
}

/// The exact match for a complete handle comes first and is found whatever
/// state the account is in (`Account.find_local`), while the ranked results
/// leave suspended accounts out.
#[tokio::test]
async fn test_search_exact_match_for_a_complete_handle() {
    let ctx = TestContext::new("search-exact").await;

    let handle = format!("bob@{}", ctx.domain);
    let body: Value = ctx
        .api
        .get(
            &format!("/api/v2/search?q=%40{handle}&type=accounts"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(body["accounts"][0]["id"], ctx.bob_id.as_str(), "{body}");

    sqlx::query("UPDATE accounts SET suspended_at = now() WHERE id = $1")
        .bind(ctx.bob_id.parse::<i64>().unwrap())
        .execute(&ctx.db)
        .await
        .unwrap();

    let exact: Value = ctx
        .api
        .get(
            &format!("/api/v2/search?q={handle}&type=accounts"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(exact["accounts"][0]["id"], ctx.bob_id.as_str(), "{exact}");

    let ranked: Value = ctx
        .api
        .get("/api/v2/search?q=bob&type=accounts", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        ranked["accounts"].as_array().unwrap().is_empty(),
        "{ranked}"
    );
}

/// GET /api/v2/search?following=true only returns accounts the viewer follows.
#[tokio::test]
async fn test_search_following_filter() {
    let ctx = TestContext::new("search-following").await;

    // Without following Bob, searching with following=true should return no results.
    let no_follow: Value = ctx
        .api
        .get(
            "/api/v2/search?q=bob&type=accounts&following=true",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(
        no_follow["accounts"].as_array().unwrap().is_empty(),
        "following=true should return empty when not following bob",
    );

    // Now follow Bob.
    ctx.api.follow(&ctx.alice_token, &ctx.bob_id).await;

    let after_follow: Value = ctx
        .api
        .get(
            "/api/v2/search?q=bob&type=accounts&following=true",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(
        after_follow["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["id"].as_str() == Some(ctx.bob_id.as_str())),
        "following=true should include bob after following",
    );
}

/// GET /api/v2/search?type=hashtags finds tags created by posting.
#[tokio::test]
async fn test_search_hashtags() {
    let ctx = TestContext::new("search-hash").await;

    ctx.api
        .post_status(&ctx.alice_token, "I enjoy #searchhash999", "public")
        .await;

    let body: Value = ctx
        .api
        .get(
            "/api/v2/search?q=searchhash999&type=hashtags",
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    let hashtags = body["hashtags"].as_array().unwrap();
    assert!(
        hashtags
            .iter()
            .any(|t| t["name"].as_str() == Some("searchhash999")),
        "hashtag not found in search results",
    );
}

/// `Tag.search_for` matches the normalized name (`HashtagNormalizer`), and
/// `REST::TagSerializer` says whether a signed-in user follows and features
/// each tag.
#[tokio::test]
async fn test_search_hashtags_normalized_with_relationships() {
    let ctx = TestContext::new("search-hash-norm").await;

    ctx.api
        .post_status(&ctx.alice_token, "I enjoy #Blahajnorm", "public")
        .await;
    ctx.api
        .post_json(
            "/api/v1/tags/blahajnorm/follow",
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;

    // Full-width, accented and with a leading hash: all the same tag.
    for q in [
        "%23BL%C3%85HAJ",
        "%EF%BC%A2%EF%BD%8C%EF%BD%81%EF%BD%88%EF%BD%81%EF%BD%8A",
    ] {
        let body: Value = ctx
            .api
            .get(
                &format!("/api/v2/search?q={q}&type=hashtags"),
                Some(&ctx.alice_token),
            )
            .await
            .json()
            .await
            .unwrap();
        let tag = &body["hashtags"][0];
        assert!(
            tag["name"]
                .as_str()
                .is_some_and(|n| n.eq_ignore_ascii_case("blahajnorm")),
            "{q}: {body}"
        );
        assert_eq!(tag["following"], true, "{body}");
        assert_eq!(tag["featuring"], false, "{body}");
        assert!(tag["history"].is_array());
    }

    let anon: Value = ctx
        .api
        .get("/api/v2/search?q=blahajnorm&type=hashtags", None)
        .await
        .json()
        .await
        .unwrap();
    assert!(anon["hashtags"][0].get("following").is_none(), "{anon}");
}

/// Anonymous search cannot paginate (Mastodon returns 401 when offset/min_id/
/// max_id are supplied without a token).
#[tokio::test]
async fn test_search_anonymous_pagination_unauthorized() {
    let ctx = TestContext::new("search-anon-page").await;

    let resp = ctx.api.get("/api/v2/search?q=alice&offset=20", None).await;
    assert_eq!(
        resp.status(),
        StatusCode::UNAUTHORIZED,
        "anon pagination must be 401"
    );

    // Without pagination, anonymous search still works.
    let resp = ctx.api.get("/api/v2/search?q=alice", None).await;
    assert_eq!(
        resp.status(),
        StatusCode::OK,
        "anon search without pagination should be 200"
    );
}

/// Anonymous search cannot resolve remote resources (Mastodon returns 401 when
/// resolve=true without a token).
#[tokio::test]
async fn test_search_anonymous_resolve_unauthorized() {
    let ctx = TestContext::new("search-anon-resolve").await;

    let resp = ctx
        .api
        .get("/api/v2/search?q=alice&resolve=true", None)
        .await;
    assert_eq!(
        resp.status(),
        StatusCode::UNAUTHORIZED,
        "anon resolve must be 401"
    );
}

/// A URL is resolved rather than searched for, and a status's own `url`
/// resolves back to it — `ResolveURLService#process_local_url`, which routes a
/// URL on our own domain by its shape instead of fetching it.
#[tokio::test]
async fn test_search_resolves_a_local_status_url() {
    let ctx = TestContext::new("search-url-status").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "findable by its address", "public")
        .await;
    let url = status["url"].as_str().expect("status has a url");

    let body: Value = ctx
        .api
        .get(
            &format!("/api/v2/search?q={url}&resolve=true"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();

    let statuses = body["statuses"].as_array().unwrap();
    assert_eq!(statuses.len(), 1, "a URL resolves to exactly one thing");
    assert_eq!(statuses[0]["id"], status["id"]);
    assert!(
        body["accounts"].as_array().unwrap().is_empty(),
        "a URL query runs no other search",
    );
}

/// A URL whose scheme is not in lower case is still resolved, as Mastodon
/// 5.0 matches `url_query?` without regard to case.
#[tokio::test]
async fn test_search_resolves_a_url_with_an_uppercase_scheme() {
    let ctx = TestContext::new("search-url-uppercase").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "findable however it is spelt", "public")
        .await;
    let url = status["url"].as_str().expect("status has a url");
    let url = format!("HttPs{}", url.strip_prefix("https").expect("an https URL"));

    let body: Value = ctx
        .api
        .get(
            &format!("/api/v2/search?q={url}&resolve=true"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();

    let statuses = body["statuses"].as_array().unwrap();
    assert_eq!(statuses.len(), 1, "{body}");
    assert_eq!(statuses[0]["id"], status["id"]);
}

/// A local status resolves from its ActivityPub URI as well as its web URL:
/// both are routes we serve. The URI is built here rather than read off the
/// status, because `convert::local_domain` is a process-wide `OnceLock` and a
/// test process runs many instances — the serialized `uri` carries whichever
/// domain was initialised first, while `url` comes from the row.
#[tokio::test]
async fn test_search_resolves_a_local_status_uri() {
    let ctx = TestContext::new("search-uri-status").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "findable by its uri", "public")
        .await;
    let id = status["id"].as_str().unwrap();

    // Both actor-URI schemes: `username_ap_id`, and the numeric one whose
    // sub-resources hang off `/ap/users/{account_id}`.
    for uri in [
        format!("https://{}/users/alice/statuses/{id}", ctx.domain),
        format!(
            "https://{}/ap/users/{}/statuses/{id}",
            ctx.domain, ctx.alice_id
        ),
    ] {
        let body: Value = ctx
            .api
            .get(
                &format!("/api/v2/search?q={uri}&resolve=true"),
                Some(&ctx.alice_token),
            )
            .await
            .json()
            .await
            .unwrap();

        assert_eq!(body["statuses"][0]["id"], status["id"], "{uri}");
    }
}

/// A profile URL resolves to the account.
#[tokio::test]
async fn test_search_resolves_a_local_account_url() {
    let ctx = TestContext::new("search-url-acct").await;

    let url = format!("https://{}/@alice", ctx.domain);
    let body: Value = ctx
        .api
        .get(
            &format!("/api/v2/search?q={url}&resolve=true"),
            Some(&ctx.bob_token),
        )
        .await
        .json()
        .await
        .unwrap();

    let accounts = body["accounts"].as_array().unwrap();
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0]["id"], ctx.alice_id);
}

/// A local URL that names no status — a profile's sub-page, or an id that is
/// not one — resolves to nothing rather than to whatever the digits happen to
/// match.
#[tokio::test]
async fn test_search_url_that_names_nothing_resolves_to_nothing() {
    let ctx = TestContext::new("search-url-nothing").await;

    for path in ["@alice/following", "@alice/media", "tags/art"] {
        let url = format!("https://{}/{path}", ctx.domain);
        let body: Value = ctx
            .api
            .get(
                &format!("/api/v2/search?q={url}&resolve=true"),
                Some(&ctx.alice_token),
            )
            .await
            .json()
            .await
            .unwrap();
        assert!(
            body["statuses"].as_array().unwrap().is_empty()
                && body["accounts"].as_array().unwrap().is_empty(),
            "{url} should resolve to nothing",
        );
    }
}

/// `SearchService#url_query?` is `@resolve && url?`: without `resolve` a URL is
/// an ordinary query, and full-text search does not match a status by its
/// address.
#[tokio::test]
async fn test_search_url_without_resolve_is_an_ordinary_query() {
    let ctx = TestContext::new("search-url-noresolve").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "not findable by address", "public")
        .await;
    let url = status["url"].as_str().unwrap();

    let body: Value = ctx
        .api
        .get(&format!("/api/v2/search?q={url}"), Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();

    assert!(
        body["statuses"].as_array().unwrap().is_empty(),
        "an unresolved URL query should not resolve the URL",
    );
}

/// Resolving a URL does not hand over a status its viewer may not see:
/// `ResolveURLService` authorizes what it resolved against the caller.
#[tokio::test]
async fn test_search_url_of_a_private_status_is_authorized() {
    let ctx = TestContext::new("search-url-private").await;

    let status = ctx
        .api
        .post_status(&ctx.alice_token, "for followers only", "private")
        .await;
    let url = status["url"].as_str().unwrap();

    let body: Value = ctx
        .api
        .get(
            &format!("/api/v2/search?q={url}&resolve=true"),
            Some(&ctx.alice_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(
        body["statuses"][0]["id"], status["id"],
        "the author can resolve her own private status",
    );

    let body: Value = ctx
        .api
        .get(
            &format!("/api/v2/search?q={url}&resolve=true"),
            Some(&ctx.bob_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(
        body["statuses"].as_array().unwrap().is_empty(),
        "a stranger who knows the address still may not read it",
    );
}

/// `Api::V1::Peers::SearchController`: domains that start with the
/// normalized query, ten at most, never a blocked one, and `null` for a
/// blank query.
#[tokio::test]
async fn test_peers_search() {
    let ctx = TestContext::new("search-peers").await;
    for (i, domain) in [
        "peer-one.example",
        "peer-two.example",
        "other.example",
        "peer-blocked.example",
    ]
    .iter()
    .enumerate()
    {
        sqlx::query(
            "INSERT INTO accounts (id, username, domain, uri, protocol, created_at, updated_at) \
             VALUES ($1, 'someone', $2, $3, 1, now(), now())",
        )
        .bind(9_000_000 + i as i64)
        .bind(domain)
        .bind(format!("https://{domain}/users/someone"))
        .execute(&ctx.db)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO domain_blocks (domain, severity, created_at, updated_at) \
         VALUES ('peer-blocked.example', 1, now(), now())",
    )
    .execute(&ctx.db)
    .await
    .unwrap();

    let mut found: Vec<String> = ctx
        .api
        .get("/api/v1/peers/search?q=PEER-", None)
        .await
        .json()
        .await
        .unwrap();
    found.sort();
    assert_eq!(found, ["peer-one.example", "peer-two.example"]);

    let blank: Value = ctx
        .api
        .get("/api/v1/peers/search?q=", None)
        .await
        .json()
        .await
        .unwrap();
    assert!(blank.is_null(), "{blank}");
}

/// With Elasticsearch on, a search server that fails is an unrescued error,
/// as `Api::V1::Peers::SearchController` queries the index without a rescue;
/// accounts still fall back to the database as upstream's do.
#[tokio::test]
async fn test_peers_search_answers_500_when_the_cluster_fails() {
    let ctx = TestContext::with_instance_config("search-peers-down", |instance| {
        instance.elasticsearch.enabled = true;
        instance.elasticsearch.host = "http://127.0.0.1".into();
        // Nothing listens on the discard port.
        instance.elasticsearch.port = 9;
    })
    .await;
    let resp = ctx.api.get("/api/v1/peers/search?q=peer", None).await;
    assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(
        body,
        json!({ "status": 500, "error": "Internal Server Error" })
    );

    let resp = ctx
        .api
        .get(
            "/api/v2/search?q=alice&type=accounts",
            Some(&ctx.alice_token),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
}
