//! Mastodon's `AccountSuggestions`: whom to suggest following, from
//! `config/settings`'s `bootstrap_timeline_accounts` (`featured`), from the
//! accounts followed by those one follows (`friends_of_friends`), and from the
//! server's most followed and most interacted-with accounts
//! (`global_follow_recommendations`, which the daily
//! `Scheduler::FollowRecommendationsScheduler` refreshes).
//! With the `fasp` feature on, the accounts a FASP recommended to the viewer
//! (`fasp`) join them. `SimilarProfilesSource` needs Elasticsearch, which
//! eunha does not have.
//!
//! With eunha's `local_suggestions_only` setting on, the sources that pick
//! accounts by themselves (all but `featured`, whose accounts an administrator
//! named) suggest only local accounts (divergences.toml,
//! `local-suggestions-only`). Those sources also leave out accounts with
//! nothing to read, posts addressed to someone aside
//! (`empty-accounts-not-suggested`). The most interacted-with accounts are
//! those the most people interacted with (`interactions-counted-by-person`).
//!
//! Mastodon: app/models/account_suggestions.rb, app/models/account_suggestions/
//! Mastodon: app/workers/scheduler/follow_recommendations_scheduler.rb

use std::collections::HashMap;

use crate::state::AppState;

/// `AccountSuggestions::BATCH_SIZE`: how many each source gives.
const BATCH_SIZE: i64 = 40;

/// The setting that names the `featured` accounts.
const FEATURED_SETTING: &str = "bootstrap_timeline_accounts";

/// How long a viewer's suggestions keep their order, as Mastodon caches the
/// shuffled list for fifteen minutes.
const ORDER_KEPT_FOR: i64 = 15 * 60;

/// `AccountSuggestions::Source#base_account_scope`, as SQL over `accounts a`
/// for the viewer `$1`: searchable, discoverable, not limited or a memorial,
/// not followed or requested, not blocked or muted either way, not from a
/// domain the viewer blocked, not the viewer, not dismissed.
const BASE_SCOPE: &str = r#"
    a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
    AND a.moved_to_account_id IS NULL
    AND (a.domain IS NOT NULL OR EXISTS (
          SELECT 1 FROM users u WHERE u.account_id = a.id
            AND u.approved AND u.confirmed_at IS NOT NULL))
    AND a.discoverable AND a.silenced_at IS NULL AND NOT a.memorial
    AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.target_account_id = a.id AND f.account_id = $1)
    AND NOT EXISTS (SELECT 1 FROM follow_requests f WHERE f.target_account_id = a.id AND f.account_id = $1)
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.account_id = $1 AND b.target_account_id = a.id)
                                            OR (b.account_id = a.id AND b.target_account_id = $1))
    AND NOT EXISTS (SELECT 1 FROM mutes m WHERE m.account_id = $1 AND m.target_account_id = a.id)
    AND (a.domain IS NULL OR a.domain NOT IN (
          SELECT domain FROM account_domain_blocks WHERE account_id = $1))
    AND a.id <> $1
    AND NOT EXISTS (SELECT 1 FROM follow_recommendation_mutes r
                    WHERE r.target_account_id = a.id AND r.account_id = $1)"#;

/// Whether an account has something to read, as SQL over `accounts a`: a post
/// of its own that anyone can see, not a boost, and not addressed to someone,
/// as a reply is and a post that opens with a mention of someone else
/// (`crate::statuses::leading_mention`). A reply to itself does not count either: the
/// post it continues does, unless that one is addressed to someone too.
/// [`get_directory`] asks the same with `has_posts`.
///
/// This server may have only a few of another server's account's posts, and
/// those it has are likely the ones that mention someone here. Its own
/// server's count speaks for it until all of them are here, or 20, which is
/// as many as its outbox is read for when someone here first follows it
/// (divergences.toml, `empty-accounts-not-suggested`).
///
/// [`get_directory`]: crate::api::mastodon::accounts::get_directory
const HAS_POSTS: &str = r#"(
    EXISTS (SELECT 1 FROM statuses p
            WHERE p.account_id = a.id AND p.deleted_at IS NULL
              AND p.visibility IN (0, 1) AND p.reblog_of_id IS NULL
              AND NOT p.reply
              AND NOT (eunha.opens_with_mention(left(p.text, 2048), a.domain IS NULL)
                       AND EXISTS (SELECT 1 FROM mentions pm
                                   WHERE pm.status_id = p.id AND NOT pm.silent
                                     AND pm.account_id <> a.id)))
    OR (a.domain IS NOT NULL AND EXISTS (
            SELECT 1 FROM account_stats e
            WHERE e.account_id = a.id
              AND LEAST(e.statuses_count, 20) > (
                    SELECT count(*) FROM (
                      SELECT 1 FROM statuses p
                      WHERE p.account_id = a.id AND p.deleted_at IS NULL
                        AND p.visibility IN (0, 1, 2)
                      LIMIT 20) known))))"#;

