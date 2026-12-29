//! Who may see a post.
//!
//! Mastodon: app/policies/status_policy.rb, app/lib/status_filter.rb

use crate::{
    db::{
        lookup,
        models::{vis, Account, Status as DbStatus},
    },
    error::{AppError, AppResult},
    state::AppState,
};
use std::collections::HashMap;

// ── Helpers ────────────────────────────────────────────────────────────────

/// `StatusPolicy#show?` for a local viewer, as a 404 when it fails: the
/// author available; a direct or limited status only for its author and
/// those it mentions; a private one for them and the author's followers; any
/// other unless its author blocks the viewer. (A local viewer has no domain
/// for `author_blocking_domain?` to block.)
pub async fn check_status_visible(
    state: &AppState,
    status: &DbStatus,
    viewer_id: i64,
) -> AppResult<()> {
    use crate::db::models::vis;

    // `return false if author.unavailable?`.
    let author_available = sqlx::query_scalar!(
        r#"SELECT EXISTS (
             SELECT 1 FROM accounts
             WHERE id = $1 AND suspended_at IS NULL AND requested_deletion_at IS NULL
           ) AS "e!""#,
        status.account_id,
    )
    .fetch_one(&state.db)
    .await?;
    if !author_available {
        return Err(AppError::NotFound);
    }
    let owned = status.account_id == viewer_id;
    let mention_exists = || async {
        sqlx::query_scalar!(
            r#"SELECT EXISTS (
                 SELECT 1 FROM mentions WHERE status_id = $1 AND account_id = $2
               ) AS "e!""#,
            status.id,
            viewer_id,
        )
        .fetch_one(&state.db)
        .await
    };
    let shown = match status.visibility {
        // `requires_mention?`.
        vis::DIRECT | vis::LIMITED => owned || mention_exists().await?,
        // Followers alone, whoever it mentions (the
        // `followers-only-posts-followers-alone` divergence).
        vis::PRIVATE => {
            owned
                || sqlx::query_scalar!(
                    r#"SELECT EXISTS (
                         SELECT 1 FROM follows WHERE account_id = $1 AND target_account_id = $2
                       ) AS "e!""#,
                    viewer_id,
                    status.account_id,
                )
                .fetch_one(&state.db)
                .await?
        }
        // `!author_blocking?`.
        _ => {
            !sqlx::query_scalar!(
                r#"SELECT EXISTS (
                 SELECT 1 FROM blocks WHERE account_id = $1 AND target_account_id = $2
               ) AS "e!""#,
                status.account_id,
                viewer_id,
            )
            .fetch_one(&state.db)
            .await?
        }
    };
    if shown {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

/// `StatusPolicy#show?` with no one signed in: the author available and the
/// status public or unlisted.
pub async fn check_status_public(state: &AppState, status: &DbStatus) -> AppResult<()> {
    use crate::db::models::vis;
    if !matches!(status.visibility, vis::PUBLIC | vis::UNLISTED) {
        return Err(AppError::NotFound);
    }
    let author_available = sqlx::query_scalar!(
        r#"SELECT EXISTS (
             SELECT 1 FROM accounts
             WHERE id = $1 AND suspended_at IS NULL AND requested_deletion_at IS NULL
           ) AS "e!""#,
        status.account_id,
    )
    .fetch_one(&state.db)
    .await?;
    if author_available {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

pub async fn fetch_status_with_account(
    state: &AppState,
    id: i64,
) -> AppResult<(DbStatus, Account)> {
    let status = lookup::status(&state.db, id)
        .await?
        .ok_or(AppError::NotFound)?;

    // `StatusPolicy#show?` starts with `return false if author.unavailable?`:
    // a suspended author's statuses are invisible (404) for as long as the
    // suspension lasts, rather than being deleted when it is applied.
    let account = sqlx::query_as!(
        Account,
        "SELECT
         id, username, domain, public_key, created_at, updated_at, note, display_name, uri, url,
         avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
         header_file_name, header_content_type, header_file_size, header_updated_at,
         avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
         outbox_url, shared_inbox_url, followers_url, protocol, memorial, moved_to_account_id,
         featured_collection_url, fields, actor_type, discoverable, also_known_as, silenced_at,
         suspended_at, hide_collections, avatar_storage_schema_version,
         header_storage_schema_version, suspension_origin, sensitized_at, trendable,
         reviewed_at, requested_review_at, indexable, attribution_domains, following_url,
         id_scheme, feature_approval_policy, avatar_description, header_description, show_media,
         show_media_replies, show_featured, collections_url, requested_deletion_at
         FROM accounts WHERE id = $1 AND suspended_at IS NULL AND requested_deletion_at IS NULL",
        status.account_id
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    Ok((status, account))
}

/// `Status.permitted_statuses_from_ids(ids, account, stable: true)`: the
/// posts of `ids` still there that `StatusFilter` lets the viewer (none for
/// one signed out) see, in the order of `ids`. A post of the viewer's own is
/// never filtered; any other is when `StatusPolicy#show?` refuses it (its
/// author unavailable; a direct or limited post not mentioning the viewer; a
/// private one of an author they do not follow; any other whose author blocks them), when the viewer blocks or
/// mutes its author or blocks its author's domain, or when its author is
/// silenced and not followed by the viewer.
pub async fn permitted_statuses(
    state: &AppState,
    ids: &[i64],
    viewer: Option<i64>,
) -> AppResult<Vec<DbStatus>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let rows = sqlx::query_as!(
        DbStatus,
        r#"SELECT
             s.id, s.uri, s.text, s.created_at, s.updated_at, s.in_reply_to_id, s.reblog_of_id,
             s.url, s.sensitive, s.visibility, s.spoiler_text, s.reply, s.language,
             s.conversation_id, s.local, s.account_id, s.application_id,
             s.in_reply_to_account_id, s.poll_id, s.deleted_at, s.edited_at, s.trendable,
             s.ordered_media_attachment_ids, s.fetched_replies_at, s.quote_approval_policy
          FROM statuses s JOIN accounts a ON a.id = s.account_id
           WHERE s.id = ANY($1) AND s.deleted_at IS NULL
             AND (s.account_id = $2 OR (
               a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
               AND (CASE
                 WHEN s.visibility IN (3, 4) THEN
                   EXISTS (SELECT 1 FROM mentions m WHERE m.status_id = s.id AND m.account_id = $2)
                 WHEN s.visibility = 2 THEN
                   EXISTS (SELECT 1 FROM follows f
                           WHERE f.account_id = $2 AND f.target_account_id = s.account_id)
                 ELSE NOT EXISTS (SELECT 1 FROM blocks b
                                  WHERE b.account_id = s.account_id AND b.target_account_id = $2)
               END)
               AND NOT EXISTS (SELECT 1 FROM blocks b
                               WHERE b.account_id = $2 AND b.target_account_id = s.account_id)
               AND NOT (a.domain IS NOT NULL AND EXISTS (
                 SELECT 1 FROM account_domain_blocks d WHERE d.account_id = $2 AND d.domain = a.domain))
               AND NOT EXISTS (SELECT 1 FROM mutes mu
                               WHERE mu.account_id = $2 AND mu.target_account_id = s.account_id)
               AND NOT (a.silenced_at IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM follows f WHERE f.account_id = $2 AND f.target_account_id = s.account_id))
             ))"#,
        ids,
        viewer,
    )
    .fetch_all(&state.db)
    .await?;
    let mut by_id: HashMap<i64, DbStatus> = rows.into_iter().map(|s| (s.id, s)).collect();
    Ok(ids.iter().filter_map(|id| by_id.remove(id)).collect())
}

/// What a URL turned out to name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolved {
    Account(i64),
    Status(i64),
}

