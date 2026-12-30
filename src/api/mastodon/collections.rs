//! Collections API (Mastodon 4.6.0).
//!
//! Collections are curated, account-featuring lists with an approval workflow
//! (`pending` / `accepted` / `rejected` / `revoked`). Local accounts added to a
//! local collection are auto-accepted; remote accounts start `pending`.
//!
//! This implements the local REST surface, and what it sends: the `Add` and
//! `Update` of a collection, and the `Add` and `Remove` of an item, to the
//! collection's reach; the `Remove` of a deleted collection to its owner's
//! reach; and the `FeatureRequest` asking a remote account to be featured.
//! Remote collections are kept by `crate::federation::featured_collections`.
//!
//! Mastodon: app/controllers/api/v1/collections_controller.rb
//! Mastodon: app/controllers/api/v1/collection_items_controller.rb
//! Mastodon: app/controllers/api/v1/in_collections_controller.rb
//! Mastodon: app/serializers/rest/collection_serializer.rb
//! Mastodon: app/serializers/rest/collection_item_serializer.rb
//! Mastodon: app/serializers/rest/collection_with_accounts_serializer.rb
//! Mastodon: app/services/create_collection_service.rb
//! Mastodon: app/services/update_collection_service.rb
//! Mastodon: app/services/delete_collection_service.rb
//! Mastodon: app/services/add_account_to_collection_service.rb
//! Mastodon: app/services/delete_collection_item_service.rb
//! Mastodon: app/services/revoke_collection_item_service.rb

use crate::{
    collections::{
        collection_uri, delete_item, destroy_notifications, distribute_collection,
        distribute_collection_raw, distribute_collection_removal, notify_of_collection_update,
        revoke_item, update_item_count,
    },
    db::{lookup, models::Account},
    entities::collections::{collection_entity, item_entity, load_collection, visible_items},
    error::{AppError, AppResult},
    federation::collections as ap_coll,
    http::middleware::{AuthenticatedUser, ResolvedInstance},
    state::AppState,
};
use axum::{
    extract::{Path, Query},
    response::IntoResponse,
    Extension, Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

const DEFAULT_LIMIT: i64 = 40;
const MAX_LIMIT: i64 = 100;
/// `Collection::MAX_ITEMS`.
pub const MAX_ITEMS: i64 = 25;
/// `Collection::NAME_LENGTH_LOCAL_LIMIT`.
pub const NAME_MAX: usize = 40;
/// `Collection::DESCRIPTION_LENGTH_LOCAL_LIMIT`.
pub const DESCRIPTION_MAX: usize = 100;
const DEFAULT_COLLECTION_LIMIT: i64 = 10;

#[derive(Debug, Deserialize, Default)]
pub struct OffsetParams {
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_int")]
    pub offset: Option<i64>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_int")]
    pub limit: Option<i64>,
}

impl OffsetParams {
    fn offset(&self) -> i64 {
        self.offset.unwrap_or(0).max(0)
    }
    fn limit(&self) -> i64 {
        self.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT)
    }
}

// ── GET /api/v1/accounts/{id}/collections ─────────────────────────────────

pub async fn account_collections(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Path(account_id): Path<i64>,
    Query(params): Query<OffsetParams>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Value>> {
    if let Some(Extension(a)) = &auth {
        a.require_scope("read:collections")?;
    }
    // `Account.without_suspended.find`: neither suspended nor asked to be
    // deleted.
    if crate::accounts::find::find_account(&state, account_id)
        .await?
        .suspended_at
        .is_some()
    {
        return Err(AppError::NotFound);
    }
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);
    let only_discoverable = viewer_id != Some(account_id);

    let ids = sqlx::query_scalar!(
        r#"SELECT id FROM collections
           WHERE account_id = $1 AND ($2 = false OR discoverable = true)
           ORDER BY created_at DESC
           OFFSET $3 LIMIT $4"#,
        account_id,
        only_discoverable,
        params.offset(),
        params.limit(),
    )
    .fetch_all(&state.db)
    .await?;

    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(c) = load_collection(&state, id).await? {
            out.push(collection_entity(&state, instance.web_domain(), &c, viewer_id).await?);
        }
    }

    Ok(Json(json!({ "collections": out })))
}