/// Whether a moderator has left an account in suggestions, as SQL over
/// `accounts a`. Mastodon asks this of the server's recommendations alone;
/// here every source but `featured` does (divergences.toml,
/// `suppressed-from-every-source`).
const NOT_SUPPRESSED: &str = "NOT EXISTS (
    SELECT 1 FROM follow_recommendation_suppressions x WHERE x.account_id = a.id)";

/// eunha's `local_suggestions_only`, as SQL over `accounts a`: with `$local`
/// true, only local accounts.
fn local_clause(local: &str) -> String {
    format!("(NOT {local} OR a.domain IS NULL)")
}

/// The account one entry of `bootstrap_timeline_accounts` names, `username` or
/// `username@domain`: both in lower case, the domain empty for a local one.
fn named(state: &AppState, entry: &str) -> Option<(String, String)> {
    let entry = entry.trim().trim_start_matches('@');
    let (username, domain) = match entry.split_once('@') {
        Some((u, d)) => (u, Some(d)),
        None => (entry, None),
    };
    if username.trim().is_empty() {
        return None;
    }
    // `TagManager#local_domain?`.
    let domain = domain.filter(|d| {
        !d.eq_ignore_ascii_case(&state.instance.local_domain)
            && !state
                .instance
                .aliases
                .iter()
                .any(|a| a.eq_ignore_ascii_case(d))
    });
    Some((
        username.to_lowercase(),
        domain.map(str::to_lowercase).unwrap_or_default(),
    ))
}

/// Whether `bootstrap_timeline_accounts` names an account.
pub async fn is_featured(state: &AppState, username: &str, domain: Option<&str>) -> bool {
    let account = (
        username.to_lowercase(),
        domain.map(str::to_lowercase).unwrap_or_default(),
    );
    crate::settings::string(state, FEATURED_SETTING)
        .await
        .split(',')
        .any(|entry| named(state, entry).as_ref() == Some(&account))
}

/// Names an account in `bootstrap_timeline_accounts`, or takes it out, leaving
/// the others as they were written.
pub async fn set_featured(
    state: &AppState,
    username: &str,
    domain: Option<&str>,
    featured: bool,
) -> anyhow::Result<()> {
    let account = (
        username.to_lowercase(),
        domain.map(str::to_lowercase).unwrap_or_default(),
    );
    let mut tx = state.db.begin().await?;
    // Read from the table and locked, so that two at once both count.
    let stored: Option<Option<String>> =
        sqlx::query_scalar("SELECT value FROM settings WHERE var = $1 FOR UPDATE")
            .bind(FEATURED_SETTING)
            .fetch_optional(&mut *tx)
            .await?;
    let setting = crate::settings::from_stored(FEATURED_SETTING, stored);
    let mut entries: Vec<String> = setting
        .as_str()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty() && named(state, entry).as_ref() != Some(&account))
        .map(str::to_owned)
        .collect();
    if featured {
        entries.push(match domain {
            Some(domain) => format!("{username}@{domain}"),
            None => username.to_owned(),
        });
    }
    crate::settings::set_in(&mut *tx, FEATURED_SETTING, entries.join(",").into()).await?;
    tx.commit().await?;
    crate::settings::changed(state).await;
    Ok(())
}

/// `AccountSuggestions::SettingSource`: the accounts the setting names, as
/// `username` or `username@domain`.
async fn featured(state: &AppState, viewer: i64) -> anyhow::Result<Vec<i64>> {
    let setting = crate::settings::string(state, FEATURED_SETTING).await;
    let (usernames, domains): (Vec<String>, Vec<String>) = setting
        .split(',')
        .filter_map(|entry| named(state, entry))
        .unzip();
    if usernames.is_empty() {
        return Ok(vec![]);
    }
    let sql = format!(
        "SELECT a.id FROM accounts a
         JOIN unnest($2::text[], $3::text[]) AS wanted(username, domain)
           ON lower(a.username) = wanted.username
          AND COALESCE(lower(a.domain), '') = wanted.domain
         WHERE {BASE_SCOPE}
         LIMIT $4"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(viewer)
        .bind(&usernames)
        .bind(&domains)
        .bind(BATCH_SIZE)
        .fetch_all(&state.db)
        .await?)
}

