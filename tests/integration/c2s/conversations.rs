use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::TestContext;

/// Bob follows alice, so that her direct messages to him are not filed away
/// by his notification policy (`for_private_mentions`, which filters a
/// private mention from someone he does not follow), and reach his
/// conversations as Mastodon adds them, with the notification.
async fn accept_private_mentions(ctx: &TestContext) {
    sqlx::query(
        "INSERT INTO follows (account_id, target_account_id, created_at, updated_at) VALUES ($1, $2, now(), now())",
    )
    .bind(ctx.bob_id.parse::<i64>().unwrap())
    .bind(ctx.alice_id.parse::<i64>().unwrap())
    .execute(&ctx.db)
    .await
    .unwrap();
}

/// Direct message creates a conversation visible to both sender and recipient.
#[tokio::test]
async fn test_conversations_lifecycle() {
    let ctx = TestContext::new("conv").await;
    accept_private_mentions(&ctx).await;

    let dm_resp = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({
                "status": "@bob hello in private",
                "visibility": "direct"
            }),
        )
        .await;
    assert_eq!(dm_resp.status(), StatusCode::OK);

    let convs: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs.is_empty(), "conversation not created for recipient");
    let conv_id = convs[0]["id"].as_str().unwrap().to_string();
    assert_eq!(convs[0]["unread"].as_bool(), Some(true));

    let read_resp = ctx
        .api
        .post_json(
            &format!("/api/v1/conversations/{conv_id}/read"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    assert_eq!(read_resp.status(), StatusCode::OK);
    let conv: Value = read_resp.json().await.unwrap();
    assert_eq!(conv["unread"].as_bool(), Some(false));

    let del_resp = ctx
        .api
        .delete(&format!("/api/v1/conversations/{conv_id}"), &ctx.bob_token)
        .await;
    assert_eq!(del_resp.status(), StatusCode::OK);

    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!after
        .iter()
        .any(|c| c["id"].as_str() == Some(conv_id.as_str())));
}

/// `only_mention`: a handle of anyone it leaves out is only text, when the
/// message is posted and when it is edited, so they are neither sent it nor
/// made part of the conversation.
#[tokio::test]
async fn test_only_mention_keeps_others_out_of_a_conversation() {
    let ctx = TestContext::new("conv-only-mention").await;
    accept_private_mentions(&ctx).await;
    let (_, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let conversations = |token: String| {
        let api = &ctx.api;
        async move {
            let rows: Vec<Value> = api
                .get("/api/v1/conversations", Some(&token))
                .await
                .json()
                .await
                .unwrap();
            rows
        }
    };

    let resp = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({
                "status": "@bob did you ask @carol?",
                "visibility": "direct",
                "only_mention": [ctx.bob_id],
            }),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let posted: Value = resp.json().await.unwrap();
    let id = posted["id"].as_str().unwrap().to_owned();
    let mentioned = |status: &Value| -> Vec<String> {
        status["mentions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(mentioned(&posted), [ctx.bob_id.as_str()]);

    let resp = ctx
        .api
        .put_json(
            &format!("/api/v1/statuses/{id}"),
            Some(&ctx.alice_token),
            &json!({
                "status": "@bob did you ask @carol yet?",
                "only_mention": [ctx.bob_id],
            }),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        mentioned(&resp.json().await.unwrap()),
        [ctx.bob_id.as_str()]
    );

    let theirs = conversations(ctx.alice_token.clone()).await;
    assert_eq!(theirs.len(), 1);
    assert_eq!(theirs[0]["accounts"].as_array().unwrap().len(), 1);
    assert_eq!(conversations(ctx.bob_token.clone()).await.len(), 1);
    assert!(conversations(carol_token.clone()).await.is_empty());
    let resp = ctx
        .api
        .get(&format!("/api/v1/statuses/{id}"), Some(&carol_token))
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

/// GET /api/v1/conversations respects limit parameter.
#[tokio::test]
async fn test_conversations_limit_param() {
    let ctx = TestContext::new("conv-limit").await;
    accept_private_mentions(&ctx).await;

    for i in 0..3 {
        ctx.api
            .post_json(
                "/api/v1/statuses",
                Some(&ctx.alice_token),
                &json!({
                    "status": format!("@bob conv limit {i}"),
                    "visibility": "direct"
                }),
            )
            .await;
    }

    let convs: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations?limit=2", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        convs.len() <= 2,
        "limit=2 returned {} conversations",
        convs.len()
    );
}

/// GET /api/v1/conversations since_id returns only conversations newer than the given id.
#[tokio::test]
async fn test_conversations_since_id() {
    let ctx = TestContext::new("conv-since").await;
    accept_private_mentions(&ctx).await;

    // First DM — older.
    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv since old", "visibility": "direct"}),
        )
        .await;

    let convs_all: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs_all.is_empty());
    let old_conv_id = convs_all[0]["id"].as_str().unwrap().to_string();

    // Delete it so we can send a fresh DM and get a new conversation.
    ctx.api
        .delete(
            &format!("/api/v1/conversations/{old_conv_id}"),
            &ctx.bob_token,
        )
        .await;

    // Second DM — newer (fresh conversation).
    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv since new", "visibility": "direct"}),
        )
        .await;

    let after: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/conversations?since_id={old_conv_id}"),
            Some(&ctx.bob_token),
        )
        .await
        .json()
        .await
        .unwrap();

    // The new conversation id should be > old_conv_id.
    let new_id: i64 = after[0]["id"].as_str().unwrap().parse().unwrap();
    let old_id: i64 = old_conv_id.parse().unwrap();
    assert!(
        new_id > old_id,
        "since_id should only return conversations newer than anchor"
    );
}

