//! Telling the accounts a post mentions that it was replied to or quoted (the
//! `replies-and-quotes-notify-the-mentioned` divergence).
//!
//! They get a `status` notification about the reply or the quote, a type every
//! Mastodon client knows and a Mastodon taking the database back can read.
//!
//! Mastodon: none

use crate::state::AppState;

/// What a `status` notification's post does to a post that mentions the
/// notification's recipient.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum About {
    Reply,
    Quote,
}

/// Notify the local accounts mentioned in the post `status_id` replies to, and
/// in the one it quotes. One who is mentioned in `status_id` itself hears of
/// that instead, and the author of the other post hears as Mastodon has it:
/// of a mention, or of a quote.
///
/// Nobody hears of a direct message, of a quote that is not shown, or of a
/// post more than six hours old (`Status#within_realtime_window?`).
pub async fn notify(state: &AppState, status_id: i64) {
    let recipients: Vec<(i64, i64)> = match sqlx::query_as(
        r#"WITH other AS (
             SELECT s.in_reply_to_id AS id FROM statuses s
             WHERE s.id = $1 AND s.in_reply_to_id IS NOT NULL
             UNION
             SELECT q.quoted_status_id FROM quotes q
             JOIN statuses quoted ON quoted.id = q.quoted_status_id
             -- As `quotes::shown_unapproved` has it.
             WHERE q.status_id = $1 AND (q.state = 1 OR quoted.visibility IN (0, 1))
           )
           SELECT DISTINCT m.account_id, s.account_id
           FROM other
           JOIN statuses p ON p.id = other.id AND p.deleted_at IS NULL
           JOIN statuses s ON s.id = $1 AND s.deleted_at IS NULL
           JOIN mentions m ON m.status_id = p.id AND NOT m.silent
           JOIN accounts a ON a.id = m.account_id AND a.domain IS NULL
           WHERE s.visibility IN (0, 1, 2)
             AND s.created_at >= now() AT TIME ZONE 'UTC' - interval '6 hours'
             AND m.account_id NOT IN (p.account_id, s.account_id)
             AND NOT EXISTS (SELECT 1 FROM mentions own
                             WHERE own.status_id = s.id AND own.account_id = m.account_id
                               AND NOT own.silent)
             -- A followers-only post is hidden from the others it mentions.
             AND (p.visibility <> 2 OR EXISTS (
                   SELECT 1 FROM follows f
                   WHERE f.account_id = m.account_id AND f.target_account_id = p.account_id))
             -- Muting the conversation of the post they are mentioned in
             -- covers its quotes, which start conversations of their own.
             AND NOT EXISTS (SELECT 1 FROM conversation_mutes cm
                             WHERE cm.account_id = m.account_id
                               AND cm.conversation_id = p.conversation_id)
             AND NOT EXISTS (SELECT 1 FROM blocks b
                             WHERE (b.account_id = m.account_id
                                    AND b.target_account_id = p.account_id)
                                OR (b.account_id = s.account_id
                                    AND b.target_account_id = m.account_id))
             AND NOT EXISTS (SELECT 1 FROM mutes mu
                             WHERE mu.account_id = m.account_id
                               AND mu.target_account_id = p.account_id
                               AND mu.hide_notifications
                               AND NOT EXISTS (
                                 SELECT 1 FROM follows f
                                 WHERE f.account_id = m.account_id
                                   AND f.target_account_id = p.account_id))"#,
    )
    .bind(status_id)
    .fetch_all(&state.db)
    .await
    {
        Ok(recipients) => recipients,
        Err(error) => {
            tracing::warn!(%error, status_id, "could not read who a mentioned post's reply or quote is for");
            return;
        }
    };
    for (recipient_id, author_id) in recipients {
        crate::push::notify_about_mentioned_post(state, recipient_id, author_id, status_id).await;
    }
}

/// Whether `status_id` replies to or quotes a post that mentions
/// `recipient_id`, which a `status` notification alone does not say: it may be
/// from an account they asked to hear every post of.
pub async fn about(
    db: &sqlx::PgPool,
    recipient_id: i64,
    status_id: i64,
) -> sqlx::Result<Option<About>> {
    let (reply, quote): (bool, bool) = sqlx::query_as(
        r#"SELECT
             EXISTS (SELECT 1 FROM statuses s
                     JOIN mentions m ON m.status_id = s.in_reply_to_id
                     WHERE s.id = $1 AND m.account_id = $2 AND NOT m.silent),
             EXISTS (SELECT 1 FROM quotes q
                     JOIN mentions m ON m.status_id = q.quoted_status_id
                     WHERE q.status_id = $1 AND m.account_id = $2 AND NOT m.silent)"#,
    )
    .bind(status_id)
    .bind(recipient_id)
    .fetch_one(db)
    .await?;
    Ok(if reply {
        Some(About::Reply)
    } else if quote {
        Some(About::Quote)
    } else {
        None
    })
}