/// `AccountSuggestions::FriendsOfFriendsSource#source_query`.
async fn friends_of_friends(
    state: &AppState,
    viewer: i64,
    local_only: bool,
) -> anyhow::Result<Vec<i64>> {
    let local = local_clause("$3");
    let sql = format!(
        r#"WITH first_degree AS (
             SELECT target_account_id FROM follows
             JOIN accounts AS target_accounts ON follows.target_account_id = target_accounts.id
             WHERE account_id = $1 AND NOT target_accounts.hide_collections
           )
           SELECT a.id
           FROM accounts a
           JOIN follows ON follows.target_account_id = a.id
           JOIN account_stats ON account_stats.account_id = a.id
           LEFT OUTER JOIN follow_recommendation_mutes
             ON follow_recommendation_mutes.target_account_id = a.id
            AND follow_recommendation_mutes.account_id = $1
           WHERE follows.account_id IN (SELECT * FROM first_degree)
             AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.target_account_id = follows.target_account_id AND b.account_id = $1)
             AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.target_account_id = $1 AND b.account_id = follows.target_account_id)
             AND NOT EXISTS (SELECT 1 FROM mutes m WHERE m.target_account_id = follows.target_account_id AND m.account_id = $1)
             AND (a.domain IS NULL OR NOT EXISTS (SELECT 1 FROM account_domain_blocks b WHERE b.account_id = $1 AND b.domain = a.domain))
             AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.target_account_id = follows.target_account_id AND f.account_id = $1)
             AND NOT EXISTS (SELECT 1 FROM follow_requests f WHERE f.target_account_id = follows.target_account_id AND f.account_id = $1)
             AND follows.target_account_id <> $1
             AND a.discoverable
             AND a.suspended_at IS NULL
             AND a.silenced_at IS NULL
             AND a.moved_to_account_id IS NULL
             AND a.memorial = FALSE
             AND follow_recommendation_mutes.target_account_id IS NULL
             AND {local}
             AND {NOT_SUPPRESSED}
             AND {HAS_POSTS}
           GROUP BY a.id, account_stats.id
           ORDER BY COUNT(*) DESC, account_stats.followers_count ASC
           LIMIT $2"#
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(viewer)
        .bind(BATCH_SIZE)
        .bind(local_only)
        .fetch_all(&state.db)
        .await?)
}

/// `AccountSuggestions::GlobalSource`: the recommendations, those whose
/// accounts mostly post in the viewer's language first, by rank, with their
/// reasons.
async fn global(
    state: &AppState,
    viewer: i64,
    locale: &str,
    local_only: bool,
) -> anyhow::Result<Vec<(i64, Vec<String>)>> {
    let local = local_clause("$4");
    let sql = format!(
        "SELECT g.account_id, g.reason FROM global_follow_recommendations g
         JOIN account_summaries s ON s.account_id = g.account_id
         JOIN accounts a ON a.id = g.account_id
         WHERE {NOT_SUPPRESSED}
           AND {BASE_SCOPE}
           AND {local}
           AND {HAS_POSTS}
         ORDER BY (s.language IS NOT DISTINCT FROM $2) DESC, g.rank DESC
         LIMIT $3"
    );
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(viewer)
        .bind(locale)
        .bind(BATCH_SIZE)
        .bind(local_only)
        .fetch_all(&state.db)
        .await?)
}

/// `AccountSuggestions::FaspSource`: the accounts providers recommended to
/// the viewer, while the `fasp` feature is on.
async fn fasp(state: &AppState, viewer: i64, local_only: bool) -> anyhow::Result<Vec<i64>> {
    if !crate::fasp::enabled(state) {
        return Ok(vec![]);
    }
    let local = local_clause("$3");
    let sql = format!(
        "SELECT a.id FROM accounts a
         WHERE a.id IN (SELECT r.recommended_account_id FROM fasp_follow_recommendations r
                         WHERE r.requesting_account_id = $1)
           AND {NOT_SUPPRESSED}
           AND {BASE_SCOPE}
           AND {local}
           AND {HAS_POSTS}
         LIMIT $2"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(viewer)
        .bind(BATCH_SIZE)
        .bind(local_only)
        .fetch_all(&state.db)
        .await?)
}

