//! Following and unfollowing, and answering follow requests.
//!
//! Mastodon: app/services/follow_service.rb, app/services/unfollow_service.rb
//! Mastodon: app/services/authorize_follow_service.rb
//! Mastodon: app/services/reject_follow_service.rb

use crate::{
    accounts::find::fetch_account,
    db::models::Account,
    error::{AppError, AppResult},
    push,
    state::AppState,
};

/// `FollowService`'s options. `None` leaves an existing follow's setting as
/// it is, and gives a new one Mastodon's default.
#[derive(Debug, Default, Clone)]
pub struct FollowOptions {
    pub reblogs: Option<bool>,
    pub notify: Option<bool>,
    pub languages: Option<Vec<String>>,
    /// Follow at once even when the target approves its followers.
    pub bypass_locked: bool,
    /// Follow past `FollowLimitValidator`'s limit.
    pub bypass_limit: bool,
    /// `FollowMigrationService`: the account the follower moved from, left
    /// once a remote target's `Follow` has been delivered.
    pub migrated_from: Option<i64>,
}

/// What [`follow`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FollowOutcome {
    /// Already following: the options were changed.
    Updated,
    /// Already requested: the request's options were changed.
    RequestUpdated,
    /// A follow request was made, and sent if the target is remote.
    Requested,
    /// The account now follows the target.
    Followed,
}

/// Takes the boosts of an account whose boosts were just hidden out of the
/// home feed and the lists, which Mastodon leaves there (the
/// `muting-boosts-clears-them` divergence).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct MuteReblogsWorker {
    pub account_id: i64,
    pub target_account_id: i64,
}

impl crate::jobs::Job for MuteReblogsWorker {
    const KIND: &'static str = "Eunha::MuteReblogsWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        // Shown again before the job ran, they stay.
        let hidden = sqlx::query_scalar!(
            r#"SELECT EXISTS (
                 SELECT 1 FROM follows
                 WHERE account_id = $1 AND target_account_id = $2 AND NOT show_reblogs
               ) AS "e!""#,
            self.account_id,
            self.target_account_id,
        )
        .fetch_one(&state.db)
        .await?;
        if hidden {
            crate::feed::clear_reblogs(state, self.account_id, self.target_account_id).await?;
        }
        Ok(())
    }
}

/// Queues a [`MuteReblogsWorker`], or runs it at once when the tests ask for
/// background work inline.
pub(crate) async fn queue_mute_reblogs_worker(
    state: &AppState,
    account_id: i64,
    target_account_id: i64,
) {
    let worker = MuteReblogsWorker {
        account_id,
        target_account_id,
    };
    if crate::feed::sync_fanout() {
        if let Err(error) = crate::jobs::Job::perform(worker, state).await {
            tracing::warn!(%error, account_id, target_account_id, "MuteReblogsWorker failed");
        }
    } else {
        crate::jobs::push(state, worker).await;
    }
}

