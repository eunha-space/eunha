//! Accounts and posts by id: the lookups nearly every endpoint and job makes.
//!
//! A query that reads anything else, or is part of a transaction, is written
//! where it is used.
//!
//! Mastodon: none

use sqlx::{PgPool, Result};

use super::models::{Account, Status};

/// The account with this id, whatever its state: suspended and deleted ones
/// too.
pub async fn account(db: &PgPool, id: i64) -> Result<Option<Account>> {
    sqlx::query_as!(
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
         FROM accounts WHERE id = $1",
        id,
    )
    .fetch_optional(db)
    .await
}

/// [`account`], where a foreign key says there is one: its absence is an
/// error of the database's.
pub async fn existing_account(db: &PgPool, id: i64) -> Result<Account> {
    account(db, id).await?.ok_or(sqlx::Error::RowNotFound)
}

/// [`account`], if it is one of this instance's.
pub async fn local_account(db: &PgPool, id: i64) -> Result<Option<Account>> {
    Ok(account(db, id).await?.filter(|a| a.domain.is_none()))
}

/// The accounts with these ids that exist, in no order.
pub async fn accounts(db: &PgPool, ids: &[i64]) -> Result<Vec<Account>> {
    sqlx::query_as!(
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
         FROM accounts WHERE id = ANY($1::bigint[])",
        ids,
    )
    .fetch_all(db)
    .await
}

/// The post with this id, under Mastodon's default scope: not one discarded
/// but kept for moderators.
pub async fn status(db: &PgPool, id: i64) -> Result<Option<Status>> {
    Ok(status_or_discarded(db, id)
        .await?
        .filter(|s| s.deleted_at.is_none()))
}

/// `Status.with_discarded.find_by(id:)`.
pub async fn status_or_discarded(db: &PgPool, id: i64) -> Result<Option<Status>> {
    sqlx::query_as!(
        Status,
        "SELECT
         id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url, sensitive,
         visibility, spoiler_text, reply, language, conversation_id, local, account_id,
         application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at, trendable,
         ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         FROM statuses WHERE id = $1",
        id,
    )
    .fetch_optional(db)
    .await
}

/// The posts with these ids that exist and are not discarded, in no order.
pub async fn statuses(db: &PgPool, ids: &[i64]) -> Result<Vec<Status>> {
    sqlx::query_as!(
        Status,
        "SELECT
         id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url, sensitive,
         visibility, spoiler_text, reply, language, conversation_id, local, account_id,
         application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at, trendable,
         ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         FROM statuses WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL",
        ids,
    )
    .fetch_all(db)
    .await
}