// ── GET /api/v1/accounts/{id}/in_collections ──────────────────────────────

pub async fn account_in_collections(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(account_id): Path<i64>,
    Query(params): Query<OffsetParams>,
) -> AppResult<Json<Value>> {
    auth.require_scope("read:collections")?;
    // `Account.without_requested_deletion.find`.
    crate::accounts::find::find_account(&state, account_id).await?;

    let ids = sqlx::query_scalar!(
        r#"SELECT DISTINCT c.id
           FROM collections c
           JOIN collection_items ci ON ci.collection_id = c.id
           WHERE ci.account_id = $1 AND ci.state IN (0, 1)
           ORDER BY c.id DESC
           OFFSET $2 LIMIT $3"#,
        account_id,
        params.offset(),
        params.limit(),
    )
    .fetch_all(&state.db)
    .await?;

    let viewer_id = Some(auth.account_id);
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(c) = load_collection(&state, id).await? {
            out.push(collection_entity(&state, instance.web_domain(), &c, viewer_id).await?);
        }
    }

    Ok(Json(json!({ "collections": out })))
}

// ── GET /api/v1/collections/{id} ──────────────────────────────────────────

pub async fn show_collection(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Value>> {
    if let Some(Extension(a)) = &auth {
        a.require_scope("read:collections")?;
    }
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);

    let c = load_collection(&state, id)
        .await?
        .ok_or(AppError::NotFound)?;
    if !may_show(&state, c.account_id, viewer_id).await? {
        return Err(AppError::Forbidden);
    }
    let collection = collection_entity(&state, instance.web_domain(), &c, viewer_id).await?;

    // accounts = [owner] + accounts of visible (pending/accepted) items.
    let items = visible_items(&state, &c, viewer_id).await?;
    let mut account_ids: Vec<i64> = vec![c.account_id];
    for (_, st, _, aid) in &items {
        if matches!(st, 0 | 1) {
            if let Some(aid) = aid {
                if !account_ids.contains(aid) {
                    account_ids.push(*aid);
                }
            }
        }
    }

    let db_accounts = lookup::accounts(&state.db, &account_ids).await?;
    // Preserve order: owner first, then items in order.
    let by_id: std::collections::HashMap<i64, Account> =
        db_accounts.into_iter().map(|a| (a.id, a)).collect();
    let ordered: Vec<Account> = account_ids
        .iter()
        .filter_map(|id| by_id.get(id).cloned())
        .collect();
    let accounts = crate::entities::accounts::batch_accounts_to_api(&state, &ordered).await;

    Ok(Json(
        json!({ "collection": collection, "accounts": accounts }),
    ))
}

