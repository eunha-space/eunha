use reqwest::StatusCode;
use serde_json::{json, Value};

use crate::helpers::TestContext;

/// Bob follows alice, so that her direct messages to him are not filed away
/// by his notification policy (`for_private_mentions`, which filters a
/// private mention from someone he does not follow), and reach his
/// conversations as Mastodon adds them, with the notification.
pub(super) async fn accept_private_mentions(ctx: &TestContext) {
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

/// Without a token, or with one that was revoked, the conversations,
/// announcement and endorsements routes answer 401, as every route that needs
/// a signed-in user does, rather than failing with a 500.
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

    let resp = ctx
        .api
        .get("/api/v1/endorsements", Some(&ctx.bob_token))
        .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

/// Two people who follow neither the other and each write first: the first
/// message waits as a request, the second is let in because its recipient has
/// written to its sender, and sending it brings the first into the chat.
#[tokio::test]
async fn test_writing_to_someone_lets_their_messages_in() {
    let ctx = TestContext::new("conv-both-first").await;
    let send = |text: &'static str, token: String| {
        let api = &ctx.api;
        async move {
            let resp = api
                .post_json(
                    "/api/v1/statuses",
                    Some(&token),
                    &json!({"status": text, "visibility": "direct"}),
                )
                .await;
            assert_eq!(resp.status(), StatusCode::OK);
            let posted: Value = resp.json().await.unwrap();
            posted["id"].as_str().unwrap().to_owned()
        }
    };
    let ids = |path: String, token: String| {
        let api = &ctx.api;
        async move {
            let resp = api.get(&path, Some(&token)).await;
            assert_eq!(resp.status(), StatusCode::OK, "{path}");
            resp.json::<Vec<Value>>()
                .await
                .unwrap()
                .iter()
                .map(|s| s["id"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        }
    };
    let requests = "/api/v1/notifications/requests".to_owned();
    let with_alice = format!(
        "/api/eunha/v1/chats/messages?account_ids[]={}",
        ctx.alice_id
    );
    let with_bob = format!("/api/eunha/v1/chats/messages?account_ids[]={}", ctx.bob_id);

    let first = send("@bob hello", ctx.alice_token.clone()).await;
    assert!(ids(with_alice.clone(), ctx.bob_token.clone())
        .await
        .is_empty());
    assert_eq!(
        ids(requests.clone(), ctx.bob_token.clone()).await.len(),
        1,
        "a stranger's first message waits as a request"
    );

    // Not a reply: bob has not seen alice's.
    let second = send("@alice are you there?", ctx.bob_token.clone()).await;
    ctx.state.jobs.settle().await;
    let both = [second, first];
    assert_eq!(ids(with_bob, ctx.alice_token.clone()).await, both);
    assert!(ids(requests.clone(), ctx.alice_token.clone())
        .await
        .is_empty());
    assert_eq!(ids(with_alice, ctx.bob_token.clone()).await, both);
    assert!(ids(requests, ctx.bob_token.clone()).await.is_empty());
}

/// Signed out, or with a token no longer taken, chats are refused as Mastodon
/// refuses its own endpoints, which is what tells the web client to say so.
#[tokio::test]
async fn test_chats_need_a_sign_in() {
    let ctx = TestContext::new("conv-chats-auth").await;
    for path in [
        "/api/eunha/v1/chats",
        "/api/eunha/v1/chats/unread_count",
        "/api/eunha/v1/chats/name",
        "/api/eunha/v1/chats/messages",
    ] {
        for token in [None, Some("no-such-token")] {
            let resp = ctx.api.get(path, token).await;
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{path}");
        }
    }
}

/// `/api/eunha/v1/chats` and `chats/messages`: one chat for each set of people,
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
    assert_eq!(chats[0]["account_ids"], json!([ctx.alice_id]));
    assert_eq!(chats[1]["last_status"]["id"], group);
    let mut others = vec![ctx.alice_id.clone(), carol_id.clone()];
    others.sort_by_key(|id| id.parse::<i64>().unwrap());
    assert_eq!(chats[1]["account_ids"], json!(others));
    let unread = || async {
        let resp = ctx
            .api
            .get("/api/eunha/v1/chats/unread_count", Some(&ctx.bob_token))
            .await;
        assert_eq!(resp.status(), StatusCode::OK);
        resp.json::<Value>().await.unwrap()["count"].clone()
    };
    assert_eq!(unread().await, 2, "chats, not the four threads");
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
        format!("/api/eunha/v1/chats/messages?{with_alice}&account_ids[]={bob_id}"),
        bob.clone(),
    )
    .await;
    assert_eq!(
        ids(&messages),
        [third.clone(), second.clone(), first.clone()]
    );
    let page = list(
        format!("/api/eunha/v1/chats/messages?{with_alice}&max_id={third}&limit=1"),
        bob.clone(),
    )
    .await;
    assert_eq!(ids(&page), [second]);
    let both = list(
        format!("/api/eunha/v1/chats/messages?{with_alice}&account_ids[]={carol_id}"),
        bob.clone(),
    )
    .await;
    assert_eq!(ids(&both), [group]);
    // Naming two people does not show their chat to somebody else.
    let others = list(
        format!("/api/eunha/v1/chats/messages?{with_alice}&account_ids[]={bob_id}"),
        carol_token,
    )
    .await;
    assert!(!ids(&others).contains(&first));

    // Reading and removing take the whole chat, and nothing of the other.
    let read = |ids: Value, token: String| {
        let api = &ctx.api;
        async move {
            api.post_json(
                "/api/eunha/v1/chats/read",
                Some(&token),
                &json!({ "account_ids": ids }),
            )
            .await
            .status()
        }
    };
    assert_eq!(
        read(json!([carol_id]), bob.clone()).await,
        StatusCode::NOT_FOUND,
        "no chat with just carol"
    );
    assert_eq!(
        read(chats[0]["account_ids"].clone(), bob.clone()).await,
        StatusCode::OK
    );
    let chats = list("/api/eunha/v1/chats".into(), bob.clone()).await;
    assert_eq!(chats[0]["unread"], false);
    assert_eq!(chats[1]["unread"], true);
    assert_eq!(unread().await, 1);
    assert_eq!(
        read(chats[0]["account_ids"].clone(), bob.clone()).await,
        StatusCode::OK,
        "a chat already read"
    );
    let remove = format!("/api/eunha/v1/chats?{with_alice}");
    let resp = ctx.api.delete(&remove, bob).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        list("/api/v1/conversations".into(), bob.clone())
            .await
            .len(),
        1
    );
}

