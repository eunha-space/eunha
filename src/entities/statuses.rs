//! Status serialization / hydration.
//!
//! Turns database status rows into Mastodon API `Status` entities and batch-
//! hydrates the associated media, reblogs, quotes, polls, tags, mentions,
//! emojis, cards and counters. Split out of `accounts.rs`.
//!
//! Mastodon: app/serializers/rest/status_serializer.rb
//! Mastodon: app/serializers/rest/base_quote_serializer.rb
//! Mastodon: app/serializers/rest/quote_serializer.rb
//! Mastodon: app/serializers/rest/shallow_quote_serializer.rb
//! Mastodon: app/serializers/rest/shallow_status_serializer.rb
//! Mastodon: app/presenters/status_relationships_presenter.rb

use crate::{
    accounts::find::fetch_account,
    db::{
        lookup,
        models::{Account, Status as DbStatus},
    },
    entities::{
        accounts::{
            batch_account_extras, batch_accounts_to_api, fetch_account_emojis, fetch_account_roles,
        },
        types::{self},
    },
    error::AppResult,
    state::AppState,
    statuses::reactions::{EmojiReaction, ReactedBy},
};
use std::collections::HashMap;

pub async fn batch_status_media(
    state: &AppState,
    status_ids: &[i64],
) -> AppResult<std::collections::HashMap<i64, Vec<crate::db::models::MediaAttachment>>> {
    if status_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    // `Status#ordered_media_attachments`: in `ordered_media_attachment_ids`'
    // order, and only those it names, or every attachment by id when it is
    // null; at most `MEDIA_ATTACHMENTS_LIMIT`.
    let rows = sqlx::query_as!(
        crate::db::models::MediaAttachment,
        r#"SELECT
             m.id, m.status_id, m.file_file_name, m.file_content_type, m.file_file_size,
             m.file_updated_at, m.remote_url, m.created_at, m.updated_at, m.shortcode, m."type",
             m.file_meta, m.account_id, m.description, m.scheduled_status_id, m.blurhash,
             m.processing, m.file_storage_schema_version, m.thumbnail_file_name,
             m.thumbnail_content_type, m.thumbnail_file_size, m.thumbnail_updated_at,
             m.thumbnail_remote_url, m.thumbnail_storage_schema_version
          FROM media_attachments m
           JOIN statuses s ON s.id = m.status_id
           WHERE m.status_id = ANY($1::bigint[])
             AND (s.ordered_media_attachment_ids IS NULL
                  OR m.id = ANY(s.ordered_media_attachment_ids))
           ORDER BY m.status_id,
                    array_position(s.ordered_media_attachment_ids, m.id),
                    m.id"#,
        status_ids,
    )
    .fetch_all(&state.db)
    .await?;
    let mut map: std::collections::HashMap<i64, Vec<_>> = std::collections::HashMap::new();
    for m in rows {
        if let Some(sid) = m.status_id {
            let media = map.entry(sid).or_default();
            if media.len() < MEDIA_ATTACHMENTS_LIMIT {
                media.push(m);
            }
        }
    }
    Ok(map)
}

/// `Status::MEDIA_ATTACHMENTS_LIMIT`: how many of a status's attachments
/// `ordered_media_attachments` shows.
pub const MEDIA_ATTACHMENTS_LIMIT: usize = 4;

pub async fn batch_reblog_data(
    state: &AppState,
    statuses: &[crate::db::models::Status],
) -> AppResult<
    std::collections::HashMap<
        i64,
        (
            crate::db::models::Status,
            crate::db::models::Account,
            Vec<crate::db::models::MediaAttachment>,
        ),
    >,
