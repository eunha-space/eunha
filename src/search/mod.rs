//! Search, as Mastodon's `SearchService` and the services it calls do it.
//!
//! Without Elasticsearch, accounts are found with PostgreSQL's text search,
//! hashtags by name prefix, and posts by literal substring.
//! With it (crate::search::elasticsearch), the search server answers first
//! and the database only when it fails. Either way the posts tagged with the
//! words are found too (crate::search::tagged). docs/operating/search.md
//! describes both backends.
//!
//! Mastodon: app/services/search_service.rb

pub mod accounts;
pub mod elasticsearch;
pub mod index;
pub mod peers;
pub mod query;
pub mod statuses;
pub mod tagged;
pub mod tags;

use crate::state::AppState;

/// `SearchService::QUOTE_EQUIVALENT_CHARACTERS`, each read as `"`.
const QUOTE_EQUIVALENTS: [char; 11] = ['“', '”', '„', '«', '»', '「', '」', '『', '』', '《', '》'];

/// `query&.strip&.gsub(QUOTE_EQUIVALENT_CHARACTERS, '"')`.
pub fn normalize_query(query: &str) -> String {
    query
        .trim()
        .chars()
        .map(|c| {
            if QUOTE_EQUIVALENTS.contains(&c) {
                '"'
            } else {
                c
            }
        })
        .collect()
}

/// `TagManager#local_domain?`: this instance's domain, a trailing slash and
/// case aside.
pub fn is_local_domain(state: &AppState, domain: &str) -> bool {
    domain
        .strip_suffix('/')
        .unwrap_or(domain)
        .eq_ignore_ascii_case(&state.instance.local_domain)
}

/// ActiveRecord's `sanitize_sql_like`: `\`, `%` and `_` escaped with `\`.
pub fn sanitize_sql_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_equivalents_become_quotes() {
        assert_eq!(normalize_query("  «hello» “world” "), "\"hello\" \"world\"");
    }

    #[test]
    fn like_metacharacters_are_escaped() {
        assert_eq!(sanitize_sql_like(r"a_b%c\d"), r"a\_b\%c\\d");
    }
}