/// GET /api/v1/conversations max_id returns only conversations older than the given id.
#[tokio::test]
async fn test_conversations_max_id() {
    let ctx = TestContext::new("conv-maxid").await;
    accept_private_mentions(&ctx).await;

    // First DM — older conversation.
    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv maxid old", "visibility": "direct"}),
        )
        .await;

    let convs_first: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs_first.is_empty());
    let old_id = convs_first[0]["id"].as_str().unwrap().to_string();

    // Delete so next DM is a new conversation with a higher id.
    ctx.api
        .delete(&format!("/api/v1/conversations/{old_id}"), &ctx.bob_token)
        .await;

    // Second DM — newer conversation.
    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv maxid new", "visibility": "direct"}),
        )
        .await;

    let convs_all: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs_all.is_empty());
    let new_id = convs_all[0]["id"].as_str().unwrap().to_string();

    // max_id=new_id should exclude new_id and return only older ones.
    let with_max: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/conversations?max_id={new_id}"),
            Some(&ctx.bob_token),
        )
        .await
        .json()
        .await
        .unwrap();

    assert!(
        !with_max
            .iter()
            .any(|c| c["id"].as_str() == Some(new_id.as_str())),
        "max_id conversation itself should be excluded",
    );
}

/// GET /api/v1/conversations?min_id= returns conversations newer than the anchor.
#[tokio::test]
async fn test_conversations_min_id() {
    let ctx = TestContext::new("conv-minid").await;
    accept_private_mentions(&ctx).await;

    // First DM — creates conversation c1.
    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv minid first", "visibility": "direct"}),
        )
        .await;

    let convs_first: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs_first.is_empty());
    let c1_id = convs_first[0]["id"].as_str().unwrap().to_string();

    // Delete c1 so the next DM creates a new conversation.
    ctx.api
        .delete(&format!("/api/v1/conversations/{c1_id}"), &ctx.bob_token)
        .await;

    // Second DM — creates conversation c2 with a higher id.
    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv minid second", "visibility": "direct"}),
        )
        .await;

    let convs_all: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs_all.is_empty());
    let c2_id = convs_all[0]["id"].as_str().unwrap().to_string();

    // min_id=c1_id should return only c2 (newer than c1).
    let with_min: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/conversations?min_id={c1_id}"),
            Some(&ctx.bob_token),
        )
        .await
        .json()
        .await
        .unwrap();

    assert!(
        with_min
            .iter()
            .any(|c| c["id"].as_str() == Some(c2_id.as_str())),
        "c2 should appear with min_id=c1_id",
    );
    assert!(
        !with_min
            .iter()
            .any(|c| c["id"].as_str() == Some(c1_id.as_str())),
        "c1 should be excluded by min_id",
    );
}