> {
    use std::collections::{HashMap, HashSet};

    let reblog_ids: Vec<i64> = statuses
        .iter()
        .filter_map(|s| s.reblog_of_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    if reblog_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let reblog_statuses = lookup::statuses(&state.db, &reblog_ids).await?;

    let nested_reblog_ids: Vec<i64> = reblog_statuses
        .iter()
        .filter_map(|s| s.reblog_of_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let nested_reblog_statuses = if nested_reblog_ids.is_empty() {
        vec![]
    } else {
        lookup::statuses(&state.db, &nested_reblog_ids).await?
    };
    let nested_reblog_status_map: HashMap<i64, crate::db::models::Status> = nested_reblog_statuses
        .into_iter()
        .map(|s| (s.id, s))
        .collect();

    let resolved_reblog_status_map: HashMap<i64, crate::db::models::Status> = reblog_statuses
        .into_iter()
        .map(|s| {
            let resolved = s
                .reblog_of_id
                .and_then(|id| nested_reblog_status_map.get(&id).cloned())
                .unwrap_or_else(|| s.clone());
            (s.id, resolved)
        })
        .collect();

    let reblog_account_ids: Vec<i64> = resolved_reblog_status_map
        .values()
        .map(|s| s.account_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let reblog_accounts = lookup::accounts(&state.db, &reblog_account_ids).await?;

    let reblog_account_map: HashMap<i64, Account> =
        reblog_accounts.into_iter().map(|a| (a.id, a)).collect();

    let reblog_status_ids: Vec<i64> = resolved_reblog_status_map.values().map(|s| s.id).collect();
    let reblog_media = batch_status_media(state, &reblog_status_ids).await?;

    let mut result = HashMap::new();
    for s in statuses {
        if let Some(reblog_id) = s.reblog_of_id {
            if let Some(rs) = resolved_reblog_status_map.get(&reblog_id) {
                if let Some(ra) = reblog_account_map.get(&rs.account_id) {
                    let media = reblog_media.get(&rs.id).cloned().unwrap_or_default();
                    result.insert(s.id, (rs.clone(), ra.clone(), media));
                }
            }
        }
    }
    Ok(result)
}

/// `REST::StatusSerializer#quote` for every status built here and the post
/// each one boosts (`belongs_to :reblog, serializer: REST::StatusSerializer`
/// renders the boosted post whole, its quote included), as `viewer_id` sees
/// them. Called by [`hydrate_status_stats`], so every endpoint that renders
/// statuses carries their quotes.
async fn attach_quotes(
    state: &AppState,
    statuses: &mut [&mut crate::entities::types::Status],
    viewer_id: Option<i64>,
) {
    let mut ids: Vec<i64> = Vec::new();
    for s in statuses.iter() {
        ids.extend(s.id.parse::<i64>().ok());
        if let Some(rb) = s.reblog.as_deref() {
            ids.extend(rb.id.parse::<i64>().ok());
        }
    }
    if ids.is_empty() {
        return;
    }
    let Ok(quotes) = batch_quote_data(state, &ids, viewer_id).await else {
        return;
    };
    let quote_of = |s: &crate::entities::types::Status| {
        s.id.parse::<i64>()
            .ok()
            .and_then(|id| quotes.get(&id).cloned())
    };
    for s in statuses.iter_mut() {
        s.quote = quote_of(s);
        if let Some(rb) = s.reblog.as_deref_mut() {
            rb.quote = quote_of(rb);
        }
    }
}

/// What `REST::BaseQuoteSerializer` reads of one status's quote, for one
/// viewer.
struct ResolvedQuote {
    /// `quotes.id`.
    id: i64,
    /// `quotes.state`, or accepted for a quote shown without its
    /// author's approval (`crate::statuses::quotes::shown_unapproved`).
    state: i32,
    /// `object.quoted_status`, under `Status`'s `default_scope { kept }`:
    /// `None` when the quoted post is gone or was never known.
    quoted: Option<crate::db::models::Status>,
    /// `StatusFilter#filter_state_for_quote` for the viewer.
    filter: Option<&'static str>,
}

impl ResolvedQuote {
    /// `REST::BaseQuoteSerializer#state`.
    fn state(&self) -> String {
        use crate::db::models::quote_state;
        if self.state != quote_state::ACCEPTED {
            quote_state::to_str(self.state).to_owned()
        } else if self.quoted.is_none() {
            "deleted".to_owned()
        } else {
            self.filter.unwrap_or("accepted").to_owned()
        }
    }

    /// `REST::BaseQuoteSerializer#quoted_status`: the quoted post, when the
    /// quote is accepted (or the source was requested), the post is there
    /// and is not a boost, and the viewer may see it.
    fn shown(&self, source_requested: bool) -> Option<&crate::db::models::Status> {
        if self.state != crate::db::models::quote_state::ACCEPTED && !source_requested {
            return None;
        }
        let quoted = self.quoted.as_ref()?;
        (quoted.reblog_of_id.is_none() && self.filter != Some("unauthorized")).then_some(quoted)
    }

    /// `REST::ShallowQuoteSerializer`: the quote of a quoted post, naming
    /// what it quotes by id.
    fn shallow(&self, source_requested: bool) -> crate::entities::types::QuoteInfo {
        crate::entities::types::QuoteInfo {
            state: self.state(),
            quoted_status: None,
            quoted_status_id: self.shown(source_requested).map(|q| q.id.to_string()),
            shallow: true,
        }
    }
}

/// How a quote is rendered.
#[derive(Debug, Clone, Copy)]
pub(crate) struct QuoteRendering {
    /// `REST::StatusSerializer#quote`'s `object.quote&.acceptable?`: a
    /// legacy quote never accepted is left out. `StatusEditSerializer`
    /// renders the status's quote whatever it is.
    pub acceptable_only: bool,
    /// `instance_options[:source_requested]`.
    pub source_requested: bool,
}

impl QuoteRendering {
    /// `REST::StatusSerializer`'s, as almost everything renders a status.
    pub const STATUS: Self = Self {
        acceptable_only: true,
        source_requested: false,
    };
}

/// The quotes `status_ids` make, each with its quoted post and how
/// `viewer_id` sees it. With `acceptable_only`, those
/// `REST::StatusSerializer#quote` shows (`object.quote if
/// object.quote&.acceptable?`: accepted, or not legacy).
async fn resolve_quotes(
    state: &AppState,
    status_ids: &[i64],
    viewer_id: Option<i64>,
    acceptable_only: bool,
) -> AppResult<std::collections::HashMap<i64, ResolvedQuote>> {
    use std::collections::{HashMap, HashSet};

    if status_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut quote_rows = sqlx::query!(
        r#"SELECT id, status_id, quoted_status_id, state, legacy FROM quotes
           WHERE status_id = ANY($1::bigint[])"#,
        status_ids,
    )
    .fetch_all(&state.db)
    .await?;
    // A quote of a public post is shown whether or not it was approved.
    let unapproved: Vec<i64> = quote_rows
        .iter()
        .filter(|r| r.state != crate::db::models::quote_state::ACCEPTED)
        .map(|r| r.id)
        .collect();
    let shown = crate::statuses::quotes::shown_unapproved(&state.db, &unapproved).await?;
    for row in &mut quote_rows {
        if shown.contains_key(&row.id) {
            row.state = crate::db::models::quote_state::ACCEPTED;
        }
    }
    // `Quote#acceptable?`.
    if acceptable_only {
        quote_rows.retain(|r| r.state == crate::db::models::quote_state::ACCEPTED || !r.legacy);
    }
    if quote_rows.is_empty() {
        return Ok(HashMap::new());
    }

    let quote_ids: Vec<i64> = quote_rows
        .iter()
        .filter_map(|r| r.quoted_status_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let quoted_statuses: HashMap<i64, crate::db::models::Status> =
        lookup::statuses(&state.db, &quote_ids)
            .await?
            .into_iter()
            .map(|s| (s.id, s))
            .collect();

    // `StatusFilter#filter_state_for_quote` for each quoted status, as the
    // viewer sees it: nothing for their own post, `unauthorized` for one
    // `StatusPolicy#show?` hides from them, then `blocked_domain`,
    // `blocked_account` and `muted_account`.
    let mut filter_states: HashMap<i64, &'static str> = HashMap::new();
    if !quoted_statuses.is_empty() {
        let author_ids: Vec<i64> = quoted_statuses
            .values()
            .map(|s| s.account_id)
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        let relations = sqlx::query!(
            r#"SELECT a.id,
                      (a.suspended_at IS NOT NULL OR a.requested_deletion_at IS NOT NULL) AS "unavailable!",
                      EXISTS (SELECT 1 FROM blocks WHERE account_id = $2 AND target_account_id = a.id) AS "blocked!",
                      EXISTS (SELECT 1 FROM account_domain_blocks
                              WHERE account_id = $2 AND domain = a.domain) AS "domain_blocked!",
                      EXISTS (SELECT 1 FROM mutes WHERE account_id = $2 AND target_account_id = a.id) AS "muted!",
                      EXISTS (SELECT 1 FROM follows WHERE account_id = $2 AND target_account_id = a.id) AS "following!"
               FROM accounts a WHERE a.id = ANY($1::bigint[])"#,
            &author_ids,
            viewer_id,
        )
        .fetch_all(&state.db)
        .await?;
        let relations: HashMap<i64, _> = relations.into_iter().map(|r| (r.id, r)).collect();
        let mentioned: HashSet<i64> = match viewer_id {
            Some(vid) => sqlx::query_scalar!(
                "SELECT status_id FROM mentions WHERE account_id = $1 AND status_id = ANY($2::bigint[])",
                vid,
                &quote_ids,
            )
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect(),
            None => HashSet::new(),
        };
        use crate::db::models::vis;
        for qs in quoted_statuses.values() {
            let Some(r) = relations.get(&qs.account_id) else {
                continue;
            };
            if viewer_id == Some(qs.account_id) {
                continue;
            }
            let shown = !r.unavailable
                && match qs.visibility {
                    vis::DIRECT | vis::LIMITED => mentioned.contains(&qs.id),
                    vis::PRIVATE => r.following,
                    // A public post stays in what quotes it, the author
                    // blocking the viewer or not (the
                    // `public-posts-quoted-without-approval` divergence).
                    _ => true,
                };
            let filter = if !shown {
                Some("unauthorized")
            } else if viewer_id.is_some() && r.domain_blocked {
                Some("blocked_domain")
            } else if viewer_id.is_some() && r.blocked {
                Some("blocked_account")
            } else if viewer_id.is_some() && r.muted {
                Some("muted_account")
            } else {
                None
            };
            if let Some(filter) = filter {
                filter_states.insert(qs.id, filter);
            }
        }
    }

    Ok(quote_rows
        .into_iter()
        .map(|r| {
            let quoted = r
                .quoted_status_id
                .and_then(|id| quoted_statuses.get(&id).cloned());
            let filter = quoted
                .as_ref()
                .and_then(|q| filter_states.get(&q.id).copied());
            (
                r.status_id,
                ResolvedQuote {
                    id: r.id,
                    state: r.state,
                    quoted,
                    filter,
                },
            )
        })
        .collect())
}

/// `REST::StatusSerializer#quote` for each of `status_ids` that has one, as
/// `viewer_id` sees it: `REST::QuoteSerializer`, the quoted post embedded
/// when it is shown, and that post's own quote rendered shallow
/// (`REST::ShallowStatusSerializer`).
pub async fn batch_quote_data(
    state: &AppState,
    status_ids: &[i64],
    viewer_id: Option<i64>,
) -> AppResult<std::collections::HashMap<i64, crate::entities::types::QuoteInfo>> {
    Ok(
        render_quotes(state, status_ids, viewer_id, QuoteRendering::STATUS)
            .await?
            .into_iter()
            .map(|(status_id, (_, quote))| (status_id, quote))
            .collect(),
    )
}

/// [`batch_quote_data`] rendered as `how` says, each quote with its id. The
/// posts the quotes embed are not yet hydrated: [`hydrate_status_stats`]
/// does that for the statuses carrying them, or [`hydrate_without_quotes`]
/// for a caller rendering them elsewhere.
pub(crate) async fn render_quotes(
    state: &AppState,
    status_ids: &[i64],
    viewer_id: Option<i64>,
    how: QuoteRendering,
) -> AppResult<std::collections::HashMap<i64, (i64, crate::entities::types::QuoteInfo)>> {
    use std::collections::{HashMap, HashSet};

    let resolved = resolve_quotes(state, status_ids, viewer_id, how.acceptable_only).await?;
    if resolved.is_empty() {
        return Ok(HashMap::new());
    }

    let mut seen = HashSet::new();
    let quoted_statuses: Vec<crate::db::models::Status> = resolved
        .values()
        .filter_map(|r| r.shown(how.source_requested))
        .filter(|q| seen.insert(q.id))
        .cloned()
        .collect();

    // `REST::ShallowStatusSerializer` is a `REST::StatusSerializer`: the
    // quoted posts are rendered whole, for the viewer, with what
    // `StatusRelationshipsPresenter` gives them (their flags and `filtered`);
    // `hydrate_status_stats` adds their counts as it does the quoting posts'.
    let built = crate::entities::status_lists::build_status_list_unhydrated(
        state,
        &quoted_statuses,
        viewer_id,
    )
    .await?;
    let filters = match viewer_id {
        Some(vid) => {
            crate::entities::status_lists::compute_filter_results(&state.db, vid, &quoted_statuses)
                .await
        }
        None => HashMap::new(),
    };

    // The quoted posts' own quotes, as `REST::ShallowQuoteSerializer` has
    // them, under the same rules for the same viewer.
    let qs_ids: Vec<i64> = quoted_statuses.iter().map(|s| s.id).collect();
    let nested = resolve_quotes(state, &qs_ids, viewer_id, true).await?;

    let mut qs_map: HashMap<i64, crate::entities::types::Status> = HashMap::new();
    for mut api in built {
        let id: i64 = api.id.parse().unwrap_or(0);
        if let Some(serde_json::Value::Array(found)) = filters.get(&id) {
            api.filtered = Some(found.clone());
        }
        api.quote = nested.get(&id).map(|r| r.shallow(how.source_requested));
        qs_map.insert(id, api);
    }

    Ok(resolved
        .into_iter()
        .map(|(status_id, r)| {
            let quoted_status = r
                .shown(how.source_requested)
                .and_then(|q| qs_map.get(&q.id))
                .cloned()
                .map(Box::new);
            (
                status_id,
                (
                    r.id,
                    crate::entities::types::QuoteInfo {
                        state: r.state(),
                        quoted_status,
                        quoted_status_id: None,
                        shallow: false,
                    },
                ),
            )
        })
        .collect())
}

pub async fn fetch_status_poll(
    state: &AppState,
    status_id: i64,
    viewer_id: Option<i64>,
) -> AppResult<Option<crate::entities::types::Poll>> {
    Ok(batch_status_polls(state, &[status_id], viewer_id)
        .await?
        .remove(&status_id))
}

pub async fn fetch_status_media(
    state: &AppState,
    status_id: i64,
) -> AppResult<Vec<crate::db::models::MediaAttachment>> {
    Ok(batch_status_media(state, &[status_id])
        .await?
        .remove(&status_id)
        .unwrap_or_default())
}

pub async fn fetch_reblog_data(
    state: &AppState,
    status: &crate::db::models::Status,
) -> AppResult<
    Option<(
        crate::db::models::Status,
        Account,
        Vec<crate::db::models::MediaAttachment>,
    )>,
> {
    let Some(reblog_id) = status.reblog_of_id else {
        return Ok(None);
    };
    let reblog = lookup::status(&state.db, reblog_id).await?;
    let Some(reblog) = reblog else {
        return Ok(None);
    };
    let reblog = if let Some(original_id) = reblog.reblog_of_id {
        lookup::status(&state.db, original_id)
            .await?
            .unwrap_or(reblog)
    } else {
        reblog
    };
    let reblog_account = lookup::existing_account(&state.db, reblog.account_id).await?;
    let reblog_media = fetch_status_media(state, reblog.id).await?;
    Ok(Some((reblog, reblog_account, reblog_media)))
}

pub async fn fetch_statuses_tags(
    state: &AppState,
    status_id: i64,
) -> AppResult<Vec<crate::entities::types::StatusTag>> {
    let domain = &state.instance.web_domain();
    let rows = sqlx::query!(
        r#"SELECT t.name
           FROM tags t
           JOIN statuses_tags st ON st.tag_id = t.id
           WHERE st.status_id = $1
           ORDER BY t.name ASC"#,
        status_id,
    )
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            // `REST::ShallowTagSerializer#url`: `tag_url(object)`, by the
            // tag's name as it is stored.
            crate::entities::types::StatusTag {
                url: crate::formatter::text::tag_url(domain, &r.name),
                name: r.name,
            }
        })
        .collect())
}

pub async fn fetch_status_mentions(
    state: &AppState,
    status_id: i64,
) -> AppResult<Vec<crate::entities::types::StatusMention>> {
    let rows: Vec<(i64, String, Option<String>, Option<String>)> = sqlx::query_as(
        r#"SELECT a.id, a.username, a.domain, a.url
           FROM accounts a
           JOIN mentions m ON m.account_id = a.id
           WHERE m.status_id = $1 AND NOT m.silent
           ORDER BY m.id ASC"#,
    )
    .bind(status_id)
    .fetch_all(&state.db)
    .await?;
    let mut mentions: Vec<_> = rows
        .into_iter()
        .map(|(id, username, domain, url)| status_mention(state, id, username, domain, url))
        .collect();
    add_mentioned_profiles(state, mentions.iter_mut().collect()).await?;
    Ok(mentions)
}

/// What [`batch_status_parts`] reads of some statuses, each by status id.
pub struct StatusParts {
    pub tags: std::collections::HashMap<i64, Vec<crate::entities::types::StatusTag>>,
    pub mentions: std::collections::HashMap<i64, Vec<crate::entities::types::StatusMention>>,
    pub polls: std::collections::HashMap<i64, crate::entities::types::Poll>,
    pub cards: std::collections::HashMap<i64, crate::entities::types::PreviewCard>,
}

/// The hashtags, mentions, polls and preview cards of `status_ids`, as
/// `viewer_id` sees them. What each status has is read in one query, and most
/// have no poll or card to read any more of.
pub async fn batch_status_parts(
    state: &AppState,
    status_ids: &[i64],
    viewer_id: Option<i64>,
) -> AppResult<StatusParts> {
    #[derive(sqlx::FromRow)]
    struct Part {
        kind: i32,
        status_id: i64,
        /// The account mentioned, or the preview card.
        id: Option<i64>,
        /// The hashtag, or the account's username.
        name: Option<String>,
        domain: Option<String>,
        url: Option<String>,
    }
    const TAG: i32 = 0;
    const MENTION: i32 = 1;
    const POLL: i32 = 2;
    const CARD: i32 = 3;

    let mut parts = StatusParts {
        tags: Default::default(),
        mentions: Default::default(),
        polls: Default::default(),
        cards: Default::default(),
    };
    if status_ids.is_empty() {
        return Ok(parts);
    }
    let rows: Vec<Part> = sqlx::query_as(
        r#"SELECT 0 AS kind, st.status_id, NULL::bigint AS id, t.name::text AS name,
                  NULL::text AS domain, NULL::text AS url, 0::bigint AS place
           FROM statuses_tags st JOIN tags t ON t.id = st.tag_id
           WHERE st.status_id = ANY($1)
           UNION ALL
           SELECT 1, m.status_id, a.id, a.username::text, a.domain::text, a.url::text, m.id
           FROM mentions m JOIN accounts a ON a.id = m.account_id
           WHERE m.status_id = ANY($1) AND NOT m.silent
           UNION ALL
           SELECT 2, p.status_id, NULL, NULL, NULL, NULL, p.id
           FROM polls p WHERE p.status_id = ANY($1)
           UNION ALL
           SELECT 3, c.status_id, c.preview_card_id, NULL, NULL, c.url::text, c.preview_card_id
           FROM preview_cards_statuses c WHERE c.status_id = ANY($1)
           ORDER BY kind, place, name"#,
    )
    .bind(status_ids)
    .fetch_all(&state.db)
    .await?;
    let mut polled = Vec::new();
    let mut links = Vec::new();
    for row in rows {
        match (row.kind, row.id, row.name) {
            (TAG, _, Some(name)) => parts
                .tags
                .entry(row.status_id)
                .or_default()
                .push(status_tag(state, name)),
            (MENTION, Some(id), Some(username)) => parts
                .mentions
                .entry(row.status_id)
                .or_default()
                .push(status_mention(state, id, username, row.domain, row.url)),
            (POLL, ..) => polled.push(row.status_id),
            (CARD, Some(card), _) => links.push((row.status_id, card, row.url)),
            _ => {}
        }
    }
    add_mentioned_profiles(state, parts.mentions.values_mut().flatten().collect()).await?;
    parts.polls = batch_status_polls(state, &polled, viewer_id).await?;
    parts.cards = crate::entities::preview_cards::from_links(state, links, viewer_id).await?;
    Ok(parts)
}

/// `REST::ShallowTagSerializer`: `tag_url(object)`, by the tag's name as it is
/// stored.
fn status_tag(state: &AppState, name: String) -> crate::entities::types::StatusTag {
    crate::entities::types::StatusTag {
        url: crate::formatter::text::tag_url(state.instance.web_domain(), &name),
        name,
    }
}

/// `REST::StatusSerializer::MentionSerializer`.
fn status_mention(
    state: &AppState,
    id: i64,
    username: String,
    domain: Option<String>,
    url: Option<String>,
) -> crate::entities::types::StatusMention {
    crate::entities::types::StatusMention {
        id: id.to_string(),
        acct: match &domain {
            Some(d) => format!("{username}@{d}"),
            None => username.clone(),
        },
        // `ActivityPub::TagManager#url_for`.
        url: if domain.is_none() {
            format!("https://{}/@{username}", state.urls.web_domain)
        } else {
            url.unwrap_or_default()
        },
        username,
        display_name: String::new(),
        avatar_static: String::new(),
        emojis: Vec::new(),
    }
}

/// Fills in the names and pictures of the accounts `mentions` are of, blank
/// for an unavailable one as `REST::AccountSerializer` has them.
async fn add_mentioned_profiles(
    state: &AppState,
    mentions: Vec<&mut crate::entities::types::StatusMention>,
) -> AppResult<()> {
    #[derive(sqlx::FromRow)]
    struct Profile {
        id: i64,
        domain: Option<String>,
        display_name: String,
        avatar_file_name: Option<String>,
        avatar_remote_url: Option<String>,
        avatar_content_type: Option<String>,
        unavailable: bool,
    }

    let ids: std::collections::HashSet<i64> =
        mentions.iter().filter_map(|m| m.id.parse().ok()).collect();
    if ids.is_empty() {
        return Ok(());
    }
    let mut profiles: Vec<Profile> = sqlx::query_as(
        r#"SELECT id, domain, display_name, avatar_file_name, avatar_remote_url,
                  avatar_content_type,
                  suspended_at IS NOT NULL OR requested_deletion_at IS NOT NULL AS unavailable
           FROM accounts WHERE id = ANY($1)"#,
    )
    .bind(ids.into_iter().collect::<Vec<i64>>())
    .fetch_all(&state.db)
    .await?;
    for profile in profiles.iter_mut().filter(|p| p.unavailable) {
        profile.display_name.clear();
        profile.avatar_file_name = None;
        profile.avatar_remote_url = None;
    }
    let names: Vec<(i64, Option<String>, String)> = profiles
        .iter()
        .map(|p| (p.id, p.domain.clone(), p.display_name.clone()))
        .collect();
    let emojis = crate::entities::convert::emojis_from_texts(state, &names).await;
    let profiles: std::collections::HashMap<String, Profile> = profiles
        .into_iter()
        .map(|p| (p.id.to_string(), p))
        .collect();
    for mention in mentions {
        let Some(profile) = profiles.get(&mention.id) else {
            continue;
        };
        mention.display_name = profile.display_name.clone();
        mention.avatar_static = crate::entities::convert::account_avatar_static_url_parts(
            &state.urls,
            profile.id,
            profile.avatar_file_name.as_deref(),
            profile.avatar_remote_url.as_deref(),
            profile.avatar_content_type.as_deref(),
        );
        mention.emojis = emojis.get(&profile.id).cloned().unwrap_or_default();
    }
    Ok(())
}

pub async fn batch_status_emojis(
    state: &AppState,
    statuses: &[crate::db::models::Status],
) -> AppResult<std::collections::HashMap<i64, Vec<crate::entities::types::CustomEmoji>>> {
    if statuses.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    // `CustomEmoji.from_text([spoiler_text, text].join(' '), account.domain)`.
    let account_ids: Vec<i64> = statuses
        .iter()
        .filter(|s| {
            [&s.spoiler_text, &s.text]
                .iter()
                .any(|t| crate::entities::convert::has_shortcode(t))
        })
        .map(|s| s.account_id)
        .collect();
    if account_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let domains: std::collections::HashMap<i64, Option<String>> = sqlx::query!(
        "SELECT id, domain FROM accounts WHERE id = ANY($1)",
        &account_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|r| (r.id, r.domain))
    .collect();
    let texts: Vec<(i64, Option<String>, String)> = statuses
        .iter()
        .map(|s| {
            (
                s.id,
                domains.get(&s.account_id).cloned().flatten(),
                format!("{} {}", s.spoiler_text, s.text),
            )
        })
        .collect();
    Ok(crate::entities::convert::emojis_from_texts(state, &texts).await)
}

/// Batch-fetch polls for a list of status IDs. Returns map from status_id → Poll.
pub async fn batch_status_polls(
    state: &AppState,
    status_ids: &[i64],
    viewer_id: Option<i64>,
) -> AppResult<std::collections::HashMap<i64, crate::entities::types::Poll>> {
    if status_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let polls = sqlx::query_as!(
        crate::db::models::Poll,
        "SELECT
         id, account_id, status_id, expires_at, options, cached_tallies, multiple, hide_totals,
         votes_count, last_fetched_at, created_at, updated_at, lock_version, voters_count
         FROM polls WHERE status_id = ANY($1::bigint[])",
        status_ids,
    )
    .fetch_all(&state.db)
    .await?;
    let mut serialized = crate::entities::polls::serialize_many(state, &polls, viewer_id).await?;
    Ok(polls
        .iter()
        .filter_map(|poll| Some((poll.status_id, serialized.remove(&poll.id)?)))
        .collect())
}

/// Builds a `Status` API object with tags and mentions populated from the DB.
pub async fn build_status(
    state: &AppState,
    s: &crate::db::models::Status,
    account: &Account,
    media: Vec<crate::db::models::MediaAttachment>,
    reblog: Option<(
        crate::db::models::Status,
        Account,
        Vec<crate::db::models::MediaAttachment>,
    )>,
    viewer_ctx: Option<crate::entities::convert::StatusViewerContext>,
) -> AppResult<crate::entities::types::Status> {
    build_status_with_app(state, s, account, media, reblog, viewer_ctx, None).await
}

pub async fn build_status_with_app(
    state: &AppState,
    s: &crate::db::models::Status,
    account: &Account,
    media: Vec<crate::db::models::MediaAttachment>,
    reblog: Option<(
        crate::db::models::Status,
        Account,
        Vec<crate::db::models::MediaAttachment>,
    )>,
    viewer_ctx: Option<crate::entities::convert::StatusViewerContext>,
    application: Option<crate::entities::types::Application>,
) -> AppResult<crate::entities::types::Status> {
    let viewer_account_id = viewer_ctx.as_ref().map(|c| c.account_id);

    // Mastodon shows which app posted a status — `show_application?` — to
    // everyone unless the author turned `show_application` off, and to the
    // author always. Fetched here rather than at each call site, so a caller
    // that does not already have it still gets it.
    let application = match (application, s.application_id) {
        (Some(app), _) => Some(app),
        (None, Some(_)) => fetch_status_applications(state, &[s.id], viewer_account_id)
            .await
            .remove(&s.id),
        (None, None) => None,
    };

    // Pre-fetch mentions and emojis for content rendering and API fields
    let mentions = fetch_status_mentions(state, s.id).await?;
    let status_emojis = fetch_status_emojis(state, s).await;
    let (reblog_mentions, reblog_emojis) = if let Some((ref rs, _, _)) = reblog {
        (
            fetch_status_mentions(state, rs.id).await?,
            fetch_status_emojis(state, rs).await,
        )
    } else {
        (vec![], vec![])
    };

    let mut api = crate::entities::convert::status_from_db_with_app(
        &state.urls,
        s,
        account,
        media,
        reblog,
        viewer_ctx,
        application,
        &mentions,
        &reblog_mentions,
    );
    let id: i64 = api.id.parse().unwrap_or(0);
    api.account.emojis = fetch_account_emojis(state, account).await;
    api.account
        .set_roles(fetch_account_roles(state, account.id).await);
    api.tags = fetch_statuses_tags(state, id).await?;
    api.mentions = mentions;
    api.emojis = status_emojis;
    api.poll = fetch_status_poll(state, id, viewer_account_id).await?;
    api.card = fetch_status_card(state, id, viewer_account_id).await;
    // The boosted status keeps its own attribution, which is the one a reader
    // cares about: the boost itself was made by a client, the post was written
    // by one.
    if let Some(ref mut rb) = api.reblog {
        if rb.application.is_none() {
            if let Ok(rid) = rb.id.parse::<i64>() {
                rb.application = fetch_status_applications(state, &[rid], viewer_account_id)
                    .await
                    .remove(&rid);
            }
        }
    }
    if let Some(ref mut rb) = api.reblog {
        let rid: i64 = rb.id.parse().unwrap_or(0);
        let rb_account_id: i64 = rb.account.id.parse().unwrap_or(0);
        if rb_account_id != 0 {
            if let Ok(rb_db_acct) = fetch_account(state, rb_account_id).await {
                rb.account.emojis = fetch_account_emojis(state, &rb_db_acct).await;
                rb.account
                    .set_roles(fetch_account_roles(state, rb_account_id).await);
            }
        }
        rb.tags = fetch_statuses_tags(state, rid).await?;
        rb.mentions = reblog_mentions;
        rb.emojis = reblog_emojis;
        rb.poll = fetch_status_poll(state, rid, None).await?;
        rb.card = fetch_status_card(state, rid, viewer_account_id).await;
    }
    hydrate_status_stats(state, std::iter::once(&mut api), viewer_account_id).await;
    Ok(api)
}

/// `Status#emojis`: the emojis of the status's author's domain that its
/// spoiler text and text use.
async fn fetch_status_emojis(
    state: &AppState,
    s: &crate::db::models::Status,
) -> Vec<crate::entities::types::CustomEmoji> {
    batch_status_emojis(state, std::slice::from_ref(s))
        .await
        .unwrap_or_default()
        .remove(&s.id)
        .unwrap_or_default()
}

/// Batch-fetch `status_stats` for the given status ids.
/// Returns a map of `status_id` → `(replies_count, reblogs_count, favourites_count, quotes_count)`.
/// Statuses with no stats row are absent from the map (callers default to 0).
/// The boosts and favourites a protected account made are counted for the
/// viewers who may see them ([`crate::statuses::protected_interactions`]).
pub async fn batch_status_stats(
    state: &AppState,
    status_ids: &[i64],
    viewer: Option<i64>,
) -> std::collections::HashMap<i64, (i64, i64, i64, i64)> {
    if status_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    let mut stats: std::collections::HashMap<i64, (i64, i64, i64, i64)> = sqlx::query!(
        // `REST::StatusSerializer#reblogs_count` and `#favourites_count`: the
        // count a remote status's server reports, when it reported one
        // (`Status#untrusted_*_count`, never for a local status), else ours.
        r#"SELECT ss.status_id, ss.replies_count,
                  CASE WHEN NOT (COALESCE(s.local, false) OR s.uri IS NULL)
                            AND ss.untrusted_reblogs_count IS NOT NULL
                       THEN ss.untrusted_reblogs_count
                       ELSE GREATEST(ss.reblogs_count, 0) END AS "reblogs_count!",
                  CASE WHEN NOT (COALESCE(s.local, false) OR s.uri IS NULL)
                            AND ss.untrusted_favourites_count IS NOT NULL
                       THEN ss.untrusted_favourites_count
                       ELSE GREATEST(ss.favourites_count, 0) END AS "favourites_count!",
                  ss.quotes_count
           FROM status_stats ss JOIN statuses s ON s.id = ss.status_id
           WHERE ss.status_id = ANY($1::bigint[])"#,
        status_ids,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        (
            r.status_id,
            (
                r.replies_count,
                r.reblogs_count,
                r.favourites_count,
                r.quotes_count,
            ),
        )
    })
    .collect();
    if let Some(viewer) = viewer {
        match crate::statuses::protected_interactions::seen_by(&state.db, status_ids, viewer).await
        {
            Ok(seen) => {
                for (status_id, (reblogs, favourites)) in seen {
                    let counts = stats.entry(status_id).or_default();
                    counts.1 += reblogs;
                    counts.2 += favourites;
                }
            }
            Err(error) => {
                tracing::warn!(%error, "could not count protected accounts' likes and boosts");
            }
        }
    }
    stats
}

