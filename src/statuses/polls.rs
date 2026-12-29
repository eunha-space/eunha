//! Votes, and what follows from a poll changing or ending.
//!
//! Mastodon: app/workers/poll_expiration_notify_worker.rb
//! Mastodon: app/workers/activitypub/distribute_poll_update_worker.rb

use crate::state::AppState;

pub async fn federate_poll_update(state: &AppState, status_id: i64) -> anyhow::Result<()> {
    let status = sqlx::query!(
        r#"SELECT s.account_id, s.visibility, a.username, a.uri AS account_uri, a.id_scheme,
                  p.updated_at AS poll_updated_at
           FROM statuses s
           JOIN accounts a ON a.id = s.account_id
           JOIN polls p ON p.status_id = s.id
           WHERE s.id = $1
             AND s.deleted_at IS NULL
             AND s.reblog_of_id IS NULL
             AND a.domain IS NULL"#,
        status_id,
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(status) = status else {
        return Ok(());
    };
    if !crate::federation::keypair::has_signing_key(state, status.account_id)
        .await
        .unwrap_or(false)
    {
        return Ok(());
    }

    let Some(bundle) =
        crate::federation::note::build_note(state, state.instance.web_domain(), status_id).await?
    else {
        return Ok(());
    };
    let update_id = format!(
        "{}#updates/{}",
        bundle.note_uri,
        status.poll_updated_at.and_utc().timestamp(),
    );
    // `ActivityPub::UpdatePollSerializer`, whose attributes are `id`,
    // `type`, `actor` and `to`: it defines `cc` but does not serialize it.
    let activity = serde_json::json!({
        "@context": crate::federation::note::note_context(),
        "id": update_id,
        "type": "Update",
        "actor": bundle.actor_url,
        "to": bundle.to,
        "object": bundle.note,
    });
    let actor_url = crate::federation::tag::account_uri(
        state.instance.web_domain(),
        status.account_id,
        status.id_scheme,
        &status.username,
    );
    let key_id = format!("{actor_url}#main-key");

    let mut inboxes: Vec<String> = sqlx::query!(
        r#"SELECT DISTINCT inbox FROM (
             SELECT CASE WHEN a.shared_inbox_url IS NOT NULL AND a.shared_inbox_url <> ''
                         THEN a.shared_inbox_url ELSE a.inbox_url END AS inbox
               FROM mentions m
               JOIN accounts a ON a.id = m.account_id
               JOIN statuses s ON s.id = m.status_id
              WHERE m.status_id = $1 AND a.domain IS NOT NULL AND a.protocol = 1 AND a.inbox_url <> ''
                AND (s.visibility <> 2 OR EXISTS (
                      SELECT 1 FROM follows f WHERE f.account_id = a.id AND f.target_account_id = s.account_id))
             UNION
             SELECT CASE WHEN a.shared_inbox_url IS NOT NULL AND a.shared_inbox_url <> ''
                         THEN a.shared_inbox_url ELSE a.inbox_url END AS inbox
               FROM statuses b
               JOIN accounts a ON a.id = b.account_id
              WHERE b.reblog_of_id = $1 AND b.deleted_at IS NULL AND a.domain IS NOT NULL AND a.protocol = 1 AND a.inbox_url <> ''
             UNION
             SELECT CASE WHEN a.shared_inbox_url IS NOT NULL AND a.shared_inbox_url <> ''
                         THEN a.shared_inbox_url ELSE a.inbox_url END AS inbox
               FROM poll_votes pv
               JOIN polls p ON p.id = pv.poll_id
               JOIN accounts a ON a.id = pv.account_id
               JOIN statuses s ON s.id = p.status_id
              WHERE p.status_id = $1 AND a.domain IS NOT NULL AND a.protocol = 1 AND a.inbox_url <> ''
                AND (s.visibility <> 2 OR EXISTS (
                      SELECT 1 FROM follows f WHERE f.account_id = a.id AND f.target_account_id = s.account_id))
           ) recipients
           WHERE inbox IS NOT NULL AND inbox <> ''"#,
        status_id,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .filter_map(|r| r.inbox)
    .collect();

    if status.visibility != crate::db::models::vis::DIRECT {
        let follower_inboxes = sqlx::query!(
            r#"SELECT DISTINCT
                 CASE WHEN a.shared_inbox_url IS NOT NULL AND a.shared_inbox_url <> ''
                      THEN a.shared_inbox_url
                      ELSE a.inbox_url
                 END AS inbox
               FROM follows f
               JOIN accounts a ON a.id = f.account_id
               WHERE f.target_account_id = $1
                 AND a.domain IS NOT NULL AND a.protocol = 1
                 AND a.inbox_url <> ''"#,
            status.account_id,
        )
        .fetch_all(&state.db)
        .await?;
        inboxes.extend(follower_inboxes.into_iter().filter_map(|r| r.inbox));
    }

    // `Status#sign?` (`DistributePollUpdateWorker`).
    let signed = crate::federation::delivery::LinkedData::for_status(
        matches!(
            status.visibility,
            crate::db::models::vis::PUBLIC | crate::db::models::vis::UNLISTED
        ),
        crate::federation::delivery::LinkedData::UnlessAuthorizedFetch,
    );
    crate::federation::delivery::deliver_to_inboxes_signed(
        state, activity, inboxes, key_id, signed,
    )
    .await?;
    Ok(())
}

/// `PollVote#increment_counter_cache` and `Poll#prepare_votes_count`: one
/// more for `choice`, and the total their sum; with `new_voter`,
/// `increment_voters_count!` too, unless the poll does not count its voters.
pub async fn count_vote(
    db: &sqlx::PgPool,
    poll_id: i64,
    choice: i32,
    new_voter: bool,
) -> sqlx::Result<()> {
    sqlx::query!(
        r#"UPDATE polls
           SET cached_tallies = tallied.tallies,
               votes_count = (SELECT COALESCE(SUM(t), 0)::bigint FROM unnest(tallied.tallies) t),
               voters_count = CASE WHEN $3 THEN voters_count + 1 ELSE voters_count END,
               lock_version = lock_version + 1,
               updated_at = now()
           FROM (
               SELECT p.id, ARRAY(
                   SELECT COALESCE(p.cached_tallies[i], 0)
                          + CASE WHEN i = $2 + 1 THEN 1 ELSE 0 END
                   FROM generate_series(
                       1, GREATEST(COALESCE(array_length(p.cached_tallies, 1), 0), $2 + 1)
                   ) AS i
                   ORDER BY i
               )::bigint[] AS tallies
               FROM polls p WHERE p.id = $1
           ) AS tallied
           WHERE polls.id = tallied.id"#,
        poll_id,
        choice,
        new_voter,
    )
    .execute(db)
    .await?;
    Ok(())
}

// ── PollExpirationNotifyWorker ────────────────────────────────────────────

/// `PollExpirationNotifyWorker`: once a poll has ended, its tallies are sent
/// out and its author told when it is local, and the local accounts that
/// voted in it are told. Queued for when a local poll ends
/// (`PostStatusService`), five minutes after a local poll edited to end
/// (`UpdateStatusService`), and five minutes after a remote one ends when a
/// local account votes in it (`VoteService`) or an update of one with votes
/// sets when it ends (`ProcessStatusUpdateService`). Run early, it puts
/// itself back until five minutes after the poll ends.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct PollExpirationNotifyWorker {
    pub poll_id: i64,
}

