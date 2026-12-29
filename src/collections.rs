//! Collections of accounts: changing them, and telling their members and other
//! servers.
//!
//! Mastodon: app/models/collection.rb, app/models/collection_item.rb

use crate::{
    db::{lookup, models::Account},
    error::{AppError, AppResult},
    federation::collections as ap_coll,
    state::AppState,
};
use serde_json::{json, Value};

/// `TagManager#uri_for` a local collection.
pub fn collection_uri(domain: &str, account_id: i64, id: i64) -> String {
    ap_coll::collection_uri(domain, account_id, id)
}

/// `NotifyOfCollectionUpdateService`, once the collection has changed in a
/// way its members are told of: a `collection_update` for each local account
/// whose item is accepted, from the collection's owner, replacing the one
/// before.
pub async fn notify_of_collection_update(state: &AppState, collection_id: i64) {
    let members = sqlx::query!(
        r#"SELECT ci.account_id AS "account_id!", c.account_id AS owner_id
           FROM collection_items ci
           JOIN collections c ON c.id = ci.collection_id
           JOIN accounts a ON a.id = ci.account_id
           WHERE ci.collection_id = $1 AND ci.state = 1 AND a.domain IS NULL
           ORDER BY ci.id"#,
        collection_id,
    )
    .fetch_all(&state.db)
    .await;
    let members = match members {
        Ok(members) => members,
        Err(error) => {
            tracing::warn!(%error, collection_id, "could not find a collection's members");
            return;
        }
    };
    for member in members {
        crate::push::notify_collection(
            state,
            member.account_id,
            "collection_update",
            ("Collection", collection_id),
            member.owner_id,
        )
        .await;
    }
}

/// `has_many :notifications, as: :activity, dependent: :destroy`: what a
/// collection's members were told of it goes with it.
pub async fn destroy_notifications<'e>(
    executor: impl sqlx::PgExecutor<'e>,
    collection_id: i64,
) -> sqlx::Result<()> {
    sqlx::query!(
        "DELETE FROM notifications WHERE activity_type = 'Collection' AND activity_id = $1",
        collection_id,
    )
    .execute(executor)
    .await?;
    Ok(())
}

// ── ActivityPub distribution (best-effort) ────────────────────────────────────