/// Populate the follower/following/statuses counts on every embedded account and
/// the reply/reblog/favourite/quote counts on every status (including reblogs)
/// of an already-built status list, reading from `account_stats` / `status_stats`
/// in two batched queries.
///
/// Mastodon serializes these real counts on every account and status; the
/// `*_from_db` converters leave them at 0, so any endpoint that returns a list
/// of statuses calls this once on the finished list before responding. Accepts
/// anything yielding `&mut Status` (a `Vec`'s `iter_mut`, a map's `values_mut`).
pub async fn hydrate_status_stats<'a>(
    state: &AppState,
    statuses: impl IntoIterator<Item = &'a mut crate::entities::types::Status>,
    viewer: impl Into<Option<i64>>,
) {
    let viewer = viewer.into();
    let mut refs: Vec<&mut crate::entities::types::Status> = statuses.into_iter().collect();
    attach_quotes(state, &mut refs, viewer).await;
    hydrate_without_quotes(state, refs, viewer).await;
}

/// [`hydrate_status_stats`] for statuses whose quotes are already attached,
/// or that are to carry none: everything but looking the quotes up.
pub(crate) async fn hydrate_without_quotes(
    state: &AppState,
    mut refs: Vec<&mut crate::entities::types::Status>,
    viewer: Option<i64>,
) {
    let mut account_ids: Vec<i64> = Vec::new();
    let mut status_ids: Vec<i64> = Vec::new();
    let mut message_ids: Vec<i64> = Vec::new();
    let mut collect = |s: &crate::entities::types::Status| {
        if let Ok(id) = s.id.parse() {
            status_ids.push(id);
            if s.visibility == "direct" {
                message_ids.push(id);
            }
        }
        if let Ok(id) = s.account.id.parse() {
            account_ids.push(id);
        }
    };
    for s in &refs {
        visit(s, &mut collect);
    }
    if status_ids.is_empty() {
        return;
    }
    let (account_stats, noindex) = batch_account_extras(state, &account_ids).await;
    let status_stats = batch_status_stats(state, &status_ids, viewer).await;
    let tagged_collections =
        crate::entities::collections::tagged_collections(state, &status_ids, viewer)
            .await
            .unwrap_or_default();
    // `pleroma.emoji_reactions` (`crate::statuses::reactions`).
    let reactions = crate::statuses::reactions::for_statuses(state, &status_ids, viewer).await;
    let reacted_by = crate::entities::statuses::reacted_by(state, &message_ids, viewer).await;
    // `AccountSerializer#email_subscriptions`, while the feature is enabled.
    let offering = if crate::email::subscriptions::enabled(state).await {
        Some(crate::email::subscriptions::offering(state, &account_ids).await)
    } else {
        None
    };

    let translates = state.instance.translation.configured();

    let mut apply = |s: &mut crate::entities::types::Status| {
        if let Ok(aid) = s.account.id.parse::<i64>() {
            s.account.email_subscriptions = offering.as_ref().map(|o| o.contains(&aid));
            if let Some(&value) = noindex.get(&aid) {
                s.account.noindex = Some(value);
            }
            if let Some(stats) = account_stats.get(&aid) {
                stats.apply(&mut s.account);
            }
        }
        if let Ok(sid) = s.id.parse::<i64>() {
            if let Some(&(replies, reblogs, favourites, quotes)) = status_stats.get(&sid) {
                s.replies_count = replies;
                s.reblogs_count = reblogs;
                s.favourites_count = favourites;
                s.quotes_count = quotes;
            }
        }
        // `tagged_collections`.
        if let Some(collections) =
            s.id.parse::<i64>()
                .ok()
                .and_then(|sid| tagged_collections.get(&sid))
        {
            s.tagged_collections = collections.clone();
        }
        if let Some(found) = s.id.parse::<i64>().ok().and_then(|sid| reactions.get(&sid)) {
            s.pleroma = Some(crate::statuses::reactions::StatusPleroma {
                emoji_reactions: found.clone(),
            });
        }
        if let Some(found) =
            s.id.parse::<i64>()
                .ok()
                .and_then(|sid| reacted_by.get(&sid))
        {
            s.reacted_by = Some(found.clone()).filter(|found| !found.is_empty());
        }
        // Only what can be translated, and a boost is offered as its original.
        if translates
            && s.reblog.is_none()
            && matches!(s.visibility.as_str(), "public" | "unlisted")
        {
            s.detected_language = crate::i18n::language_detection::differing_from_tag(
                &s.content,
                s.language.as_deref(),
            );
        }
    };
    for s in refs.iter_mut() {
        visit_mut(s, &mut apply);
    }

    // What `status_content_format` and `account_bio_format` need the
    // database for: the quote fallback, and the accounts a local bio mentions.
    crate::entities::formatting::apply_quote_fallbacks(state, &mut refs).await;
    let mut accounts: Vec<&mut crate::entities::types::Account> = Vec::new();
    for s in refs.iter_mut() {
        accounts_of(s, &mut accounts);
    }
    crate::entities::formatting::link_profile_mentions(state, accounts).await;
}

