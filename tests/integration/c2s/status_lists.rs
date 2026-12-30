//! Every list of posts renders them alike: `REST::StatusSerializer` for the
//! viewer, with the filters each matches and the app that posted it.

use serde_json::{json, Value};

use crate::helpers::{favourited_by_crowd, open_trends, refresh_trends, TestContext};

/// Alice's post, for bob to read in each list.
struct Lists {
    ctx: TestContext,
    post_id: String,
}

impl Lists {
    /// Alice posts what one of bob's filters matches, mentioning bob.
    async fn new(label: &str) -> Self {
        let ctx = TestContext::new(label).await;
        let filter = ctx
            .api
            .post_json(
                "/api/v2/filters",
                Some(&ctx.bob_token),
                &json!({
                    "title": "Eggs",
                    "context": ["home"],
                    "filter_action": "warn",
                    "keywords_attributes": [{"keyword": "eggs", "whole_word": false}],
                }),
            )
            .await;
        assert_eq!(filter.status().as_u16(), 200);
        let post = ctx
            .api
            .post_status(&ctx.alice_token, "@bob eggs for breakfast", "public")
            .await;
        Self {
            post_id: post["id"].as_str().unwrap().to_owned(),
            ctx,
        }
    }

    async fn act(&self, action: &str) {
        let path = format!("/api/v1/statuses/{}/{action}", self.post_id);
        let response = self
            .ctx
            .api
            .post_json(&path, Some(&self.ctx.bob_token), &json!({}))
            .await;
        assert_eq!(response.status().as_u16(), 200, "{action}");
    }

    async fn read(&self, path: &str) -> Value {
        let response = self.ctx.api.get(path, Some(&self.ctx.bob_token)).await;
        assert_eq!(response.status().as_u16(), 200, "{path}");
        response.json().await.unwrap()
    }

    /// `post` is alice's, with bob's filter and the app that posted it.
    fn assert_whole(&self, post: &Value, list: &str) {
        assert_eq!(post["id"], self.post_id.as_str(), "{list}: {post}");
        assert_eq!(post["filtered"][0]["filter"]["title"], "Eggs", "{list}");
        assert_eq!(post["application"]["name"], "test", "{list}");
        assert!(post["favourited"].is_boolean(), "{list}");
        assert!(post["account"]["roles"].is_array(), "{list}");
    }
}

#[tokio::test]
async fn favourites_and_bookmarks_render_posts_whole() {
    let lists = Lists::new("lists-saved").await;
    lists.act("favourite").await;
    lists.act("bookmark").await;
    let favourites = lists.read("/api/v1/favourites").await;
    lists.assert_whole(&favourites[0], "favourites");
    assert_eq!(favourites[0]["favourited"], true);
    let bookmarks = lists.read("/api/v1/bookmarks").await;
    lists.assert_whole(&bookmarks[0], "bookmarks");
    assert_eq!(bookmarks[0]["bookmarked"], true);
}

#[tokio::test]
async fn posts_by_id_profiles_and_threads_render_posts_whole() {
    let lists = Lists::new("lists-read").await;
    let id = &lists.post_id;
    let by_id = lists.read(&format!("/api/v1/statuses?id[]={id}")).await;
    lists.assert_whole(&by_id[0], "posts by id");
    let alice = &lists.ctx.alice_id;
    let profile = lists
        .read(&format!("/api/v1/accounts/{alice}/statuses"))
        .await;
    lists.assert_whole(&profile[0], "profile");

    let reply = lists
        .ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&lists.ctx.bob_token),
            &json!({"status": "same here", "in_reply_to_id": id}),
        )
        .await
        .json::<Value>()
        .await
        .unwrap();
    let reply_id = reply["id"].as_str().unwrap();
    let thread = lists
        .read(&format!("/api/v1/statuses/{reply_id}/context"))
        .await;
    lists.assert_whole(&thread["ancestors"][0], "thread");
}

#[tokio::test]
async fn trends_and_found_posts_render_posts_whole() {
    let lists = Lists::new("lists-found").await;
    open_trends(&lists.ctx.db).await;
    favourited_by_crowd(&lists.ctx, &lists.post_id).await;
    refresh_trends(&lists.ctx).await;
    let trends = lists.read("/api/v1/trends/statuses").await;
    lists.assert_whole(&trends[0], "trends");

    let url = format!("https://{}/@alice/{}", lists.ctx.domain, lists.post_id);
    let found = lists
        .read(&format!(
            "/api/v2/search?resolve=true&type=statuses&q={}",
            urlencoding::encode(&url)
        ))
        .await;
    lists.assert_whole(&found["statuses"][0], "search by address");
}

#[tokio::test]
async fn notifications_and_requests_render_posts_whole() {
    let lists = Lists::new("lists-notified").await;
    let notifications = lists.read("/api/v1/notifications").await;
    lists.assert_whole(&notifications[0]["status"], "notifications");
    let grouped = lists.read("/api/v2/notifications").await;
    lists.assert_whole(&grouped["statuses"][0], "grouped notifications");

    let bob: i64 = lists.ctx.bob_id.parse().unwrap();
    let alice: i64 = lists.ctx.alice_id.parse().unwrap();
    let post: i64 = lists.post_id.parse().unwrap();
    sqlx::query(
        "INSERT INTO notification_requests
           (id, account_id, from_account_id, last_status_id, notifications_count,
            created_at, updated_at)
         VALUES ($1, $2, $3, $4, 1, now(), now())",
    )
    .bind(eunha::db::snowflake::next_id())
    .bind(bob)
    .bind(alice)
    .bind(post)
    .execute(&lists.ctx.db)
    .await
    .unwrap();
    let requests = lists.read("/api/v1/notifications/requests").await;
    lists.assert_whole(&requests[0]["last_status"], "notification requests");
}

/// The post a boost is of keeps its filters and its app.
#[tokio::test]
async fn a_boosted_post_is_rendered_whole() {
    let lists = Lists::new("lists-boosted").await;
    lists.act("reblog").await;
    let bob = &lists.ctx.bob_id;
    for path in [
        format!("/api/v1/accounts/{bob}/statuses"),
        "/api/v1/timelines/home".to_owned(),
    ] {
        let posts = lists.read(&path).await;
        let boost = posts
            .as_array()
            .unwrap()
            .iter()
            .find(|post| post["reblog"].is_object())
            .unwrap_or_else(|| panic!("no boost in {path}: {posts}"));
        lists.assert_whole(&boost["reblog"], &path);
    }
}