/// Mastodon's `FollowService`: `source` follows `target`, or asks to.
///
/// An unavailable target is [`AppError::NotFound`] (`following_not_possible?`);
/// a blocked, blocking, domain-blocked or moved one is
/// [`AppError::Forbidden`] (`following_not_allowed?`).
pub async fn follow(
    state: &AppState,
    source: &Account,
    target: &Account,
    options: FollowOptions,
) -> AppResult<FollowOutcome> {
    let target_id = target.id;
    if target.id == source.id || target.is_unavailable() {
        return Err(AppError::NotFound);
    }
    // `following_not_allowed?`, `domain_not_allowed?` first.
    if let Some(domain) = target.domain.as_deref() {
        if crate::federation::moderation::domain_not_allowed(state, domain).await {
            return Err(AppError::Forbidden);
        }
    }
    // `@target_account.moved?`, and `(!@target_account.local? &&
    // @target_account.ostatus?)`: a remote account not speaking ActivityPub.
    if target.moved_to_account_id.is_some() || (target.domain.is_some() && !target.is_activitypub())
    {
        return Err(AppError::Forbidden);
    }
    let blocked_either = sqlx::query_scalar!(
        r#"SELECT 1 FROM blocks
           WHERE (account_id = $1 AND target_account_id = $2)
              OR (account_id = $2 AND target_account_id = $1)
           LIMIT 1"#,
        source.id,
        target_id,
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();
    if blocked_either {
        return Err(AppError::Forbidden);
    }
    if let Some(ref dom) = target.domain {
        // `@source_account.domain_blocking?(@target_account.domain)`. An
        // instance block suspends the domain's accounts, and an unavailable
        // account cannot be followed anyway.
        let domain_blocked = sqlx::query_scalar!(
            r#"SELECT 1 FROM account_domain_blocks WHERE account_id = $2 AND domain = $1
               LIMIT 1"#,
            dom,
            source.id,
        )
        .fetch_optional(&state.db)
        .await?
        .is_some();
        if domain_blocked {
            return Err(AppError::Forbidden);
        }
    }

    // `change_follow_options!`: `Account#follow!` on an existing follow sets
    // only the options it was given.
    let updated = sqlx::query!(
        "UPDATE follows
         SET show_reblogs = COALESCE($3, show_reblogs),
             notify = COALESCE($4, notify),
             languages = CASE WHEN $5::text[] IS NULL THEN languages ELSE $5 END
         WHERE account_id = $1 AND target_account_id = $2",
        source.id,
        target_id,
        options.reblogs,
        options.notify,
        options.languages.as_deref(),
    )
    .execute(&state.db)
    .await?;
    if updated.rows_affected() > 0 {
        if options.reblogs == Some(false) {
            queue_mute_reblogs_worker(state, source.id, target_id).await;
        }
        return Ok(FollowOutcome::Updated);
    }

    // `change_follow_request_options!`.
    let updated = sqlx::query!(
        "UPDATE follow_requests
         SET show_reblogs = COALESCE($3, show_reblogs),
             notify = COALESCE($4, notify),
             languages = CASE WHEN $5::text[] IS NULL THEN languages ELSE $5 END
         WHERE account_id = $1 AND target_account_id = $2",
        source.id,
        target_id,
        options.reblogs,
        options.notify,
        options.languages.as_deref(),
    )
    .execute(&state.db)
    .await?;
    if updated.rows_affected() > 0 {
        return Ok(FollowOutcome::RequestUpdated);
    }

    // `ActivityTracker.increment('activity:interactions')`, for a follow or
    // request that is new.
    crate::monitoring::activity_tracker::increment(
        state,
        crate::monitoring::activity_tracker::INTERACTIONS,
    )
    .await;

    let show_reblogs = options.reblogs.unwrap_or(true);
    let notify = options.notify.unwrap_or(false);
    let languages: Vec<String> = options.languages.clone().unwrap_or_default();

    // `mark_home_feed_as_partial! if @source_account.not_following_anyone?`:
    // the first follow leaves the home feed regenerating until the followed
    // account's posts are merged into it.
    let following_anyone = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM follows WHERE account_id = $1) AS "e!""#,
        source.id,
    )
    .fetch_one(&state.db)
    .await?;
    if !following_anyone {
        crate::feed::home::regeneration_in_progress(state, source.id).await;
    }

    // Mastodon FollowLimitValidator: cap new follows/requests. Free up to LIMIT,
    // then max(round(followers * RATIO), LIMIT).
    if !options.bypass_limit {
        const FOLLOW_LIMIT: i64 = 7_500;
        const FOLLOW_RATIO: f64 = 1.1;
        let stats = sqlx::query!(
            "SELECT following_count, followers_count FROM account_stats WHERE account_id = $1",
            source.id,
        )
        .fetch_optional(&state.db)
        .await?;
        let following = stats.as_ref().map(|s| s.following_count).unwrap_or(0);
        let followers = stats.as_ref().map(|s| s.followers_count).unwrap_or(0);
        let limit = if following < FOLLOW_LIMIT {
            FOLLOW_LIMIT
        } else {
            ((followers as f64 * FOLLOW_RATIO).round() as i64).max(FOLLOW_LIMIT)
        };
        if following >= limit {
            return Err(AppError::Unprocessable(format!(
                "Validation failed: You are trying to follow too many people (limit: {limit})"
            )));
        }
    }

    crate::http::rate_limit::record(state, source.id, crate::http::rate_limit::FOLLOWS).await?;
    let requester = source;
    // Remote account: always use follow_requests and send a Follow activity.
    if target.domain.is_some() {
        // `set_uri`: the request's id, which the `Follow` carries
        // (`FollowSerializer#id`).
        let follow_uri =
            crate::federation::relationships::generate_uri(state.instance.web_domain());
        sqlx::query!(
            r#"INSERT INTO follow_requests (account_id, target_account_id, show_reblogs, notify, languages, uri, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, now(), now())
               ON CONFLICT (account_id, target_account_id) DO UPDATE SET uri = EXCLUDED.uri"#,
            source.id,
            target_id,
            show_reblogs,
            notify,
            &languages,
            follow_uri,
        )
        .execute(&state.db)
        .await?;

        let has_signing_key = crate::federation::keypair::has_signing_key(state, requester.id)
            .await
            .unwrap_or(false);
        if !has_signing_key {
            tracing::warn!(username = %requester.username, "local account has no private key; cannot deliver Follow");
        }
        if has_signing_key {
            let actor_url =
                crate::federation::tag::account_uri_of(state.instance.web_domain(), requester);
            let key_id = format!("{}#main-key", actor_url);
            // The target is remote, so it has an actor id to address.
            let target_uri = target.uri.clone().unwrap_or_default();
            let follow_activity =
                crate::federation::activity::follow(&follow_uri, &actor_url, &target_uri)?;
            let inbox = if !target.shared_inbox_url.is_empty() {
                target.shared_inbox_url.clone()
            } else {
                target.inbox_url.clone()
            };
            let inbox = if inbox.is_empty() {
                tracing::warn!(target_uri, "inbox URL missing; re-fetching actor profile");
                match crate::federation::inbox::resolve_or_fetch_remote_account(state, &target_uri).await {
                    Err(e) => {
                        tracing::warn!(target_uri, error = %e, "failed to re-fetch actor; dropping Follow");
                        None
                    }
                    Ok(_) => {
                        sqlx::query!(
                            r#"SELECT CASE WHEN shared_inbox_url <> '' THEN shared_inbox_url ELSE inbox_url END AS inbox
                               FROM accounts WHERE uri = $1"#,
                            target_uri,
                        )
                        .fetch_optional(&state.db)
                        .await
                        .ok()
                        .flatten()
                        .and_then(|r| r.inbox)
                        .filter(|s| !s.is_empty())
                    }
                }
            } else {
                Some(inbox)
            };
            if let Some(inbox) = inbox {
                // `ActivityPub::MigratedFollowDeliveryWorker` for a migrated
                // follower, whose delivery leaves the old account.
                let sent = match options.migrated_from {
                    Some(old_target) => {
                        let batch = ojak::deliverer::Batch {
                            tag: Some(crate::federation::delivery::migrated_follow_tag(
                                source.id, old_target,
                            )),
                            ..ojak::deliverer::Batch::default()
                        };
                        crate::federation::delivery::deliver_to_inboxes_tagged(
                            state,
                            follow_activity,
                            vec![inbox],
                            key_id,
                            &batch,
                        )
                        .await
                    }
                    None => {
                        crate::federation::delivery::deliver_to_inboxes(
                            state,
                            follow_activity,
                            vec![inbox],
                            key_id,
                        )
                        .await
                    }
                };
                if let Err(e) = sent {
                    tracing::warn!(error = %e, "failed to enqueue Follow");
                }
            } else {
                tracing::warn!(
                    target_uri,
                    "still no inbox URL after re-fetch; dropping Follow"
                );
            }
        }

        return Ok(FollowOutcome::Requested);
    }

    // Locked target, or a silenced requester, goes through a follow request
    // (Mastodon FollowService: (target.locked? && !bypass_locked) ||
    // source.silenced?).
    if (target.locked && !options.bypass_locked) || requester.silenced_at.is_some() {
        sqlx::query!(
            r#"INSERT INTO follow_requests (account_id, target_account_id, show_reblogs, notify, languages, uri, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, now(), now())"#,
            source.id, target_id, show_reblogs, notify, &languages,
            crate::federation::relationships::generate_uri(&state.instance.web_domain()),
        )
        .execute(&state.db)
        .await?;
        push::create_and_push(state, target_id, source.id, "follow_request", None).await;
        return Ok(FollowOutcome::Requested);
    }

    sqlx::query!(
        r#"INSERT INTO follows (account_id, target_account_id, show_reblogs, notify, languages, uri, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, now(), now())"#,
        source.id, target_id, show_reblogs, notify, &languages,
        crate::federation::relationships::generate_uri(&state.instance.web_domain()),
    )
    .execute(&state.db)
    .await?;
    // `AccountStat`'s `update_index('accounts', :account)`.
    crate::search::elasticsearch::indexing::accounts(state, &[source.id, target_id]).await;

    crate::accounts::counters::on_follow_created(state, source.id, target_id).await?;

    push::create_and_push(state, target_id, source.id, "follow", None).await;

    crate::feed::home::merge_into_home_and_lists(state, target_id, source.id).await;

    Ok(FollowOutcome::Followed)
}