/// `s`, the post it boosts, and the posts their quotes embed.
fn visit(s: &crate::entities::types::Status, f: &mut impl FnMut(&crate::entities::types::Status)) {
    f(s);
    if let Some(rb) = s.reblog.as_deref() {
        visit(rb, f);
    }
    if let Some(q) = s.quote.as_ref().and_then(|q| q.quoted_status.as_deref()) {
        visit(q, f);
    }
}

/// [`visit`], mutably.
fn visit_mut(
    s: &mut crate::entities::types::Status,
    f: &mut impl FnMut(&mut crate::entities::types::Status),
) {
    f(s);
    if let Some(rb) = s.reblog.as_deref_mut() {
        visit_mut(rb, f);
    }
    if let Some(q) = s
        .quote
        .as_mut()
        .and_then(|q| q.quoted_status.as_deref_mut())
    {
        visit_mut(q, f);
    }
}

/// The accounts of `s` and of every post [`visit`] reaches from it.
fn accounts_of<'a>(
    s: &'a mut crate::entities::types::Status,
    out: &mut Vec<&'a mut crate::entities::types::Account>,
) {
    let crate::entities::types::Status {
        account,
        reblog,
        quote,
        ..
    } = s;
    out.push(account);
    if let Some(rb) = reblog.as_deref_mut() {
        accounts_of(rb, out);
    }
    if let Some(q) = quote.as_mut().and_then(|q| q.quoted_status.as_deref_mut()) {
        accounts_of(q, out);
    }
}