/// `CollectionPolicy#show?`: not while the owner `owner_id` is suspended or
/// has asked to be deleted (`unavailable?`), and not to a viewer the owner
/// blocks, or whose domain it blocks.
async fn may_show(state: &AppState, owner_id: i64, viewer_id: Option<i64>) -> AppResult<bool> {
    Ok(sqlx::query_scalar!(
        r#"SELECT o.suspended_at IS NULL AND o.requested_deletion_at IS NULL
                  AND NOT EXISTS (SELECT 1 FROM blocks b
                                  WHERE b.account_id = o.id AND b.target_account_id = $2)
                  AND NOT EXISTS (SELECT 1 FROM account_domain_blocks d
                                  JOIN accounts v ON v.id = $2
                                  WHERE d.account_id = o.id AND d.domain = v.domain) AS "shown!"
           FROM accounts o WHERE o.id = $1"#,
        owner_id,
        viewer_id,
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(false))
}

// ── POST /api/v1/collections ──────────────────────────────────────────────

#[derive(Debug, Deserialize, Default)]
pub struct CreateCollectionForm {
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub name: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub description: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub language: Option<String>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub sensitive: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub discoverable: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub tag_name: Option<String>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::strings")]
    pub account_ids: Vec<String>,
}

/// `Collection#tag_name=`: `Tag.find_or_create_by_names(new_name).first`,
/// which since Mastodon 5.0.2 skips a hashtag it cannot save (one too long,
/// say), leaving the collection without a topic.
async fn resolve_tag(state: &AppState, tag_name: &str) -> AppResult<Option<i64>> {
    Ok(crate::tags::find_or_create(&state.db, tag_name).await?)
}

pub async fn create_collection(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<CreateCollectionForm>,
) -> AppResult<Json<Value>> {
    auth.require_scope("write:collections")?;

    let name = form.name.unwrap_or_default();
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::Unprocessable("name can't be blank".into()));
    }
    if name.chars().count() > NAME_MAX {
        return Err(AppError::Unprocessable(format!(
            "name is too long (maximum is {NAME_MAX} characters)"
        )));
    }
    if let Some(desc) = &form.description {
        if desc.chars().count() > DESCRIPTION_MAX {
            return Err(AppError::Unprocessable(format!(
                "description is too long (maximum is {DESCRIPTION_MAX} characters)"
            )));
        }
    }

    // Per-user collection limit (role.collection_limit, default 10).
    let existing = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM collections WHERE account_id = $1",
        auth.account_id,
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(0);
    if existing >= DEFAULT_COLLECTION_LIMIT {
        return Err(AppError::Unprocessable(format!(
            "You cannot create more than {DEFAULT_COLLECTION_LIMIT} collections"
        )));
    }

    let tag_id = match &form.tag_name {
        Some(t) if !t.trim().is_empty() => resolve_tag(&state, t).await?,
        _ => None,
    };

    // `CreateCollectionService`: `Account.find(account_ids)`, every one of
    // them or a 404, suspended or not, then `build_items`, where an account
    // the owner may not feature refuses the whole collection.
    let mut account_ids = Vec::with_capacity(form.account_ids.len());
    for raw in &form.account_ids {
        let aid = raw.trim().parse::<i64>().map_err(|_| AppError::NotFound)?;
        sqlx::query_scalar!("SELECT id FROM accounts WHERE id = $1", aid)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::NotFound)?;
        account_ids.push(aid);
    }
    for &aid in &account_ids {
        if !crate::federation::featured_collections::may_feature(&state.db, auth.account_id, aid)
            .await?
        {
            return Err(AppError::Forbidden);
        }
    }

    let new_id = sqlx::query_scalar!(
        r#"INSERT INTO collections
             (account_id, name, description, language, sensitive, discoverable, local, tag_id, item_count, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, true, $7, 0, now(), now())
           RETURNING id"#,
        auth.account_id,
        name,
        form.description.as_deref(),
        form.language.as_deref(),
        form.sensitive.unwrap_or(false),
        form.discoverable.unwrap_or(false),
        tag_id,
    )
    .fetch_one(&state.db)
    .await?;

    // Add initial accounts, if any.
    for aid in account_ids {
        let _ = add_item(&state, new_id, aid, false).await;
    }

    let c = load_collection(&state, new_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let entity =
        collection_entity(&state, instance.web_domain(), &c, Some(auth.account_id)).await?;
    distribute_collection(&state, instance.web_domain(), new_id, true).await;
    Ok(Json(json!({ "collection": entity })))
}

// ── PUT /api/v1/collections/{id} ──────────────────────────────────────────

#[derive(Debug, Deserialize, Default)]
pub struct UpdateCollectionForm {
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub name: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub description: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub language: Option<String>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub sensitive: Option<bool>,
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_bool")]
    pub discoverable: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub tag_name: Option<String>,
}