/// The owner's username, if it's a local account with a usable signing key.
/// (The key itself is loaded from the account at delivery time.)
pub(crate) async fn owner_signing_username(
    state: &AppState,
    owner_account_id: i64,
) -> Option<String> {
    let row = sqlx::query!(
        "SELECT username FROM accounts WHERE id = $1 AND domain IS NULL",
        owner_account_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()??;
    crate::federation::keypair::has_signing_key(state, owner_account_id)
        .await
        .ok()?
        .then_some(row.username)
}

/// `CreateCollectionService#distribute_add_activity` and
/// `UpdateCollectionService#distribute_update_activity`: the `Add` (or, for
/// an update, the `Update`) of the local collection, to the collection's
/// reach (`CollectionRawDistributionWorker`).
pub async fn distribute_collection(
    state: &AppState,
    domain: &str,
    collection_id: i64,
    is_create: bool,
) {
    let Some(ap) = ap_coll::load_ap_collection(state, collection_id)
        .await
        .ok()
        .flatten()
    else {
        return;
    };
    let Ok(body) = ap_coll::featured_collection_body(state, domain, &ap).await else {
        return;
    };
    let activity = if is_create {
        ap_coll::add_collection_activity(domain, &ap, body)
    } else {
        ap_coll::update_collection_activity(domain, &ap, body)
    };
    if let Err(e) = distribute_collection_raw(state, collection_id, activity).await {
        tracing::warn!(error = %e, "failed to enqueue a collection's activity");
    }
}

/// `DeleteCollectionService#distribute_remove_activity`: the `Remove` of a
/// deleted collection, to its owner's reach (`AccountRawDistributionWorker`,
/// `AccountReachFinder`). The collection is gone, so the accounts it
/// featured are not reached through it. Upstream also queues a
/// `DeliveryWorker` per featured account, signed as that account and
/// addressed to the owner's `inbox_url`, which a local owner does not have:
/// none of those is ever delivered, so eunha does not queue them.
pub async fn distribute_collection_removal(
    state: &AppState,
    domain: &str,
    collection_id: i64,
    owner_account_id: i64,
) {
    if owner_signing_username(state, owner_account_id)
        .await
        .is_none()
    {
        return;
    }
    let Ok(Some(owner)) = sqlx::query!(
        "SELECT id_scheme, username FROM accounts WHERE id = $1",
        owner_account_id,
    )
    .fetch_optional(&state.db)
    .await
    else {
        return;
    };
    let actor = crate::federation::tag::account_uri(
        domain,
        owner_account_id,
        owner.id_scheme,
        &owner.username,
    );
    let inboxes =
        match crate::federation::delivery::account_reach_inboxes(state, owner_account_id).await {
            Ok(inboxes) => inboxes,
            Err(error) => {
                tracing::warn!(%error, "could not find a collection owner's reach");
                return;
            }
        };
    let activity =
        ap_coll::remove_collection_activity(domain, &actor, owner_account_id, collection_id);
    if let Err(e) = crate::federation::delivery::deliver_to_inboxes(
        state,
        activity,
        inboxes,
        format!("{actor}#main-key"),
    )
    .await
    {
        tracing::warn!(error = %e, "failed to enqueue collection removal");
    }
}

/// `RevokeCollectionItemService`: the featured account takes its item back.
/// From a remote collection, its `Delete` of the `FeatureAuthorization` it
/// gave goes to the collection's owner (`DeliveryWorker`); from a local one,
/// signed by the account, to the collection's reach
/// (`CollectionRawDistributionWorker`). Upstream hands a remote collection's
/// to that worker too, which signs as the collection's owner and so cannot
/// send for it; that leg is left out.
pub async fn revoke_item(state: &AppState, item_id: i64) -> AppResult<()> {
    let Some(item) = sqlx::query!(
        r#"UPDATE collection_items ci SET state = 3, updated_at = now()
           FROM collections c
           WHERE ci.id = $1 AND c.id = ci.collection_id
           RETURNING ci.account_id, c.local, c.uri AS "collection_uri?",
                     c.id AS collection_id, c.account_id AS owner_id"#,
        item_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    let Some(account_id) = item.account_id else {
        return Ok(());
    };
    let Some(signer) = lookup::local_account(&state.db, account_id).await? else {
        return Ok(());
    };
    if item.local {
        return revoke_from_local_collection(state, &signer, item_id, item.collection_id).await;
    }
    let owner_inbox = sqlx::query_scalar!(
        "SELECT inbox_url FROM accounts WHERE id = $1",
        item.owner_id
    )
    .fetch_optional(&state.db)
    .await?
    .filter(|inbox| !inbox.is_empty());
    let (Some(owner_inbox), Some(collection_uri)) = (owner_inbox, item.collection_uri) else {
        return Ok(());
    };
    if !crate::federation::keypair::has_signing_key(state, signer.id)
        .await
        .unwrap_or(false)
    {
        return Ok(());
    }
    let domain = &state.instance.web_domain();
    let actor = crate::federation::tag::account_uri_of(domain, &signer);
    let stamp = ap_coll::feature_authorization_uri(domain, signer.id, item_id);
    let activity =
        crate::federation::consent::delete_feature_authorization(&stamp, &actor, &collection_uri)
            .map_err(AppError::Internal)?;
    // `signer: @account, always_sign: true`.
    if let Err(e) = crate::federation::delivery::deliver_to_inboxes_signed(
        state,
        activity,
        vec![owner_inbox],
        format!("{actor}#main-key"),
        crate::federation::delivery::LinkedData::Always,
    )
    .await
    {
        tracing::warn!(error = %e, "failed to enqueue a feature authorization's deletion");
    }
    Ok(())
}

/// `distribute_stamp_deletion!` for an item of a local collection: the
/// account's own `Delete` goes out to the collection's reach, as the Linked
/// Data signature lets the collection's owner pass it on.
pub(crate) async fn revoke_from_local_collection(
    state: &AppState,
    signer: &Account,
    item_id: i64,
    collection_id: i64,
) -> AppResult<()> {
    let Ok(key) = crate::federation::keypair::signing_key(state, signer.id).await else {
        return Ok(());
    };
    let domain = &state.instance.web_domain();
    let actor = crate::federation::tag::account_uri_of(domain, signer);
    let stamp = ap_coll::feature_authorization_uri(domain, signer.id, item_id);
    let Some(collection) = ap_coll::load_ap_collection(state, collection_id)
        .await
        .ok()
        .flatten()
    else {
        return Ok(());
    };
    let collection_uri = collection.uri(domain);
    let activity =
        crate::federation::consent::delete_feature_authorization(&stamp, &actor, &collection_uri)
            .map_err(AppError::Internal)?;
    let signed = crate::federation::delivery::sign_linked_data_with(
        activity,
        &format!("{actor}#main-key"),
        &key.private_key,
    );
    distribute_collection_raw(state, collection_id, signed).await
}

/// `DeleteCollectionItemService`: an item taken out of its collection, or
/// with `revoke`, marked revoked. Out of a local collection, a `Remove` of
/// the item goes to the collection's reach (`CollectionRawDistributionWorker`:
/// its owner's reach and the accounts it features).
pub async fn delete_item(state: &AppState, item_id: i64, revoke: bool) -> AppResult<()> {
    let Some(item) = sqlx::query!(
        r#"SELECT ci.collection_id, c.local, c.account_id AS owner_id
           FROM collection_items ci JOIN collections c ON c.id = ci.collection_id
           WHERE ci.id = $1"#,
        item_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    if item.local && revoke {
        sqlx::query!(
            "UPDATE collection_items SET state = 3, updated_at = now() WHERE id = $1",
            item_id
        )
        .execute(&state.db)
        .await?;
    } else {
        // `destroy!`, and the counter cache with it.
        let mut tx = state.db.begin().await?;
        sqlx::query!("DELETE FROM collection_items WHERE id = $1", item_id)
            .execute(&mut *tx)
            .await?;
        update_item_count(&mut *tx, item.collection_id, -1).await?;
        tx.commit().await?;
    }
    if !item.local || owner_signing_username(state, item.owner_id).await.is_none() {
        return Ok(());
    }
    let Some(owner) = lookup::account(&state.db, item.owner_id).await? else {
        return Ok(());
    };
    let domain = &state.instance.web_domain();
    let actor = crate::federation::tag::account_uri_of(domain, &owner);
    // `ActivityPub::RemoveFeaturedItemSerializer`.
    let activity = json!({
        "@context": "https://www.w3.org/ns/activitystreams",
        "type": "Remove",
        "actor": actor,
        "target": ap_coll::collection_uri(domain, owner.id, item.collection_id),
        "object": ap_coll::item_uri(domain, owner.id, item_id),
    });
    distribute_collection_raw(state, item.collection_id, activity).await
}

/// `ActivityPub::CollectionRawDistributionWorker`: `activity`, as it is and
/// with no Linked Data Signature, from the local collection's owner to the
/// collection's reach (`CollectionReachFinder#inboxes`): the owner's reach,
/// and the inboxes of the remote accounts the collection features or has
/// asked to.
pub async fn distribute_collection_raw(
    state: &AppState,
    collection_id: i64,
    activity: Value,
) -> AppResult<()> {
    let Some(owner_id) = sqlx::query_scalar!(
        "SELECT account_id FROM collections WHERE id = $1 AND local",
        collection_id
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    if owner_signing_username(state, owner_id).await.is_none() {
        return Ok(());
    }
    let Some(owner) = lookup::local_account(&state.db, owner_id).await? else {
        return Ok(());
    };
    let actor = crate::federation::tag::account_uri_of(state.instance.web_domain(), &owner);
    let mut inboxes = crate::federation::delivery::account_reach_inboxes(state, owner.id)
        .await
        .map_err(AppError::Internal)?;
    // `@collection.accounts.inboxes`: the accounts of its pending and
    // accepted items, suspended or not.
    inboxes.extend(
        sqlx::query_scalar!(
            r#"SELECT DISTINCT COALESCE(NULLIF(a.shared_inbox_url, ''), a.inbox_url) AS "inbox!"
               FROM collection_items ci JOIN accounts a ON a.id = ci.account_id
               WHERE ci.collection_id = $1 AND ci.state IN (0, 1)
                 AND a.domain IS NOT NULL AND a.protocol = 1"#,
            collection_id,
        )
        .fetch_all(&state.db)
        .await?,
    );
    inboxes.sort();
    inboxes.dedup();
    if inboxes.is_empty() {
        return Ok(());
    }
    if let Err(e) = crate::federation::delivery::deliver_to_inboxes(
        state,
        activity,
        inboxes,
        format!("{actor}#main-key"),
    )
    .await
    {
        tracing::warn!(error = %e, "failed to enqueue a collection's activity");
    }
    Ok(())
}

/// `BlockService#handle_collections`: `account_id`, blocking `target_id`,
/// takes itself out of the target's collections
/// (`RevokeCollectionItemService`) and the target out of its own
/// (`DeleteCollectionItemService`).
pub async fn handle_block(state: &AppState, account_id: i64, target_id: i64) -> AppResult<()> {
    let revoked = sqlx::query_scalar!(
        r#"SELECT ci.id FROM collection_items ci JOIN collections c ON c.id = ci.collection_id
           WHERE c.account_id = $1 AND ci.account_id = $2 ORDER BY ci.id"#,
        target_id,
        account_id,
    )
    .fetch_all(&state.db)
    .await?;
    for item_id in revoked {
        revoke_item(state, item_id).await?;
    }
    let deleted = sqlx::query_scalar!(
        r#"SELECT ci.id FROM collection_items ci JOIN collections c ON c.id = ci.collection_id
           WHERE c.account_id = $1 AND ci.account_id = $2 ORDER BY ci.id"#,
        account_id,
        target_id,
    )
    .fetch_all(&state.db)
    .await?;
    for item_id in deleted {
        delete_item(state, item_id, false).await?;
    }
    Ok(())
}

/// `CollectionItem`'s `belongs_to :collection, counter_cache: :item_count`:
/// creating an item adds one to its collection's `item_count` and destroying
/// one takes one away (`update_counters`), whatever the item's state. A state
/// change — accepted, rejected, revoked — leaves the count alone, and so does
/// Mastodon's `delete_all`, which skips callbacks.
pub async fn update_item_count<'e>(
    db: impl sqlx::PgExecutor<'e>,
    collection_id: i64,
    by: i32,
) -> AppResult<()> {
    sqlx::query!(
        "UPDATE collections SET item_count = COALESCE(item_count, 0) + $2 WHERE id = $1",
        collection_id,
        by,
    )
    .execute(db)
    .await?;
    Ok(())
}
