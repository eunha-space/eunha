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

pub mod models;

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
}
