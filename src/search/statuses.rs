//! Literal substring post search when Elasticsearch is disabled, and the
//! posts tagged with the words searched for.
//!
//! Mastodon: app/services/statuses_search_service.rb

use super::{elasticsearch::StatusOptions, index, tagged};
use crate::{error::AppResult, state::AppState};

/// The posts there are to search: not deleted, not boosts, and not direct
/// messages, `vis::DIRECT`, not even the viewer's own (the
/// `search-leaves-out-direct-messages` divergence). Every search for posts has
/// to have this in its query, before it counts out a page.
pub(super) const SEARCHABLE: &str =
    "s.deleted_at IS NULL AND s.reblog_of_id IS NULL AND s.visibility <> 3";

/// The posts `searchable_by` the viewer, `$2`: their own, and those they are
/// mentioned in, favourited, bookmarked, boosted or voted in.
pub(super) const INTERACTED: &str = "\
    s.account_id = $2 \
    OR EXISTS (SELECT 1 FROM mentions m WHERE m.status_id = s.id AND m.account_id = $2 AND NOT m.silent) \
    OR EXISTS (SELECT 1 FROM favourites f WHERE f.status_id = s.id AND f.account_id = $2) \
    OR EXISTS (SELECT 1 FROM bookmarks b WHERE b.status_id = s.id AND b.account_id = $2) \
    OR EXISTS (SELECT 1 FROM statuses r WHERE r.reblog_of_id = s.id AND r.account_id = $2 AND r.deleted_at IS NULL) \
    OR EXISTS (SELECT 1 FROM poll_votes v WHERE v.poll_id = s.poll_id AND v.account_id = $2)";

/// `StatusFilter#filtered?`, the other way round: the post `s` by `a` is one
/// the viewer, `$2`, may see, and its author nobody they block or mute, whose
/// domain they block, or who is limited and not followed by them.
pub(super) const VISIBLE: &str = "\
    (s.account_id = $2 OR ( \
      a.suspended_at IS NULL AND a.requested_deletion_at IS NULL \
      AND (CASE \
        WHEN s.visibility IN (3, 4) THEN \
          EXISTS (SELECT 1 FROM mentions m WHERE m.status_id = s.id AND m.account_id = $2) \
        WHEN s.visibility = 2 THEN \
          EXISTS (SELECT 1 FROM follows f WHERE f.account_id = $2 AND f.target_account_id = s.account_id) \
        ELSE NOT EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = s.account_id AND b.target_account_id = $2) \
      END) \
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = $2 AND b.target_account_id = s.account_id) \
      AND NOT (a.domain IS NOT NULL AND EXISTS ( \
        SELECT 1 FROM account_domain_blocks d WHERE d.account_id = $2 AND d.domain = a.domain)) \
      AND NOT EXISTS (SELECT 1 FROM mutes mu WHERE mu.account_id = $2 AND mu.target_account_id = s.account_id) \
      AND NOT (a.silenced_at IS NOT NULL AND NOT EXISTS ( \
        SELECT 1 FROM follows f WHERE f.account_id = $2 AND f.target_account_id = s.account_id)) \
    ))";

/// The posts with the whole of `query` in their text or content warning, and
/// the ones tagged with its words, newest first.
pub async fn search(
    state: &AppState,
    query: &str,
    viewer: i64,
    options: &StatusOptions,
) -> AppResult<Vec<i64>> {
    if let Some(account_id) = options.account_id {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM accounts WHERE id = $1)")
                .bind(account_id)
                .fetch_one(&state.db)
                .await?;
        if !exists {
            return Err(crate::error::AppError::NotFound);
        }
    }
    let words: Vec<&str> = query.split_whitespace().collect();
    let tagged = tagged::search(state, &words, viewer, options).await?;
    let (limit, offset) = tagged::page(&tagged, options);
    let pattern = format!("%{}%", super::sanitize_sql_like(query));
    // Trigrams where the query has one that the index holds, and otherwise
    // pairs of letters. `|| ''` keeps PostgreSQL from the trigram index, which
    // it may read from end to end for a query with no trigram in it.
    let trigram = index::has_latin_trigram(query)
        || (index::has_trigram(query) && index::knows_every_letter(&state.db).await?);
    let mut pairs = index::pairs(query);
    if trigram || (!pairs.is_empty() && !index::has_pairs(&state.db).await?) {
        pairs.clear();
    }
    let matching = if pairs == [query] {
        "eunha.letter_pairs(s.text, s.spoiler_text) @> $8 AND $1::text IS NOT NULL"
    } else if !pairs.is_empty() {
        "eunha.letter_pairs(s.text, s.spoiler_text) @> $8 \
         AND (s.text || '' ILIKE $1 OR s.spoiler_text || '' ILIKE $1)"
    } else if trigram {
        "(s.text ILIKE $1 OR s.spoiler_text ILIKE $1) AND $8::text[] IS NOT NULL"
    } else {
        "(s.text || '' ILIKE $1 OR s.spoiler_text || '' ILIKE $1) AND $8::text[] IS NOT NULL"
    };
    let sql = format!(
        "SELECT s.id FROM statuses s JOIN accounts a ON a.id = s.account_id \
         WHERE {matching} \
           AND {SEARCHABLE} \
           AND ({INTERACTED} OR (s.visibility = 0 AND a.indexable)) \
           AND {VISIBLE} \
           AND ($3::bigint IS NULL OR s.account_id = $3) \
           AND ($4::bigint IS NULL OR s.id > $4) \
           AND ($5::bigint IS NULL OR s.id < $5) \
         ORDER BY s.id DESC LIMIT $6 OFFSET $7"
    );
    // Its statement has no name, so it is prepared and run in one transaction:
    // a pooler in transaction mode (PgBouncer) may otherwise run it on another
    // connection than the one it was prepared on, where it does not exist.
    let mut tx = state.db.begin().await?;
    let found = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(pattern)
        .bind(viewer)
        .bind(options.account_id)
        .bind(options.min_id)
        .bind(options.max_id)
        .bind(limit)
        .bind(offset)
        .bind(pairs)
        // Planned for these words every time: a plan kept for any words does
        // not know a common one, whose newest posts are soon found, from a
        // rare one, and can take seconds.
        .persistent(false)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(tagged::merge(found, tagged, options))
}
