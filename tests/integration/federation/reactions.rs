//! Emoji reactions (`eunha::statuses::reactions`): Misskey's `Like` with an emoji and
//! Pleroma's `EmojiReact` received as favourites with their emoji, and a
//! member's reaction sent as a `Like` carrying it.

use serde_json::{json, Value};

use crate::helpers::TestContext;

/// A remote account whose key eunha knows; its id, URI and private key.
async fn seed_remote(ctx: &TestContext, username: &str, domain: &str) -> (i64, String, String) {
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    let uri = format!("https://{domain}/users/{username}");
    let id = eunha::db::snowflake::next_id();
    sqlx::query(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, public_key,
                                 inbox_url, outbox_url, followers_url, protocol, created_at, updated_at)
           VALUES ($1, $2, $3, $2, '', $4, $4, $5, $4 || '/inbox', $4 || '/outbox',
                   $4 || '/followers', 1, now(), now())"#,
    )
    .bind(id)
    .bind(username)
    .bind(domain)
    .bind(&uri)
    .bind(&pub_pem)
    .execute(&ctx.db)
    .await
    .unwrap();
    (id, uri, priv_pem)
}

async fn send(ctx: &TestContext, sender: &str, key: &str, activity: &Value) {
    let resp = ctx
        .api
        .post_signed("/inbox", activity, &format!("{sender}#main-key"), key)
        .await;
    assert!(resp.status().is_success(), "{}", resp.status());
}

/// A public post of alice's: its id and URI.
async fn alices_post(ctx: &TestContext) -> (String, String) {
    let post = ctx
        .api
        .post_status(&ctx.alice_token, "react to this", "public")
        .await;
    (
        post["id"].as_str().unwrap().to_owned(),
        post["uri"].as_str().unwrap().to_owned(),
    )
}

async fn status(ctx: &TestContext, id: &str, token: &str) -> Value {
    ctx.api
        .get(&format!("/api/v1/statuses/{id}"), Some(token))
        .await
        .json()
        .await
        .unwrap()
}

fn like(actor: &str, n: u32, object: &str, extra: Value) -> Value {
    let mut like = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{actor}#likes/{n}"),
        "type": "Like",
        "actor": actor,
        "object": object,
    });
    like.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    like
}

fn undo(actor: &str, object: Value) -> Value {
    json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "id": format!("{}/undo", object["id"].as_str().unwrap()),
        "type": "Undo",
        "actor": actor,
        "object": object,
    })
}

/// Misskey's reaction, a `Like` whose `content` is the emoji, is the
/// favourite with that emoji; its `Undo` takes both away. A plain `Like` is
/// a favourite and no reaction.
#[tokio::test]
async fn test_a_misskey_reaction_is_a_favourite_with_its_emoji() {
    let ctx = TestContext::new("reactions-misskey").await;
    let (_, mia, mia_key) = seed_remote(&ctx, "mia", "misskey.invalid").await;
    let (_, max, max_key) = seed_remote(&ctx, "max", "mastodon.invalid").await;
    let (post_id, post_uri) = alices_post(&ctx).await;

    let reaction = like(
        &mia,
        1,
        &post_uri,
        json!({ "content": "👍", "_misskey_reaction": "👍" }),
    );
    send(&ctx, &mia, &mia_key, &reaction).await;
    send(&ctx, &max, &max_key, &like(&max, 1, &post_uri, json!({}))).await;

    let seen = status(&ctx, &post_id, &ctx.alice_token).await;
    assert_eq!(seen["favourites_count"], 2);
    assert_eq!(
        seen["pleroma"]["emoji_reactions"],
        json!([{ "name": "👍", "count": 1, "me": false }])
    );

    send(&ctx, &mia, &mia_key, &undo(&mia, reaction)).await;
    let seen = status(&ctx, &post_id, &ctx.alice_token).await;
    assert_eq!(seen["favourites_count"], 1);
    assert!(seen.get("pleroma").is_none(), "{seen}");
}

