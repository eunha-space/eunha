//! `feature_approval.current_user` for the viewer.
//!
//! Mastodon's `REST::AccountSerializer` answers it from `current_user`, for
//! every account it renders, wherever that account sits in the response, and
//! `StatusCacheHydrator#hydrate_account` sets it again on a payload rendered
//! once and handed to many receivers. eunha renders accounts in many places
//! that do not know the viewer, so, as the hydrator does, it is set on what
//! was rendered: once per response, for every account object in it.
//!
//! Mastodon: app/serializers/rest/account_serializer.rb
//! Mastodon: app/lib/status_cache_hydrator.rb

use std::collections::HashMap;

use axum::body::{Body, HttpBody};
use axum::extract::Request;
use axum::http::header;
use axum::middleware::Next;
use axum::response::Response;
use serde_json::Value;

use crate::{
    entities::{
        convert::{feature_policy_for_viewer, AccountViewerContext},
        types::{Account, Status},
    },
    http::middleware::AuthenticatedUser,
    state::AppState,
};

/// The largest response body this reads to hydrate. Anything larger is an
/// export or an archive rather than a page of entities.
const MAX_BODY: usize = 16 * 1024 * 1024;

/// Sets `feature_approval.current_user` on every account object in `value`
/// for `viewer`.
pub async fn hydrate(state: &AppState, viewer: i64, value: &mut Value) {
    let mut ids = Vec::new();
    collect(value, &mut ids);
    if let Some(answers) = answers(state, viewer, ids).await {
        apply(value, &answers);
    }
}

/// [`hydrate`] for one value handed to several viewers: read once for them
/// all, then put in for each.
pub(crate) struct Approvals(HashMap<i64, HashMap<i64, &'static str>>);

impl Approvals {
    pub(crate) async fn read(state: &AppState, viewers: &[i64], value: &Value) -> Self {
        let mut ids = Vec::new();
        collect(value, &mut ids);
        Self(answers_for(state, viewers, ids).await.unwrap_or_default())
    }

    pub(crate) fn apply(&self, viewer: i64, value: &mut Value) {
        if let Some(answers) = self.0.get(&viewer) {
            apply(value, answers);
        }
    }
}

/// Marks a response whose accounts were already hydrated as they were
/// rendered, by [`hydrate_statuses`], so [`for_viewer`] passes it on without
/// reading it back.
#[derive(Debug, Clone, Copy)]
pub struct Hydrated;

/// [`hydrate`] on statuses before they are serialized: every account they
/// carry, boosted and quoted posts' and moved accounts included, and those in
/// their tagged collections. A response made of nothing else can then be
/// marked [`Hydrated`].
pub async fn hydrate_statuses(state: &AppState, viewer: i64, statuses: &mut [Status]) {
    hydrate_entities(state, viewer, Vec::new(), statuses.iter_mut().collect()).await;
}

/// [`hydrate_statuses`] for a response that carries accounts of its own
/// beside its statuses, as a conversation does its participants.
pub async fn hydrate_entities(
    state: &AppState,
    viewer: i64,
    mut accounts: Vec<&mut Account>,
    mut statuses: Vec<&mut Status>,
) {
    let mut ids = Vec::new();
    for account in &accounts {
        collect_account(account, &mut ids);
    }
    for status in &statuses {
        collect_status(status, &mut ids);
    }
    let Some(answers) = answers(state, viewer, ids).await else {
        return;
    };
    for account in accounts.iter_mut() {
        apply_account(account, &answers);
    }
    for status in statuses.iter_mut() {
        apply_status(status, &answers);
    }
}

fn collect_status(status: &Status, ids: &mut Vec<i64>) {
    collect_account(&status.account, ids);
    status
        .tagged_collections
        .iter()
        .for_each(|c| collect(c, ids));
    if let Some(reblog) = status.reblog.as_deref() {
        collect_status(reblog, ids);
    }
    if let Some(quoted) = status
        .quote
        .as_ref()
        .and_then(|q| q.quoted_status.as_deref())
    {
        collect_status(quoted, ids);
    }
    if let Some(above) = &status.above {
        above.posts.iter().for_each(|s| collect_status(s, ids));
    }
}

fn collect_account(account: &Account, ids: &mut Vec<i64>) {
    if let Ok(id) = account.id.parse() {
        ids.push(id);
    }
    if let Some(moved) = account.moved.as_deref() {
        collect_account(moved, ids);
    }
}

fn apply_status(status: &mut Status, answers: &HashMap<i64, &'static str>) {
    apply_account(&mut status.account, answers);
    status
        .tagged_collections
        .iter_mut()
        .for_each(|c| apply(c, answers));
    if let Some(reblog) = status.reblog.as_deref_mut() {
        apply_status(reblog, answers);
    }
    if let Some(quoted) = status
        .quote
        .as_mut()
        .and_then(|q| q.quoted_status.as_deref_mut())
    {
        apply_status(quoted, answers);
    }
    if let Some(above) = &mut status.above {
        above
            .posts
            .iter_mut()
            .for_each(|s| apply_status(s, answers));
    }
}

fn apply_account(account: &mut Account, answers: &HashMap<i64, &'static str>) {
    if let Some(answer) = account.id.parse().ok().and_then(|id: i64| answers.get(&id)) {
        account.feature_approval.current_user = (*answer).to_owned();
    }
    if let Some(moved) = account.moved.as_deref_mut() {
        apply_account(moved, answers);
    }
}

/// `feature_approval.current_user` for each of the accounts `ids`, as
/// `viewer` reads them; `None` when there is nothing to answer or the
/// database would not say.
async fn answers(
    state: &AppState,
    viewer: i64,
    ids: Vec<i64>,
) -> Option<HashMap<i64, &'static str>> {
    answers_for(state, &[viewer], ids).await?.remove(&viewer)
}