/// Mastodon's `UnfollowService`: remove the follow, or else cancel the
/// request. A remote followee is told with an `Undo` of the follow; a remote
/// follower whose follow of a local account goes is told with a `Reject` of
/// it, as "remove follower" and a block tell it. `skip_unmerge` leaves the
/// followee's posts in the follower's home feed, as a migrated follow does.
///
/// It runs under `with_redis_lock("relationship:<lower id>:<higher id>")`,
/// which, held by another, raises `Mastodon::RaceConditionError`: a 503 from
/// the API, a retry from a job.
pub async fn unfollow(
    state: &AppState,
    follower_id: i64,
    target_id: i64,
    skip_unmerge: bool,
) -> AppResult<()> {
    let name = relationship_lock_name(follower_id, target_id);
    let Some(lock) =
        crate::redis::lock::try_acquire(state, &name, crate::redis::lock::DEFAULT_TTL_MS).await
    else {
        return Err(AppError::ServiceUnavailable(
            "There was a temporary problem serving your request, please try again".into(),
        ));
    };
    let result = unfollow_locked(state, follower_id, target_id, skip_unmerge).await;
    // Released before returning, as the block `with_redis_lock` runs ends:
    // a block unfollows both ways, one after the other, under this one key.
    lock.release().await;
    result
}

