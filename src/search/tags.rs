//! Mastodon's `TagSearchService`: hashtags by name, from Elasticsearch when
//! the instance has it, otherwise (or when it fails) `Tag.search_for`.
//!
//! Mastodon: app/services/tag_search_service.rb, app/models/tag.rb

use unicode_normalization::UnicodeNormalization;

use crate::error::AppResult;
use crate::state::AppState;

/// A hashtag as a search returns it.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct FoundTag {
    pub id: i64,
    pub name: String,
    /// `Tag#display_name`: the capitalisation it was first used with.
    pub display_name: String,
}

#[derive(Debug, Clone, Default)]
pub struct Options {
    pub limit: i64,
    pub offset: i64,
    pub exclude_unreviewed: bool,
}

/// The hashtags, `tags`, a search may name: those of a post that is not a
/// direct message, and those the moderators let into searches or promoted
/// (the `hashtag-search-needs-a-post` divergence). A hashtag has a row in
/// `tags` whatever it was written in, so that one written only in a direct
/// message would otherwise be shown to anyone who types how it begins.
///
/// Whatever answers with hashtags someone did not name in full has to have
/// this in its query.
pub(super) const FINDABLE: &str = "\
    (tags.listable IS TRUE \
     OR EXISTS (SELECT 1 FROM statuses_tags st JOIN statuses s ON s.id = st.status_id \
       WHERE st.tag_id = tags.id AND s.deleted_at IS NULL AND s.visibility <> 3) \
     OR EXISTS (SELECT 1 FROM eunha.promoted_tags p WHERE p.tag_id = tags.id))";

/// Whether the hashtag is [`FINDABLE`].
pub(super) async fn findable(state: &AppState, id: i64) -> sqlx::Result<bool> {
    let sql = format!("SELECT EXISTS (SELECT 1 FROM tags WHERE id = $1 AND {FINDABLE})");
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(id)
        .fetch_one(&state.db)
        .await
}

/// `TagSearchService#call`.
pub async fn search(state: &AppState, query: &str, options: &Options) -> AppResult<Vec<FoundTag>> {
    let query = query.trim();
    let query = query.strip_prefix('#').unwrap_or(query);
    if let Some(found) = crate::search::elasticsearch::tags(state, query, options).await {
        return Ok(found);
    }
    search_for(state, query, options).await
}