/// Sender also sees their own conversation.
#[tokio::test]
async fn test_conversations_visible_to_sender() {
    let ctx = TestContext::new("conv-sender").await;
    accept_private_mentions(&ctx).await;

    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({
                "status": "@bob a note to you",
                "visibility": "direct"
            }),
        )
        .await;

    let convs: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs.is_empty(), "sender should also see the conversation");
}

/// Conversations are ordered by id DESC so the pagination cursor is consistent with ordering.
#[tokio::test]
async fn test_conversations_ordered_by_id_desc() {
    let ctx = TestContext::new("conv-order").await;
    accept_private_mentions(&ctx).await;

    // Create two separate conversations by creating and deleting between each.
    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv order first", "visibility": "direct"}),
        )
        .await;

    let convs_first: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    let c1_id = convs_first[0]["id"].as_str().unwrap().to_string();
    ctx.api
        .delete(&format!("/api/v1/conversations/{c1_id}"), &ctx.bob_token)
        .await;

    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob conv order second", "visibility": "direct"}),
        )
        .await;

    let convs: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();

    // c2 is newer (higher id) and should appear first.
    let c2_id = convs[0]["id"].as_str().unwrap().to_string();
    assert!(
        c2_id.parse::<i64>().unwrap() > c1_id.parse::<i64>().unwrap(),
        "newer conversation (higher id) should appear first"
    );

    // Adding c1 back by paginating: max_id=c2_id should not include c2.
    let paged: Vec<Value> = ctx
        .api
        .get(
            &format!("/api/v1/conversations?max_id={c2_id}"),
            Some(&ctx.bob_token),
        )
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !paged
            .iter()
            .any(|c| c["id"].as_str() == Some(c2_id.as_str())),
        "max_id=c2 should exclude c2 itself",
    );
}

/// Conversation response includes `accounts` (participant list) and `last_status`.
/// This covers the account_conversations.participant_account_ids and last_status_id
/// columns added when replacing conversation_participants with account_conversations.
#[tokio::test]
async fn test_conversation_includes_accounts_and_last_status() {
    let ctx = TestContext::new("conv-fields").await;
    accept_private_mentions(&ctx).await;

    let dm = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &serde_json::json!({
                "status": "@bob test conversation fields",
                "visibility": "direct"
            }),
        )
        .await
        .json::<serde_json::Value>()
        .await
        .unwrap();
    let dm_id = dm["id"].as_str().unwrap();

    // Bob's conversation list should include the DM with alice as participant and last_status set.
    let convs: Vec<serde_json::Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(
        !convs.is_empty(),
        "bob should have at least one conversation"
    );

    let conv = &convs[0];

    // accounts field must contain alice as a participant.
    let accounts = conv["accounts"]
        .as_array()
        .expect("conversation must have accounts array");
    assert!(
        accounts
            .iter()
            .any(|a| a["id"].as_str() == Some(ctx.alice_id.as_str())),
        "alice should be listed as a participant in bob's conversation",
    );

    // last_status must be the DM.
    let last_status = &conv["last_status"];
    assert!(
        last_status.is_object(),
        "conversation must have a last_status object"
    );
    assert_eq!(
        last_status["id"].as_str(),
        Some(dm_id),
        "last_status id must match the sent DM",
    );
}

/// POST /api/v1/conversations/:id/unread marks conversation unread and returns updated conversation.
#[tokio::test]
async fn test_mark_conversation_unread() {
    let ctx = TestContext::new("conv-unread").await;
    accept_private_mentions(&ctx).await;

    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &serde_json::json!({"status": "@bob mark unread", "visibility": "direct"}),
        )
        .await;

    let convs: Vec<serde_json::Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert!(!convs.is_empty());
    let conv_id = convs[0]["id"].as_str().unwrap().to_string();

    // Mark as read first.
    ctx.api
        .post_json(
            &format!("/api/v1/conversations/{conv_id}/read"),
            Some(&ctx.bob_token),
            &serde_json::json!({}),
        )
        .await;

    // Mark as unread.
    let unread_resp = ctx
        .api
        .post_json(
            &format!("/api/v1/conversations/{conv_id}/unread"),
            Some(&ctx.bob_token),
            &serde_json::json!({}),
        )
        .await;
    assert_eq!(unread_resp.status(), StatusCode::OK);
    let conv: serde_json::Value = unread_resp.json().await.unwrap();
    assert_eq!(
        conv["unread"].as_bool(),
        Some(true),
        "conversation should be unread after marking unread"
    );
}