/// [`answers`] for each of `viewers`.
async fn answers_for(
    state: &AppState,
    viewers: &[i64],
    mut ids: Vec<i64>,
) -> Option<HashMap<i64, HashMap<i64, &'static str>>> {
    if ids.is_empty() {
        return None;
    }
    ids.sort_unstable();
    ids.dedup();
    let rows = match sqlx::query!(
        r#"SELECT v.id AS "viewer!", a.id, (a.domain IS NULL) AS "local!",
                  COALESCE(a.discoverable, false) AS "discoverable!",
                  a.locked, a.feature_approval_policy,
                  -- Not `EXISTS`, which PostgreSQL may answer by reading all of `follows`.
                  (SELECT true FROM follows f
                   WHERE f.account_id = v.id AND f.target_account_id = a.id) IS NOT NULL
                      AS "viewer_follows!",
                  (SELECT true FROM follows f
                   WHERE f.account_id = a.id AND f.target_account_id = v.id) IS NOT NULL
                      AS "follows_viewer!"
           FROM accounts a CROSS JOIN unnest($2::bigint[]) AS v(id)
           WHERE a.id = ANY($1)"#,
        &ids,
        viewers,
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(%error, "could not read feature policies for the viewer");
            return None;
        }
    };
    let mut answers: HashMap<i64, HashMap<i64, &'static str>> = HashMap::new();
    for row in rows {
        let ctx = AccountViewerContext {
            is_self: row.id == row.viewer,
            viewer_follows: row.viewer_follows,
            follows_viewer: row.follows_viewer,
        };
        let answer = feature_policy_for_viewer(
            row.local,
            row.discoverable,
            row.locked,
            row.feature_approval_policy,
            Some(&ctx),
        );
        answers
            .entry(row.viewer)
            .or_default()
            .insert(row.id, answer);
    }
    Some(answers)
}

/// The id of `object` when it is an account: the one entity with a
/// `feature_approval` object.
fn account_id(object: &serde_json::Map<String, Value>) -> Option<i64> {
    object
        .get("feature_approval")
        .filter(|approval| approval.get("current_user").is_some())?;
    object.get("id")?.as_str()?.parse().ok()
}