/// `StatusPolicy#show?` for a status we hold: the author has to be available,
/// the audience has to include the viewer, and the author must not have blocked
/// them.
pub async fn authorized_status(
    state: &AppState,
    id: i64,
    viewer: Option<i64>,
) -> AppResult<Option<Resolved>> {
    let Some(status) = lookup::status(&state.db, id).await? else {
        return Ok(None);
    };

    // `show?` opens with `return false if author.unavailable?`.
    let author_available = sqlx::query_scalar!(
        "SELECT 1 AS e FROM accounts
         WHERE id = $1 AND suspended_at IS NULL AND requested_deletion_at IS NULL",
        status.account_id
    )
    .fetch_optional(&state.db)
    .await?
    .is_some();
    if !author_available {
        return Ok(None);
    }

    match viewer {
        Some(viewer) => {
            match crate::statuses::visibility::check_status_visible(state, &status, viewer).await {
                Ok(()) => {}
                // Not for this viewer. Anything else went wrong for another
                // reason, and saying "no such status" would bury it.
                Err(crate::error::AppError::NotFound) => return Ok(None),
                Err(e) => return Err(e),
            }
            let blocked = sqlx::query_scalar!(
                "SELECT 1 AS e FROM blocks WHERE account_id = $1 AND target_account_id = $2",
                status.account_id,
                viewer
            )
            .fetch_optional(&state.db)
            .await?
            .is_some();
            if blocked {
                return Ok(None);
            }
        }
        // `current_account.nil?` passes the block checks, but a status that
        // `requires_mention?` or is `private?` has no mention to find.
        None => {
            if !matches!(status.visibility, vis::PUBLIC | vis::UNLISTED) {
                return Ok(None);
            }
        }
    }
    Ok(Some(Resolved::Status(status.id)))
}
