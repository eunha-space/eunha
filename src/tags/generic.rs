//! Hashtags too generic to trend: everyday words, such as `#art` or `#일상`,
//! which people tag posts with whatever is going on. Unless a moderator
//! allowed one, it stays out of the trends and of their review queue while the
//! `skip_generic_hashtags` setting is on (divergences.toml,
//! `generic-hashtags-do-not-trend`).
//!
//! Mastodon: none

use std::collections::HashSet;
use std::sync::LazyLock;

use crate::state::AppState;

static WORDS: LazyLock<HashSet<&'static str>> = LazyLock::new(|| words().collect());

fn words() -> impl Iterator<Item = &'static str> {
    include_str!("../generic_hashtags.txt")
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
}

/// Whether the whole of a hashtag's normalized `name` is a generic word.
fn is_generic(name: &str) -> bool {
    WORDS.contains(name)
}

/// The settings that decide whether a hashtag nobody reviewed may trend.
#[derive(Debug, Clone, Copy)]
pub struct Policy {
    trendable_by_default: bool,
    skip_generic: bool,
}

impl Policy {
    pub async fn load(state: &AppState) -> Self {
        Self {
            trendable_by_default: crate::settings::boolean(state, "trendable_by_default").await,
            skip_generic: crate::settings::boolean(state, "skip_generic_hashtags").await,
        }
    }

    /// Whether a hashtag is kept out of the trends for being generic.
    /// `trendable` is its column, which is null until a moderator decides.
    pub fn skips(self, name: &str, trendable: Option<bool>) -> bool {
        self.skip_generic && trendable.is_none() && is_generic(name)
    }

    /// `Tag#trendable`: the column, else `trendable_by_default`, but for a
    /// generic one.
    pub fn trendable(self, name: &str, trendable: Option<bool>) -> bool {
        trendable.unwrap_or(self.trendable_by_default && !self.skips(name, trendable))
    }
}

#[cfg(test)]
mod tests {
    use crate::tags::generic::*;

    #[test]
    fn words_are_spelled_as_hashtags_are_kept() {
        let mut seen = HashSet::new();
        for word in words() {
            assert_eq!(crate::search::tags::normalize(word), word);
            assert!(seen.insert(word), "{word} is listed twice");
        }
    }

    #[test]
    fn only_a_whole_generic_word_is_generic() {
        for name in ["art", "photos", "일상", "写真"] {
            assert!(is_generic(name), "{name}");
        }
        for name in ["silentsunday", "artemis", "election", "지진", "trump"] {
            assert!(!is_generic(name), "{name}");
        }
    }

    #[test]
    fn a_moderators_decision_comes_first() {
        let on = Policy {
            trendable_by_default: true,
            skip_generic: true,
        };
        assert!(!on.trendable("art", None));
        assert!(on.trendable("art", Some(true)));
        assert!(!on.skips("art", Some(true)));
        assert!(on.trendable("eurovision", None));
        let off = Policy {
            skip_generic: false,
            ..on
        };
        assert!(off.trendable("art", None));
    }
}