/// Two threads at once: deleting one leaves the other whole.
///
/// Every other test here keeps a single conversation alive, deleting it before
/// creating the next, so nothing covered what a list of several does.
#[tokio::test]
async fn test_delete_one_of_several_conversations() {
    let ctx = TestContext::new("conv-del-many").await;
    accept_private_mentions(&ctx).await;

    // Three separate top-level DMs — each one starts its own conversation.
    for i in 0..3 {
        ctx.api
            .post_json(
                "/api/v1/statuses",
                Some(&ctx.alice_token),
                &json!({"status": format!("@bob thread {i}"), "visibility": "direct"}),
            )
            .await;
    }

    let before: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(
        before.len(),
        3,
        "three top-level DMs are three conversations"
    );

    let gone = before[0]["id"].as_str().unwrap().to_string();
    let del = ctx
        .api
        .delete(&format!("/api/v1/conversations/{gone}"), &ctx.bob_token)
        .await;
    assert_eq!(del.status(), StatusCode::OK);

    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();

    assert_eq!(after.len(), 2, "deleting one of three leaves two");
    for c in &after {
        assert!(
            c["last_status"].is_object(),
            "surviving conversation {} lost its last_status",
            c["id"]
        );
    }
}

/// One conversation, two rows: the ids stay distinct and deleting one keeps the other.
///
/// `account_conversations` is unique on
/// (account_id, conversation_id, participant_account_ids), so a thread whose
/// participant set changes gives an account a second row for the same
/// conversation — production has several. Serving `conversation_id` as the API
/// id made those two rows share an id, and a client keying its list by id then
/// rendered and deleted the wrong ones.
#[tokio::test]
async fn test_conversation_ids_are_per_row_not_per_conversation() {
    let ctx = TestContext::new("conv-dup-id").await;
    accept_private_mentions(&ctx).await;
    let (_carol_id, _carol_token) = crate::helpers::seed_account_and_token(
        &ctx.db,
        &ctx.domain,
        "carol",
        "carol@conv-dup-id.invalid",
    )
    .await;

    // A DM to bob alone, then a reply in the same thread that adds carol. Bob
    // ends up with two rows for one conversation, differing in participants.
    let first: Value = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({"status": "@bob just you", "visibility": "direct"}),
        )
        .await
        .json()
        .await
        .unwrap();
    let first_id = first["id"].as_str().unwrap().to_string();

    ctx.api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.alice_token),
            &json!({
                "status": "@bob @carol and you too",
                "visibility": "direct",
                "in_reply_to_id": first_id,
            }),
        )
        .await;

    let rows = sqlx::query!(
        "SELECT count(*) AS n FROM account_conversations WHERE account_id = $1",
        ctx.bob_id.parse::<i64>().unwrap(),
    )
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!(
        rows.n,
        Some(2),
        "adding a participant should give bob a second row for the same conversation",
    );

    let convs: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(convs.len(), 2);

    let ids: Vec<&str> = convs.iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_ne!(
        ids[0], ids[1],
        "two rows of one conversation must not share an id",
    );

    // Each row carries its own last status, rather than one of them taking it.
    for c in &convs {
        assert!(
            c["last_status"].is_object(),
            "conversation {} has no last_status",
            c["id"],
        );
    }

    // Deleting one leaves the other, which is what a client acting on an id
    // is entitled to expect.
    let gone = ids[0].to_string();
    let kept = ids[1].to_string();
    let del = ctx
        .api
        .delete(&format!("/api/v1/conversations/{gone}"), &ctx.bob_token)
        .await;
    assert_eq!(del.status(), StatusCode::OK);

    let after: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await
        .json()
        .await
        .unwrap();
    let after_ids: Vec<&str> = after.iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_eq!(
        after_ids,
        vec![kept.as_str()],
        "deleting one row should leave exactly the other",
    );
}