impl crate::jobs::Job for PollExpirationNotifyWorker {
    const KIND: &'static str = "PollExpirationNotifyWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT.lock(
        crate::jobs::Lock::UntilExecuting(crate::jobs::DEFAULT_LOCK_TTL),
    );

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        // `Poll.find`, `RecordNotFound` rescued.
        let Some(poll) = sqlx::query!(
            r#"SELECT p.id, p.status_id, p.account_id, p.expires_at,
                      (a.domain IS NULL) AS "local!"
               FROM polls p JOIN accounts a ON a.id = p.account_id
               WHERE p.id = $1"#,
            self.poll_id,
        )
        .fetch_optional(&state.db)
        .await?
        else {
            return Ok(());
        };
        // `missing_expiration?`.
        let Some(expires_at) = poll.expires_at else {
            return Ok(());
        };
        // `requeue! && return if not_due_yet?`.
        let expires_at = expires_at.and_utc();
        if expires_at > chrono::Utc::now() {
            crate::jobs::requeue_at(
                state,
                expires_at + chrono::Duration::minutes(5),
                PollExpirationNotifyWorker { poll_id: poll.id },
            )
            .await?;
            return Ok(());
        }
        let status_id = poll.status_id;
        let author = poll.account_id;
        let mut recipients = Vec::new();
        // `notify_remote_voters_and_owner! if @poll.local?`.
        if poll.local {
            crate::jobs::push(
                state,
                crate::federation::inbox::create::DistributePollUpdateWorker { status_id },
            )
            .await;
            recipients.push(author);
        }
        // `notify_local_voters!`: `@poll.voters.merge(Account.local)`.
        recipients.extend(
            sqlx::query_scalar!(
                r#"SELECT DISTINCT v.account_id FROM poll_votes v
                   JOIN accounts a ON a.id = v.account_id
                   WHERE v.poll_id = $1 AND a.domain IS NULL
                   ORDER BY v.account_id"#,
                poll.id,
            )
            .fetch_all(&state.db)
            .await?,
        );
        for recipient in recipients {
            crate::push::create_and_push(state, recipient, author, "poll", Some(status_id)).await;
        }
        Ok(())
    }
}

