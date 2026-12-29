//! An account as the API shows it: its emojis, roles and counts, for one account
//! or a page of them.
//!
//! Mastodon: app/serializers/rest/account_serializer.rb

use crate::{
    db::models::Account,
    entities::{convert::account_from_db, types::Account as ApiAccount},
    state::AppState,
};

/// Fetch highlighted roles for a local account.  Returns an empty vec for
/// remote accounts (they have no row in `users`).
pub async fn fetch_account_roles(
    state: &AppState,
    account_id: i64,
) -> Vec<crate::entities::types::AccountRole> {
    let row = sqlx::query!(
        // Only highlighted roles are exposed publicly, matching Mastodon's
        // AccountSerializer#roles (`filter(&:highlighted?)`).
        r#"SELECT ur.id, ur.name, ur.color
           FROM users u
           JOIN user_roles ur ON ur.id = u.role_id
           WHERE u.account_id = $1 AND ur.highlighted"#,
        account_id,
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    match row {
        Some(r) => vec![crate::entities::types::AccountRole {
            id: r.id.to_string(),
            name: r.name,
            color: r.color,
        }],
        None => vec![],
    }
}

/// Mastodon's `UserRole::EVERYONE_ROLE_ID`: the role every account has unless
/// given another, which Mastodon creates on demand if it is missing.
pub const EVERYONE_ROLE_ID: i64 = -99;

/// Fetch the current role for a local account (used in `CredentialAccount`).
///
/// Mastodon's `User#role` falls back to `UserRole.everyone` rather than
/// returning nothing, so `verify_credentials` always carries a role and a
/// client can read its permissions without special-casing its absence.
///
/// The role named is the user's own, but `permissions` is the *computed* set —
/// `RoleSerializer` emits `computed_permissions`, which unions in the everyone
/// role. Without that an admin reads as unable to invite anyone: `invite_users`
/// lives on the everyone role, and upstream's Admin role does not repeat it.
pub async fn fetch_account_role(
    state: &AppState,
    account_id: i64,
) -> Option<crate::entities::types::Role> {
    let row = sqlx::query!(
        r#"SELECT ur.id, ur.name, ur.color, ur.highlighted, ur.collection_limit
           FROM users u
           JOIN user_roles ur ON ur.id = COALESCE(u.role_id, $2)
           WHERE u.account_id = $1"#,
        account_id,
        EVERYONE_ROLE_ID,
    )
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten()?;

    let (_, permissions) = crate::moderation::role::computed_permissions(state, account_id)
        .await
        .ok()?;

    Some(crate::entities::types::Role {
        id: row.id.to_string(),
        name: row.name,
        color: row.color,
        permissions: permissions.to_string(),
        highlighted: row.highlighted,
        collection_limit: row.collection_limit,
    })
}

/// `REST::AccountSerializer` of one account, `moved` included.
pub async fn render_account(state: &AppState, account: &Account) -> ApiAccount {
    let mut api_account = account_from_db(&state.urls, account);
    api_account.emojis = fetch_account_emojis(state, account).await;
    api_account.set_roles(fetch_account_roles(state, account.id).await);
    apply_account_stats(state, &mut api_account, account.id).await;
    api_account.email_subscriptions = crate::email::subscriptions::serialized(state, account).await;
    if state.instance.translation.configured() {
        api_account.detected_language = crate::i18n::language_detection::of_profile(&api_account);
    }
    if let Some(moved_account_id) = account.moved_to_account_id {
        if let Ok(Some(moved)) = sqlx::query_as!(
            Account,
            "SELECT
             id, username, domain, public_key, created_at, updated_at, note, display_name, uri,
             url, avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
             header_file_name, header_content_type, header_file_size, header_updated_at,
             avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
             outbox_url, shared_inbox_url, followers_url, protocol, memorial,
             moved_to_account_id, featured_collection_url, fields, actor_type, discoverable,
             also_known_as, silenced_at, suspended_at, hide_collections,
             avatar_storage_schema_version, header_storage_schema_version, suspension_origin,
             sensitized_at, trendable, reviewed_at, requested_review_at, indexable,
             attribution_domains, following_url, id_scheme, feature_approval_policy,
             avatar_description, header_description, show_media, show_media_replies,
             show_featured, collections_url, requested_deletion_at
             FROM accounts WHERE id = $1 LIMIT 1",
            moved_account_id,
        )
        .fetch_optional(&state.db)
        .await
        {
            let mut moved_api = account_from_db(&state.urls, &moved);
            moved_api.emojis = fetch_account_emojis(state, &moved).await;
            moved_api.set_roles(fetch_account_roles(state, moved.id).await);
            apply_account_stats(state, &mut moved_api, moved.id).await;
            api_account.moved = Some(Box::new(moved_api));
        }
    }
    api_account
}

// ── Tag / mention fetchers ─────────────────────────────────────────────────

/// `Account#emojifiable_text`: the note, the display name, and each field's
/// name and value.
pub(crate) fn emojifiable_text(a: &Account) -> String {
    let mut parts = vec![a.note.clone(), a.display_name.clone()];
    if let Some(fields) = a.fields.as_ref().and_then(|f| f.as_array()) {
        parts.extend(
            fields
                .iter()
                .filter_map(|f| f["name"].as_str().map(str::to_owned)),
        );
        parts.extend(
            fields
                .iter()
                .filter_map(|f| f["value"].as_str().map(str::to_owned)),
        );
    }
    parts.join(" ")
}

/// `Account#emojis`: `CustomEmoji.from_text(emojifiable_text, domain)`.
pub async fn fetch_account_emojis(
    state: &AppState,
    a: &Account,
) -> Vec<crate::entities::types::CustomEmoji> {
    batch_account_emojis(state, std::slice::from_ref(a))
        .await
        .remove(&a.id)
        .unwrap_or_default()
}

/// [`fetch_account_emojis`] for many accounts in one query.
pub async fn batch_account_emojis(
    state: &AppState,
    accounts: &[Account],
) -> std::collections::HashMap<i64, Vec<crate::entities::types::CustomEmoji>> {
    let texts: Vec<(i64, Option<String>, String)> = accounts
        .iter()
        .map(|a| (a.id, a.domain.clone(), emojifiable_text(a)))
        .collect();
    crate::entities::convert::emojis_from_texts(state, &texts).await
}

/// Batch-fetch role badges for a set of accounts. Only local accounts (domain IS NULL)
/// can have roles. Returns a map of account_id → role list (empty for non-admin/moderator).
pub async fn batch_account_roles(
    state: &AppState,
    accounts: &[Account],
) -> std::collections::HashMap<i64, Vec<crate::entities::types::AccountRole>> {
    let local_ids: Vec<i64> = accounts
        .iter()
        .filter(|a| a.domain.is_none())
        .map(|a| a.id)
        .collect();
    if local_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    sqlx::query!(
        // Only highlighted roles are exposed publicly, matching Mastodon's
        // AccountSerializer#roles (`filter(&:highlighted?)`).
        r#"SELECT u.account_id, ur.id AS "role_id!", ur.name AS "role_name!", ur.color AS "role_color!"
           FROM users u
           JOIN user_roles ur ON ur.id = u.role_id
           WHERE u.account_id = ANY($1::bigint[]) AND ur.highlighted"#,
        &local_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        let roles = vec![crate::entities::types::AccountRole {
            id: r.role_id.to_string(),
            name: r.role_name,
            color: r.role_color,
        }];
        (r.account_id, roles)
    })
    .collect()
}

