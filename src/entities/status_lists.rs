//! A list of posts as its reader sees them, in a handful of queries however
//! long it is.
//!
//! Mastodon: app/presenters/status_relationships_presenter.rb

use crate::{
    db::{
        lookup,
        models::{Account, Status as DbStatus},
    },
    entities::{
        accounts::{batch_account_emojis, batch_account_roles},
        convert::status_from_db,
        statuses::{
            batch_reblog_data, batch_status_emojis, batch_status_media, batch_status_parts,
            hydrate_status_stats, StatusParts,
        },
        types::Status,
    },
    error::AppResult,
    state::AppState,
};

// ── Helpers ────────────────────────────────────────────────────────────────

/// Apply active custom filters for the viewer against a list of statuses.
/// `CustomFilter.apply_cached_filters` over `StatusRelationshipsPresenter`'s
/// statuses: for each post, the viewer's unexpired filters that match its
/// `proper` (keywords against `searchable_text`, or the post or what it
/// boosts named by the filter), as `FilterResult`s, keyed by the post's id and,
/// for a boost, by the boosted post's id too.
///
/// Every filter applies whatever its context, and none removes anything: the
/// client reads `filter.context` and `filter_action` and decides, as
/// Mastodon leaves it to.
pub async fn compute_filter_results(
    db: &sqlx::PgPool,
    viewer_id: i64,
    statuses: &[DbStatus],
) -> std::collections::HashMap<i64, serde_json::Value> {
    let mut result = std::collections::HashMap::new();
    let proper_ids: Vec<i64> = statuses
        .iter()
        .map(|s| s.reblog_of_id.unwrap_or(s.id))
        .collect();
    let mut all_ids: Vec<i64> = statuses.iter().map(|s| s.id).collect();
    all_ids.extend(&proper_ids);
    // The viewer's unexpired filters, each with its keywords and whichever
    // of these statuses it names, in one query.
    let Ok(filters) = sqlx::query!(
        r#"SELECT cf.id, cf.phrase AS title, cf.context, cf.expires_at,
                  CASE cf.action WHEN 1 THEN 'hide' WHEN 2 THEN 'blur' ELSE 'warn' END AS "filter_action!",
                  ARRAY(SELECT k.keyword FROM custom_filter_keywords k
                        WHERE k.custom_filter_id = cf.id ORDER BY k.id) AS "keywords!",
                  ARRAY(SELECT k.whole_word FROM custom_filter_keywords k
                        WHERE k.custom_filter_id = cf.id ORDER BY k.id) AS "whole_words!",
                  ARRAY(SELECT fs.status_id FROM custom_filter_statuses fs
                        WHERE fs.custom_filter_id = cf.id AND fs.status_id = ANY($2)) AS "status_ids!"
           FROM custom_filters cf
           WHERE cf.account_id = $1 AND (cf.expires_at IS NULL OR cf.expires_at > now())"#,
        viewer_id,
        &all_ids,
    )
    .fetch_all(db)
    .await
    else {
        return result;
    };
    if filters.is_empty() {
        return result;
    }

    // `CustomFilterKeyword#to_regex`, unioned per filter.
    let mut regexes: std::collections::HashMap<i64, std::sync::Arc<regex::Regex>> =
        Default::default();
    for f in &filters {
        let exprs: Vec<String> = f
            .keywords
            .iter()
            .zip(&f.whole_words)
            .map(|(keyword, &whole_word)| {
                let escaped = regex::escape(keyword);
                let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
                if whole_word {
                    format!(
                        "{}{}{}",
                        if word(keyword.chars().next()) {
                            r"\b"
                        } else {
                            ""
                        },
                        escaped,
                        if word(keyword.chars().last()) {
                            r"\b"
                        } else {
                            ""
                        },
                    )
                } else {
                    escaped
                }
            })
            .collect();
        if exprs.is_empty() {
            continue;
        }
        if let Some(re) = keyword_regex(&format!("(?i){}", exprs.join("|"))) {
            regexes.insert(f.id, re);
        }
    }
    let filtered_statuses: std::collections::HashSet<(i64, i64)> = filters
        .iter()
        .flat_map(|f| f.status_ids.iter().map(move |&sid| (f.id, sid)))
        .collect();

    // `Status#searchable_text`: content warning, plain text, poll options and
    // media descriptions of the proper post.
    let texts: std::collections::HashMap<i64, String> = if regexes.is_empty() {
        Default::default()
    } else {
        sqlx::query!(
        r#"SELECT s.id AS "id!", s.spoiler_text AS "spoiler_text!", s.text AS "text!", (s.local OR a.domain IS NULL) AS "local!",
                  COALESCE((SELECT string_agg(o, E'\n\n') FROM unnest(p.options) o), '') AS "poll!",
                  COALESCE((SELECT string_agg(m.description, E'\n\n'
                                              ORDER BY array_position(s.ordered_media_attachment_ids, m.id), m.id)
                            FROM media_attachments m
                            WHERE m.status_id = s.id AND m.description IS NOT NULL
                              AND (s.ordered_media_attachment_ids IS NULL
                                   OR m.id = ANY(s.ordered_media_attachment_ids))), '') AS "media!"
           FROM statuses s
           JOIN accounts a ON a.id = s.account_id
           LEFT JOIN polls p ON p.id = s.poll_id
           WHERE s.id = ANY($1)"#,
        &proper_ids,
    )
    .fetch_all(db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        let plain = if r.local {
            r.text.clone()
        } else {
            crate::entities::formatting::html_to_plain_text(&r.text)
        };
        let text = [r.spoiler_text, plain, r.poll, r.media]
            .into_iter()
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
        (r.id, text)
    })
    .collect()
    };

    for s in statuses {
        let proper = s.reblog_of_id.unwrap_or(s.id);
        let text = texts.get(&proper).map(String::as_str).unwrap_or("");
        let mut matches = vec![];
        for f in &filters {
            let keyword_matches = regexes
                .get(&f.id)
                .and_then(|re| re.find(text))
                .map(|m| vec![m.as_str().to_owned()]);
            let status_matches: Vec<String> = [Some(s.id), s.reblog_of_id]
                .into_iter()
                .flatten()
                .filter(|id| filtered_statuses.contains(&(f.id, *id)))
                .map(|id| id.to_string())
                .collect();
            if keyword_matches.is_none() && status_matches.is_empty() {
                continue;
            }
            matches.push(serde_json::json!({
                "filter": {
                    "id": f.id.to_string(),
                    "title": f.title,
                    "context": f.context,
                    "expires_at": f.expires_at.map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()),
                    "filter_action": f.filter_action,
                },
                "keyword_matches": keyword_matches,
                "status_matches": if status_matches.is_empty() { serde_json::Value::Null } else { serde_json::json!(status_matches) },
            }));
        }
        if !matches.is_empty() {
            let value = serde_json::Value::Array(matches);
            if let Some(boosted) = s.reblog_of_id {
                result.insert(boosted, value.clone());
            }
            result.insert(s.id, value);
        }
    }
    result
}

