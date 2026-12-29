//! Muting and blocking accounts.
//!
//! Mastodon: app/services/mute_service.rb, app/services/block_service.rb
//! Mastodon: app/services/unblock_service.rb, app/services/after_block_service.rb
//! Mastodon: app/workers/mute_worker.rb, app/workers/block_worker.rb
//! Mastodon: app/workers/delete_mute_worker.rb

use crate::{
    accounts::find::fetch_account, db::models::Account, error::AppResult, feed, state::AppState,
};

/// Mastodon's `MuteService`: `account_id` mutes `target_id`, its
/// notifications too when `hide_notifications`, for `duration` seconds or,
/// at 0, until unmuted.
///
/// The choice about notifications is kept as it was made, and counts only
/// while `account_id` does not follow `target_id` (the
/// `mute-keeps-notifications-from-followed` divergence).
pub async fn mute(
    state: &AppState,
    account_id: i64,
    target_id: i64,
    hide_notifications: bool,
    duration: i64,
) -> AppResult<()> {
    if account_id == target_id {
        return Ok(());
    }
    // `mute.expires_in = duration.zero? ? nil : duration`: any duration but
    // nought expires, a negative one at once.
    let expires_at: Option<chrono::NaiveDateTime> = Some(duration)
        .filter(|&d| d != 0)
        .map(|d| chrono::Utc::now().naive_utc() + chrono::Duration::seconds(d));

    let mute_id = sqlx::query_scalar!(
        r#"INSERT INTO mutes (account_id, target_account_id, hide_notifications, expires_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, now(), now())
           ON CONFLICT (account_id, target_account_id)
           DO UPDATE SET hide_notifications = EXCLUDED.hide_notifications,
                         expires_at = EXCLUDED.expires_at,
                         updated_at = now()
           RETURNING id"#,
        account_id, target_id, hide_notifications, expires_at,
    )
    .fetch_one(&state.db)
    .await?;
    // `BlockWorker`, which deletes the notifications there already, when they
    // are muted too, `MuteWorker` otherwise.
    if hide_notifications && !follows(state, account_id, target_id).await? {
        queue_block_worker(state, account_id, target_id).await;
    } else {
        queue_mute_worker(state, account_id, target_id).await;
    }
    // `DeleteMuteWorker.perform_at(duration.seconds, mute.id) if duration != 0`.
    if duration != 0 {
        let delay = std::time::Duration::from_secs(duration.max(0).unsigned_abs());
        crate::jobs::push_in(state, delay, DeleteMuteWorker { mute_id }).await;
    }
    Ok(())
}

pub(crate) async fn follows(
    state: &AppState,
    account_id: i64,
    target_id: i64,
) -> sqlx::Result<bool> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM follows
                              WHERE account_id = $1 AND target_account_id = $2) AS "e!""#,
        account_id,
        target_id,
    )
    .fetch_one(&state.db)
    .await
}

/// `DeleteMuteWorker`, queued for when a timed mute expires: the mute is
/// lifted by [`unmute`] if it has expired by then. A mute renewed in the
/// meantime is left to the job its renewal queued.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DeleteMuteWorker {
    pub mute_id: i64,
}

impl crate::jobs::Job for DeleteMuteWorker {
    const KIND: &'static str = "DeleteMuteWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        // `mute&.expired?`.
        let expired = sqlx::query!(
            r#"SELECT account_id, target_account_id FROM mutes
               WHERE id = $1 AND expires_at IS NOT NULL AND expires_at < now()"#,
            self.mute_id,
        )
        .fetch_optional(&state.db)
        .await?;
        if let Some(mute) = expired {
            unmute(state, mute.account_id, mute.target_account_id).await?;
        }
        Ok(())
    }
}

/// A [`DeleteMuteWorker`] for every timed mute that has none, due when it
/// expires: for mutes that arrived without the jobs Mastodon's Sidekiq held
/// for them, as an imported instance's do. Migration 030 did the same for the
/// mutes already there. Returns how many were queued.
pub async fn queue_expiries(db: &sqlx::PgPool) -> sqlx::Result<u64> {
    let queued = sqlx::query!(
        r#"INSERT INTO eunha.jobs (queue, kind, args, run_at, max_retries, keep_dead)
           SELECT 'default', 'DeleteMuteWorker', jsonb_build_object('mute_id', m.id),
                  m.expires_at AT TIME ZONE 'UTC', 25, true
           FROM mutes m
           WHERE m.expires_at IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM eunha.jobs j
               WHERE j.kind = 'DeleteMuteWorker' AND j.dead_at IS NULL
                 AND j.args = jsonb_build_object('mute_id', m.id)
             )"#,
    )
    .execute(db)
    .await?;
    Ok(queued.rows_affected())
}

