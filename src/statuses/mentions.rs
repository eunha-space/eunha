//! The accounts and hashtags a post names.
//!
//! Mastodon: app/services/process_mentions_service.rb
//! Mastodon: app/services/process_hashtags_service.rb

use crate::{
    db::{lookup, models::Account},
    error::AppResult,
    state::AppState,
};

/// `Extractor.extract_hashtags`, each name once, lowercased.
pub fn extract_hashtags(text: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    crate::formatter::extractor::extract_hashtags(text)
        .into_iter()
        .filter_map(|e| match e.kind {
            // As written, one per normalized name (`find_or_create_by_names`'s
            // `uniq(&:first)`), so the first spelling becomes the tag's
            // `display_name` when it is new.
            crate::formatter::extractor::Kind::Hashtag(tag) => seen
                .insert(crate::search::tags::normalize(&tag))
                .then_some(tag),
            _ => None,
        })
        .collect()
}

/// `text.scan(Account::MENTION_RE)`, as `ProcessMentionsService` reads it:
/// each username and domain once, lowercased.
pub fn extract_mention_handles(text: &str) -> Vec<(String, Option<String>)> {
    let mut seen = std::collections::HashSet::new();
    crate::formatter::extractor::mention_handles(text)
        .into_iter()
        .filter_map(|(username, domain)| {
            let username = username.to_lowercase();
            let domain = domain.map(|d| d.to_lowercase());
            seen.insert((username.clone(), domain.clone()))
                .then_some((username, domain))
        })
        .collect()
}

pub async fn resolve_mention_accounts(
    state: &AppState,
    handles: &[(String, Option<String>)],
    local_domain: &str,
) -> Vec<(String, Account)> {
    let mut result = Vec::new();
    for (username, domain) in handles {
        // A mention that names this instance's own domain refers to a local
        // account, which is stored with domain IS NULL (mirrors Mastodon's
        // TagManager#local_domain? normalization).
        let domain = domain
            .as_deref()
            .filter(|d| local_domain.is_empty() || !d.eq_ignore_ascii_case(local_domain));

        let account = if let Some(d) = domain {
            sqlx::query_as!(
                Account,
                "SELECT
                 id, username, domain, public_key, created_at, updated_at, note, display_name,
                 uri, url, avatar_file_name, avatar_content_type, avatar_file_size,
                 avatar_updated_at, header_file_name, header_content_type, header_file_size,
                 header_updated_at, avatar_remote_url, locked, header_remote_url,
                 last_webfingered_at, inbox_url, outbox_url, shared_inbox_url, followers_url,
                 protocol, memorial, moved_to_account_id, featured_collection_url, fields,
                 actor_type, discoverable, also_known_as, silenced_at, suspended_at,
                 hide_collections, avatar_storage_schema_version, header_storage_schema_version,
                 suspension_origin, sensitized_at, trendable, reviewed_at, requested_review_at,
                 indexable, attribution_domains, following_url, id_scheme,
                 feature_approval_policy, avatar_description, header_description, show_media,
                 show_media_replies, show_featured, collections_url, requested_deletion_at
                 FROM accounts WHERE LOWER(username) = $1 AND domain = $2 LIMIT 1",
                username,
                d,
            )
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
        } else {
            sqlx::query_as!(
                Account,
                "SELECT
                 id, username, domain, public_key, created_at, updated_at, note, display_name,
                 uri, url, avatar_file_name, avatar_content_type, avatar_file_size,
                 avatar_updated_at, header_file_name, header_content_type, header_file_size,
                 header_updated_at, avatar_remote_url, locked, header_remote_url,
                 last_webfingered_at, inbox_url, outbox_url, shared_inbox_url, followers_url,
                 protocol, memorial, moved_to_account_id, featured_collection_url, fields,
                 actor_type, discoverable, also_known_as, silenced_at, suspended_at,
                 hide_collections, avatar_storage_schema_version, header_storage_schema_version,
                 suspension_origin, sensitized_at, trendable, reviewed_at, requested_review_at,
                 indexable, attribution_domains, following_url, id_scheme,
                 feature_approval_policy, avatar_description, header_description, show_media,
                 show_media_replies, show_featured, collections_url, requested_deletion_at
                 FROM accounts WHERE LOWER(username) = $1 AND domain IS NULL LIMIT 1",
                username,
            )
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
        };

        // Unknown remote account, or one not speaking ActivityPub
        // (`mention_undeliverable?`): resolve it via WebFinger and fetch the
        // actor, mirroring Mastodon's ProcessMentionsService, so that
        // mentioning a user this instance has never seen still creates the
        // mention and federates. One still undeliverable is no mention.
        let undeliverable = |a: &Account| a.domain.is_some() && !a.is_activitypub();
        let account = match account {
            Some(acct) if !undeliverable(&acct) => Some(acct),
            _ => match domain {
                Some(d) => {
                    match crate::federation::webfinger::resolve_allowed(state, username, d).await {
                        Ok(actor_url) => {
                            match crate::federation::inbox::resolve_or_fetch_remote_account(
                                state, &actor_url,
                            )
                            .await
                            {
                                Ok(id) => lookup::account(&state.db, id).await.ok().flatten(),
                                Err(e) => {
                                    tracing::debug!(handle = %format!("{username}@{d}"), error = %e, "mention actor fetch failed");
                                    None
                                }
                            }
                        }
                        Err(e) => {
                            tracing::debug!(handle = %format!("{username}@{d}"), error = %e, "mention webfinger failed");
                            None
                        }
                    }
                }
                None => None,
            },
        };

        if let Some(acct) = account.filter(|a| !undeliverable(a)) {
            result.push((username.clone(), acct));
        }
    }
    result
}