/// A filter's keyword regex, compiled once per distinct pattern and kept, as
/// the same filters are read on every page of every timeline. The pattern is
/// the whole key, so a changed keyword is simply another entry; the cache is
/// emptied when it grows past what any set of active filters needs.
pub(crate) fn keyword_regex(pattern: &str) -> Option<std::sync::Arc<regex::Regex>> {
    use std::sync::{Arc, Mutex, OnceLock};
    const CAPACITY: usize = 4096;
    static CACHE: OnceLock<Mutex<std::collections::HashMap<String, Arc<regex::Regex>>>> =
        OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(re) = cache.lock().ok()?.get(pattern) {
        return Some(re.clone());
    }
    let re = Arc::new(regex::Regex::new(pattern).ok()?);
    let mut cache = cache.lock().ok()?;
    if cache.len() >= CAPACITY {
        cache.clear();
    }
    cache.insert(pattern.to_owned(), re.clone());
    Some(re)
}

/// The statuses as the API renders them for `viewer_id`, each with the
/// viewer's matching filters in `filtered`.
pub async fn build_status_list_with_filters(
    state: &AppState,
    statuses: Vec<DbStatus>,
    viewer_id: Option<i64>,
) -> AppResult<Vec<Status>> {
    let filter_results = if let Some(vid) = viewer_id {
        compute_filter_results(&state.db, vid, &statuses).await
    } else {
        std::collections::HashMap::new()
    };

    let mut result = build_status_list(state, statuses, viewer_id).await?;

    for s in &mut result {
        let id: i64 = s.id.parse().unwrap_or(0);
        if let Some(serde_json::Value::Array(arr)) = filter_results.get(&id) {
            s.filtered = Some(arr.clone());
        }
        if let Some(ref mut rb) = s.reblog {
            let rid: i64 = rb.id.parse().unwrap_or(0);
            if let Some(serde_json::Value::Array(arr)) = filter_results.get(&rid) {
                rb.filtered = Some(arr.clone());
            }
        }
    }

    Ok(result)
}

pub(crate) async fn build_status_list(
    state: &AppState,
    statuses: Vec<DbStatus>,
    viewer_id: Option<i64>,
) -> AppResult<Vec<Status>> {
    let mut result = build_status_list_unhydrated(state, &statuses, viewer_id).await?;
    hydrate_status_stats(state, result.iter_mut(), viewer_id).await;
    Ok(result)
}