/// What is about one chat says which: without anybody named, nothing is read or
/// removed, least of all the member's notes to themself.
#[tokio::test]
async fn test_a_chat_is_named_by_its_people() {
    let ctx = TestContext::new("conv-chats-unnamed").await;
    let note = ctx
        .api
        .post_status(&ctx.bob_token, "a note", "direct")
        .await;
    let messages = "/api/eunha/v1/chats/messages";
    let read = "/api/eunha/v1/chats/read";
    let name = "/api/eunha/v1/chats/name";
    let bob = Some(ctx.bob_token.as_str());
    for path in [
        messages.to_owned(),
        format!("{messages}?account_ids[]="),
        name.to_owned(),
        // One that cannot be read is not left out: that is another chat.
        format!("{messages}?account_ids[]={}&account_ids[]=x", ctx.alice_id),
        format!(
            "/api/eunha/v1/chats?account_ids[]={}&account_ids[]=x",
            ctx.alice_id
        ),
        "/api/eunha/v1/chats?account_ids[]=".to_owned(),
    ] {
        let resp = ctx.api.get(&path, bob).await;
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY, "{path}");
    }
    for path in [read, messages] {
        for ids in [json!(null), json!([]), json!([ctx.alice_id, "x"])] {
            let body = json!({"account_ids": ids, "text": "hello"});
            let resp = ctx.api.post_json(path, bob, &body).await;
            assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        }
    }
    let resp = ctx.api.delete("/api/eunha/v1/chats", &ctx.bob_token).await;
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    // Nobody to talk to yet is an empty chat, but not one to read or remove.
    let alice = format!("account_ids[]={}", ctx.alice_id);
    let resp = ctx.api.get(&format!("{messages}?{alice}"), bob).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.json::<Value>().await.unwrap(), json!([]));
    let resp = ctx
        .api
        .delete(&format!("/api/eunha/v1/chats?{alice}"), &ctx.bob_token)
        .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    // The notes are the chat with the member alone.
    let chats: Value = ctx
        .api
        .get("/api/eunha/v1/chats", bob)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(chats.as_array().unwrap().len(), 1);
    assert_eq!(chats[0]["account_ids"], json!([ctx.bob_id]));
    let mine = format!("account_ids[]={}", ctx.bob_id);
    let notes: Value = ctx
        .api
        .get(&format!("{messages}?{mine}"), bob)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(notes[0]["id"], note["id"]);
}