/// A conversation's last status is rendered as any status is
/// (`REST::StatusSerializer`): with the posting application for its author,
/// the viewer's matching filters and the post it quotes.
#[tokio::test]
async fn test_conversation_last_status_is_a_full_status() {
    let ctx = TestContext::new("conv-full-status").await;
    let alice: i64 = ctx.alice_id.parse().unwrap();

    let quoted = ctx
        .api
        .post_status(&ctx.bob_token, "worth quoting", "public")
        .await;
    let quoted_id: i64 = quoted["id"].as_str().unwrap().parse().unwrap();

    let resp = ctx
        .api
        .post_json(
            "/api/v2/filters",
            Some(&ctx.alice_token),
            &json!({
                "title": "spoilers",
                "context": ["home"],
                "keywords_attributes": [{"keyword": "spoiler", "whole_word": true}]
            }),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);

    let dm = ctx
        .api
        .post_status(&ctx.alice_token, "@bob a spoiler for you", "direct")
        .await;
    let dm_id: i64 = dm["id"].as_str().unwrap().parse().unwrap();
    sqlx::query(
        "INSERT INTO quotes (status_id, quoted_status_id, account_id, quoted_account_id, state, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 1, now(), now())",
    )
    .bind(dm_id)
    .bind(quoted_id)
    .bind(alice)
    .bind(ctx.bob_id.parse::<i64>().unwrap())
    .execute(&ctx.db)
    .await
    .unwrap();

    let convs: Vec<Value> = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.alice_token))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(convs.len(), 1, "{convs:?}");
    let last = &convs[0]["last_status"];
    assert_eq!(last["id"], dm["id"]);
    assert!(
        last["application"]["name"].is_string(),
        "application: {}",
        last["application"]
    );
    assert_eq!(last["filtered"][0]["filter"]["title"], "spoilers", "{last}");
    assert_eq!(last["filtered"][0]["keyword_matches"], json!(["spoiler"]));
    assert_eq!(
        last["quote"]["quoted_status"]["id"], quoted["id"],
        "quote: {}",
        last["quote"]
    );
    // The participants are whole accounts, counts included.
    let bob = convs[0]["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == ctx.bob_id.as_str())
        .expect("bob among the participants");
    assert_eq!(bob["statuses_count"], 1);
}