/// Mastodon's `UnmuteService`.
pub async fn unmute(state: &AppState, account_id: i64, target_id: i64) -> AppResult<()> {
    let unmuted = sqlx::query!(
        "DELETE FROM mutes WHERE account_id = $1 AND target_account_id = $2",
        account_id,
        target_id
    )
    .execute(&state.db)
    .await?;
    // `MergeWorker`s into the home feed and the lists holding the account,
    // when it is followed.
    if unmuted.rows_affected() > 0 && follows(state, account_id, target_id).await? {
        crate::feed::home::merge_into_home_and_lists(state, target_id, account_id).await;
    }
    Ok(())
}

/// Mastodon's `BlockService`: `account_id` blocks `target_id`. The follows
/// between them end through `UnfollowService` and the target's request to
/// follow is rejected (`RejectFollowService`), each telling a remote
/// account; then the block is made, with an id of its own (`set_uri`), and
/// a remote target is sent it. Blocking a relay's actor opts out of the relay.
pub async fn block(state: &AppState, account_id: i64, target_id: i64) -> AppResult<()> {
    // Mastodon BlockService: blocking yourself is a no-op.
    if account_id == target_id {
        return Ok(());
    }

    // `handle_following_relationships`.
    if follows(state, account_id, target_id).await? {
        crate::accounts::relationships::unfollow(state, account_id, target_id, false).await?;
    }
    if follows(state, target_id, account_id).await? {
        crate::accounts::relationships::unfollow(state, target_id, account_id, false).await?;
    }
    crate::accounts::relationships::reject_follow(state, target_id, account_id).await?;

    // `handle_collections`: out of each other's collections.
    crate::collections::handle_block(state, account_id, target_id).await?;
    // `NotificationPermission.where(account:, from_account: target_account)
    // .destroy_all`: the blocked account's private mentions are filtered
    // again.
    sqlx::query!(
        "DELETE FROM notification_permissions WHERE account_id = $1 AND from_account_id = $2",
        account_id,
        target_id,
    )
    .execute(&state.db)
    .await?;

    // `account.block!(target_account)`, which finds a block already made, and
    // in the same transaction, a relay's actor blocked is a relay opted out of.
    let mut tx = state.db.begin().await?;
    sqlx::query!(
        r#"INSERT INTO blocks (account_id, target_account_id, uri, created_at, updated_at)
           VALUES ($1, $2, $3, now(), now())
           ON CONFLICT (account_id, target_account_id) DO NOTHING"#,
        account_id,
        target_id,
        crate::federation::relationships::generate_uri(&state.instance.web_domain()),
    )
    .execute(&mut *tx)
    .await?;
    crate::federation::relays::opt_out_on_block(&mut tx, account_id, target_id).await?;
    tx.commit().await?;
    let block = sqlx::query!(
        "SELECT id, uri FROM blocks WHERE account_id = $1 AND target_account_id = $2",
        account_id,
        target_id,
    )
    .fetch_one(&state.db)
    .await?;

    // `BlockWorker.perform_async(account.id, target_account.id)`.
    queue_block_worker(state, account_id, target_id).await;

    // `create_notification(block) if !target_account.local? &&
    // target_account.activitypub?`: the `BlockSerializer` of it, to the
    // target's inbox.
    let target = fetch_account(state, target_id).await?;
    if target.domain.is_some() && target.is_activitypub() {
        let blocker = fetch_account(state, account_id).await?;
        if let Some(target_uri) = target.stored_uri() {
            let actor_url =
                crate::federation::tag::account_uri_of(state.instance.web_domain(), &blocker);
            if let Ok(activity) = crate::federation::relationships::block(
                &actor_url,
                target_uri,
                block.id,
                block.uri.as_deref(),
            ) {
                deliver_as(state, &blocker, &target, activity, "Block").await;
            }
        }
    }

    Ok(())
}