fn collect(value: &Value, ids: &mut Vec<i64>) {
    match value {
        Value::Object(object) => {
            if let Some(id) = account_id(object) {
                ids.push(id);
            }
            object.values().for_each(|v| collect(v, ids));
        }
        Value::Array(items) => items.iter().for_each(|v| collect(v, ids)),
        _ => {}
    }
}

fn apply(value: &mut Value, answers: &HashMap<i64, &'static str>) {
    match value {
        Value::Object(object) => {
            if let Some(answer) = account_id(object).and_then(|id| answers.get(&id)) {
                if let Some(Value::Object(approval)) = object.get_mut("feature_approval") {
                    approval.insert("current_user".into(), Value::from(*answer));
                }
            }
            object.values_mut().for_each(|v| apply(v, answers));
        }
        Value::Array(items) => items.iter_mut().for_each(|v| apply(v, answers)),
        _ => {}
    }
}

/// Hydrates a JSON API response for its signed-in viewer. A response with no
/// account in it is passed on untouched.
pub async fn for_viewer(req: Request, next: Next) -> Response {
    let state = req.extensions().get::<AppState>().cloned();
    let viewer = req
        .extensions()
        .get::<AuthenticatedUser>()
        .filter(|auth| auth.user_id.is_some())
        .map(|auth| auth.account_id);
    let response = next.run(req).await;
    let (Some(state), Some(viewer)) = (state, viewer) else {
        return response;
    };
    if response.extensions().get::<Hydrated>().is_some() {
        return response;
    }
    let is_json = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("application/json"));
    if !is_json || !response.status().is_success() {
        return response;
    }
    // Only a body already whole in memory, as a rendered entity is; a
    // streamed one is passed on as it is.
    let whole = response
        .body()
        .size_hint()
        .exact()
        .is_some_and(|len| len <= MAX_BODY as u64);
    if !whole {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, MAX_BODY).await else {
        return Response::from_parts(parts, Body::empty());
    };
    if !contains(&bytes, b"\"feature_approval\"") {
        return Response::from_parts(parts, Body::from(bytes));
    }
    let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) else {
        return Response::from_parts(parts, Body::from(bytes));
    };
    hydrate(&state, viewer, &mut value).await;
    match serde_json::to_vec(&value) {
        Ok(hydrated) => {
            parts.headers.remove(header::CONTENT_LENGTH);
            Response::from_parts(parts, Body::from(hydrated))
        }
        Err(_) => Response::from_parts(parts, Body::from(bytes)),
    }
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

#[cfg(test)]
mod tests {
    use crate::entities::feature_approval::*;
    use serde_json::json;

    #[test]
    fn finds_accounts_wherever_they_sit() {
        let value = json!([
            {"id": "1", "account": {"id": "2", "feature_approval": {"current_user": "denied"}},
             "reblog": {"account": {"id": "3", "feature_approval": {"current_user": "denied"}}}},
            {"id": "4", "feature_approval": {"current_user": "denied"},
             "moved": {"id": "5", "feature_approval": {"current_user": "denied"}}}
        ]);
        let mut ids = Vec::new();
        collect(&value, &mut ids);
        ids.sort_unstable();
        assert_eq!(ids, vec![2, 3, 4, 5]);
    }

    #[test]
    fn sets_only_the_accounts_it_has_answers_for() {
        let mut value = json!({
            "accounts": [
                {"id": "2", "feature_approval": {"automatic": [], "current_user": "denied"}},
                {"id": "3", "feature_approval": {"automatic": [], "current_user": "denied"}}
            ]
        });
        apply(&mut value, &HashMap::from([(2, "automatic")]));
        assert_eq!(
            value["accounts"][0]["feature_approval"]["current_user"],
            "automatic"
        );
        assert_eq!(
            value["accounts"][1]["feature_approval"]["current_user"],
            "denied"
        );
        assert_eq!(
            value["accounts"][0]["feature_approval"]["automatic"],
            json!([])
        );
    }
}