pub async fn update_collection(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<UpdateCollectionForm>,
) -> AppResult<Json<Value>> {
    auth.require_scope("write:collections")?;
    let c = load_collection(&state, id)
        .await?
        .ok_or(AppError::NotFound)?;
    if c.account_id != auth.account_id {
        return Err(AppError::Forbidden);
    }

    if let Some(name) = &form.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::Unprocessable("name can't be blank".into()));
        }
        if trimmed.chars().count() > NAME_MAX {
            return Err(AppError::Unprocessable(format!(
                "name is too long (maximum is {NAME_MAX} characters)"
            )));
        }
    }
    if let Some(desc) = &form.description {
        if desc.chars().count() > DESCRIPTION_MAX {
            return Err(AppError::Unprocessable(format!(
                "description is too long (maximum is {DESCRIPTION_MAX} characters)"
            )));
        }
    }

    // A blank name, or one `resolve_tag` skips, clears the tag; no name
    // leaves it as it is.
    let tag_id = match &form.tag_name {
        Some(t) if !t.trim().is_empty() => resolve_tag(&state, t).await?,
        _ => None,
    };
    let clear_tag = form.tag_name.is_some() && tag_id.is_none();

    sqlx::query!(
        r#"UPDATE collections SET
             name = COALESCE($2, name),
             description = COALESCE($3, description),
             language = COALESCE($4, language),
             sensitive = COALESCE($5, sensitive),
             discoverable = COALESCE($6, discoverable),
             tag_id = CASE WHEN $7 THEN NULL WHEN $8::bigint IS NOT NULL THEN $8 ELSE tag_id END,
             updated_at = now()
           WHERE id = $1"#,
        id,
        form.name.as_deref().map(str::trim),
        form.description.as_deref(),
        form.language.as_deref(),
        form.sensitive,
        form.discoverable,
        clear_tag,
        tag_id,
    )
    .execute(&state.db)
    .await?;

    let previous = c;
    let c = load_collection(&state, id)
        .await?
        .ok_or(AppError::NotFound)?;
    // `NotifyOfCollectionUpdateService#significantly_changed?`.
    if previous.name != c.name
        || previous.description != c.description
        || previous.description_html != c.description_html
        || previous.sensitive != c.sensitive
        || previous.tag_name != c.tag_name
    {
        notify_of_collection_update(&state, id).await;
    }
    let entity =
        collection_entity(&state, instance.web_domain(), &c, Some(auth.account_id)).await?;
    // `UpdateCollectionService#relevant_attributes_changed?`.
    if previous.name != c.name
        || previous.description != c.description
        || previous.language != c.language
        || previous.sensitive != c.sensitive
        || previous.discoverable != c.discoverable
        || previous.tag_name != c.tag_name
    {
        distribute_collection(&state, instance.web_domain(), id, false).await;
    }
    Ok(Json(json!({ "collection": entity })))
}

// ── DELETE /api/v1/collections/{id} ───────────────────────────────────────

pub async fn delete_collection(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("write:collections")?;
    let c = load_collection(&state, id)
        .await?
        .ok_or(AppError::NotFound)?;
    if c.account_id != auth.account_id {
        return Err(AppError::Forbidden);
    }
    sqlx::query!("DELETE FROM collections WHERE id = $1", id)
        .execute(&state.db)
        .await?;
    destroy_notifications(&state.db, id).await?;
    distribute_collection_removal(&state, instance.web_domain(), id, auth.account_id).await;
    Ok(Json(json!({})))
}

// ── Collection items ──────────────────────────────────────────────────────

