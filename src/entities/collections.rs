//! Collections as the API shows them.
//!
//! Mastodon: app/serializers/rest/collection_serializer.rb

use crate::{
    collections::collection_uri, error::AppResult, federation::collections as ap_coll,
    state::AppState,
};
use serde_json::{json, Value};

// State enum: pending=0, accepted=1, rejected=2, revoked=3
pub(crate) fn state_str(state: i32) -> &'static str {
    match state {
        1 => "accepted",
        2 => "rejected",
        3 => "revoked",
        _ => "pending",
    }
}

pub(crate) fn tag_url(domain: &str, name: &str) -> String {
    crate::formatter::text::tag_url(domain, name)
}

/// A loaded collection row plus its (optional) tag name.
pub(crate) struct CollectionRow {
    pub(crate) id: i64,
    pub(crate) account_id: i64,
    pub(crate) name: String,
    pub(crate) description: Option<String>,
    pub(crate) description_html: Option<String>,
    pub(crate) language: Option<String>,
    pub(crate) sensitive: bool,
    pub(crate) discoverable: bool,
    pub(crate) local: bool,
    pub(crate) uri: Option<String>,
    pub(crate) url: Option<String>,
    pub(crate) tag_name: Option<String>,
    pub(crate) created_at: chrono::NaiveDateTime,
    pub(crate) updated_at: chrono::NaiveDateTime,
}

pub(crate) async fn load_collection(state: &AppState, id: i64) -> AppResult<Option<CollectionRow>> {
    let row = sqlx::query!(
        r#"SELECT c.id, c.account_id, c.name, c.description, c.description_html,
                  c.language, c.sensitive, c.discoverable, c.local, c.uri, c.url,
                  c.created_at, c.updated_at, t.name AS "tag_name?"
           FROM collections c
           LEFT JOIN tags t ON t.id = c.tag_id
           WHERE c.id = $1"#,
        id,
    )
    .fetch_optional(&state.db)
    .await?;

    Ok(row.map(|r| CollectionRow {
        id: r.id,
        account_id: r.account_id,
        name: r.name,
        description: r.description,
        description_html: r.description_html,
        language: r.language,
        sensitive: r.sensitive,
        discoverable: r.discoverable,
        local: r.local,
        uri: r.uri,
        url: r.url,
        tag_name: r.tag_name,
        created_at: r.created_at,
        updated_at: r.updated_at,
    }))
}

/// Items visible to `viewer`: the owner sees pending+accepted, others only
/// accepted; items whose account is blocked by the viewer are excluded.
pub(crate) async fn visible_items(
    state: &AppState,
    c: &CollectionRow,
    viewer_id: Option<i64>,
) -> AppResult<Vec<(i64, i32, chrono::NaiveDateTime, Option<i64>)>> {
    let is_owner = viewer_id == Some(c.account_id);
    let rows = sqlx::query!(
        r#"SELECT ci.id, ci.state, ci.created_at, ci.account_id
           FROM collection_items ci
           WHERE ci.collection_id = $1
             AND ( ($2 AND ci.state IN (0, 1)) OR (NOT $2 AND ci.state = 1) )
             AND ( $3::bigint IS NULL OR ci.account_id IS NULL OR NOT EXISTS (
                   SELECT 1 FROM blocks b
                   WHERE b.account_id = $3 AND b.target_account_id = ci.account_id) )
           ORDER BY ci.position ASC, ci.id ASC"#,
        c.id,
        is_owner,
        viewer_id,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| (r.id, r.state, r.created_at, r.account_id))
        .collect())
}

pub(crate) fn item_entity(
    id: i64,
    state: i32,
    created_at: chrono::NaiveDateTime,
    account_id: Option<i64>,
) -> Value {
    let mut v = json!({
        "id": id.to_string(),
        "state": state_str(state),
        "created_at": created_at.and_utc().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    });
    // account_id only included for pending/accepted items.
    if matches!(state, 0 | 1) {
        if let Some(aid) = account_id {
            v["account_id"] = Value::String(aid.to_string());
        }
    }
    v
}

/// Build the `REST::CollectionSerializer` JSON for a collection.
pub(crate) async fn collection_entity(
    state: &AppState,
    domain: &str,
    c: &CollectionRow,
    viewer_id: Option<i64>,
) -> AppResult<Value> {
    let items = visible_items(state, c, viewer_id).await?;
    let items_json: Vec<Value> = items
        .iter()
        .map(|(id, st, created, aid)| item_entity(*id, *st, *created, *aid))
        .collect();

    let uri = c
        .uri
        .clone()
        .unwrap_or_else(|| collection_uri(domain, c.account_id, c.id));
    // `TagManager#url_for`: a local collection's page.
    let url = if c.local {
        ap_coll::collection_url(domain, c.id)
    } else {
        c.url.clone().unwrap_or_else(|| uri.clone())
    };

    // `REST::CollectionSerializer#description`: a local collection's as
    // written, a remote one's HTML through `MASTODON_STRICT`.
    let description = if c.local {
        c.description.clone()
    } else {
        c.description_html
            .as_deref()
            .map(crate::formatter::sanitize::strict)
    };

    let tag = c
        .tag_name
        .as_ref()
        .map(|name| json!({ "name": name, "url": tag_url(domain, name) }));

    Ok(json!({
        "id": c.id.to_string(),
        "uri": uri,
        "name": c.name,
        "description": description,
        "language": c.language,
        "account_id": c.account_id.to_string(),
        "local": c.local,
        "sensitive": c.sensitive,
        "discoverable": c.discoverable,
        "url": url,
        "item_count": items_json.len(),
        "created_at": c.created_at.and_utc().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "updated_at": c.updated_at.and_utc().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "tag": tag,
        "items": items_json,
    }))
}

/// A collection as `REST::CollectionSerializer` renders it for `viewer`, or
/// `None` when it is gone.
pub async fn render(
    state: &AppState,
    collection_id: i64,
    viewer_id: Option<i64>,
) -> AppResult<Option<Value>> {
    let Some(c) = load_collection(state, collection_id).await? else {
        return Ok(None);
    };
    collection_entity(state, state.instance.web_domain(), &c, viewer_id)
        .await
        .map(Some)
}

/// `REST::StatusSerializer#tagged_collections` for each of `status_ids`:
/// the collections its `tagged_objects` name (`FeaturedCollection`s), as
/// `REST::CollectionSerializer` writes them for the account `viewer`,
/// who reads them: their owner sees pending items too.
pub async fn tagged_collections(
    state: &AppState,
    status_ids: &[i64],
    viewer: Option<i64>,
) -> AppResult<std::collections::HashMap<i64, Vec<Value>>> {
    let mut by_status: std::collections::HashMap<i64, Vec<Value>> =
        std::collections::HashMap::new();
    if status_ids.is_empty() {
        return Ok(by_status);
    }
    let rows = sqlx::query!(
        r#"SELECT t.status_id, t.object_id AS "collection_id!"
           FROM tagged_objects t JOIN collections c ON c.id = t.object_id
           WHERE t.status_id = ANY($1) AND t.ap_type = 'FeaturedCollection'
             AND t.object_type = 'Collection'
           ORDER BY t.id"#,
        status_ids,
    )
    .fetch_all(&state.db)
    .await?;
    let domain = &state.instance.web_domain();
    for row in rows {
        if let Some(c) = load_collection(state, row.collection_id).await? {
            by_status
                .entry(row.status_id)
                .or_default()
                .push(collection_entity(state, domain, &c, viewer).await?);
        }
    }
    Ok(by_status)
}