/// The statuses as the API renders them for `viewer_id`, each with what
/// is its own (media, mentions, tags, emojis, poll, card, application and
/// the viewer's flags), before [`hydrate_status_stats`] adds the counts and
/// quotes. The quoted posts a quote embeds are built here too.
pub async fn build_status_list_unhydrated(
    state: &AppState,
    statuses: &[DbStatus],
    viewer_id: Option<i64>,
) -> AppResult<Vec<Status>> {
    // For reblogs, check viewer context against the original status.
    let effective_ids: Vec<i64> = statuses
        .iter()
        .map(|s| s.reblog_of_id.unwrap_or(s.id))
        .collect();

    let ctxs = if let Some(vid) = viewer_id {
        crate::entities::statuses::batch_viewer_contexts(state, vid, &effective_ids).await?
    } else {
        std::collections::HashMap::new()
    };

    if statuses.is_empty() {
        return Ok(vec![]);
    }

    let account_ids: Vec<i64> = statuses
        .iter()
        .map(|s| s.account_id)
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();
    let accounts = lookup::accounts(&state.db, &account_ids).await?;
    let account_map: std::collections::HashMap<i64, Account> =
        accounts.into_iter().map(|a| (a.id, a)).collect();

    let all_status_ids: Vec<i64> = statuses.iter().map(|s| s.id).collect();
    let media_map = batch_status_media(state, &all_status_ids).await?;
    let reblog_map = batch_reblog_data(state, statuses).await?;
    let reblog_ids: Vec<i64> = reblog_map.values().map(|(rs, _, _)| rs.id).collect();
    let mut enrich_ids = all_status_ids.clone();
    enrich_ids.extend_from_slice(&reblog_ids);
    let StatusParts {
        tags: tags_map,
        mentions: mentions_map,
        polls: polls_map,
        cards: cards_map,
    } = batch_status_parts(state, &enrich_ids, viewer_id).await?;
    let applications_map =
        crate::entities::statuses::fetch_status_applications(state, &enrich_ids, viewer_id).await;
    let all_statuses_for_emoji: Vec<DbStatus> = statuses
        .iter()
        .cloned()
        .chain(reblog_map.values().map(|(rs, _, _)| rs.clone()))
        .collect();
    let emojis_map = batch_status_emojis(state, &all_statuses_for_emoji).await?;

    // Collect all unique accounts (main + reblog) for emoji and role batch-fetch
    let all_accounts_for_emoji: Vec<Account> = {
        let mut seen = std::collections::HashSet::new();
        account_map
            .values()
            .chain(reblog_map.values().map(|(_, ra, _)| ra))
            .filter(|a| seen.insert(a.id))
            .cloned()
            .collect()
    };
    let account_emojis_map = batch_account_emojis(state, &all_accounts_for_emoji).await;
    let account_roles_map = batch_account_roles(state, &all_accounts_for_emoji).await;

    let mut result = Vec::with_capacity(statuses.len());
    for s in statuses {
        // Its account was deleted since the post was read.
        let Some(account) = account_map.get(&s.account_id) else {
            continue;
        };
        let media = media_map.get(&s.id).cloned().unwrap_or_default();
        let reblog = reblog_map.get(&s.id).cloned();
        let effective_id = s.reblog_of_id.unwrap_or(s.id);
        let ctx = ctxs.get(&effective_id).cloned();
        let mentions = mentions_map.get(&s.id).cloned().unwrap_or_default();
        let rb_mentions = reblog
            .as_ref()
            .and_then(|(rs, _, _)| mentions_map.get(&rs.id))
            .cloned()
            .unwrap_or_default();
        let mut api = status_from_db(
            &state.urls,
            s,
            account,
            media,
            reblog,
            ctx,
            &mentions,
            &rb_mentions,
        );
        // A status keeps the attribution it was posted with when read back.
        api.application = applications_map.get(&s.id).cloned();
        api.account.emojis = account_emojis_map
            .get(&account.id)
            .cloned()
            .unwrap_or_default();
        api.account.set_roles(
            account_roles_map
                .get(&account.id)
                .cloned()
                .unwrap_or_default(),
        );
        api.tags = tags_map.get(&s.id).cloned().unwrap_or_default();
        api.mentions = mentions;
        api.emojis = emojis_map.get(&s.id).cloned().unwrap_or_default();
        api.poll = polls_map.get(&s.id).cloned();
        api.card = cards_map.get(&s.id).cloned();
        if let Some(ref mut rb) = api.reblog {
            let rid: i64 = rb.id.parse().unwrap_or(0);
            let rb_id: i64 = rb.account.id.parse().unwrap_or(0);
            rb.account.emojis = account_emojis_map.get(&rb_id).cloned().unwrap_or_default();
            rb.account
                .set_roles(account_roles_map.get(&rb_id).cloned().unwrap_or_default());
            rb.tags = tags_map.get(&rid).cloned().unwrap_or_default();
            rb.mentions = rb_mentions;
            rb.emojis = emojis_map.get(&rid).cloned().unwrap_or_default();
            rb.poll = polls_map.get(&rid).cloned();
            rb.card = cards_map.get(&rid).cloned();
            rb.application = applications_map.get(&rid).cloned();
        }
        result.push(api);
    }
    Ok(result)
}