/// The key `UnfollowService` locks: `Lockable`'s `lock:` and
/// `relationship:` with the two ids, smaller first.
pub fn relationship_lock_name(a: i64, b: i64) -> String {
    crate::redis::lock::lockable_key(&format!("relationship:{}:{}", a.min(b), a.max(b)))
}

/// `unfollow! || undo_follow_request!`, under the lock.
pub(crate) async fn unfollow_locked(
    state: &AppState,
    follower_id: i64,
    target_id: i64,
    skip_unmerge: bool,
) -> AppResult<()> {
    // `unfollow!`. List members go with the follow, so the lists holding the
    // followee are read first.
    let list_ids = if skip_unmerge {
        Vec::new()
    } else {
        crate::feed::home::lists_with_account(state, follower_id, target_id).await
    };
    let deleted = sqlx::query!(
        "DELETE FROM follows WHERE account_id = $1 AND target_account_id = $2 RETURNING id, uri",
        follower_id,
        target_id,
    )
    .fetch_optional(&state.db)
    .await?;
    if let Some(follow) = deleted {
        // `has_one :notification, dependent: :destroy`.
        sqlx::query!(
            "DELETE FROM notifications WHERE activity_type = 'Follow' AND activity_id = $1",
            follow.id,
        )
        .execute(&state.db)
        .await?;
        // `AccountStat`'s `update_index('accounts', :account)`.
        crate::search::elasticsearch::indexing::accounts(state, &[follower_id, target_id]).await;
        crate::accounts::counters::on_follow_removed(state, follower_id, target_id).await?;

        let follower = fetch_account(state, follower_id).await?;
        let target = fetch_account(state, target_id).await?;
        // Either only to an account that speaks ActivityPub (`activitypub?`).
        if target.domain.is_none() && follower.domain.is_some() && follower.is_activitypub() {
            // `send_reject_follow`.
            send_reject_follow(
                state,
                &target,
                &follower,
                Some(follow.id),
                follow.uri.as_deref(),
            )
            .await;
        } else if target.domain.is_some() && target.is_activitypub() {
            // `send_undo_follow`.
            send_undo_follow(state, &follower, &target, follow.id, follow.uri.as_deref()).await;
        }

        // `UnmergeWorker`s of the ex-followee's posts out of the home feed
        // and the lists that held it.
        if !skip_unmerge {
            crate::feed::home::unmerge_from_home_and_lists(state, target_id, follower_id, list_ids)
                .await;
        }
        return Ok(());
    }

    // `undo_follow_request!`.
    let Some(request) = sqlx::query!(
        "DELETE FROM follow_requests WHERE account_id = $1 AND target_account_id = $2 RETURNING id, uri",
        follower_id,
        target_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    // Mirror Mastodon's FollowRequest dependent: :destroy — clear the
    // recipient's follow_request notification for the cancelled request.
    sqlx::query!(
        "DELETE FROM notifications WHERE account_id = $1 AND from_account_id = $2 AND type = 'follow_request'",
        target_id,
        follower_id,
    )
    .execute(&state.db)
    .await?;
    let target = fetch_account(state, target_id).await?;
    if target.domain.is_some() {
        let follower = fetch_account(state, follower_id).await?;
        send_undo_follow(
            state,
            &follower,
            &target,
            request.id,
            request.uri.as_deref(),
        )
        .await;
    }
    Ok(())
}

/// Mastodon's `RejectFollowService`: `source_id`'s request to follow
/// `target_id` is rejected (`FollowRequest#reject!`, which destroys it and
/// its notification), and a remote requester is told. Says whether there
/// was a request.
pub async fn reject_follow(state: &AppState, source_id: i64, target_id: i64) -> AppResult<bool> {
    let Some(request) = sqlx::query!(
        "DELETE FROM follow_requests WHERE account_id = $1 AND target_account_id = $2 RETURNING id, uri",
        source_id,
        target_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(false);
    };
    sqlx::query!(
        "DELETE FROM notifications WHERE activity_type = 'FollowRequest' AND activity_id = $1",
        request.id,
    )
    .execute(&state.db)
    .await?;
    let source = fetch_account(state, source_id).await?;
    if source.domain.is_some() && source.is_activitypub() {
        let target = fetch_account(state, target_id).await?;
        send_reject_follow(
            state,
            &target,
            &source,
            Some(request.id),
            request.uri.as_deref(),
        )
        .await;
    }
    Ok(true)
}

/// `ActivityPub::DeliveryWorker` of an `UndoFollowSerializer` of the local
/// `follower`'s follow (or request) `id` to the remote `target`'s inbox.
pub(crate) async fn send_undo_follow(
    state: &AppState,
    follower: &Account,
    target: &Account,
    id: i64,
    uri: Option<&str>,
) {
    let (Some(target_uri), false) = (target.stored_uri(), target.inbox_url.is_empty()) else {
        return;
    };
    if !crate::federation::keypair::has_signing_key(state, follower.id)
        .await
        .unwrap_or(false)
    {
        return;
    }
    let actor_url = crate::federation::tag::account_uri_of(state.instance.web_domain(), follower);
    let Ok(undo) =
        crate::federation::relationships::undo_follow(&actor_url, target_uri, Some(id), uri)
    else {
        return;
    };
    if let Err(e) = crate::federation::delivery::deliver_to_inboxes(
        state,
        undo,
        vec![target.inbox_url.clone()],
        format!("{actor_url}#main-key"),
    )
    .await
    {
        tracing::warn!(error = %e, "failed to enqueue Undo(Follow)");
    }
}

/// `ActivityPub::DeliveryWorker` of a `RejectFollowSerializer` of the remote
/// `follower`'s follow (or request) `id` of the local `followee`, to the
/// follower's inbox.
pub async fn send_reject_follow(
    state: &AppState,
    followee: &Account,
    follower: &Account,
    id: Option<i64>,
    uri: Option<&str>,
) {
    send_follow_answer(
        state,
        followee,
        follower,
        crate::federation::relationships::reject_follow(
            &crate::federation::tag::account_uri_of(state.instance.web_domain(), followee),
            follower.stored_uri().unwrap_or_default(),
            id,
            uri,
        ),
    )
    .await;
}

/// `ActivityPub::DeliveryWorker` of an `AcceptFollowSerializer` of the remote
/// `follower`'s request `id` of the local `followee`, to the follower's
/// inbox.
pub async fn send_accept_follow(
    state: &AppState,
    followee: &Account,
    follower: &Account,
    id: Option<i64>,
    uri: Option<&str>,
) {
    send_follow_answer(
        state,
        followee,
        follower,
        crate::federation::relationships::accept_follow(
            &crate::federation::tag::account_uri_of(state.instance.web_domain(), followee),
            follower.stored_uri().unwrap_or_default(),
            id,
            uri,
        ),
    )
    .await;
}

pub(crate) async fn send_follow_answer(
    state: &AppState,
    followee: &Account,
    follower: &Account,
    answer: anyhow::Result<serde_json::Value>,
) {
    if follower.stored_uri().is_none() || follower.inbox_url.is_empty() {
        return;
    }
    let Ok(answer) = answer else {
        return;
    };
    if !crate::federation::keypair::has_signing_key(state, followee.id)
        .await
        .unwrap_or(false)
    {
        return;
    }
    let key_id = crate::federation::tag::key_id_of(state.instance.web_domain(), followee);
    if let Err(e) = crate::federation::delivery::deliver_to_inboxes(
        state,
        answer,
        vec![follower.inbox_url.clone()],
        key_id,
    )
    .await
    {
        tracing::warn!(error = %e, "failed to enqueue an answer to a Follow");
    }
}

/// What [`authorize`] made a follow of: the request's id and `uri`.
pub struct Authorized {
    pub id: i64,
    pub uri: Option<String>,
}

/// Mastodon's `FollowRequest#authorize!`: the request becomes a follow with
/// the request's options and `uri` (`account.follow!`, which updates a
/// follow already there), the requester's list memberships that hung on the
/// request now hang on the follow, the target's posts are merged into a
/// local requester's home feed, and the request goes with its notification.
/// `None` when there was no request.
pub async fn authorize(
    state: &AppState,
    requester_id: i64,
    target_id: i64,
) -> AppResult<Option<Authorized>> {
    let Some(request) = sqlx::query!(
        "SELECT id, uri, show_reblogs, notify, languages FROM follow_requests
         WHERE account_id = $1 AND target_account_id = $2",
        requester_id,
        target_id
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(None);
    };

    let follow = sqlx::query!(
        r#"INSERT INTO follows (account_id, target_account_id, show_reblogs, notify, languages, uri, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, now(), now())
           ON CONFLICT (account_id, target_account_id) DO UPDATE
             SET show_reblogs = EXCLUDED.show_reblogs, notify = EXCLUDED.notify,
                 languages = COALESCE(EXCLUDED.languages, follows.languages),
                 updated_at = now()
           RETURNING id, (xmax = 0) AS "inserted!""#,
        requester_id,
        target_id,
        request.show_reblogs,
        request.notify,
        request.languages.as_deref(),
        // `set_uri`, for a request that came without one.
        request
            .uri
            .clone()
            .unwrap_or_else(|| crate::federation::relationships::generate_uri(&state.instance.web_domain())),
    )
    .fetch_one(&state.db)
    .await?;
    if follow.inserted {
        // `AccountStat`'s `update_index('accounts', :account)`.
        crate::search::elasticsearch::indexing::accounts(state, &[requester_id, target_id]).await;
        crate::accounts::counters::on_follow_created(state, requester_id, target_id).await?;
    }
    // The memberships move before the request goes, which would take them
    // with it.
    sqlx::query!(
        "UPDATE list_accounts SET follow_request_id = NULL, follow_id = $2
         WHERE follow_request_id = $1",
        request.id,
        follow.id,
    )
    .execute(&state.db)
    .await?;
    sqlx::query!("DELETE FROM follow_requests WHERE id = $1", request.id)
        .execute(&state.db)
        .await?;
    // `has_one :notification, dependent: :destroy`.
    sqlx::query!(
        "DELETE FROM notifications WHERE activity_type = 'FollowRequest' AND activity_id = $1",
        request.id,
    )
    .execute(&state.db)
    .await?;

    // `MergeWorker` into the home feed, which only a local requester has.
    let requester_is_local = sqlx::query_scalar!(
        r#"SELECT domain IS NULL AS "local!" FROM accounts WHERE id = $1"#,
        requester_id,
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(false);
    if requester_is_local {
        crate::feed::home::merge_into_home_and_lists(state, target_id, requester_id).await;
    }

    Ok(Some(Authorized {
        id: request.id,
        uri: request.uri,
    }))
}

/// Mastodon's `AuthorizeFollowService`: the request authorized, and a
/// remote requester told with an `Accept` of it. Says whether there was a
/// request (`find_by!`).
pub async fn authorize_follow(state: &AppState, source_id: i64, target_id: i64) -> AppResult<bool> {
    let Some(request) = authorize(state, source_id, target_id).await? else {
        return Ok(false);
    };
    let source = fetch_account(state, source_id).await?;
    if source.domain.is_some() && source.is_activitypub() {
        let target = fetch_account(state, target_id).await?;
        crate::accounts::relationships::send_accept_follow(
            state,
            &target,
            &source,
            Some(request.id),
            request.uri.as_deref(),
        )
        .await;
    }
    Ok(true)
}

/// `AuthorizeFollowWorker`: `AuthorizeFollowService`, for a request that
/// may have gone since (`rescue ActiveRecord::RecordNotFound`).
#[derive(serde::Serialize, serde::Deserialize)]
pub struct AuthorizeFollowWorker {
    pub source_account_id: i64,
    pub target_account_id: i64,
}

impl crate::jobs::Job for AuthorizeFollowWorker {
    const KIND: &'static str = "AuthorizeFollowWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        authorize_follow(state, self.source_account_id, self.target_account_id)
            .await
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        Ok(())
    }
}

/// Mastodon BootstrapTimelineService#autofollow_inviter!: a new account that
/// signed up through an invite flagged `autofollow` follows the inviter's
/// account. A locked inviter receives a follow request instead, matching
/// FollowService's handling of locked targets.
pub async fn autofollow_inviter(state: &AppState, follower_account_id: i64, invite_id: i64) {
    let inviter = sqlx::query!(
        r#"SELECT i.autofollow, a.id AS "target_id!", a.locked
           FROM invites i
           JOIN users u ON u.id = i.user_id
           JOIN accounts a ON a.id = u.account_id
           WHERE i.id = $1"#,
        invite_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(inviter) = inviter else { return };
    if !inviter.autofollow || inviter.target_id == follower_account_id {
        return;
    }
    let target_id = inviter.target_id;

    if crate::accounts::find::fetch_account(state, follower_account_id)
        .await
        .is_err()
    {
        return;
    }

    if inviter.locked {
        let inserted = sqlx::query!(
            r#"INSERT INTO follow_requests (account_id, target_account_id, uri, created_at, updated_at)
               VALUES ($1, $2, $3, now(), now())
               ON CONFLICT (account_id, target_account_id) DO NOTHING"#,
            follower_account_id,
            target_id,
            crate::federation::relationships::generate_uri(&state.instance.web_domain()),
        )
        .execute(&state.db)
        .await;
        if !matches!(inserted, Ok(r) if r.rows_affected() > 0) {
            return;
        }
        // `FollowService`: `ActivityTracker.increment('activity:interactions')`.
        crate::monitoring::activity_tracker::increment(
            state,
            crate::monitoring::activity_tracker::INTERACTIONS,
        )
        .await;
        crate::push::create_and_push(
            state,
            target_id,
            follower_account_id,
            "follow_request",
            None,
        )
        .await;
        return;
    }

    let inserted = sqlx::query!(
        r#"INSERT INTO follows (account_id, target_account_id, uri, created_at, updated_at)
           VALUES ($1, $2, $3, now(), now())
           ON CONFLICT (account_id, target_account_id) DO NOTHING"#,
        follower_account_id,
        target_id,
        crate::federation::relationships::generate_uri(&state.instance.web_domain()),
    )
    .execute(&state.db)
    .await;
    if !matches!(inserted, Ok(r) if r.rows_affected() > 0) {
        return;
    }
    // `FollowService`: `ActivityTracker.increment('activity:interactions')`.
    crate::monitoring::activity_tracker::increment(
        state,
        crate::monitoring::activity_tracker::INTERACTIONS,
    )
    .await;
    // `AccountStat`'s `update_index('accounts', :account)`.
    crate::search::elasticsearch::indexing::accounts(state, &[follower_account_id, target_id])
        .await;

    let _ =
        crate::accounts::counters::on_follow_created(state, follower_account_id, target_id).await;
    crate::push::create_and_push(state, target_id, follower_account_id, "follow", None).await;
    // `FollowService#direct_follow!`'s `MergeWorker`s.
    crate::feed::home::merge_into_home_and_lists(state, target_id, follower_account_id).await;
}