/// `PollExpirationNotifyWorker.perform_at(at, poll.id)`.
pub async fn notify_expiration_at(state: &AppState, poll_id: i64, at: chrono::NaiveDateTime) {
    if let Err(error) =
        crate::jobs::perform_at(state, at.and_utc(), PollExpirationNotifyWorker { poll_id }).await
    {
        tracing::error!(poll_id, %error, "could not queue a poll's expiration notice");
    }
}

/// `queue_poll_notifications!`, as `UpdateStatusService` and
/// `ProcessStatusUpdateService` have it: a notice five minutes after the
/// poll now ends, the one queued for a later end taken back. A remote poll
/// is noticed only when someone voted in it, and not again once it had
/// already ended.
pub async fn queue_poll_notifications(
    state: &AppState,
    status_id: i64,
    previous_expires_at: Option<chrono::NaiveDateTime>,
    remote: bool,
) -> anyhow::Result<()> {
    let Some(poll) = sqlx::query!(
        r#"SELECT p.id, p.expires_at,
                  EXISTS (SELECT 1 FROM poll_votes v WHERE v.poll_id = p.id) AS "voted!"
           FROM polls p WHERE p.status_id = $1"#,
        status_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    let Some(expires_at) = poll.expires_at else {
        return Ok(());
    };
    if remote {
        if !poll.voted {
            return Ok(());
        }
        // `return if @previous_expires_at&.past?`.
        if previous_expires_at.is_some_and(|previous| previous < chrono::Utc::now().naive_utc()) {
            return Ok(());
        }
    }
    let job = PollExpirationNotifyWorker { poll_id: poll.id };
    if previous_expires_at.is_some_and(|previous| previous > expires_at) {
        crate::jobs::remove_scheduled(state, &job).await?;
    }
    crate::jobs::perform_at(
        state,
        (expires_at + chrono::Duration::minutes(5)).and_utc(),
        job,
    )
    .await?;
    Ok(())
}
