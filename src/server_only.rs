//! Followers-only posts that never leave this server: only the author's local
//! followers may read one, and no other server is sent it, handed it when it
//! asks, or told that it exists.
//!
//! A server-only post is a row of `statuses` with followers-only visibility
//! and one of `eunha.server_only_statuses` beside it, written in the same
//! transaction. The author's boost of one has a row of its own. Everything
//! that speaks to another server asks here first, and treats a failure to
//! answer as a yes by passing the error on:
//!
//!  -  `federation::delivery::status_reach_inboxes`: it reaches nobody, for
//!     its deletion as for its creation.
//!  -  `api::ap::note::build_note`: it has no `Note`; and a post that answers
//!     or quotes one is written without naming it.
//!  -  `api::ap::objects::may_show`, the outbox and the featured collection.
//!  -  `counters`: it is not counted, since the counts are public.
//!  -  `moderation::webhooks` and forwarded reports.
//!
//! Mastodon: none

use std::collections::HashSet;

use sqlx::{PgPool, Row};

use crate::db::models::{vis, Status};

/// Whether `status_id` is a server-only post, or a boost of one.
pub async fn is(db: &PgPool, status_id: i64) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        r#"SELECT EXISTS (SELECT 1 FROM eunha.server_only_statuses WHERE status_id = $1)
               OR EXISTS (SELECT 1 FROM public.statuses s
                          JOIN eunha.server_only_statuses o ON o.status_id = s.reblog_of_id
                          WHERE s.id = $1)"#,
    )
    .bind(status_id)
    .fetch_one(db)
    .await
}

/// Which of `status_ids` are server-only.
pub async fn among(db: &PgPool, status_ids: &[i64]) -> sqlx::Result<HashSet<i64>> {
    Ok(
        sqlx::query("SELECT status_id FROM eunha.server_only_statuses WHERE status_id = ANY($1)")
            .bind(status_ids)
            .fetch_all(db)
            .await?
            .into_iter()
            .map(|row| row.get("status_id"))
            .collect(),
    )
}

/// Marks `status` server-only, in the transaction that writes it, so that
/// nobody can read it before it is marked.
pub async fn mark(tx: &mut sqlx::PgConnection, status: &Status) -> sqlx::Result<()> {
    debug_assert_eq!(status.visibility, vis::PRIVATE);
    sqlx::query(
        "INSERT INTO eunha.server_only_statuses (status_id, account_id, created_at)
         VALUES ($1, $2, $3)",
    )
    .bind(status.id)
    .bind(status.account_id)
    .bind(status.created_at)
    .execute(tx)
    .await?;
    Ok(())
}