/// A shuffle that keeps its order for a viewer for [`ORDER_KEPT_FOR`]
/// seconds, so paging through suggestions sees one list, as Mastodon's cached
/// one is.
fn shuffle<T>(items: &mut [T], viewer: i64) {
    use rand::{seq::SliceRandom, SeedableRng};
    let window = chrono::Utc::now().timestamp() / ORDER_KEPT_FOR;
    let seed = (viewer as u64) ^ (window as u64).rotate_left(32);
    let mut rng = rand::rngs::StdRng::seed_from_u64(seed);
    items.shuffle(&mut rng);
}

/// `AccountSuggestions#get(limit, offset)`: each account with the sources
/// that suggested it.
pub async fn get(
    state: &AppState,
    viewer: i64,
    limit: usize,
    offset: usize,
) -> anyhow::Result<Vec<(i64, Vec<String>)>> {
    // `I18n.locale`, the user's own, as the content locale.
    let locale = sqlx::query_scalar!("SELECT locale FROM users WHERE account_id = $1", viewer)
        .fetch_optional(&state.db)
        .await?
        .flatten()
        .filter(|l| !l.is_empty())
        .unwrap_or_else(|| state.instance.default_locale().to_owned());
    let locale = locale
        .split(['_', '-'])
        .next()
        .unwrap_or_default()
        .to_owned();

    let local_only = crate::settings::boolean(state, "local_suggestions_only").await;

    let mut order: Vec<i64> = vec![];
    let mut sources: HashMap<i64, Vec<String>> = HashMap::new();
    let mut add = |id: i64, source: String| {
        let entry = sources.entry(id).or_insert_with(|| {
            order.push(id);
            vec![]
        });
        if !entry.contains(&source) {
            entry.push(source);
        }
    };
    for id in featured(state, viewer).await? {
        add(id, "featured".into());
    }
    for id in friends_of_friends(state, viewer, local_only).await? {
        add(id, "friends_of_friends".into());
    }
    for (id, reasons) in global(state, viewer, &locale, local_only).await? {
        for reason in reasons {
            add(id, reason);
        }
    }
    for id in fasp(state, viewer, local_only).await? {
        add(id, "fasp".into());
    }
    let mut all: Vec<(i64, Vec<String>)> = order
        .into_iter()
        .map(|id| {
            let found = sources.remove(&id).unwrap_or_default();
            (id, found)
        })
        .collect();
    shuffle(&mut all, viewer);
    // Those named come first, where a list of three shows them
    // (divergences.toml, `promoted-accounts`). The sort is stable, so the rest
    // stay shuffled.
    all.sort_by_key(|(_, sources)| !sources.iter().any(|s| s == "featured"));
    Ok(all.into_iter().skip(offset).take(limit).collect())
}

/// `REST::SuggestionSerializer::LEGACY_SOURCE_TYPE_MAP` of the first source.
pub fn legacy_source(sources: &[String]) -> Option<&'static str> {
    match sources.first().map(String::as_str) {
        Some("featured") => Some("staff"),
        Some("most_followed" | "most_interactions") => Some("global"),
        Some("similar_to_recently_followed" | "friends_of_friends") => Some("past_interactions"),
        _ => None,
    }
}