/// Look up an already-cached preview card for a status. Never does network I/O.
pub(crate) async fn fetch_status_card(
    state: &AppState,
    status_id: i64,
    viewer_id: Option<i64>,
) -> Option<crate::entities::types::PreviewCard> {
    crate::entities::preview_cards::for_statuses(state, &[status_id], viewer_id)
        .await
        .ok()?
        .remove(&status_id)
}

/// Which application posted each of these statuses.
///
/// Mastodon's `show_application?` is `user_shows_application? || viewer is the
/// author`: the author's `show_application` setting, which defaults to on, or
/// the author asking. An author with no user — a remote account — shows none.
/// The sync serializer cannot query, so list endpoints fetch the set in one go
/// and fill it in, as they do for emojis and counts.
pub async fn fetch_status_applications(
    state: &AppState,
    status_ids: &[i64],
    viewer_account_id: Option<i64>,
) -> std::collections::HashMap<i64, crate::entities::types::Application> {
    if status_ids.is_empty() {
        return std::collections::HashMap::new();
    }
    sqlx::query!(
        r#"SELECT s.id AS "status_id!", a.name, a.website
           FROM statuses s
           JOIN oauth_applications a ON a.id = s.application_id
           LEFT JOIN users u ON u.account_id = s.account_id
           WHERE s.id = ANY($1::bigint[])
             AND (s.account_id = $2
                  OR (u.id IS NOT NULL
                      AND COALESCE(u.settings, '') !~ '"show_application"\s*:\s*false'))"#,
        status_ids,
        viewer_account_id,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| {
        (
            r.status_id,
            crate::entities::types::Application {
                name: r.name,
                website: r.website,
            },
        )
    })
    .collect()
}

