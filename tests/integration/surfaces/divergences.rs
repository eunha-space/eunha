//! The registry of deliberate differences from Mastodon.
//!
//! eunha aims for behavioural parity, so a difference is either a bug or a
//! decision. `divergences.toml` records the decisions; these tests hold it to
//! the code, because a register nothing checks is one that quietly stops being
//! true.

use std::collections::HashSet;

use eunha::mastodon::{counterparts, divergence};

/// Each entry names files of the release eunha tracks. Recording the next
/// release's fails here for one that is gone, which asks where what the entry
/// differs from went.
#[tokio::test]
async fn test_every_divergence_names_mastodon_files_that_exist() {
    let (tag, files) = counterparts::tracked_files();
    for d in divergence::all() {
        for path in &d.files {
            assert!(
                counterparts::exists(path, &files),
                "divergence `{}` names {path}, which Mastodon {tag} does not have",
                d.id
            );
        }
    }
}

/// Each entry names a test that would fail if the divergence stopped being
/// true, and that test exists. Without this the registry could describe
/// behaviour nothing exercises.
#[tokio::test]
async fn test_every_divergence_points_at_a_test_that_exists() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    for d in divergence::all() {
        let path = root.join(&d.evidence);
        assert!(
            path.is_file(),
            "divergence `{}` cites {} as evidence, which does not exist",
            d.id,
            d.evidence
        );
    }
}

/// Entries are complete and distinct: an id that repeats, or a field left
/// empty, makes the registry harder to trust than no registry.
#[tokio::test]
async fn test_entries_are_distinct_and_filled_in() {
    let divergences = divergence::all();
    assert!(
        !divergences.is_empty(),
        "the registry is empty; if eunha has stopped diverging, say so here \
         rather than deleting the file"
    );

    let additions = divergence::additions();
    for (id, what) in &additions {
        assert!(!what.trim().is_empty(), "addition `{id}` says nothing");
    }

    let mut seen: HashSet<String> = additions.into_keys().collect();
    for d in &divergences {
        assert!(
            seen.insert(d.id.clone()),
            "duplicate divergence id `{}`",
            d.id
        );
        assert!(
            d.id.chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
            "divergence id `{}` should be kebab-case",
            d.id
        );
        for (field, value) in [
            ("summary", &d.summary),
            ("mastodon", &d.mastodon),
            ("eunha", &d.eunha),
            ("why", &d.why),
            ("since", &d.since),
        ] {
            assert!(
                !value.trim().is_empty(),
                "divergence `{}` leaves `{field}` empty",
                d.id
            );
        }
        // `why` should give a reason rather than restate what was done.
        assert!(
            d.why.trim() != d.eunha.trim(),
            "divergence `{}` restates itself instead of giving a reason",
            d.id
        );
    }
}