/// `POST /api/eunha/v1/chats/messages` sends to the accounts it is given,
/// whoever the text names, and to nobody when it cannot reach them all.
#[tokio::test]
async fn test_a_message_reaches_everyone_it_is_for_or_nobody() {
    let ctx = TestContext::new("conv-chat-send").await;
    accept_private_mentions(&ctx).await;
    let (carol_id, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let (dave_id, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "dave", "dave@test.invalid").await;
    let path = "/api/eunha/v1/chats/messages";
    let alice = Some(ctx.alice_token.as_str());
    let (bob, carol) = (ctx.bob_id.clone(), carol_id.to_string());
    let posts = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM statuses")
            .fetch_one(&ctx.db)
            .await
            .unwrap()
    };

    // Dave is only named. The writer's own id, as in a chat, changes nothing.
    let body = json!({"account_ids": [bob, carol, ctx.alice_id], "text": "did you ask @dave?"});
    let resp = ctx.api.post_json(path, alice, &body).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let first: Value = resp.json().await.unwrap();
    assert_eq!(first["visibility"], "direct");
    let mut mentioned: Vec<&str> = first["mentions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    mentioned.sort_unstable();
    let mut both = [bob.as_str(), carol.as_str()];
    both.sort_unstable();
    assert_eq!(mentioned, both);
    let chat: Vec<Value> = ctx
        .api
        .get(
            &format!("{path}?account_ids[]={carol}&account_ids[]={bob}"),
            alice,
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(chat.len(), 1);
    assert_eq!(chat[0]["id"], first["id"]);

    // A note to oneself.
    let body = json!({"account_ids": [ctx.alice_id], "text": "buy @bob a gift"});
    let resp = ctx.api.post_json(path, alice, &body).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.json::<Value>().await.unwrap()["mentions"], json!([]));

    // Nobody has it when one of them cannot: blocked, suspended, or no account.
    let before = posts().await;
    let block = format!("/api/v1/accounts/{bob}/block");
    ctx.api.post_json(&block, alice, &json!({})).await;
    sqlx::query("UPDATE accounts SET suspended_at = now() WHERE id = $1")
        .bind(dave_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    for other in [bob.clone(), dave_id.to_string(), "1".to_owned()] {
        let body = json!({"account_ids": [carol, other], "text": "hello"});
        let resp = ctx.api.post_json(path, alice, &body).await;
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY, "{other}");
    }
    // Nor is one that says nothing sent as the names alone.
    let body = json!({"account_ids": [carol], "text": " ", "media_ids": []});
    let resp = ctx.api.post_json(path, alice, &body).await;
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(posts().await, before);
}

/// A chat with somebody whose account has been removed is still the chat with
/// them, which `accounts` can no longer say, and not the member's notes.
#[tokio::test]
async fn test_a_chat_outlives_an_account_in_it() {
    let ctx = TestContext::new("conv-chats-gone").await;
    accept_private_mentions(&ctx).await;
    let (carol, _) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let note = ctx
        .api
        .post_status(&ctx.bob_token, "a note", "direct")
        .await;
    let said = ctx
        .api
        .post_status(&ctx.bob_token, "@carol hello", "direct")
        .await;
    sqlx::query("DELETE FROM accounts WHERE id = $1")
        .bind(carol)
        .execute(&ctx.db)
        .await
        .unwrap();

    let list = async |path: &str| -> Value {
        let resp = ctx.api.get(path, Some(&ctx.bob_token)).await;
        assert_eq!(resp.status(), StatusCode::OK, "{path}");
        resp.json().await.unwrap()
    };
    let chats = list("/api/eunha/v1/chats").await;
    assert_eq!(chats.as_array().unwrap().len(), 2, "{chats}");
    assert_eq!(chats[0]["last_status"]["id"], said["id"]);
    assert_eq!(chats[0]["accounts"], json!([]));
    assert_eq!(chats[0]["account_ids"], json!([carol.to_string()]));
    let with_carol = format!("account_ids[]={carol}");
    let messages = list(&format!("/api/eunha/v1/chats/messages?{with_carol}")).await;
    assert_eq!(messages.as_array().unwrap().len(), 1);
    assert_eq!(messages[0]["id"], said["id"]);

    // Removing it leaves the notes.
    let resp = ctx
        .api
        .delete(&format!("/api/eunha/v1/chats?{with_carol}"), &ctx.bob_token)
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let chats = list("/api/eunha/v1/chats").await;
    assert_eq!(chats.as_array().unwrap().len(), 1);
    assert_eq!(chats[0]["last_status"]["id"], note["id"]);
}

/// `/api/eunha/v1/chats/name`: a group is called by everyone in it what its
/// first message was sent with, and a name given there later is its giver's
/// alone. Nobody else is told, and a chat between two has no name.
#[tokio::test]
async fn test_a_group_chats_first_name_is_everyones_and_a_later_one_its_givers() {
    let ctx = TestContext::new("conv-chat-name").await;
    accept_private_mentions(&ctx).await;
    let (carol_id, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let (dave_id, dave_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "dave", "dave@test.invalid").await;
    let (alice, bob, carol) = (&ctx.alice_id, &ctx.bob_id, &carol_id.to_string());
    let rename = |token: String, ids: Value, name: String| {
        let api = &ctx.api;
        async move {
            api.put_json(
                "/api/eunha/v1/chats/name",
                Some(&token),
                &json!({"account_ids": ids, "name": name}),
            )
            .await
        }
    };
    let name = |token: String, ids: [String; 2]| {
        let api = &ctx.api;
        async move {
            let path = format!(
                "/api/eunha/v1/chats/name?account_ids[]={}&account_ids[]={}",
                ids[0], ids[1]
            );
            let resp = api.get(&path, Some(&token)).await;
            assert_eq!(resp.status(), StatusCode::OK);
            resp.json::<Value>().await.unwrap()["name"].clone()
        }
    };

    // Before there is a message in it.
    let resp = rename(
        ctx.alice_token.clone(),
        json!([bob, carol]),
        "  Weekend\n hikers ".into(),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.json::<Value>().await.unwrap()["name"],
        "Weekend hikers"
    );
    // Nobody else is told until there is a message.
    assert_eq!(
        name(carol_token.clone(), [bob.clone(), alice.clone()]).await,
        Value::Null
    );

    let send = |token: String, text: &'static str| {
        let api = &ctx.api;
        async move {
            let resp = api
                .post_json(
                    "/api/v1/statuses",
                    Some(&token),
                    &json!({"status": text, "visibility": "direct"}),
                )
                .await;
            assert_eq!(resp.status(), StatusCode::OK);
        }
    };
    send(ctx.alice_token.clone(), "@bob @carol hello").await;
    send(ctx.alice_token.clone(), "@bob just you").await;
    assert_eq!(
        name(carol_token.clone(), [bob.clone(), alice.clone()]).await,
        "Weekend hikers"
    );
    // Asking for it as somebody else is asking for another chat.
    assert_eq!(
        name(dave_token.clone(), [bob.clone(), carol.clone()]).await,
        Value::Null
    );

    // Bob's name for it is his alone, whatever he sends.
    let resp = rename(
        ctx.bob_token.clone(),
        json!([alice, carol]),
        "Hikers".into(),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    send(ctx.bob_token.clone(), "@alice @carol hi").await;
    for (token, expected) in [
        (&ctx.alice_token, "Weekend hikers"),
        (&ctx.bob_token, "Hikers"),
    ] {
        let chats: Vec<Value> = ctx
            .api
            .get("/api/eunha/v1/chats", Some(token))
            .await
            .json()
            .await
            .unwrap();
        let names: Vec<&Value> = chats.iter().map(|c| &c["name"]).collect();
        assert_eq!(names, [&json!(expected), &Value::Null]);
    }

    // Blank, it is what the chat was started with again.
    let resp = rename(ctx.bob_token.clone(), json!([alice, carol]), " ".into()).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.json::<Value>().await.unwrap()["name"],
        "Weekend hikers"
    );

    // A chat that started without a name gets none for everyone.
    let dave = dave_id.to_string();
    send(ctx.alice_token.clone(), "@bob @dave hello").await;
    let resp = rename(ctx.alice_token.clone(), json!([bob, dave]), "Late".into()).await;
    assert_eq!(resp.status(), StatusCode::OK);
    send(ctx.alice_token.clone(), "@bob @dave again").await;
    assert_eq!(
        name(ctx.alice_token.clone(), [bob.clone(), dave.clone()]).await,
        "Late"
    );
    assert_eq!(
        name(dave_token, [alice.clone(), bob.clone()]).await,
        Value::Null
    );

    for (ids, name, status) in [
        (json!([bob]), "Us", StatusCode::UNPROCESSABLE_ENTITY),
        (
            json!([bob, carol]),
            &*"x".repeat(51),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (json!([bob, "1"]), "Nobody", StatusCode::NOT_FOUND),
    ] {
        let resp = rename(ctx.alice_token.clone(), ids, name.to_owned()).await;
        assert_eq!(resp.status(), status, "{name}");
    }
}

/// `chat_name` on a direct message renames its group for everyone, as its text
/// has to say. The newest name stands, over all but one's own, and those of
/// somebody the reader blocks are not theirs to see.
#[tokio::test]
async fn test_a_message_renames_a_group_chat_for_everyone() {
    let ctx = TestContext::new("conv-chat-rename").await;
    accept_private_mentions(&ctx).await;
    let (carol_id, carol_token) =
        crate::helpers::seed_user(&ctx.db, &ctx.domain, "carol", "carol@test.invalid").await;
    let (alice, bob, carol) = (&ctx.alice_id, &ctx.bob_id, &carol_id.to_string());
    let send =
        |token: String, text: &'static str, visibility: &'static str, name: Option<String>| {
            let api = &ctx.api;
            async move {
                let mut body = json!({"status": text, "visibility": visibility});
                if let Some(name) = name {
                    body["chat_name"] = json!(name);
                }
                api.post_json("/api/v1/statuses", Some(&token), &body).await
            }
        };
    let name = |token: String, ids: [String; 2]| {
        let api = &ctx.api;
        async move {
            let path = format!(
                "/api/eunha/v1/chats/name?account_ids[]={}&account_ids[]={}",
                ids[0], ids[1]
            );
            api.get(&path, Some(&token))
                .await
                .json::<Value>()
                .await
                .unwrap()
        }
    };
    let of_alice = || name(ctx.alice_token.clone(), [bob.clone(), carol.clone()]);
    let of_bob = || name(ctx.bob_token.clone(), [alice.clone(), carol.clone()]);
    let of_carol = || name(carol_token.clone(), [alice.clone(), bob.clone()]);

    // A group that started without a name can be given one.
    let resp = send(ctx.alice_token.clone(), "@bob @carol hello", "direct", None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = send(
        ctx.bob_token.clone(),
        "@alice @carol Changed the group name to “Hikers”.",
        "direct",
        Some(" Hikers\n".into()),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let everyones = |name: &str| json!({"name": name, "own": false});
    assert_eq!(of_alice().await, everyones("Hikers"));
    assert_eq!(of_bob().await, everyones("Hikers"));
    assert_eq!(of_carol().await, everyones("Hikers"));

    // One's own name stays over a newer one for everyone.
    let resp = ctx
        .api
        .put_json(
            "/api/eunha/v1/chats/name",
            Some(&ctx.alice_token),
            &json!({"account_ids": [bob, carol], "name": "Friends"}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.json::<Value>().await.unwrap(),
        json!({"name": "Friends", "own": true})
    );
    let resp = send(
        carol_token.clone(),
        "@alice @bob Changed the group name to “Walkers”.",
        "direct",
        Some("Walkers".into()),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(of_bob().await, everyones("Walkers"));
    assert_eq!(of_alice().await, json!({"name": "Friends", "own": true}));

    // Whoever blocks Carol has the name from before hers.
    let resp = ctx
        .api
        .post_json(
            &format!("/api/v1/accounts/{carol}/block"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(of_bob().await, everyones("Hikers"));
    assert_eq!(of_carol().await, everyones("Walkers"));

    // Renaming it for everyone is giving up one's own name for it.
    let resp = send(
        ctx.alice_token.clone(),
        "@bob @carol Changed the group name to “Climbers”.",
        "direct",
        Some("Climbers".into()),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    for given in [of_alice().await, of_bob().await, of_carol().await] {
        assert_eq!(given, everyones("Climbers"));
    }

    for (text, visibility, name) in [
        // Nobody would know who renamed it.
        ("@bob @carol hi", "direct", "Runners"),
        ("@bob Runners", "direct", "Runners"),
        ("@bob @carol Runners", "public", "Runners"),
    ] {
        let resp = send(
            ctx.alice_token.clone(),
            text,
            visibility,
            Some(name.to_owned()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY, "{text}");
    }
    let resp = send(
        ctx.alice_token.clone(),
        "@bob @carol hi",
        "direct",
        Some("x".repeat(51)),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(of_carol().await, everyones("Climbers"));
}