/// `filtered`: `current_user.account.status_matches_filters(object)`, every
/// filter the viewer has that matches, whatever its context, on a status
/// rendered alone and on the post it boosts.
pub async fn apply_filters(
    state: &AppState,
    viewer_id: i64,
    status: &DbStatus,
    s: &mut crate::entities::types::Status,
) {
    let matches = crate::entities::status_lists::compute_filter_results(
        &state.db,
        viewer_id,
        std::slice::from_ref(status),
    )
    .await;
    if let Some(serde_json::Value::Array(found)) = matches.get(&status.id) {
        s.filtered = Some(found.clone());
    }
    if let Some(reblog) = s.reblog.as_mut() {
        let reblog_id = reblog.id.parse().unwrap_or(0);
        if let Some(serde_json::Value::Array(found)) = matches.get(&reblog_id) {
            reblog.filtered = Some(found.clone());
        }
    }
}

/// Batch-fetch viewer context for a list of status IDs, in one query.
/// Returns a map from status_id → StatusViewerContext, with an entry for
/// every requested id.
pub async fn batch_viewer_contexts(
    state: &AppState,
    viewer_id: i64,
    status_ids: &[i64],
) -> AppResult<std::collections::HashMap<i64, crate::entities::convert::StatusViewerContext>> {
    use crate::entities::convert::StatusViewerContext;
    use std::collections::HashMap;

    if status_ids.is_empty() {
        return Ok(HashMap::new());
    }

    // A boost answers for the post it boosts: `Account#favourited?`,
    // `#reblogged?` and `#bookmarked?` ask of `status.proper`, and so does
    // `quote_policy_for_account`, which the follow flags feed. `s` is that
    // post. A status that is gone has no flags.
    let rows = sqlx::query!(
        r#"SELECT ids.id AS "id!",
                  EXISTS (SELECT 1 FROM favourites f
                          WHERE f.account_id = $1 AND f.status_id = s.id) AS "favourited!",
                  EXISTS (SELECT 1 FROM statuses r
                          WHERE r.account_id = $1 AND r.reblog_of_id = s.id
                            AND r.deleted_at IS NULL) AS "reblogged!",
                  EXISTS (SELECT 1 FROM bookmarks b
                          WHERE b.account_id = $1 AND b.status_id = s.id) AS "bookmarked!",
                  EXISTS (SELECT 1 FROM conversation_mutes cm
                          WHERE cm.account_id = $1
                            AND cm.conversation_id = s.conversation_id) AS "muted!",
                  EXISTS (SELECT 1 FROM status_pins p
                          WHERE p.account_id = $1 AND p.status_id = s.id) AS "pinned!",
                  EXISTS (SELECT 1 FROM follows f
                          WHERE f.account_id = $1
                            AND f.target_account_id = s.account_id) AS "follows_author!",
                  EXISTS (SELECT 1 FROM follows f
                          WHERE f.account_id = s.account_id
                            AND f.target_account_id = $1) AS "author_follows!"
           FROM unnest($2::bigint[]) AS ids(id)
           LEFT JOIN statuses asked ON asked.id = ids.id
           LEFT JOIN statuses s ON s.id = COALESCE(asked.reblog_of_id, asked.id)"#,
        viewer_id,
        status_ids,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| {
            (
                r.id,
                StatusViewerContext {
                    account_id: viewer_id,
                    follows_author: r.follows_author,
                    author_follows: r.author_follows,
                    favourited: r.favourited,
                    reblogged: r.reblogged,
                    bookmarked: r.bookmarked,
                    muted: r.muted,
                    pinned: r.pinned,
                },
            )
        })
        .collect())
}