/// Insert (or no-op on conflict) an item adding `account_id` to `collection_id`.
/// Local accounts are auto-accepted; remote accounts start pending, and are
/// asked with a `FeatureRequest`. `AddAccountToCollectionService`, which
/// refuses an account the owner may not feature (`AccountPolicy#feature?`)
/// and, with `distribute`, sends the `Add` of a local account's item to the
/// collection's reach; `CreateCollectionService` sends the collection's own
/// `Add` instead.
async fn add_item(
    state: &AppState,
    collection_id: i64,
    account_id: i64,
    distribute: bool,
) -> AppResult<Value> {
    let target = sqlx::query!(
        r#"SELECT domain, uri, inbox_url, shared_inbox_url
           FROM accounts WHERE id = $1"#,
        account_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let owner_id = sqlx::query_scalar!(
        "SELECT account_id FROM collections WHERE id = $1",
        collection_id
    )
    .fetch_one(&state.db)
    .await?;
    if !crate::federation::featured_collections::may_feature(&state.db, owner_id, account_id)
        .await?
    {
        return Err(AppError::Forbidden);
    }

    // Enforce MAX_ITEMS pending+accepted.
    let current = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM collection_items WHERE collection_id = $1 AND state IN (0, 1)",
        collection_id,
    )
    .fetch_one(&state.db)
    .await?
    .unwrap_or(0);
    if current >= MAX_ITEMS {
        return Err(AppError::Unprocessable(format!(
            "Collections cannot have more than {MAX_ITEMS} items"
        )));
    }

    // Local accounts auto-accept; remote accounts start pending and must consent
    // via a FeatureRequest -> Accept/Reject handshake.
    let is_remote = target.domain.is_some();
    let item_state: i32 = if is_remote { 0 } else { 1 };
    let domain = &state.instance.web_domain();

    let owner = sqlx::query!(
        "SELECT a.id, a.username, a.id_scheme
         FROM collections c JOIN accounts a ON a.id = c.account_id
         WHERE c.id = $1 AND a.domain IS NULL",
        collection_id,
    )
    .fetch_optional(&state.db)
    .await?;

    let activity_uri: Option<String> = if is_remote {
        owner.as_ref().map(|o| {
            format!(
                "https://{domain}/users/{}/feature_requests/{}",
                o.username,
                crate::db::snowflake::next_id()
            )
        })
    } else {
        None
    };

    let row = sqlx::query!(
        r#"INSERT INTO collection_items
             (collection_id, account_id, state, activity_uri, position, created_at, updated_at)
           VALUES ($1, $2, $3, $4,
                   (SELECT COALESCE(MAX(position), 0) + 1 FROM collection_items WHERE collection_id = $1),
                   now(), now())
           ON CONFLICT (account_id, collection_id) DO NOTHING
           RETURNING id, state, created_at"#,
        collection_id,
        account_id,
        item_state,
        activity_uri.as_deref(),
    )
    .fetch_optional(&state.db)
    .await?;

    let row = match row {
        Some(r) => r,
        None => {
            return Err(AppError::Unprocessable(
                "This account is already in the collection".into(),
            ))
        }
    };

    update_item_count(&state.db, collection_id, 1).await?;

    // `notify_local_user` (`AddAccountToCollectionService`, and
    // `CreateCollectionService#notify_local_users` for the first members).
    if !is_remote {
        if let Some(owner) = &owner {
            crate::push::notify_collection(
                state,
                account_id,
                "added_to_collection",
                ("CollectionItem", row.id),
                owner.id,
            )
            .await;
        }
        // `distribute_add_activity`.
        if distribute {
            if let Some(activity) =
                ap_coll::add_featured_item_activity(state, domain, row.id).await?
            {
                distribute_collection_raw(state, collection_id, activity).await?;
            }
        }
    }

    // Send the FeatureRequest asking the remote account for consent.
    if is_remote {
        if let (Some(owner), Some(activity_uri)) = (owner, activity_uri) {
            if crate::federation::keypair::has_signing_key(state, owner.id)
                .await
                .unwrap_or(false)
            {
                // `FeatureRequestWorker#inboxes`: the account's own inbox.
                let inbox = target.inbox_url.clone();
                let account_uri = target.uri.clone().unwrap_or_default();
                if !inbox.is_empty() && !account_uri.is_empty() {
                    let actor_url = crate::federation::tag::account_uri(
                        domain,
                        owner.id,
                        owner.id_scheme,
                        &owner.username,
                    );
                    let collection_uri = collection_uri(domain, owner.id, collection_id);
                    if let Ok(req) = crate::federation::consent::feature_request(
                        &activity_uri,
                        &actor_url,
                        &account_uri,
                        &collection_uri,
                    ) {
                        let key_id = format!("{actor_url}#main-key");
                        // `CollectionItem#sign?` (`FeatureRequestWorker`).
                        if let Err(e) = crate::federation::delivery::deliver_to_inboxes_signed(
                            state,
                            req,
                            vec![inbox],
                            key_id,
                            crate::federation::delivery::LinkedData::UnlessAuthorizedFetch,
                        )
                        .await
                        {
                            tracing::warn!(error = %e, "failed to enqueue feature request");
                        }
                    }
                }
            }
        }
    }

    Ok(item_entity(
        row.id,
        row.state,
        row.created_at,
        Some(account_id),
    ))
}