pub async fn store_statuses_tags(
    state: &AppState,
    status_id: i64,
    account_id: i64,
    hashtags: &[String],
) -> AppResult<()> {
    let previous: Vec<i64> = sqlx::query_scalar!(
        "DELETE FROM statuses_tags WHERE status_id = $1 RETURNING tag_id",
        status_id
    )
    .fetch_all(&state.db)
    .await?;
    let mut current: Vec<i64> = vec![];
    for tag_name in hashtags {
        let Some(tag_id) = crate::tags::find_or_create(&state.db, tag_name).await? else {
            continue;
        };
        if !current.contains(&tag_id) {
            current.push(tag_id);
        }
        sqlx::query!(
            "INSERT INTO statuses_tags (status_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            status_id,
            tag_id,
        )
        .execute(&state.db)
        .await?;
        // `Tag`'s `update_index('tags', :self)`.
        crate::search::elasticsearch::indexing::tags(state, &[tag_id]).await;
    }
    // `ProcessHashtagsService#update_featured_tags!`.
    if let Some(row) = sqlx::query!(
        "SELECT visibility, created_at FROM statuses WHERE id = $1",
        status_id
    )
    .fetch_optional(&state.db)
    .await?
    {
        crate::accounts::featured_tags::update_for_status(
            &state.db,
            account_id,
            status_id,
            row.visibility,
            row.created_at,
            &previous,
            &current,
        )
        .await?;
    }
    Ok(())
}

/// `only_mention` (`only-mention-parameter` in the divergences): of the
/// accounts the text names, those the client meant to mention. Whoever a
/// direct post mentions is sent it, so a chat names whom it is with here, and
/// writing about somebody else does not bring them in.
pub fn keep_mentions(resolved: &mut Vec<(String, Account)>, only: Option<&[String]>) {
    if let Some(only) = only {
        resolved.retain(|(_, account)| only.contains(&account.id.to_string()));
    }
}

pub async fn store_status_mentions(
    state: &AppState,
    status_id: i64,
    resolved: &[(String, Account)],
) -> AppResult<()> {
    // `assign_mentions!`: never mention an account the author blocks, or one
    // on a domain the author blocks; such a mention, even one made before,
    // is destroyed.
    let ids: Vec<i64> = resolved.iter().map(|(_, account)| account.id).collect();
    let blocked: Vec<i64> = sqlx::query_scalar!(
        r#"SELECT a.id FROM accounts a, statuses s
           WHERE s.id = $1 AND a.id = ANY($2)
             AND (EXISTS (SELECT 1 FROM blocks b
                          WHERE b.account_id = s.account_id AND b.target_account_id = a.id)
                  OR EXISTS (SELECT 1 FROM account_domain_blocks d
                             WHERE d.account_id = s.account_id AND d.domain = a.domain))"#,
        status_id,
        &ids,
    )
    .fetch_all(&state.db)
    .await?;
    if !blocked.is_empty() {
        sqlx::query!(
            "DELETE FROM mentions WHERE status_id = $1 AND account_id = ANY($2)",
            status_id,
            &blocked,
        )
        .execute(&state.db)
        .await?;
    }
    let current: Vec<i64> = ids.into_iter().filter(|id| !blocked.contains(id)).collect();
    for account_id in &current {
        sqlx::query!(
            r#"INSERT INTO mentions (status_id, account_id, created_at, updated_at) VALUES ($1, $2, now(), now())
               ON CONFLICT (account_id, status_id) DO UPDATE SET silent = false, updated_at = now()
               WHERE mentions.silent"#,
            status_id, account_id,
        )
        .execute(&state.db)
        .await?;
    }
    // A mention the text no longer makes is kept, silently: withdrawing
    // access from someone who was already notified would confuse more than
    // it helps, so whoever an edit stops mentioning can still see a direct
    // post. (One already silent, which `Quote#ensure_quoted_access`
    // made, stays as it is.)
    sqlx::query!(
        r#"UPDATE mentions SET silent = true
           WHERE status_id = $1 AND NOT silent AND NOT (account_id = ANY($2))"#,
        status_id,
        &current,
    )
    .execute(&state.db)
    .await?;
    Ok(())
}