/// Fully serialize a single status for an optional viewer.
///
/// Performs the account / media / reblog / viewer-context fetches that every
/// single-status endpoint needs, then delegates to [`build_status`]. Pass
/// `viewer_id` as `None` for unauthenticated serialization (omits per-viewer
/// flags such as `favourited`). This is the single entry point single-status
/// endpoints should use instead of re-inlining the fetch quintet.
pub async fn serialize_status(
    state: &AppState,
    status: &DbStatus,
    viewer_id: Option<i64>,
) -> AppResult<crate::entities::types::Status> {
    let account = fetch_account(state, status.account_id).await?;
    let media = fetch_status_media(state, status.id).await?;
    let reblog = fetch_reblog_data(state, status).await?;
    let viewer_ctx = match viewer_id {
        Some(vid) => Some(build_viewer_context(state, vid, status.id).await?),
        None => None,
    };
    build_status(state, status, &account, media, reblog, viewer_ctx).await
}

/// [`serialize_status`] for a signed-in viewer, with the viewer's matching
/// filters in `filtered`: what `REST::StatusSerializer` renders with a
/// `current_user` and no `StatusRelationshipsPresenter`.
pub async fn serialize_status_for_viewer(
    state: &AppState,
    status: &DbStatus,
    viewer_id: i64,
) -> AppResult<crate::entities::types::Status> {
    let mut s = serialize_status(state, status, Some(viewer_id)).await?;
    apply_filters(state, viewer_id, status, &mut s).await;
    Ok(s)
}

