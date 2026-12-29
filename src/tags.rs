//! `Tag.find_or_create_by_names`: a hashtag found by its normalized name, or
//! created with that name and the spelling it was written with as its
//! `display_name`.
//!
//! Mastodon: app/models/tag.rb

pub mod generic;

use crate::state::AppState;
use sqlx::PgPool;

/// `Tag::HASHTAG_LENGTH_LIMIT` (Mastodon 5.0.2): the longest name a new tag
/// may have, in characters. Since Mastodon 5.0.3 it is checked only when a
/// tag is created, so an existing longer tag can still be changed, as it
/// always could here. Search indexes leave longer ones out (`Tag.indexable`).
pub const HASHTAG_LENGTH_LIMIT: usize = 512;

/// `Tag#indexable?`: whether a tag of this name goes into search indexes.
pub fn indexable(name: &str) -> bool {
    name.chars().count() <= HASHTAG_LENGTH_LIMIT
}

/// `normalizes :display_name`: the spelling as written, without what
/// `HASHTAG_INVALID_CHARS_RE` rejects.
pub fn display_name(written: &str) -> String {
    const SEPARATORS: [char; 4] = ['_', '\u{00B7}', '\u{30FB}', '\u{200C}'];
    written
        .chars()
        .filter(|&c| {
            c.is_alphanumeric() || ('\u{0E47}'..='\u{0E4E}').contains(&c) || SEPARATORS.contains(&c)
        })
        .collect()
}

/// The id of the tag `written` names (a leading `#` is ignored), creating it
/// if there is none. `None` when nothing of the name survives normalization,
/// or when there is no such tag and the name is longer than
/// [`HASHTAG_LENGTH_LIMIT`] (`validates :name, length:, on: :create`, which
/// `find_or_create_by_names` skips past since Mastodon 5.0.2).
pub async fn find_or_create(db: &PgPool, written: &str) -> sqlx::Result<Option<i64>> {
    let written = written.trim().trim_start_matches('#');
    let name = crate::search::tags::normalize(written);
    if name.is_empty() {
        return Ok(None);
    }
    if !indexable(&name) {
        return sqlx::query_scalar!("SELECT id FROM tags WHERE lower(name) = lower($1)", name)
            .fetch_optional(db)
            .await;
    }
    let display = display_name(written);
    let id = sqlx::query_scalar!(
        r#"WITH created AS (
             INSERT INTO tags (name, display_name, created_at, updated_at)
             VALUES ($1, $2, now(), now())
             ON CONFLICT ((lower(name))) DO NOTHING
             RETURNING id
           )
           SELECT id AS "id!" FROM created
           UNION ALL
           SELECT id FROM tags WHERE lower(name) = lower($1)
           LIMIT 1"#,
        name,
        display,
    )
    .fetch_optional(db)
    .await?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    #[test]
    fn keeps_the_spelling_without_invalid_characters() {
        assert_eq!(super::display_name("Café-Rust!"), "CaféRust");
        assert_eq!(super::display_name("日本_語"), "日本_語");
    }

    #[test]
    fn counts_the_length_limit_in_characters() {
        assert!(super::indexable(&"가".repeat(512)));
        assert!(!super::indexable(&"a".repeat(513)));
    }
}

/// `TagUnmergeWorker`, in the `pull` queue: the posts of a hashtag just
/// unfollowed out of the home feed (`FeedManager#unmerge_tag_from_home`).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TagUnmergeWorker {
    pub from_tag_id: i64,
    pub into_account_id: i64,
}

impl TagUnmergeWorker {
    pub(crate) async fn unmerge(&self, state: &AppState) -> anyhow::Result<()> {
        // `rescue ActiveRecord::RecordNotFound`: a tag or account gone since.
        let found = sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM tags WHERE id = $1)
                  AND EXISTS (SELECT 1 FROM accounts WHERE id = $2) AS "found!""#,
            self.from_tag_id,
            self.into_account_id,
        )
        .fetch_one(&state.db)
        .await?;
        if found {
            let mut redis = state.redis.clone();
            crate::feed::unmerge_tag_from_home(
                &mut redis,
                &state.redis_keys,
                &state.db,
                self.from_tag_id,
                self.into_account_id,
            )
            .await;
        }
        Ok(())
    }
}

impl crate::jobs::Job for TagUnmergeWorker {
    const KIND: &'static str = "TagUnmergeWorker";
    const OPTIONS: crate::jobs::Options =
        crate::jobs::Options::DEFAULT.queue(crate::jobs::Queue::Pull);

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        self.unmerge(state).await
    }
}
