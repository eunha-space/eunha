//! Database row types.
//!
//! The queries sqlx checks at compile time name their columns. Those macros
//! read a row's columns by position, in the order the query was prepared
//! against, so a `SELECT *` or `RETURNING *` would read whatever a database
//! keeps in that position. A Mastodon database that grew by migration keeps
//! its columns in another order than one built from `schema.rb`, and eunha is
//! meant to run on either.
//!
//! Mastodon: none

pub mod lookup;
pub mod migrate;
pub mod models;
pub mod snowflake;

/// `statuses.ordered_media_attachment_ids` and
/// `status_edits.ordered_media_attachment_ids`, as *sqlx.toml* has the query
/// macros read them: the ids, without any NULL among them.
///
/// The column is a `bigint[]`, and nothing stops an element of it from being
/// NULL. A Mastodon database can hold one (an attachment that was never
/// saved, so had no id, when the post's order was recorded), and Mastodon
/// reads past it: `Status#ordered_media_attachments` keeps only the ids that
/// name an attachment. A `Vec<i64>` instead fails the whole row ("unexpected
/// null"), which made seoul.earth answer an account's posts with a 500.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MediaIds(pub Vec<i64>);

impl std::ops::Deref for MediaIds {
    type Target = Vec<i64>;

    fn deref(&self) -> &Vec<i64> {
        &self.0
    }
}

impl From<Vec<i64>> for MediaIds {
    fn from(ids: Vec<i64>) -> Self {
        Self(ids)
    }
}

impl From<MediaIds> for Vec<i64> {
    fn from(ids: MediaIds) -> Self {
        ids.0
    }
}

impl PartialEq<Vec<i64>> for MediaIds {
    fn eq(&self, other: &Vec<i64>) -> bool {
        &self.0 == other
    }
}

impl sqlx::Type<sqlx::Postgres> for MediaIds {
    fn type_info() -> sqlx::postgres::PgTypeInfo {
        <Vec<i64> as sqlx::Type<sqlx::Postgres>>::type_info()
    }

    fn compatible(ty: &sqlx::postgres::PgTypeInfo) -> bool {
        <Vec<i64> as sqlx::Type<sqlx::Postgres>>::compatible(ty)
    }
}

impl<'r> sqlx::Decode<'r, sqlx::Postgres> for MediaIds {
    fn decode(value: sqlx::postgres::PgValueRef<'r>) -> Result<Self, sqlx::error::BoxDynError> {
        let ids = <Vec<Option<i64>> as sqlx::Decode<sqlx::Postgres>>::decode(value)?;
        Ok(Self(ids.into_iter().flatten().collect()))
    }
}

impl sqlx::Encode<'_, sqlx::Postgres> for MediaIds {
    fn encode_by_ref(
        &self,
        buf: &mut sqlx::postgres::PgArgumentBuffer,
    ) -> Result<sqlx::encode::IsNull, sqlx::error::BoxDynError> {
        <Vec<i64> as sqlx::Encode<sqlx::Postgres>>::encode_by_ref(&self.0, buf)
    }
}

#[cfg(test)]
mod tests {
    /// Where `sql` selects or returns every column of a row, outside any
    /// parentheses: what reaches the caller, not a subquery or a CTE that
    /// the outer query then names its columns from.
    fn top_level_stars(sql: &str) -> Vec<usize> {
        let star = regex::Regex::new(
            r"(?i)(\bSELECT\s+(?:DISTINCT\s+)?|\bRETURNING\s+|,\s*)(\w+\.)?\*(?:[^\w(]|$)",
        )
        .unwrap();
        star.find_iter(sql)
            .map(|m| m.start())
            .filter(|&at| {
                let (mut depth, mut quoted) = (0i32, false);
                for c in sql[..at].chars() {
                    match c {
                        '\'' => quoted = !quoted,
                        '(' if !quoted => depth += 1,
                        ')' if !quoted => depth -= 1,
                        _ => {}
                    }
                }
                depth == 0
            })
            .collect()
    }

    #[test]
    fn finds_only_the_stars_a_caller_reads() {
        assert_eq!(top_level_stars("SELECT * FROM accounts").len(), 1);
        assert_eq!(top_level_stars("SELECT a.* FROM accounts a").len(), 1);
        assert_eq!(
            top_level_stars("UPDATE lists SET x = 1 RETURNING *").len(),
            1
        );
        assert!(top_level_stars("SELECT count(*) FROM accounts").is_empty());
        assert!(top_level_stars("SELECT id FROM t WHERE x IN (SELECT * FROM y)").is_empty());
        assert!(top_level_stars("SELECT a * 2 FROM t").is_empty());
    }

    /// Every compile-time-checked query names its columns.
    #[test]
    fn checked_queries_name_their_columns() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(".sqlx");
        let mut offenders = vec![];
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let cached: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let query = cached["query"].as_str().unwrap_or_default();
            if !top_level_stars(query).is_empty() {
                offenders.push(query.split_whitespace().collect::<Vec<_>>().join(" "));
            }
        }
        assert!(
            offenders.is_empty(),
            "these queries read columns by position; list the columns instead:\n{}",
            offenders.join("\n")
        );
    }

    /// A query whose statement is not kept (`persistent(false)`) runs in a
    /// transaction. sqlx prepares it, without a name, and runs it in two
    /// steps, and between them a pooler in transaction mode may hand the
    /// server connection to another client: eunha.space's then failed
    /// searches with "unnamed prepared statement does not exist".
    #[test]
    fn unnamed_statements_run_in_a_transaction() {
        let unnamed = concat!(".persistent", "(false)");
        let mut pending = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
        let mut offenders = vec![];
        while let Some(path) = pending.pop() {
            if path.is_dir() {
                pending.extend(
                    std::fs::read_dir(&path)
                        .unwrap()
                        .map(|entry| entry.unwrap().path()),
                );
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                let source = std::fs::read_to_string(&path).unwrap();
                offenders.extend(
                    source
                        .split(unnamed)
                        .skip(1)
                        .filter(|rest| {
                            !rest
                                .split(".await")
                                .next()
                                .is_some_and(|call| call.contains("(&mut *tx)"))
                        })
                        .map(|_| path.display().to_string()),
                );
            }
        }
        assert!(
            offenders.is_empty(),
            "run these on `&mut *tx`, a transaction: {offenders:#?}"
        );
    }
}