/// `Tag.search_for`: listable tags whose normalized name starts with the
/// normalized term, shortest first; with `exclude_unreviewed`, only reviewed
/// ones unless the name is the term itself. Only [`FINDABLE`] ones.
pub async fn search_for(
    state: &AppState,
    term: &str,
    options: &Options,
) -> AppResult<Vec<FoundTag>> {
    let normalized = normalize(term.trim());
    // `sanitize_sql_like`, then `matches(..., nil, true)`: a case-sensitive
    // LIKE on `lower(name)`, so that the B-tree index serves it.
    let pattern = format!("{}%", crate::search::sanitize_sql_like(&normalized));
    // `OFFSET 0` keeps PostgreSQL from looking for a post of every hashtag that
    // begins so, of which a letter has thousands: put in order first, only
    // those up to the end of the page are looked at.
    let sql = format!(
        "SELECT id, name, display_name FROM ( \
           SELECT id, name, coalesce(display_name, name) AS display_name, listable, \
             LENGTH(name) AS letters FROM tags \
           WHERE lower(name) LIKE lower($1) \
             AND (listable = TRUE OR listable IS NULL) \
             AND (NOT $4 OR lower(name) = lower($5) OR reviewed_at IS NOT NULL) \
           ORDER BY letters ASC, name ASC OFFSET 0 \
         ) tags \
         WHERE {FINDABLE} \
         ORDER BY letters ASC, name ASC \
         LIMIT $2 OFFSET $3"
    );
    Ok(
        sqlx::query_as::<_, FoundTag>(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(pattern)
            .bind(options.limit)
            .bind(options.offset)
            .bind(options.exclude_unreviewed)
            .bind(&normalized)
            .fetch_all(&state.db)
            .await?,
    )
}

/// `Tag.find_normalized`: the tag this name names.
pub async fn find_normalized(state: &AppState, name: &str) -> AppResult<Option<FoundTag>> {
    Ok(sqlx::query_as::<_, FoundTag>(
        "SELECT id, name, coalesce(display_name, name) AS display_name FROM tags WHERE lower(name) = lower($1) LIMIT 1",
    )
    .bind(normalize(name))
    .fetch_optional(&state.db)
    .await?)
}

/// `Tag::HASHTAG_SEPARATORS`.
const SEPARATORS: [char; 4] = ['_', '\u{00B7}', '\u{30FB}', '\u{200C}'];

/// `HashtagNormalizer#normalize`: NFKC, lowercase, folded to ASCII where a
/// character has an ASCII form, and stripped of whatever
/// `HASHTAG_INVALID_CHARS_RE` rejects.
pub fn normalize(s: &str) -> String {
    let lowered = s.nfkc().collect::<String>().to_lowercase();
    let folded = ascii_fold(&lowered);
    folded.chars().filter(|&c| in_hashtag(c)).collect()
}

/// Whether `HASHTAG_INVALID_CHARS_RE` lets `c` be.
fn in_hashtag(c: char) -> bool {
    c.is_alphanumeric() || ('\u{0E47}'..='\u{0E4E}').contains(&c) || SEPARATORS.contains(&c)
}

/// The normalized hashtag a word of a search is, with or without its `#`.
/// `None` for a word that has anything a hashtag cannot, which [`normalize`]
/// would drop and so make another word's.
pub fn name_of(word: &str) -> Option<String> {
    let word: String = word.nfkc().collect();
    let name = word.strip_prefix('#').unwrap_or(&word);
    (!name.is_empty() && name.chars().all(in_hashtag)).then(|| normalize(name))
}

/// Lucene's `ASCIIFoldingFilter`, which Mastodon's `ASCIIFolding` ports, for
/// the characters a hashtag is likely to hold: a letter whose canonical
/// decomposition is an ASCII letter and combining marks folds to the letter,
/// and the ligatures and stroked letters that do not decompose are spelled
/// out. Anything else, every non-Latin script included, is left as it is.
fn ascii_fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if c.is_ascii() {
            out.push(c);
            continue;
        }
        if let Some(spelled) = fold_special(c) {
            out.push_str(spelled);
            continue;
        }
        let mut decomposed = std::iter::once(c).nfd();
        match decomposed.next() {
            Some(base)
                if base.is_ascii_alphabetic()
                    && decomposed.all(unicode_normalization::char::is_combining_mark) =>
            {
                out.push(base)
            }
            _ => out.push(c),
        }
    }
    out
}

fn fold_special(c: char) -> Option<&'static str> {
    Some(match c {
        'ß' => "ss",
        'æ' => "ae",
        'œ' => "oe",
        'ø' => "o",
        'đ' | 'ð' => "d",
        'ł' => "l",
        'þ' => "th",
        'ħ' => "h",
        'ı' => "i",
        'ŀ' => "l",
        'ŧ' => "t",
        'ĳ' => "ij",
        'ﬀ' => "ff",
        'ﬁ' => "fi",
        'ﬂ' => "fl",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_as_hashtag_normalizer() {
        // spec/lib/hashtag_normalizer_spec.rb
        assert_eq!(normalize("Ｓｙｎｔｈｗａｖｅ"), "synthwave");
        assert_eq!(normalize("ｼｰｻｲﾄﾞﾗｲﾅｰ"), "シーサイドライナー");
        assert_eq!(normalize("#foo"), "foo");
        assert_eq!(normalize("BLÅHAJ"), "blahaj");
        assert_eq!(normalize("ⓢｙｎｔｈｗａｖｅ"), "synthwave");
        assert_eq!(normalize("a·b"), "a·b");
        assert_eq!(normalize("foo bar!"), "foobar");
        assert_eq!(normalize("한국어"), "한국어");
        assert_eq!(normalize("Straße"), "strasse");
    }

    #[test]
    fn a_word_names_a_hashtag_only_whole() {
        for word in ["연친소", "#연친소", "＃연친소"] {
            assert_eq!(name_of(word).as_deref(), Some("연친소"), "{word}");
        }
        assert_eq!(name_of("#BlåHaj").as_deref(), Some("blahaj"));
        for word in ["", "#", "100%", "##a", "a-b", "\"연친소\"", "@alice"] {
            assert_eq!(name_of(word), None, "{word}");
        }
    }
}