/// `AccountSummary.refresh`: each discoverable, unlocked, unrestricted
/// account's most common language and sensitivity over its latest posts.
pub async fn refresh_account_summaries(state: &AppState) -> anyhow::Result<()> {
    // Delete any record that is ineligible.
    sqlx::query!(
        r#"DELETE FROM account_summaries s USING accounts a
           WHERE a.id = s.account_id
             AND NOT (a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
                      AND a.silenced_at IS NULL AND a.moved_to_account_id IS NULL
                      AND a.discoverable AND NOT a.locked)"#
    )
    .execute(&state.db)
    .await?;
    // Unless the table is empty, only the accounts that posted this week.
    let populated =
        sqlx::query_scalar!(r#"SELECT EXISTS (SELECT 1 FROM account_summaries) AS "e!""#)
            .fetch_one(&state.db)
            .await?;
    sqlx::query!(
        r#"INSERT INTO account_summaries (account_id, language, sensitive)
           SELECT accounts.id AS account_id,
                  mode() WITHIN GROUP (ORDER BY language ASC) AS language,
                  mode() WITHIN GROUP (ORDER BY sensitive ASC) AS sensitive
           FROM accounts
           CROSS JOIN LATERAL (
             SELECT s.language, s.sensitive FROM (
               SELECT statuses.language, statuses.sensitive, statuses.reblog_of_id
               FROM statuses
               WHERE statuses.account_id = accounts.id AND statuses.deleted_at IS NULL
               ORDER BY statuses.id DESC LIMIT 1000
             ) s
             WHERE s.reblog_of_id IS NULL
             LIMIT 20
           ) t0
           WHERE accounts.suspended_at IS NULL AND accounts.requested_deletion_at IS NULL
             AND accounts.silenced_at IS NULL AND accounts.moved_to_account_id IS NULL
             AND accounts.discoverable AND NOT accounts.locked
             AND (NOT $1 OR EXISTS (
                   SELECT 1 FROM account_stats st WHERE st.account_id = accounts.id
                     AND st.last_status_at >= now() - interval '1 week'))
           GROUP BY accounts.id
           ON CONFLICT (account_id) DO UPDATE
             SET language = EXCLUDED.language, sensitive = EXCLUDED.sensitive"#,
        populated,
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

/// `FollowRecommendation.refresh`: the accounts most followed by recently
/// active users, and those whose posts this month the most people boosted or
/// favourited, leaving out sensitive and suppressed ones. Mastodon adds up the
/// boosts and favourites instead, whoever they are from
/// (`interactions-counted-by-person`).
pub async fn refresh_follow_recommendations(state: &AppState) -> anyhow::Result<()> {
    let mut tx = state.db.begin().await?;
    sqlx::query!("UPDATE global_follow_recommendations SET stale = true")
        .execute(&mut *tx)
        .await?;
    sqlx::query!(
        r#"INSERT INTO global_follow_recommendations (account_id, rank, reason)
           SELECT account_id, sum(rank) AS rank, array_agg(reason) AS reason
           FROM (
             SELECT account_summaries.account_id AS account_id,
                    count(follows.id) / (1.0 + count(follows.id)) AS rank,
                    'most_followed' AS reason
             FROM follows
             INNER JOIN account_summaries ON account_summaries.account_id = follows.target_account_id
             INNER JOIN users ON users.account_id = follows.account_id
             WHERE users.current_sign_in_at >= (now() - interval '30 days')
               AND account_summaries.sensitive = 'f'
               AND NOT EXISTS (SELECT 1 FROM follow_recommendation_suppressions
                               WHERE follow_recommendation_suppressions.account_id = follows.target_account_id)
             GROUP BY account_summaries.account_id
             HAVING count(follows.id) >= 5
             UNION ALL
             SELECT account_summaries.account_id AS account_id,
                    count(DISTINCT interactions.by_account_id)
                      / (1.0 + count(DISTINCT interactions.by_account_id)) AS rank,
                    'most_interactions' AS reason
             FROM (
               SELECT statuses.account_id, favourites.account_id AS by_account_id
               FROM favourites
               INNER JOIN statuses ON statuses.id = favourites.status_id
               WHERE statuses.id >= ((date_part('epoch', now() - interval '30 days') * 1000)::bigint << 16)
               UNION ALL
               SELECT statuses.account_id, reblogs.account_id AS by_account_id
               FROM statuses reblogs
               INNER JOIN statuses ON statuses.id = reblogs.reblog_of_id
               WHERE statuses.id >= ((date_part('epoch', now() - interval '30 days') * 1000)::bigint << 16)
                 AND reblogs.deleted_at IS NULL
             ) interactions
             INNER JOIN account_summaries ON account_summaries.account_id = interactions.account_id
             WHERE interactions.by_account_id <> interactions.account_id
               AND account_summaries.sensitive = 'f'
               AND NOT EXISTS (SELECT 1 FROM follow_recommendation_suppressions
                               WHERE follow_recommendation_suppressions.account_id = interactions.account_id)
             GROUP BY account_summaries.account_id
             HAVING count(DISTINCT interactions.by_account_id) >= 5
           ) t0
           GROUP BY account_id
           ORDER BY rank DESC
           ON CONFLICT (account_id) DO UPDATE
             SET rank = EXCLUDED.rank, reason = EXCLUDED.reason, stale = 'f'"#
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!("DELETE FROM global_follow_recommendations WHERE stale")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// `Scheduler::FollowRecommendationsScheduler#perform`.
pub async fn refresh(state: &AppState) -> anyhow::Result<()> {
    refresh_account_summaries(state).await?;
    refresh_follow_recommendations(state).await
}
