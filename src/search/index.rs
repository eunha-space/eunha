//! The indexes that let PostgreSQL find words in the posts without reading
//! every one of them, for an instance without Elasticsearch.
//!
//!  -  [`TRIGRAMS`], over every three characters in a row of a post's text and
//!     content warning, which `ILIKE '%…%'` ([`super::statuses`]) reads. It
//!     has nothing for a query of two characters, and in a database whose
//!     `LC_CTYPE` is `C`, nothing for Korean.
//!  -  [`PAIRS`], over every two Korean, Chinese or Japanese letters in a row,
//!     where a word of two is as common as an English one of five. It holds no
//!     others, so it is a tenth of the size, and asks nothing of the locale.
//!
//! They are eunha's own, on Mastodon's table, and named so that the schema
//! check ([`crate::mastodon::schema_check`]) knows them. They are no migration: the
//! first needs the `pg_trgm` extension, which a server may lack or not let the
//! instance's role create, and an instance with Elasticsearch has no use for
//! either.
//!
//! Mastodon: none

use anyhow::{Context, Result};
use sqlx::PgPool;

pub const TRIGRAMS: &str = "eunha_statuses_text_trgm";
pub const PAIRS: &str = "eunha_statuses_text_pairs";
const NAMES: [&str; 2] = [TRIGRAMS, PAIRS];

/// Whether `name` is one of these indexes.
pub fn is_own(name: &str) -> bool {
    NAMES.contains(&name)
}

/// The letters [`PAIRS`] is of, as a range of characters: kana, Hangul's
/// letters, Chinese characters, and Hangul's syllables. [`is_paired`] is the
/// same.
macro_rules! letters {
    () => {
        "[\u{3040}-\u{30ff}\u{3130}-\u{318f}\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}\u{ac00}-\u{d7a3}]"
    };
}

fn is_paired(c: char) -> bool {
    matches!(c,
        '\u{3040}'..='\u{30ff}' | '\u{3130}'..='\u{318f}' | '\u{3400}'..='\u{4dbf}'
        | '\u{4e00}'..='\u{9fff}' | '\u{ac00}'..='\u{d7a3}')
}

/// Every pair of letters in a row in a post. In PL/pgSQL, which does it ten
/// times faster than a function in SQL. A change to what it answers has to
/// come with another name for the index, whose entries are what it answered.
const PAIRS_FUNCTION: &str = concat!(
    "CREATE OR REPLACE FUNCTION eunha.letter_pairs(body text, warning text)
     RETURNS text[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
     DECLARE
         pairs text[] := '{}';
         part text;
         run text[];
     BEGIN
         FOREACH part IN ARRAY ARRAY[body, warning] LOOP
             IF part ~ '",
    letters!(),
    "{2}' THEN
                 FOR run IN SELECT regexp_matches(part, '",
    letters!(),
    "{2,}', 'g') LOOP
                     FOR i IN 1..length(run[1]) - 1 LOOP
                         pairs := pairs || substr(run[1], i, 2);
                     END LOOP;
                 END LOOP;
             END IF;
         END LOOP;
         RETURN pairs;
     END $$"
);

/// The pairs of letters in `query`, each of which a post with the whole of it
/// has too.
pub fn pairs(query: &str) -> Vec<String> {
    let letters: Vec<char> = query.chars().collect();
    let mut pairs: Vec<String> = letters
        .windows(2)
        .filter(|pair| pair.iter().all(|&c| is_paired(c)))
        .map(|pair| pair.iter().collect())
        .collect();
    pairs.sort_unstable();
    pairs.dedup();
    pairs
}

/// Whether [`TRIGRAMS`] can narrow down a search for `query`: it has three
/// letters or digits in a row. For one it cannot, PostgreSQL may still read
/// the index, from end to end, which takes longer than the posts do.
pub fn has_trigram(query: &str) -> bool {
    query
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| word.chars().count() >= 3)
}

/// Whether `query` has a trigram that [`TRIGRAMS`] holds in any locale.
pub fn has_latin_trigram(query: &str) -> bool {
    query
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| word.len() >= 3)
}

/// Whether [`TRIGRAMS`] holds letters other than Latin ones, which it does not
/// in a database whose `LC_CTYPE` is `C`.
pub async fn knows_every_letter(db: &PgPool) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT datctype NOT IN ('C', 'POSIX') FROM pg_database WHERE datname = current_database()",
    )
    .fetch_one(db)
    .await
}

