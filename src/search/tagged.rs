//! The posts tagged with the words of a search, which both post searches add
//! to what they find.
//!
//! Mastodon finds a public post by its text or its hashtags only when its
//! author is `indexable`, though the hashtag's own timeline shows it to
//! anyone. Here the search for a word brings those posts too. They are read
//! from `statuses_tags`, whose key serves them newest first, with
//! Elasticsearch as without it: its indexes stay Mastodon's.
//!
//! Mastodon: none

use super::elasticsearch::StatusOptions;
use super::statuses::{INTERACTED, SEARCHABLE, VISIBLE};
use crate::{error::AppResult, state::AppState};

/// The posts carrying every one of `words` as a hashtag, newest first, from
/// the first to the end of the page `options` asks for: public ones, as far
/// as the hashtag feeds are open to the viewer, and ones the viewer
/// interacted with, none of them a direct message. None when some word is no
/// hashtag anyone has used, or one the moderators keep out of searches.
pub async fn search(
    state: &AppState,
    words: &[&str],
    viewer: i64,
    options: &StatusOptions,
) -> AppResult<Vec<i64>> {
    let Some(mut names) = words
        .iter()
        .map(|word| super::tags::name_of(word))
        .collect::<Option<Vec<String>>>()
    else {
        return Ok(vec![]);
    };
    names.sort();
    names.dedup();
    let tags: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM tags WHERE lower(name) = ANY($1) \
           AND (listable = TRUE OR listable IS NULL)",
    )
    .bind(&names)
    .fetch_all(&state.db)
    .await?;
    if tags.len() < names.len() {
        return Ok(vec![]);
    }
    let Some((tag, others)) = tags.split_first() else {
        return Ok(vec![]);
    };
    let sql = format!(
        "SELECT s.id FROM statuses_tags st \
         JOIN statuses s ON s.id = st.status_id JOIN accounts a ON a.id = s.account_id \
         WHERE st.tag_id = $1 \
           AND NOT EXISTS (SELECT 1 FROM unnest($7::bigint[]) AS other (id) \
             WHERE NOT EXISTS (SELECT 1 FROM statuses_tags o \
               WHERE o.status_id = st.status_id AND o.tag_id = other.id)) \
           AND {SEARCHABLE} \
           AND ({INTERACTED} OR (s.visibility = 0 \
             AND CASE WHEN a.domain IS NULL THEN $8::bool ELSE $9::bool END)) \
           AND {VISIBLE} \
           AND ($3::bigint IS NULL OR s.account_id = $3) \
           AND ($4::bigint IS NULL OR st.status_id > $4) \
           AND ($5::bigint IS NULL OR st.status_id < $5) \
         ORDER BY st.status_id DESC LIMIT $6"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(tag)
        .bind(viewer)
        .bind(options.account_id)
        .bind(options.min_id)
        .bind(options.max_id)
        .bind(options.offset.saturating_add(options.limit))
        .bind(others)
        .bind(options.local_tag_feed)
        .bind(options.remote_tag_feed)
        .fetch_all(&state.db)
        .await?)
}

/// The limit and offset to search the text with. When there are tagged posts
/// to [`merge`] with, that is everything up to the end of the page, as which
/// of it is on the page is known only once both are together.
pub fn page(tagged: &[i64], options: &StatusOptions) -> (i64, i64) {
    if tagged.is_empty() {
        (options.limit, options.offset)
    } else {
        (options.offset.saturating_add(options.limit), 0)
    }
}

/// The page of the posts found by their text, fetched as [`page`] says, and
/// of the tagged ones, each post once and newest first.
pub fn merge(mut found: Vec<i64>, tagged: Vec<i64>, options: &StatusOptions) -> Vec<i64> {
    if tagged.is_empty() {
        return found;
    }
    found.extend(tagged);
    found.sort_unstable_by(|a, b| b.cmp(a));
    found.dedup();
    let count = |n: i64| usize::try_from(n).unwrap_or(0);
    found
        .into_iter()
        .skip(count(options.offset))
        .take(count(options.limit))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Paging by `offset` through both kinds of posts brings each once, in
    /// order.
    #[test]
    fn pages_neither_repeat_nor_skip() {
        let text = [90, 80, 70, 40, 10];
        let tags = [95, 80, 60, 50, 40, 20];
        let mut all = vec![];
        for offset in (0..12).step_by(3) {
            let options = StatusOptions {
                limit: 3,
                offset,
                ..StatusOptions::default()
            };
            let tagged: Vec<i64> = tags.iter().copied().take(offset as usize + 3).collect();
            let (limit, skip) = page(&tagged, &options);
            let found = text
                .iter()
                .copied()
                .skip(skip as usize)
                .take(limit as usize)
                .collect();
            all.extend(merge(found, tagged, &options));
        }
        assert_eq!(all, [95, 90, 80, 70, 60, 50, 40, 20, 10]);
    }

    #[test]
    fn without_tagged_posts_the_text_search_pages_itself() {
        let options = StatusOptions {
            limit: 2,
            offset: 4,
            ..StatusOptions::default()
        };
        assert_eq!(page(&[], &options), (2, 4));
        assert_eq!(merge(vec![5, 3], vec![], &options), [5, 3]);
    }
}