pub async fn build_viewer_context(
    state: &AppState,
    viewer_id: i64,
    status_id: i64,
) -> AppResult<crate::entities::convert::StatusViewerContext> {
    // Delegate to the batched implementation so the per-viewer flag logic
    // (favourited / reblogged / bookmarked / muted / pinned + follow
    // relationships) lives in exactly one place. `batch_viewer_contexts`
    // inserts an entry for every requested id, so the fallback is a safety
    // net that only fires if the id list is somehow dropped.
    Ok(batch_viewer_contexts(state, viewer_id, &[status_id])
        .await?
        .remove(&status_id)
        .unwrap_or(crate::entities::convert::StatusViewerContext {
            account_id: viewer_id,
            follows_author: false,
            author_follows: false,
            favourited: false,
            reblogged: false,
            muted: false,
            bookmarked: false,
            pinned: false,
        }))
}

/// Those of the accounts `ids` to show as having reacted, by id: not the
/// suspended, those blocked either way, or those the viewer muted, as
/// `favourited_by` leaves them out.
pub(crate) async fn shown_accounts(
    state: &AppState,
    ids: &[i64],
    viewer: Option<i64>,
) -> sqlx::Result<HashMap<i64, types::Account>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let accounts: Vec<Account> = sqlx::query_as::<_, Account>(
        r#"SELECT * FROM accounts a
           WHERE a.id = ANY($1::bigint[])
             AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM blocks
                 WHERE (account_id = $2 AND target_account_id = a.id)
                    OR (account_id = a.id AND target_account_id = $2)))
             AND ($2::bigint IS NULL OR NOT EXISTS (
                 SELECT 1 FROM mutes WHERE account_id = $2 AND target_account_id = a.id))"#,
    )
    .bind(ids)
    .bind(viewer)
    .fetch_all(&state.db)
    .await?;
    let entities = batch_accounts_to_api(state, &accounts).await;
    Ok(accounts.iter().map(|a| a.id).zip(entities).collect())
}

/// The post's reactions, each with the accounts that made it.
pub(crate) async fn reactions(
    state: &AppState,
    id: i64,
    viewer: Option<i64>,
) -> AppResult<Vec<EmojiReaction>> {
    let mut found = crate::statuses::reactions::with_accounts(state, id, viewer).await;
    let ids: Vec<i64> = found.iter().flat_map(|r| r.account_ids.clone()).collect();
    let accounts = shown_accounts(state, &ids, viewer).await?;
    for reaction in &mut found {
        reaction.accounts = Some(
            reaction
                .account_ids
                .iter()
                .filter_map(|id| serde_json::to_value(accounts.get(id)?).ok())
                .collect(),
        );
    }
    Ok(found)
}

/// Who reacted to each of the direct messages `ids`, first to last, a plain
/// favourite included: `reacted_by` on the status of a message, which a chat
/// draws under it. A public post only counts its reactions, since there may be
/// any number, and lists who made them when asked.
pub async fn reacted_by(
    state: &AppState,
    ids: &[i64],
    viewer: Option<i64>,
) -> HashMap<i64, Vec<ReactedBy>> {
    let found = crate::statuses::reactions::favourites_of(state, ids).await;
    let mut people: Vec<i64> = found.values().flatten().map(|(id, _)| *id).collect();
    people.sort_unstable();
    people.dedup();
    let accounts = match shown_accounts(state, &people, viewer).await {
        Ok(accounts) => accounts,
        Err(error) => {
            tracing::warn!(%error, "could not read the accounts that reacted");
            return HashMap::new();
        }
    };
    found
        .into_iter()
        .map(|(id, reactions)| {
            let shown = reactions
                .into_iter()
                .filter_map(|(account_id, emoji)| {
                    let account = accounts.get(&account_id)?.clone();
                    let (name, url, static_url) = match emoji {
                        Some(emoji) => (Some(emoji.name), emoji.url, emoji.static_url),
                        None => (None, None, None),
                    };
                    Some(ReactedBy {
                        name,
                        url,
                        static_url,
                        account,
                    })
                })
                .collect();
            (id, shown)
        })
        .collect()
}