/// Whether [`PAIRS`] is there to be read. An instance served before its first
/// `eunha migrate`, or whose index is still being built, has none.
pub async fn has_pairs(db: &PgPool) -> sqlx::Result<bool> {
    Ok(valid(db, PAIRS).await? == Some(true))
}

/// What [`ensure`] did to an index.
#[derive(Debug, PartialEq, Eq)]
pub enum Ensured {
    Built(&'static str),
    Dropped(&'static str),
    /// It could not be built, and search goes on without it.
    Unavailable(&'static str, String),
}

/// Builds the indexes if the instance searches with PostgreSQL (`wanted`), and
/// drops them otherwise, saying nothing of those that are as they should be.
/// Posts can be written meanwhile (`CONCURRENTLY`).
pub async fn ensure(db: &PgPool, wanted: bool) -> Result<Vec<Ensured>> {
    let mut done = Vec::new();
    for name in NAMES {
        // An index whose build was cut short is there, but not valid.
        let valid = valid(db, name)
            .await
            .context("looking for the search index")?;
        if wanted && valid == Some(true) || !wanted && valid.is_none() {
            continue;
        }
        if valid.is_some() {
            execute(db, format!("DROP INDEX CONCURRENTLY public.{name}"))
                .await
                .context("dropping the search index")?;
        }
        done.push(if !wanted {
            Ensured::Dropped(name)
        } else {
            match build(db, name).await {
                Ok(()) => Ensured::Built(name),
                Err(error) => Ensured::Unavailable(name, error.to_string()),
            }
        });
    }
    Ok(done)
}

/// Whether the index is valid, or `None` where there is none.
async fn valid(db: &PgPool, name: &str) -> sqlx::Result<Option<bool>> {
    sqlx::query_scalar(
        "SELECT x.indisvalid FROM pg_index x
         JOIN pg_class c ON c.oid = x.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1",
    )
    .bind(name)
    .fetch_optional(db)
    .await
}

async fn build(db: &PgPool, name: &str) -> sqlx::Result<()> {
    let keys = if name == PAIRS {
        execute(db, PAIRS_FUNCTION.into()).await?;
        "eunha.letter_pairs(text, spoiler_text)".to_owned()
    } else {
        execute(
            db,
            "CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA eunha".into(),
        )
        .await?;
        // It may have been there already, in another schema.
        let schema: String = sqlx::query_scalar(
            "SELECT quote_ident(n.nspname) FROM pg_extension e
             JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm'",
        )
        .fetch_one(db)
        .await?;
        format!("text {schema}.gin_trgm_ops, spoiler_text {schema}.gin_trgm_ops")
    };
    execute(
        db,
        format!(
            "CREATE INDEX CONCURRENTLY {name} ON public.statuses USING gin ({keys}) \
             WHERE deleted_at IS NULL AND reblog_of_id IS NULL"
        ),
    )
    .await?;
    if name == PAIRS {
        // How common each pair is, which decides whether the index is worth
        // reading, is only known once the posts are analyzed with it there.
        execute(db, "ANALYZE public.statuses".into()).await?;
    }
    Ok(())
}

async fn execute(db: &PgPool, sql: String) -> sqlx::Result<()> {
    sqlx::query(sqlx::AssertSqlSafe(sql)).execute(db).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_is_cut_into_pairs_of_letters() {
        assert_eq!(pairs("은하"), ["은하"]);
        assert_eq!(pairs("은하수 은하"), ["은하", "하수"]);
        assert_eq!(pairs("銀河 ギンガ"), ["ギン", "ンガ", "銀河"]);
        for none in ["", "은", "은 하", "AI", "5월", "hello"] {
            assert!(pairs(none).is_empty(), "{none}");
        }
    }

    #[test]
    fn a_trigram_takes_three_letters_in_a_row() {
        for query in ["cat", "a cat", "은하수", "2026"] {
            assert!(has_trigram(query), "{query}");
        }
        for query in ["", "AI", "a b c", "C++", "5월", "은하"] {
            assert!(!has_trigram(query), "{query}");
        }
        assert!(has_latin_trigram("은하 cat"));
        assert!(!has_latin_trigram("은하수 AI"));
    }
}