#[derive(Debug, Deserialize)]
pub struct AddItemForm {
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub account_id: Option<String>,
}

/// POST /api/v1/collections/{id}/items
pub async fn add_collection_item(
    state: AppState,
    Extension(ResolvedInstance(_instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(collection_id): Path<i64>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<AddItemForm>,
) -> AppResult<Json<Value>> {
    auth.require_scope("write:collections")?;
    let c = load_collection(&state, collection_id)
        .await?
        .ok_or(AppError::NotFound)?;

    // `set_account`, before either policy: a blank `account_id` is a 422,
    // and the account is found among those that have not asked to be
    // deleted (`Account.without_requested_deletion.find`). A suspended
    // account is found, and left to `AccountPolicy#feature?`.
    let raw = form
        .account_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::Unprocessable("`account_id` parameter is missing".into()))?;
    let account_id = match raw.trim().parse::<i64>() {
        Ok(id) => sqlx::query_scalar!(
            "SELECT id FROM accounts WHERE id = $1 AND requested_deletion_at IS NULL",
            id
        )
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?,
        Err(_) => return Err(AppError::NotFound),
    };

    if c.account_id != auth.account_id {
        return Err(AppError::Forbidden);
    }

    let item = add_item(&state, collection_id, account_id, true).await?;
    Ok(Json(json!({ "collection_item": item })))
}

/// DELETE /api/v1/collections/{id}/items/{item_id}
pub async fn delete_collection_item(
    state: AppState,
    Extension(ResolvedInstance(_instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    Path((collection_id, item_id)): Path<(i64, i64)>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("write:collections")?;
    let c = load_collection(&state, collection_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if c.account_id != auth.account_id {
        return Err(AppError::Forbidden);
    }
    // `@collection.collection_items.find(params[:id])`.
    let found = sqlx::query_scalar!(
        "SELECT id FROM collection_items WHERE id = $1 AND collection_id = $2",
        item_id,
        collection_id,
    )
    .fetch_optional(&state.db)
    .await?;
    if found.is_none() {
        return Err(AppError::NotFound);
    }
    delete_item(&state, item_id, false).await?;
    Ok(Json(json!({})))
}

/// POST /api/v1/collections/{id}/items/{item_id}/revoke
pub async fn revoke_collection_item(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path((collection_id, item_id)): Path<(i64, i64)>,
) -> AppResult<impl IntoResponse> {
    auth.require_scope("write:collections")?;
    // `set_collection` (`Collection.find`) and `set_collection_item`
    // (`@collection.collection_items.find`), each a 404.
    let item = sqlx::query!(
        r#"SELECT ci.account_id FROM collection_items ci
           JOIN collections c ON c.id = ci.collection_id
           WHERE ci.id = $1 AND c.id = $2"#,
        item_id,
        collection_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    // `CollectionItemPolicy#revoke?`: only the account it features.
    if item.account_id != Some(auth.account_id) {
        return Err(AppError::Forbidden);
    }
    // `RevokeCollectionItemService`, which tells only a remote collection.
    revoke_item(&state, item_id).await?;
    Ok(Json(json!({})))
}