/// An account's `account_stats` row, as `REST::AccountSerializer` gives it.
#[derive(Debug, Clone, Copy)]
pub struct AccountStats {
    pub statuses_count: i64,
    pub following_count: i64,
    pub followers_count: i64,
    /// When it last posted anything but a direct message; `None` if never.
    pub last_status_at: Option<chrono::NaiveDateTime>,
}

impl AccountStats {
    /// Put these on an account entity. `last_status_at` is a date alone, as
    /// `AccountSerializer#last_status_at` writes it.
    pub fn apply(&self, api: &mut crate::entities::types::Account) {
        api.statuses_count = self.statuses_count;
        api.following_count = self.following_count;
        api.followers_count = self.followers_count;
        api.last_status_at = self
            .last_status_at
            .map(|at| at.format("%Y-%m-%d").to_string());
    }
}

/// Batch-fetch `account_stats` for the given account ids, by account id.
/// Accounts with no stats row are absent from the map: their counts are 0
/// and they have never posted.
pub async fn batch_account_stats(
    state: &AppState,
    account_ids: &[i64],
) -> std::collections::HashMap<i64, AccountStats> {
    if account_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    sqlx::query!(
        "SELECT account_id, statuses_count, following_count, followers_count, last_status_at
         FROM account_stats WHERE account_id = ANY($1::bigint[])",
        account_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        (
            r.account_id,
            AccountStats {
                statuses_count: r.statuses_count,
                following_count: r.following_count,
                followers_count: r.followers_count,
                last_status_at: r.last_status_at,
            },
        )
    })
    .collect()
}

