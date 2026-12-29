//! Accepting and dismissing notification requests, whoever asks.
//!
//! Mastodon: app/services/accept_notification_request_service.rb
//! Mastodon: app/workers/unfilter_notifications_worker.rb
//! Mastodon: app/services/dismiss_notification_request_service.rb

use crate::{error::AppResult, state::AppState};

/// `notification_unfilter_jobs:<account id>`: how many of the account's
/// `UnfilterNotificationsWorker`s are yet to finish.
pub(crate) fn unfilter_jobs_key(state: &AppState, account_id: i64) -> String {
    state
        .redis_keys
        .key(format!("notification_unfilter_jobs:{account_id}"))
}

/// `AcceptNotificationRequestService`: let the sender through from now on,
/// count and queue the `UnfilterNotificationsWorker` that brings back what
/// was filtered from it, and drop the request.
pub async fn accept_request(
    state: &AppState,
    account_id: i64,
    from_account_id: i64,
) -> AppResult<()> {
    sqlx::query!(
        r#"INSERT INTO notification_permissions (account_id, from_account_id, created_at, updated_at)
           VALUES ($1, $2, now(), now())
           ON CONFLICT DO NOTHING"#,
        account_id,
        from_account_id,
    )
    .execute(&state.db)
    .await?;
    // `increment_worker_count!`
    let key = unfilter_jobs_key(state, account_id);
    let mut redis = state.redis_coordination.clone();
    let counted: redis::RedisResult<()> = redis::pipe()
        .cmd("INCRBY")
        .arg(&key)
        .arg(1)
        .ignore()
        .cmd("EXPIRE")
        .arg(&key)
        .arg(30 * 60)
        .ignore()
        .query_async(&mut redis)
        .await;
    if let Err(error) = counted {
        tracing::warn!(%error, "could not count a notification unfiltering job");
    }
    crate::jobs::push(
        state,
        UnfilterNotificationsWorker {
            account_id,
            from_account_id,
        },
    )
    .await;
    sqlx::query!(
        "DELETE FROM notification_requests WHERE account_id = $1 AND from_account_id = $2",
        account_id,
        from_account_id,
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Accepts what waits for `account_id` from those it sends the direct message
/// `status_id`: writing to somebody says that what they wrote is wanted
/// (`writing-to-someone-opens-a-chat` in the divergences). The message is sent
/// whether or not this works, and a request left can still be accepted.
pub async fn accept_requests_from_recipients(state: &AppState, account_id: i64, status_id: i64) {
    let waiting: Vec<i64> = match sqlx::query_scalar(
        "SELECT r.from_account_id FROM notification_requests r
         JOIN mentions m ON m.account_id = r.from_account_id
         WHERE r.account_id = $1 AND m.status_id = $2 AND NOT m.silent",
    )
    .bind(account_id)
    .bind(status_id)
    .fetch_all(&state.db)
    .await
    {
        Ok(waiting) => waiting,
        Err(error) => {
            tracing::warn!(%error, status_id, "could not read the requests a message answers");
            return;
        }
    };
    for from in waiting {
        if let Err(error) = accept_request(state, account_id, from).await {
            tracing::warn!(
                ?error,
                status_id,
                "could not accept the request a message answers"
            );
        }
    }
}

/// `UnfilterNotificationsWorker`: the filtered direct mentions from the
/// sender into the recipient's conversations, every notification filtered
/// from the sender let through, and, once the last of the recipient's such
/// jobs is done, `notifications_merged` to the recipient's streams.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct UnfilterNotificationsWorker {
    pub account_id: i64,
    pub from_account_id: i64,
}

impl crate::jobs::Job for UnfilterNotificationsWorker {
    const KIND: &'static str = "UnfilterNotificationsWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        // `return if @from_account.nil? || @recipient.nil?`
        let found = sqlx::query_scalar!(
            r#"SELECT count(*) AS "n!" FROM accounts WHERE id = ANY($1)"#,
            &[self.account_id, self.from_account_id][..],
        )
        .fetch_one(&state.db)
        .await?;
        let wanted = if self.account_id == self.from_account_id {
            1
        } else {
            2
        };
        if found < wanted {
            return Ok(());
        }

        // `push_to_conversations!`, newest first as `find_each(order: :desc)`
        // goes.
        let direct = sqlx::query_scalar!(
            r#"SELECT s.id FROM notifications n
               JOIN mentions m ON n.activity_type = 'Mention' AND m.id = n.activity_id
               JOIN statuses s ON s.id = m.status_id
               WHERE n.account_id = $1 AND n.from_account_id = $2 AND n.filtered
                 AND n."type" = 'mention' AND s.visibility = $3
               ORDER BY n.id DESC"#,
            self.account_id,
            self.from_account_id,
            crate::db::models::vis::DIRECT,
        )
        .fetch_all(&state.db)
        .await?;
        for status_id in direct {
            crate::statuses::direct_conversations::add_status(state, self.account_id, status_id)
                .await;
        }

        // `unfilter_notifications!`
        sqlx::query!(
            "UPDATE notifications SET filtered = false
             WHERE account_id = $1 AND from_account_id = $2 AND filtered",
            self.account_id,
            self.from_account_id,
        )
        .execute(&state.db)
        .await?;

        // `decrement_worker_count!`, and `push_streaming_event!` for the
        // last one when the recipient is streaming.
        let mut redis = state.redis_coordination.clone();
        let left: i64 = redis::cmd("INCRBY")
            .arg(unfilter_jobs_key(state, self.account_id))
            .arg(-1)
            .query_async(&mut redis)
            .await?;
        if left <= 0 {
            state.streaming.notifications_merged(self.account_id).await;
        }
        Ok(())
    }
}

/// `DismissNotificationRequestService`: drop the request and the
/// notifications it held (`FilteredNotificationCleanupWorker`).
pub async fn dismiss_request(
    state: &AppState,
    account_id: i64,
    from_account_id: i64,
) -> AppResult<()> {
    sqlx::query!(
        "DELETE FROM notifications WHERE account_id = $1 AND from_account_id = $2 AND filtered",
        account_id,
        from_account_id,
    )
    .execute(&state.db)
    .await?;
    sqlx::query!(
        "DELETE FROM notification_requests WHERE account_id = $1 AND from_account_id = $2",
        account_id,
        from_account_id,
    )
    .execute(&state.db)
    .await?;
    Ok(())
}
