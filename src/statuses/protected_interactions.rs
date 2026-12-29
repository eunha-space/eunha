//! What a protected account ([`crate::accounts::protected`]) likes, reacts to
//! and boosts, which only it and the followers it approved see. The author of
//! the post is no exception: unless they follow the account they are not
//! notified, find it in no list and no count, and their server is not told.
//!
//! Each is recorded as it is made, in `eunha.protected_favourites` or
//! `eunha.protected_reblogs`, and stays as it was made, as a post keeps its
//! audience. `status_stats` leaves them out, so whatever reads a count for
//! nobody in particular shows none of them; [`seen_by`] adds those a viewer
//! may see.
//!
//! Another server cannot be asked to keep one from its own member. So where
//! the author is not to know, nothing goes to their server, not even a boost
//! meant for followers there ([`without_server_of`]).
//!
//! A direct message's reactions are for the people it is between, and one's
//! own posts have nobody to hide from, so neither is recorded.
//!
//! Mastodon: none

use std::collections::{HashMap, HashSet};

use sqlx::{PgConnection, PgPool};

use crate::{
    db::models::{vis, Status},
    error::AppResult,
};

/// Who may know of a favourite or a boost.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audience {
    /// Whoever sees the post.
    Open,
    /// The account's followers.
    Followers { author_follows: bool },
}

impl Audience {
    /// Whether the post's author, and their server, are told.
    pub fn tells_author(self) -> bool {
        !matches!(
            self,
            Self::Followers {
                author_follows: false
            }
        )
    }
}

/// Who may know that `account_id` favourites or boosts `status` now.
pub async fn audience(db: &PgPool, account_id: i64, status: &Status) -> AppResult<Audience> {
    if status.account_id == account_id
        || status.visibility == vis::DIRECT
        || !crate::accounts::protected::is(db, account_id).await?
    {
        return Ok(Audience::Open);
    }
    let author_follows = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM follows WHERE account_id = $1 AND target_account_id = $2)",
    )
    .bind(status.account_id)
    .bind(account_id)
    .fetch_one(db)
    .await?;
    Ok(Audience::Followers { author_follows })
}

/// Records a favourite just made, in the transaction that made it.
pub async fn record_favourite(
    conn: &mut PgConnection,
    favourite_id: i64,
    audience: Audience,
) -> sqlx::Result<()> {
    if let Audience::Followers { author_follows } = audience {
        sqlx::query(
            "INSERT INTO eunha.protected_favourites (favourite_id, author_told) VALUES ($1, $2)",
        )
        .bind(favourite_id)
        .bind(author_follows)
        .execute(conn)
        .await?;
    }
    Ok(())
}

/// Records a boost just made, in the transaction that made it.
pub async fn record_reblog(
    conn: &mut PgConnection,
    reblog_id: i64,
    audience: Audience,
) -> sqlx::Result<()> {
    if let Audience::Followers { author_follows } = audience {
        sqlx::query("INSERT INTO eunha.protected_reblogs (reblog_id, author_told) VALUES ($1, $2)")
            .bind(reblog_id)
            .bind(author_follows)
            .execute(conn)
            .await?;
    }
    Ok(())
}

/// The audience `account_id`'s favourite of `status_id` was made with.
pub async fn of_favourite(db: &PgPool, account_id: i64, status_id: i64) -> sqlx::Result<Audience> {
    let told: Option<bool> = sqlx::query_scalar(
        "SELECT p.author_told FROM eunha.protected_favourites p
         JOIN favourites f ON f.id = p.favourite_id
         WHERE f.account_id = $1 AND f.status_id = $2",
    )
    .bind(account_id)
    .bind(status_id)
    .fetch_optional(db)
    .await?;
    Ok(from_record(told))
}

/// The audience the boost `reblog_id` was made with.
pub async fn of_reblog(db: impl sqlx::PgExecutor<'_>, reblog_id: i64) -> sqlx::Result<Audience> {
    let told: Option<bool> =
        sqlx::query_scalar("SELECT author_told FROM eunha.protected_reblogs WHERE reblog_id = $1")
            .bind(reblog_id)
            .fetch_optional(db)
            .await?;
    Ok(from_record(told))
}

fn from_record(author_told: Option<bool>) -> Audience {
    author_told.map_or(Audience::Open, |author_follows| Audience::Followers {
        author_follows,
    })
}

/// How many boosts and favourites of each status `viewer` sees beyond those
/// `status_stats` counts: their own, and those of accounts they follow.
pub async fn seen_by(
    db: &PgPool,
    status_ids: &[i64],
    viewer: i64,
) -> sqlx::Result<HashMap<i64, (i64, i64)>> {
    let rows: Vec<(i64, i64, i64)> = sqlx::query_as(
        "SELECT made.status_id, COUNT(*) FILTER (WHERE made.reblog),
                COUNT(*) FILTER (WHERE NOT made.reblog)
         FROM (
             SELECT s.reblog_of_id AS status_id, s.account_id, true AS reblog
             FROM eunha.protected_reblogs p JOIN statuses s ON s.id = p.reblog_id
             WHERE s.reblog_of_id = ANY($1) AND s.deleted_at IS NULL
             UNION ALL
             SELECT f.status_id, f.account_id, false
             FROM eunha.protected_favourites p JOIN favourites f ON f.id = p.favourite_id
             WHERE f.status_id = ANY($1)
         ) made
         WHERE made.account_id = $2
            OR EXISTS (SELECT 1 FROM follows
                       WHERE account_id = $2 AND target_account_id = made.account_id)
         GROUP BY made.status_id",
    )
    .bind(status_ids)
    .bind(viewer)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, reblogs, favourites)| (id, (reblogs, favourites)))
        .collect())
}

/// `inboxes` less those on the server of `author_id`, for a boost by
/// `account_id` that the author is not to know of: their server would notify
/// them of it, whichever of its members it was sent for.
pub async fn without_server_of(
    db: &PgPool,
    author_id: i64,
    account_id: i64,
    inboxes: Vec<String>,
) -> sqlx::Result<Vec<String>> {
    let theirs: HashSet<String> = sqlx::query_scalar(
        "SELECT DISTINCT unnest(ARRAY[a.inbox_url, a.shared_inbox_url])
         FROM accounts author
         JOIN accounts a ON a.domain = author.domain
         WHERE author.id = $1
           AND (a.id = author.id
                OR EXISTS (SELECT 1 FROM follows
                           WHERE account_id = a.id AND target_account_id = $2))",
    )
    .bind(author_id)
    .bind(account_id)
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();
    Ok(inboxes
        .into_iter()
        .filter(|inbox| !theirs.contains(inbox))
        .collect())
}
