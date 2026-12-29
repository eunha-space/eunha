//! Telling other servers that a post changed.
//!
//! Mastodon: app/workers/activitypub/status_update_distribution_worker.rb

use crate::{
    db::models::{Account, Status as DbStatus},
    state::AppState,
};

pub async fn federate_status_update(
    state: &AppState,
    status_id: i64,
    account: &Account,
    status: &DbStatus,
) -> anyhow::Result<()> {
    if account.domain.is_some() || status.reblog_of_id.is_some() {
        return Ok(());
    }
    if !matches!(
        status.visibility,
        crate::db::models::vis::PUBLIC
            | crate::db::models::vis::UNLISTED
            | crate::db::models::vis::PRIVATE
            | crate::db::models::vis::DIRECT
    ) {
        return Ok(());
    }

    if !crate::federation::keypair::has_signing_key(state, account.id)
        .await
        .unwrap_or(false)
    {
        return Ok(());
    }

    let bundle =
        match crate::federation::note::build_note(state, state.instance.web_domain(), status_id)
            .await?
        {
            Some(bundle) => bundle,
            None => return Ok(()),
        };

    let updated_at = status
        .edited_at
        .unwrap_or_else(|| chrono::Utc::now().naive_utc())
        .and_utc();
    let update_id = format!("{}#updates/{}", bundle.note_uri, updated_at.timestamp());
    let activity = serde_json::json!({
        "@context": crate::federation::note::note_context(),
        "id": update_id,
        "type": "Update",
        "actor": bundle.actor_url,
        // `edited_at.iso8601`: whole seconds, with a `Z`.
        "published": crate::federation::note::iso8601(updated_at),
        "to": bundle.to,
        "cc": bundle.cc,
        "object": bundle.note,
    });
    let key_id = crate::federation::tag::key_id_of(state.instance.web_domain(), account);

    // Reach the same audience that received the original (StatusReachFinder).
    use crate::db::models::vis;
    let inboxes = crate::federation::delivery::status_reach_inboxes(
        state,
        status_id,
        account.id,
        status.in_reply_to_account_id,
        matches!(status.visibility, vis::PUBLIC | vis::UNLISTED),
        false,
        status.visibility == vis::PUBLIC,
        matches!(
            status.visibility,
            vis::PUBLIC | vis::UNLISTED | vis::PRIVATE
        ),
        None,
        &[],
    )
    .await?;
    if !inboxes.is_empty() {
        let signed = crate::federation::delivery::LinkedData::for_status(
            matches!(status.visibility, vis::PUBLIC | vis::UNLISTED),
            crate::federation::delivery::LinkedData::UnlessAuthorizedFetch,
        );
        // `ActivityPub::StatusUpdateDistributionWorker`, a
        // `DistributionWorker`.
        let synchronize = crate::federation::followers_synchronization::synchronizes(
            state,
            account.id,
            status.visibility,
        )
        .await;
        crate::federation::delivery::deliver_status_to_inboxes(
            state,
            activity,
            inboxes,
            key_id,
            signed,
            synchronize,
        )
        .await?;
    }

    Ok(())
}

/// Embed the (context-less) quote `note` as a QuoteRequest's `instrument`,
/// folding the Note's JSON-LD term definitions into the request's compound
/// `@context` so the embedded terms (`quote`, `Hashtag`, `sensitive`, …) still
/// resolve. Mirrors how [`crate::federation::note::NoteBundle::into_create`] hoists
/// the note context to the activity's top level.
pub fn inline_quote_instrument(request: &mut serde_json::Value, note: serde_json::Value) {
    let note_ctx = crate::federation::note::note_context();
    if let (Some(req_terms), Some(note_terms)) = (
        request
            .get_mut("@context")
            .and_then(serde_json::Value::as_array_mut)
            .and_then(|ctx| ctx.get_mut(1))
            .and_then(serde_json::Value::as_object_mut),
        note_ctx
            .as_array()
            .and_then(|ctx| ctx.get(1))
            .and_then(serde_json::Value::as_object),
    ) {
        for (key, value) in note_terms {
            req_terms
                .entry(key.clone())
                .or_insert_with(|| value.clone());
        }
    }
    request["instrument"] = note;
}
