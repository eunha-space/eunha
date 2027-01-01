//! Where eunha deliberately differs from the Mastodon release it implements.
//!
//! eunha aims for behavioural parity, so a difference is either a bug or a
//! decision. `divergences.toml` is where the decisions are recorded, and this
//! module reads it so that tests can hold it to the code — prose that nothing
//! checks is prose that stops being true.
//!
//! The part that earns its keep over time is [`Divergence::files`], the
//! Mastodon files that do what an entry differs from. A divergence that was
//! right against one release is not automatically right against the next:
//! upstream may have adopted the same idea, changed the thing being diverged
//! from, or ruled it out. `eunha-schema changes` lists the entries whose files a
//! release changed, and the rest need no other look.
//!
//! Mastodon: none

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;

use crate::mastodon::counterparts::covers;

/// What kind of difference an entry describes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// eunha does something Mastodon does not.
    Addition,
    /// Mastodon does something eunha does not.
    Omission,
    /// Both do it, differently.
    Behaviour,
}

impl Kind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Addition => "addition",
            Self::Omission => "omission",
            Self::Behaviour => "behaviour",
        }
    }
}

/// One recorded decision to differ.
#[derive(Debug, Clone, Deserialize)]
pub struct Divergence {
    /// Stable kebab-case identifier, referenced from commits and issues.
    pub id: String,
    pub kind: Kind,
    pub summary: String,
    /// What the tracked Mastodon release does.
    pub mastodon: String,
    /// What eunha does instead.
    pub eunha: String,
    /// Why — the reason, not a restatement of `eunha`.
    pub why: String,
    /// The Mastodon files that do what this differs from, or a directory of
    /// them with a `/` at its end, as counterpart lines name them.
    pub files: Vec<String>,
    /// A test that would fail if this stopped being true.
    pub evidence: String,
    /// The Mastodon release this was introduced against.
    pub since: String,
}

impl Divergence {
    /// Whether a release that changed `changed` asks for another look. One that
    /// names no file always does.
    #[must_use]
    pub fn is_due(&self, changed: &[&str]) -> bool {
        self.files.is_empty()
            || self
                .files
                .iter()
                .any(|path| changed.iter().any(|file| covers(path, file)))
    }
}

#[derive(Debug, Deserialize)]
struct Registry {
    additions: BTreeMap<String, String>,
    fields: BTreeMap<String, BTreeSet<String>>,
    #[serde(default, rename = "divergence")]
    divergences: Vec<Divergence>,
}

fn registry() -> Registry {
    toml::from_str(include_str!("../../divergences.toml"))
        .expect("divergences.toml is not a valid registry")
}

/// Every recorded divergence.
///
/// # Panics
/// Panics if `divergences.toml` is not valid, which would mean the file was
/// edited into a state no test could read.
#[must_use]
pub fn all() -> Vec<Divergence> {
    registry().divergences
}

/// What the API has that Mastodon's has not, by id.
///
/// # Panics
/// As [`all`].
#[must_use]
pub fn additions() -> BTreeMap<String, String> {
    registry().additions
}

/// The fields Mastodon's entities do not have, by the entity of
/// *mastodon/entities.json* they are on.
///
/// # Panics
/// As [`all`].
#[must_use]
pub fn fields() -> BTreeMap<String, BTreeSet<String>> {
    registry().fields
}

#[cfg(test)]
mod tests {
    use crate::mastodon::divergence::*;

    #[test]
    fn a_divergence_is_due_when_one_of_its_files_changed() {
        let entry = |files: &[&str]| Divergence {
            id: String::new(),
            kind: Kind::Behaviour,
            summary: String::new(),
            mastodon: String::new(),
            eunha: String::new(),
            why: String::new(),
            files: files.iter().map(|f| (*f).to_owned()).collect(),
            evidence: String::new(),
            since: String::new(),
        };
        let changed = ["app/models/trends/tags.rb", "app/models/user.rb"];
        assert!(entry(&["app/models/user.rb"]).is_due(&changed));
        assert!(entry(&["app/lib/request.rb", "app/models/trends/"]).is_due(&changed));
        assert!(!entry(&["app/lib/request.rb"]).is_due(&changed));
        assert!(entry(&[]).is_due(&changed));
    }
}