/// [`batch_account_stats`] and [`batch_noindex`] in one query, for what
/// renders many accounts.
pub async fn batch_account_extras(
    state: &AppState,
    account_ids: &[i64],
) -> (
    std::collections::HashMap<i64, AccountStats>,
    std::collections::HashMap<i64, bool>,
) {
    let mut stats = std::collections::HashMap::new();
    let mut noindex = std::collections::HashMap::new();
    if account_ids.is_empty() {
        return (stats, noindex);
    }
    let rows = sqlx::query!(
        r#"SELECT ids.id AS "id!", st.id IS NOT NULL AS "counted!",
                  COALESCE(st.statuses_count, 0) AS "statuses_count!",
                  COALESCE(st.following_count, 0) AS "following_count!",
                  COALESCE(st.followers_count, 0) AS "followers_count!",
                  st.last_status_at AS "last_status_at?",
                  u.id IS NOT NULL AS "member!", u.settings AS "settings?"
           FROM (SELECT DISTINCT unnest($1::bigint[]) AS id) ids
           LEFT JOIN account_stats st ON st.account_id = ids.id
           LEFT JOIN users u ON u.account_id = ids.id"#,
        account_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    // `Setting.noindex`, which only a member's own setting falls back on.
    let site_default =
        rows.iter().any(|r| r.member) && crate::settings::boolean(state, "noindex").await;
    for r in rows {
        if r.member {
            noindex.insert(
                r.id,
                crate::accounts::user_setting_bool(r.settings.as_deref(), "noindex", site_default),
            );
        }
        if r.counted {
            stats.insert(
                r.id,
                AccountStats {
                    statuses_count: r.statuses_count,
                    following_count: r.following_count,
                    followers_count: r.followers_count,
                    last_status_at: r.last_status_at,
                },
            );
        }
    }
    (stats, noindex)
}

/// `Account#user_prefers_noindex?` for each local account among `account_ids`:
/// the user's `noindex` setting, or `Setting.noindex` when they never chose.
pub async fn batch_noindex(
    state: &AppState,
    account_ids: &[i64],
) -> std::collections::HashMap<i64, bool> {
    if account_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    // `Setting.noindex` comes along with the users, as an array so that a
    // missing row (the default) and a stored null can be told apart.
    let rows = sqlx::query!(
        r#"SELECT u.account_id, u.settings,
                  (SELECT ARRAY[s.value] FROM settings s WHERE s.var = 'noindex') AS "site_noindex: Vec<Option<String>>"
           FROM users u WHERE u.account_id = ANY($1::bigint[])"#,
        account_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    let Some(first) = rows.first() else {
        return std::collections::HashMap::new();
    };
    let stored = first
        .site_noindex
        .as_ref()
        .map(|values| values.first().cloned().flatten());
    let site_default = crate::settings::boolean_from_stored("noindex", stored);
    rows.into_iter()
        .map(|r| {
            (
                r.account_id,
                crate::accounts::user_setting_bool(r.settings.as_deref(), "noindex", site_default),
            )
        })
        .collect()
}

/// Convert a slice of DB accounts to API accounts with profile emojis and roles populated.
/// [`batch_accounts_to_api`] for one account.
pub async fn account_to_api(
    state: &AppState,
    account: &Account,
) -> crate::entities::types::Account {
    batch_accounts_to_api(state, std::slice::from_ref(account))
        .await
        .pop()
        .unwrap_or_else(|| crate::entities::convert::account_from_db(&state.urls, account))
}

pub async fn batch_accounts_to_api(
    state: &AppState,
    accounts: &[Account],
) -> Vec<crate::entities::types::Account> {
    let emojis_map = batch_account_emojis(state, accounts).await;
    let roles_map = batch_account_roles(state, accounts).await;
    let ids: Vec<i64> = accounts.iter().map(|a| a.id).collect();
    let (stats_map, noindex_map) = batch_account_extras(state, &ids).await;
    // `AccountSerializer#email_subscriptions`, while the feature is enabled.
    let email_subscriptions = if crate::email::subscriptions::enabled(state).await {
        let local: Vec<i64> = accounts
            .iter()
            .filter(|a| a.domain.is_none())
            .map(|a| a.id)
            .collect();
        Some(crate::email::subscriptions::offering(state, &local).await)
    } else {
        None
    };
    let mut api_accounts: Vec<crate::entities::types::Account> = accounts
        .iter()
        .map(|a| {
            let mut api = crate::entities::convert::account_from_db(&state.urls, a);
            api.emojis = emojis_map.get(&a.id).cloned().unwrap_or_default();
            api.set_roles(roles_map.get(&a.id).cloned().unwrap_or_default());
            api.email_subscriptions = email_subscriptions
                .as_ref()
                .map(|offering| offering.contains(&a.id));
            if let Some(&noindex) = noindex_map.get(&a.id) {
                api.noindex = Some(noindex);
            }
            if let Some(stats) = stats_map.get(&a.id) {
                stats.apply(&mut api);
            }
            api
        })
        .collect();
    crate::entities::formatting::link_profile_mentions(state, api_accounts.iter_mut()).await;
    api_accounts
}

/// Populate an account entity's counts and `last_status_at` from the
/// `account_stats` table.
pub async fn apply_account_stats(
    state: &AppState,
    api: &mut crate::entities::types::Account,
    account_id: i64,
) {
    if let Some(stats) = batch_account_stats(state, &[account_id])
        .await
        .get(&account_id)
    {
        stats.apply(api);
    }
    if let Some(&noindex) = batch_noindex(state, &[account_id]).await.get(&account_id) {
        api.noindex = Some(noindex);
    }
    crate::entities::formatting::link_profile_mentions(state, std::iter::once(api)).await;
}