/// `ActivityPub::DeliveryWorker` of `activity` from the local `actor` to the
/// remote `target`'s inbox, when the actor can sign it.
pub(crate) async fn deliver_as(
    state: &AppState,
    actor: &Account,
    target: &Account,
    activity: serde_json::Value,
    what: &str,
) {
    if target.inbox_url.is_empty()
        || !crate::federation::keypair::has_signing_key(state, actor.id)
            .await
            .unwrap_or(false)
    {
        return;
    }
    if let Err(e) = crate::federation::delivery::deliver_to_inboxes(
        state,
        activity,
        vec![target.inbox_url.clone()],
        crate::federation::tag::key_id_of(state.instance.web_domain(), actor),
    )
    .await
    {
        tracing::warn!(error = %e, what, "failed to enqueue an activity about a block");
    }
}

/// Mastodon's `UnblockService`: the block goes, and a remote target is sent
/// the `UndoBlockSerializer` of it.
pub async fn unblock(state: &AppState, account_id: i64, target_id: i64) -> AppResult<()> {
    // Mastodon UnblockService: a no-op (and no Undo) when not actually blocking.
    let Some(block) = sqlx::query!(
        "DELETE FROM blocks WHERE account_id = $1 AND target_account_id = $2 RETURNING id, uri",
        account_id,
        target_id
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };

    // `if !target_account.local? && target_account.activitypub?`.
    let target = fetch_account(state, target_id).await?;
    if target.domain.is_some() && target.is_activitypub() {
        let blocker = fetch_account(state, account_id).await?;
        if let Some(target_uri) = target.stored_uri() {
            let actor_url =
                crate::federation::tag::account_uri_of(state.instance.web_domain(), &blocker);
            if let Ok(undo) = crate::federation::relationships::undo_block(
                &actor_url,
                target_uri,
                block.id,
                block.uri.as_deref(),
            ) {
                deliver_as(state, &blocker, &target, undo, "Undo(Block)").await;
            }
        }
    }

    Ok(())
}

// ── BlockWorker and MuteWorker ─────────────────────────────────────────────

/// `BlockWorker`, which is `AfterBlockService`.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct BlockWorker {
    pub account_id: i64,
    pub target_account_id: i64,
}

impl crate::jobs::Job for BlockWorker {
    const KIND: &'static str = "BlockWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        after_block(state, self.account_id, self.target_account_id).await?;
        Ok(())
    }
}

/// `MuteWorker`: the muted account's posts out of the home feed and the
/// lists.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct MuteWorker {
    pub account_id: i64,
    pub target_account_id: i64,
}

impl crate::jobs::Job for MuteWorker {
    const KIND: &'static str = "MuteWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        crate::feed::clear_from_home(state, self.account_id, self.target_account_id).await;
        crate::feed::clear_from_lists(state, self.account_id, self.target_account_id).await;
        Ok(())
    }
}

/// `AfterBlockService#call`: the target out of the home feed and the lists,
/// and its notification requests, notifications and the conversations it
/// is in, gone.
pub async fn after_block(state: &AppState, account_id: i64, target_id: i64) -> sqlx::Result<()> {
    crate::feed::clear_from_home(state, account_id, target_id).await;
    crate::feed::clear_from_lists(state, account_id, target_id).await;
    sqlx::query!(
        "DELETE FROM notification_requests WHERE account_id = $1 AND from_account_id = $2",
        account_id,
        target_id,
    )
    .execute(&state.db)
    .await?;
    sqlx::query!(
        "DELETE FROM notifications WHERE account_id = $1 AND from_account_id = $2",
        account_id,
        target_id,
    )
    .execute(&state.db)
    .await?;
    sqlx::query!(
        "DELETE FROM account_conversations
         WHERE account_id = $1 AND $2 = ANY(participant_account_ids)",
        account_id,
        target_id,
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

/// `BlockWorker.perform_async`, or the worker at once when the tests ask
/// for background work inline.
pub async fn queue_block_worker(state: &AppState, account_id: i64, target_id: i64) {
    if feed::sync_fanout() {
        if let Err(error) = after_block(state, account_id, target_id).await {
            tracing::warn!(%error, account_id, target_id, "AfterBlockService failed");
        }
    } else {
        crate::jobs::push(
            state,
            BlockWorker {
                account_id,
                target_account_id: target_id,
            },
        )
        .await;
    }
}

/// `MuteWorker.perform_async`, or the worker at once.
pub(crate) async fn queue_mute_worker(state: &AppState, account_id: i64, target_id: i64) {
    if feed::sync_fanout() {
        crate::feed::clear_from_home(state, account_id, target_id).await;
        crate::feed::clear_from_lists(state, account_id, target_id).await;
    } else {
        crate::jobs::push(
            state,
            MuteWorker {
                account_id,
                target_account_id: target_id,
            },
        )
        .await;
    }
}