/// Another server's reaction or plain `Like` of a direct message is kept on
/// the message and notifies nobody (`direct-message-reactions-not-notified`).
#[tokio::test]
async fn test_a_reaction_to_a_direct_message_notifies_nobody() {
    let ctx = TestContext::new("reactions-direct").await;
    let (mia_id, mia, mia_key) = seed_remote(&ctx, "mia", "misskey.invalid").await;
    let (max_id, max, max_key) = seed_remote(&ctx, "max", "mastodon.invalid").await;
    let message = ctx
        .api
        .post_status(&ctx.alice_token, "just between us", "direct")
        .await;
    let id = message["id"].as_str().unwrap();
    let uri = message["uri"].as_str().unwrap();
    for account_id in [mia_id, max_id] {
        sqlx::query(
            "INSERT INTO mentions (status_id, account_id, created_at, updated_at)
             VALUES ($1, $2, now(), now())",
        )
        .bind(id.parse::<i64>().unwrap())
        .bind(account_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    }

    let reaction = like(&mia, 1, uri, json!({ "content": "👍" }));
    send(&ctx, &mia, &mia_key, &reaction).await;
    send(&ctx, &max, &max_key, &like(&max, 1, uri, json!({}))).await;

    let seen = status(&ctx, id, &ctx.alice_token).await;
    assert_eq!(seen["favourites_count"], 2);
    assert_eq!(seen["pleroma"]["emoji_reactions"][0]["name"], "👍");
    let notified: i64 =
        sqlx::query_scalar("SELECT count(*) FROM notifications WHERE account_id = $1")
            .bind(ctx.alice_id.parse::<i64>().unwrap())
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(notified, 0);
}

/// The red heart and the heart suit, with and without a variation selector,
/// are shown as one red heart, which takes back whichever of them the member
/// chose. What is kept is what each account chose, and other hearts stay
/// apart.
#[tokio::test]
async fn test_red_hearts_that_look_alike_are_one_reaction() {
    let ctx = TestContext::new("reactions-red-hearts").await;
    let (post_id, post_uri) = alices_post(&ctx).await;
    let hearts = ["\u{2764}", "\u{2764}\u{fe0f}", "\u{2665}", "💗"];
    for (i, heart) in hearts.iter().enumerate() {
        let (_, actor, key) = seed_remote(&ctx, &format!("mia{i}"), "misskey.invalid").await;
        let reaction = like(&actor, 1, &post_uri, json!({ "content": heart }));
        send(&ctx, &actor, &key, &reaction).await;
    }

    let path = |emoji: &str| format!("/api/v1/pleroma/statuses/{post_id}/reactions/{emoji}");
    let reacted: Value = ctx
        .api
        .put_json(
            &path("\u{2665}\u{fe0f}"),
            Some(&ctx.alice_token),
            &json!({}),
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(
        reacted["pleroma"]["emoji_reactions"],
        json!([
            { "name": "\u{2764}\u{fe0f}", "count": 4, "me": true },
            { "name": "💗", "count": 1, "me": false },
        ])
    );
    let kept: Vec<String> = sqlx::query_scalar(
        "SELECT r.name FROM eunha.favourite_reactions r
         JOIN favourites f ON f.id = r.favourite_id ORDER BY f.id",
    )
    .fetch_all(&ctx.db)
    .await
    .unwrap();
    assert_eq!(kept[..4], hearts);
    assert_eq!(kept[4], "\u{2665}\u{fe0f}");

    // Any of them names the one shown.
    let listed: Value = ctx
        .api
        .get(&path("\u{2764}"), None)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(listed[0]["accounts"].as_array().unwrap().len(), 4);

    let removed: Value = ctx
        .api
        .delete(&path("\u{2764}\u{fe0f}"), &ctx.alice_token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(removed["favourited"], false);
    assert_eq!(removed["pleroma"]["emoji_reactions"][0]["count"], 3);
    assert_eq!(removed["pleroma"]["emoji_reactions"][0]["me"], false);
}

/// A custom emoji reaction names the emoji in its `content` and draws it in
/// its `Emoji` tag; it is kept as the reacting server's emoji, and named
/// with that server, as Akkoma names another server's.
#[tokio::test]
async fn test_a_custom_emoji_reaction_is_the_reacting_servers_emoji() {
    let ctx = TestContext::new("reactions-custom").await;
    let (_, mia, mia_key) = seed_remote(&ctx, "mia", "misskey.invalid").await;
    let (post_id, post_uri) = alices_post(&ctx).await;

    let tag = json!([{
        "id": "https://misskey.invalid/emojis/blobcat",
        "type": "Emoji",
        "name": ":blobcat:",
        "icon": { "type": "Image", "url": "https://misskey.invalid/files/blobcat.png" },
    }]);
    send(
        &ctx,
        &mia,
        &mia_key,
        &like(
            &mia,
            1,
            &post_uri,
            json!({ "content": ":blobcat:", "tag": tag }),
        ),
    )
    .await;

    let seen = status(&ctx, &post_id, &ctx.alice_token).await;
    let reactions = &seen["pleroma"]["emoji_reactions"];
    assert_eq!(reactions[0]["name"], "blobcat@misskey.invalid");
    assert_eq!(
        reactions[0]["url"],
        "https://misskey.invalid/files/blobcat.png"
    );

    // Pleroma's API lists who reacted.
    let listed: Value = ctx
        .api
        .get(
            &format!("/api/v1/pleroma/statuses/{post_id}/reactions"),
            None,
        )
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(listed[0]["accounts"][0]["acct"], "mia@misskey.invalid");

    // A `:shortcode:` no tag draws is no reaction, only a favourite.
    let (_, mo, mo_key) = seed_remote(&ctx, "mo", "misskey.invalid").await;
    send(
        &ctx,
        &mo,
        &mo_key,
        &like(&mo, 1, &post_uri, json!({ "content": ":nowhere:" })),
    )
    .await;
    let seen = status(&ctx, &post_id, &ctx.alice_token).await;
    assert_eq!(seen["favourites_count"], 2);
    assert_eq!(seen["pleroma"]["emoji_reactions"][0]["count"], 1);
}

/// Pleroma's `EmojiReact` makes a favourite with its emoji, and its `Undo`
/// takes the favourite back only when the reaction made it.
#[tokio::test]
async fn test_an_emoji_react_favourites_until_it_is_undone() {
    let ctx = TestContext::new("reactions-emoji-react").await;
    let (_, pia, pia_key) = seed_remote(&ctx, "pia", "pleroma.invalid").await;
    let (_, pat, pat_key) = seed_remote(&ctx, "pat", "akkoma.invalid").await;
    let (post_id, post_uri) = alices_post(&ctx).await;
    let react = |actor: &str| {
        json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{actor}/activities/react"),
            "type": "EmojiReact",
            "actor": actor,
            "object": post_uri,
            "content": "🎉",
        })
    };

    // Pia only reacts; Pat favourites and then reacts.
    send(&ctx, &pia, &pia_key, &react(&pia)).await;
    send(&ctx, &pat, &pat_key, &like(&pat, 1, &post_uri, json!({}))).await;
    send(&ctx, &pat, &pat_key, &react(&pat)).await;
    let seen = status(&ctx, &post_id, &ctx.alice_token).await;
    assert_eq!(seen["favourites_count"], 2);
    assert_eq!(seen["pleroma"]["emoji_reactions"][0]["name"], "🎉");
    assert_eq!(seen["pleroma"]["emoji_reactions"][0]["count"], 2);

    send(&ctx, &pia, &pia_key, &undo(&pia, react(&pia))).await;
    send(&ctx, &pat, &pat_key, &undo(&pat, react(&pat))).await;
    let seen = status(&ctx, &post_id, &ctx.alice_token).await;
    assert_eq!(seen["favourites_count"], 1, "Pat's Like stays");
    assert!(seen.get("pleroma").is_none(), "{seen}");

    // An `EmojiReact` without an emoji eunha can read is nothing.
    let mut odd = react(&pia);
    odd["content"] = json!("not an emoji");
    odd["id"] = json!(format!("{pia}/activities/odd"));
    send(&ctx, &pia, &pia_key, &odd).await;
    assert_eq!(
        status(&ctx, &post_id, &ctx.alice_token).await["favourites_count"],
        1
    );
}

/// A direct message says who reacted to it and with what, a plain favourite
/// included, to everyone it is between; any other post only counts them.
#[tokio::test]
async fn test_a_message_says_who_reacted_to_it() {
    let ctx = TestContext::new("reactions-message").await;
    let (_, mia, mia_key) = seed_remote(&ctx, "mia", "misskey.invalid").await;
    let message = ctx
        .api
        .post_status(
            &ctx.alice_token,
            "@bob @mia@misskey.invalid lunch?",
            "direct",
        )
        .await;
    let id = message["id"].as_str().unwrap().to_owned();
    assert!(message.get("reacted_by").is_none(), "{message}");

    let liked = ctx
        .api
        .post_json(
            &format!("/api/v1/statuses/{id}/favourite"),
            Some(&ctx.bob_token),
            &json!({}),
        )
        .await;
    assert!(liked.status().is_success(), "{}", liked.status());
    let reaction = like(
        &mia,
        1,
        message["uri"].as_str().unwrap(),
        json!({ "content": "👍" }),
    );
    send(&ctx, &mia, &mia_key, &reaction).await;

    let who = |status: &Value| -> Vec<(Value, String)> {
        status["reacted_by"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| {
                (
                    r["name"].clone(),
                    r["account"]["acct"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    };
    let both = vec![
        (Value::Null, "bob".to_owned()),
        (json!("👍"), "mia@misskey.invalid".to_owned()),
    ];
    for token in [&ctx.alice_token, &ctx.bob_token] {
        assert_eq!(who(&status(&ctx, &id, token).await), both);
    }

    send(&ctx, &mia, &mia_key, &undo(&mia, reaction)).await;
    assert_eq!(
        who(&status(&ctx, &id, &ctx.alice_token).await),
        both[..1].to_vec()
    );

    // Not on a public post.
    let (post_id, post_uri) = alices_post(&ctx).await;
    let reaction = like(&mia, 2, &post_uri, json!({ "content": "👍" }));
    send(&ctx, &mia, &mia_key, &reaction).await;
    let seen = status(&ctx, &post_id, &ctx.alice_token).await;
    assert_eq!(seen["pleroma"]["emoji_reactions"][0]["count"], 1);
    assert!(seen.get("reacted_by").is_none(), "{seen}");
}

/// A post by a remote account, and the accounts it mentions: its id and URI.
async fn remote_post(
    ctx: &TestContext,
    author_id: i64,
    author: &str,
    visibility: i32,
    mentioned: &[i64],
) -> (i64, String) {
    let id = eunha::db::snowflake::next_id();
    let uri = format!("{author}/notes/{id}");
    sqlx::query(
        r#"INSERT INTO statuses (id, account_id, text, spoiler_text, visibility, uri, url, local, created_at, updated_at)
           VALUES ($1, $2, 'hello all', '', $3, $4, $4, false, now(), now())"#,
    )
    .bind(id)
    .bind(author_id)
    .bind(visibility)
    .bind(&uri)
    .execute(&ctx.db)
    .await
    .unwrap();
    for account_id in mentioned {
        sqlx::query(
            "INSERT INTO mentions (status_id, account_id, created_at, updated_at)
             VALUES ($1, $2, now(), now())",
        )
        .bind(id)
        .bind(account_id)
        .execute(&ctx.db)
        .await
        .unwrap();
    }
    (id, uri)
}

/// Who reacted to the message with what, as `token`'s member is shown.
async fn reacted_by(ctx: &TestContext, id: &str, token: &str) -> Vec<(Value, String)> {
    status(ctx, id, token).await["reacted_by"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| {
            (
                r["name"].clone(),
                r["account"]["acct"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

/// In a chat across servers a reaction to somebody else's message is kept,
/// when it is by one of those the message is between, and so is its `Undo`.
/// Nobody else's is, whoever wrote the message; and one to another server's
/// post that is no message is not, as in Mastodon.
#[tokio::test]
async fn test_a_chat_keeps_the_reactions_of_those_in_it() {
    let ctx = TestContext::new("reactions-chat-inbound").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    let (mia_id, mia, _) = seed_remote(&ctx, "mia", "misskey.invalid").await;
    let (max_id, max, max_key) = seed_remote(&ctx, "max", "eunha.invalid").await;
    let (_, eve, eve_key) = seed_remote(&ctx, "eve", "eunha.invalid").await;
    let (message_id, message) = remote_post(&ctx, mia_id, &mia, 3, &[alice_id, max_id]).await;
    let message_id = message_id.to_string();

    let reaction = like(&max, 1, &message, json!({ "content": "👍" }));
    send(&ctx, &max, &max_key, &reaction).await;
    send(
        &ctx,
        &eve,
        &eve_key,
        &like(&eve, 1, &message, json!({ "content": "👍" })),
    )
    .await;
    let max_with = |emoji: &str| vec![(json!(emoji), "max@eunha.invalid".to_owned())];
    assert_eq!(
        reacted_by(&ctx, &message_id, &ctx.alice_token).await,
        max_with("👍")
    );

    // Another emoji is an `Undo` and a new `Like`, which may come first.
    let moved = like(&max, 2, &message, json!({ "content": "🎉" }));
    send(&ctx, &max, &max_key, &moved).await;
    send(&ctx, &max, &max_key, &undo(&max, reaction)).await;
    assert_eq!(
        reacted_by(&ctx, &message_id, &ctx.alice_token).await,
        max_with("🎉")
    );
    send(&ctx, &max, &max_key, &undo(&max, moved)).await;
    assert_eq!(
        reacted_by(&ctx, &message_id, &ctx.alice_token).await,
        vec![]
    );

    // A message of alice's own to max is not eve's to react to.
    let own = ctx
        .api
        .post_status(&ctx.alice_token, "@max@eunha.invalid hi", "direct")
        .await;
    let own_uri = own["uri"].as_str().unwrap();
    send(&ctx, &eve, &eve_key, &like(&eve, 2, own_uri, json!({}))).await;
    send(&ctx, &max, &max_key, &like(&max, 3, own_uri, json!({}))).await;
    assert_eq!(
        reacted_by(&ctx, own["id"].as_str().unwrap(), &ctx.alice_token).await,
        vec![(Value::Null, "max@eunha.invalid".to_owned())]
    );

    // A public post of mia's keeps none, though it mentions max.
    let (post_id, post) = remote_post(&ctx, mia_id, &mia, 0, &[alice_id, max_id]).await;
    send(&ctx, &max, &max_key, &like(&max, 4, &post, json!({}))).await;
    let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM favourites WHERE status_id = $1")
        .bind(post_id)
        .fetch_one(&ctx.db)
        .await
        .unwrap();
    assert_eq!(kept, 0);
}

/// A member's reaction to a direct message, and its `Undo`, go to the server
/// of everyone it is between, once each: the author's own inbox, and the
/// others' shared ones. Somebody blocked either way is sent no reaction, only
/// the `Undo`. One to a public post goes to its author alone.
#[tokio::test]
async fn test_a_reaction_to_a_message_goes_to_everyone_it_is_between() {
    let ctx = TestContext::new("reactions-chat-outbound").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, alice_id, &priv_pem, &pub_pem)
        .await
        .unwrap();
    let (mia_id, mia, _) = seed_remote(&ctx, "mia", "misskey.invalid").await;
    let (moe_id, ..) = seed_remote(&ctx, "moe", "misskey.invalid").await;
    let (max_id, ..) = seed_remote(&ctx, "max", "eunha.invalid").await;
    let (may_id, ..) = seed_remote(&ctx, "may", "eunha.invalid").await;
    let (bad_id, bad, _) = seed_remote(&ctx, "bad", "blocked.invalid").await;
    sqlx::query(
        "UPDATE accounts SET shared_inbox_url = 'https://eunha.invalid/inbox' WHERE id IN ($1, $2)",
    )
    .bind(max_id)
    .bind(may_id)
    .execute(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (account_id, target_account_id, created_at, updated_at)
         VALUES ($1, $2, now(), now())",
    )
    .bind(bad_id)
    .bind(alice_id)
    .execute(&ctx.db)
    .await
    .unwrap();
    let everyone = [alice_id, moe_id, max_id, may_id, bad_id];
    let react = |id: String, on: bool| {
        let ctx = &ctx;
        async move {
            let path = format!("/api/v1/pleroma/statuses/{id}/reactions/👍");
            let resp = if on {
                ctx.api
                    .put_json(&path, Some(&ctx.alice_token), &json!({}))
                    .await
            } else {
                ctx.api.delete(&path, &ctx.alice_token).await
            };
            assert!(resp.status().is_success(), "{}", resp.status());
        }
    };
    let mias = format!("{mia}/inbox");
    let shared = "https://eunha.invalid/inbox".to_owned();
    let bads = format!("{bad}/inbox");

    let (message_id, message) = remote_post(&ctx, mia_id, &mia, 3, &everyone).await;
    react(message_id.to_string(), true).await;
    assert_eq!(
        inboxes(&ctx, "Like", &message).await,
        vec![shared.clone(), mias.clone()]
    );
    react(message_id.to_string(), false).await;
    assert_eq!(
        inboxes(&ctx, "Undo", &message).await,
        vec![bads, shared.clone(), mias.clone()]
    );

    // Nor is one to a message by somebody on this server kept from the rest.
    let bobs = ctx
        .api
        .post_status(&ctx.bob_token, "@alice @max@eunha.invalid lunch?", "direct")
        .await;
    react(bobs["id"].as_str().unwrap().to_owned(), true).await;
    assert_eq!(
        inboxes(&ctx, "Like", bobs["uri"].as_str().unwrap()).await,
        vec![shared]
    );

    let (post_id, post) = remote_post(&ctx, mia_id, &mia, 0, &everyone).await;
    react(post_id.to_string(), true).await;
    assert_eq!(inboxes(&ctx, "Like", &post).await, vec![mias]);
}

/// The inboxes the `Like`s of `object`, or their `Undo`s, are queued for.
async fn inboxes(ctx: &TestContext, kind: &str, object: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT payload->>'inbox' FROM eunha.ojak_queue
         WHERE queue IN ('delivery', 'delivery-priority')
           AND payload->'activity'->>'type' = $1
           AND $2 IN (payload->'activity'->>'object', payload->'activity'->'object'->>'object')
         ORDER BY payload->>'inbox' COLLATE \"C\"",
    )
    .bind(kind)
    .bind(object)
    .fetch_all(&ctx.db)
    .await
    .unwrap()
}

/// The activities of a type queued for delivery, oldest first.
async fn queued(ctx: &TestContext, kind: &str) -> Vec<Value> {
    sqlx::query_scalar(
        "SELECT payload->'activity' FROM eunha.ojak_queue
         WHERE queue IN ('delivery', 'delivery-priority') AND payload->'activity'->>'type' = $1
         ORDER BY id",
    )
    .bind(kind)
    .fetch_all(&ctx.db)
    .await
    .unwrap()
}

/// A member's reaction to a remote post is a `Like` carrying the emoji as
/// Misskey writes it; another emoji replaces it, by an `Undo` and a new
/// `Like`; taking it back undoes the favourite.
#[tokio::test]
async fn test_a_reaction_is_sent_as_a_like_with_its_emoji() {
    let ctx = TestContext::new("reactions-outbound").await;
    let alice_id: i64 = ctx.alice_id.parse().unwrap();
    let (priv_pem, pub_pem) = ojak::sig::signature::generate_rsa_keypair(
        &mut rand::rand_core::UnwrapErr(rand::rngs::SysRng),
    )
    .unwrap();
    eunha::federation::keypair::replace_local(&ctx.state, alice_id, &priv_pem, &pub_pem)
        .await
        .unwrap();
    let (mia_id, mia, _) = seed_remote(&ctx, "mia", "misskey.invalid").await;
    let post_id = eunha::db::snowflake::next_id();
    let post_uri = format!("{mia}/notes/1");
    sqlx::query(
        r#"INSERT INTO statuses (id, account_id, text, spoiler_text, visibility, uri, url, local, created_at, updated_at)
           VALUES ($1, $2, 'a note', '', 0, $3, $3, false, now(), now())"#,
    )
    .bind(post_id)
    .bind(mia_id)
    .bind(&post_uri)
    .execute(&ctx.db)
    .await
    .unwrap();
    let path = |emoji: &str| format!("/api/v1/pleroma/statuses/{post_id}/reactions/{emoji}");
    let put = |emoji: &'static str| {
        let ctx = &ctx;
        let path = path(emoji);
        async move {
            ctx.api
                .put_json(&path, Some(&ctx.alice_token), &json!({}))
                .await
        }
    };

    let reacted: Value = put("👍").await.json().await.unwrap();
    assert_eq!(reacted["favourited"], true);
    assert_eq!(
        reacted["pleroma"]["emoji_reactions"],
        json!([{ "name": "👍", "count": 1, "me": true }])
    );
    let likes = queued(&ctx, "Like").await;
    assert_eq!(likes.len(), 1);
    assert_eq!(likes[0]["content"], "👍");
    assert_eq!(likes[0]["_misskey_reaction"], "👍");
    assert_eq!(likes[0]["object"], post_uri.as_str());

    // The same again sends nothing; another emoji replaces it.
    put("👍").await;
    assert_eq!(queued(&ctx, "Like").await.len(), 1);
    let replaced: Value = put("🎉").await.json().await.unwrap();
    assert_eq!(replaced["pleroma"]["emoji_reactions"][0]["name"], "🎉");
    assert_eq!(queued(&ctx, "Undo").await.len(), 1);
    let likes = queued(&ctx, "Like").await;
    assert_eq!(likes.len(), 2);
    assert_eq!(likes[1]["content"], "🎉");
    assert_ne!(likes[0]["id"], likes[1]["id"]);

    // Taking it back is unfavouriting.
    let removed: Value = ctx
        .api
        .delete(&path("🎉"), &ctx.alice_token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(removed["favourited"], false);
    assert!(removed.get("pleroma").is_none());
    assert_eq!(queued(&ctx, "Undo").await.len(), 2);

    // Not an emoji, or another server's custom one, is refused.
    assert_eq!(put("hello").await.status(), 422);
}