/// Without a token, or with one that was revoked, the conversations and
/// announcement routes answer 401, as every route that needs a signed-in
/// user does, rather than failing with a 500.
#[tokio::test]
async fn test_conversations_need_a_valid_token() {
    let ctx = TestContext::new("conv-unauth").await;

    let resp = ctx.api.get("/api/v1/conversations", None).await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    sqlx::query("UPDATE oauth_access_tokens SET revoked_at = now() WHERE token = $1")
        .bind(&ctx.bob_token)
        .execute(&ctx.db)
        .await
        .unwrap();
    let resp = ctx
        .api
        .get("/api/v1/conversations", Some(&ctx.bob_token))
        .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["error"], "Unauthorized");

    let resp = ctx
        .api
        .post_json(
            "/api/v1/announcements/1/dismiss",
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

/// `/api/eunha/v1/chats` and `chat_messages`: one chat for each set of people,
/// whichever threads their messages are in, where `/api/v1/conversations` has
/// one conversation for each thread.
#[tokio::test]
async fn test_chats_gather_the_threads_between_the_same_people() {
    let ctx = TestContext::new("conv-chats").await;
    accept_private_mentions(&ctx).await;
    let (carol_id, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let carol_id = carol_id.to_string();
    let send = |text: &'static str| {
        let ctx = &ctx;
        async move {
            let resp = ctx
                .api
                .post_json(
                    "/api/v1/statuses",
                    Some(&ctx.alice_token),
                    &json!({"status": text, "visibility": "direct"}),
                )
                .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let posted: Value = resp.json().await.unwrap();
            posted["id"].as_str().unwrap().to_owned()
        }
    };
    let list = |path: String, token: String| {
        let api = &ctx.api;
        async move {
            let resp = api.get(&path, Some(&token)).await;
            assert_eq!(resp.status(), StatusCode::OK, "{path}");
            resp.json::<Vec<Value>>().await.unwrap()
        }
    };
    let ids = |statuses: &[Value]| -> Vec<String> {
        statuses
            .iter()
            .map(|s| s["id"].as_str().unwrap().to_owned())
            .collect()
    };

    // Three threads with bob, and between them one with him and carol.
    let first = send("@bob one").await;
    let second = send("@bob two").await;
    let group = send("@bob @carol both").await;
    let third = send("@bob three").await;

    let bob = &ctx.bob_token;
    assert_eq!(
        list("/api/v1/conversations".into(), bob.clone())
            .await
            .len(),
        4
    );
    let chats = list("/api/eunha/v1/chats".into(), bob.clone()).await;
    assert_eq!(chats.len(), 2);
    assert_eq!(chats[0]["last_status"]["id"], third);
    assert_eq!(chats[0]["unread"], true);
    assert_eq!(chats[0]["accounts"].as_array().unwrap().len(), 1);
    assert_eq!(chats[1]["last_status"]["id"], group);
    let older = list(format!("/api/eunha/v1/chats?max_id={third}"), bob.clone()).await;
    assert_eq!(
        older.len(),
        1,
        "the chat is not listed again by an older thread"
    );

    // By whom it is with, the reader named or not.
    let (alice_id, bob_id) = (&ctx.alice_id, &ctx.bob_id);
    let with_alice = format!("account_ids[]={alice_id}");
    let found = list(format!("/api/eunha/v1/chats?{with_alice}"), bob.clone()).await;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["id"], chats[0]["id"]);
    let messages = list(
        format!("/api/eunha/v1/chat_messages?{with_alice}&account_ids[]={bob_id}"),
        bob.clone(),
    )
    .await;
    assert_eq!(
        ids(&messages),
        [third.clone(), second.clone(), first.clone()]
    );
    let page = list(
        format!("/api/eunha/v1/chat_messages?{with_alice}&max_id={third}&limit=1"),
        bob.clone(),
    )
    .await;
    assert_eq!(ids(&page), [second]);
    let both = list(
        format!("/api/eunha/v1/chat_messages?{with_alice}&account_ids[]={carol_id}"),
        bob.clone(),
    )
    .await;
    assert_eq!(ids(&both), [group]);
    // Naming two people does not show their chat to somebody else.
    let others = list(
        format!("/api/eunha/v1/chat_messages?{with_alice}&account_ids[]={bob_id}"),
        carol_token,
    )
    .await;
    assert!(!ids(&others).contains(&first));

    // Reading and removing take the whole chat, and nothing of the other.
    let chat = chats[0]["id"].as_str().unwrap();
    let resp = ctx
        .api
        .post_json(
            &format!("/api/eunha/v1/chats/{chat}/read"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await;
    assert_eq!(
        resp.status(),
        StatusCode::NOT_FOUND,
        "another member's chat"
    );
    let resp = ctx
        .api
        .post_json(
            &format!("/api/eunha/v1/chats/{chat}/read"),
            Some(bob),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let chats = list("/api/eunha/v1/chats".into(), bob.clone()).await;
    assert_eq!(chats[0]["unread"], false);
    assert_eq!(chats[1]["unread"], true);
    let resp = ctx
        .api
        .delete(&format!("/api/eunha/v1/chats/{chat}"), bob)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        list("/api/v1/conversations".into(), bob.clone())
            .await
            .len(),
        1
    );
}

/// Answering a group's message to more people adds them to it: the group goes
/// on as one chat, which has what was said before for those who were in it
/// and not for those who joined. A chat between two never becomes a group so.
#[tokio::test]
async fn test_a_group_chat_goes_on_with_the_people_added_to_it() {
    let ctx = TestContext::new("conv-add").await;
    accept_private_mentions(&ctx).await;
    let (carol_id, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let (dave_id, dave_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "dave", "dave@test.invalid").await;
    let send = |text: &'static str, to: Option<String>| {
        let ctx = &ctx;
        async move {
            let resp = ctx
                .api
                .post_json(
                    "/api/v1/statuses",
                    Some(&ctx.alice_token),
                    &json!({"status": text, "visibility": "direct", "in_reply_to_id": to}),
                )
                .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let posted: Value = resp.json().await.unwrap();
            posted["id"].as_str().unwrap().to_owned()
        }
    };
    let list = |path: String, token: String| {
        let api = &ctx.api;
        async move {
            let resp = api.get(&path, Some(&token)).await;
            assert_eq!(resp.status(), StatusCode::OK, "{path}");
            resp.json::<Vec<Value>>().await.unwrap()
        }
    };
    let ids = |statuses: &[Value]| -> Vec<String> {
        statuses
            .iter()
            .map(|s| s["id"].as_str().unwrap().to_owned())
            .collect()
    };
    let lasts = |chats: &[Value]| -> Vec<String> {
        chats
            .iter()
            .map(|c| c["last_status"]["id"].as_str().unwrap().to_owned())
            .collect()
    };
    let bob = &ctx.bob_token;
    let alice_id = &ctx.alice_id;
    let chats = "/api/eunha/v1/chats";
    let three = format!("account_ids[]={alice_id}&account_ids[]={carol_id}");
    let four = format!("{three}&account_ids[]={dave_id}");

    // Between two, then a group, in one thread: two chats.
    let pair = send("@bob us", None).await;
    let first = send("@bob @carol group", Some(pair.clone())).await;
    let second = send("@bob @carol more", None).await;
    assert_eq!(
        lasts(&list(chats.into(), bob.clone()).await),
        [second.clone(), pair.clone()]
    );
    let messages = list(format!("/api/eunha/v1/chat_messages?{three}"), bob.clone()).await;
    assert_eq!(ids(&messages), [second.clone(), first.clone()]);
    let itself = list(format!("{chats}?{three}&continued=true"), bob.clone()).await;
    assert_eq!(lasts(&itself), [second.as_str()]);

    // Dave is added.
    let added = send("@bob @carol @dave hello", Some(second.clone())).await;
    assert_eq!(
        lasts(&list(chats.into(), bob.clone()).await),
        [added.clone(), pair.clone()]
    );
    let messages = list(format!("/api/eunha/v1/chat_messages?{four}"), bob.clone()).await;
    assert_eq!(
        ids(&messages),
        [added.clone(), second.clone(), first.clone()]
    );
    let page = list(
        format!("/api/eunha/v1/chat_messages?{four}&max_id={added}&limit=1"),
        bob.clone(),
    )
    .await;
    assert_eq!(ids(&page), [second.as_str()]);
    let next = list(format!("{chats}?{three}&continued=true"), bob.clone()).await;
    assert_eq!(lasts(&next), [added.as_str()]);
    // Dave has only what was sent to them.
    let his = list(
        format!(
            "/api/eunha/v1/chat_messages?{three}&account_ids[]={}",
            ctx.bob_id
        ),
        dave_token,
    )
    .await;
    assert_eq!(ids(&his), [added.as_str()]);

    // Something said without Dave is in a chat of its own.
    let without = send("@bob @carol only us", Some(second.clone())).await;
    assert_eq!(
        lasts(&list(chats.into(), bob.clone()).await),
        [without.clone(), added.clone(), pair.clone()]
    );
    let messages = list(format!("/api/eunha/v1/chat_messages?{four}"), bob.clone()).await;
    assert!(!ids(&messages).contains(&without));

    // Back to one group, which is read and taken off the list whole.
    let resp = ctx
        .api
        .delete(&format!("/api/v1/statuses/{without}"), &ctx.alice_token)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let now = list(chats.into(), bob.clone()).await;
    assert_eq!(lasts(&now), [added.clone(), pair.clone()]);
    let chat = now[0]["id"].as_str().unwrap();
    let resp = ctx
        .api
        .post_json(&format!("{chats}/{chat}/read"), Some(bob), &json!({}))
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let unread: Vec<Value> = list("/api/v1/conversations".into(), bob.clone())
        .await
        .into_iter()
        .filter(|c| c["unread"] == true)
        .collect();
    assert_eq!(lasts(&unread), [pair.as_str()]);
    let resp = ctx.api.delete(&format!("{chats}/{chat}"), bob).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(lasts(&list(chats.into(), bob.clone()).await), [pair]);
}
