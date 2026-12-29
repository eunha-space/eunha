//! The registry of deliberate differences from Mastodon.
//!
//! eunha aims for behavioural parity, so a difference is either a bug or a
//! decision. `divergences.toml` records the decisions; these tests hold it to
//! the code, because a register nothing checks is one that quietly stops being
//! true.

use std::collections::HashSet;

use eunha::mastodon::divergence;

/// Every divergence has been weighed against the release eunha now tracks.
///
/// This is the test that makes the registry worth keeping. Adopting a new
/// Mastodon release fails here until each entry is looked at again: upstream may
/// have adopted the same idea, changed what is being diverged from, or ruled it
/// out, and none of those show up on their own.
#[tokio::test]
async fn test_every_divergence_was_reviewed_for_the_tracked_release() {
    let stale = divergence::needing_review();
    assert!(
        stale.is_empty(),
        "eunha tracks Mastodon {}, but {} divergence(s) were last judged against \
         an earlier release. Re-examine each against {} — has upstream adopted \
         it, changed it, or ruled it out? — then move `reviewed_for` forward:\n{}",
        eunha::version::MASTODON,
        stale.len(),
        eunha::version::MASTODON,
        stale
            .iter()
            .map(|d| format!("  {} (reviewed for {})", d.id, d.reviewed_for))
            .collect::<Vec<_>>()
            .join("\n")
    );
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

    let mut seen = HashSet::new();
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

/// A divergence cannot claim to predate the release it was reviewed for.
#[tokio::test]
async fn test_versions_are_coherent() {
    for d in divergence::all() {
        assert!(
            release_order(&d.since) <= release_order(&d.reviewed_for),
            "divergence `{}` was introduced against {} but reviewed for {}",
            d.id,
            d.since,
            d.reviewed_for
        );
    }
}

/// A release's place in order, as semver has it: by its numbers, then a
/// prerelease (`5.0.0-beta.1`, `5.0.0-rc.3`) before the release it leads to.
fn release_order(version: &str) -> (Vec<u32>, bool, Vec<(u32, String)>) {
    let (core, prerelease) = match version.split_once('-') {
        Some((core, prerelease)) => (core, Some(prerelease)),
        None => (version, None),
    };
    let numbers = core.split('.').filter_map(|p| p.parse().ok()).collect();
    // A field that is a number sorts before one that is not.
    let fields = prerelease
        .map(|p| {
            p.split('.')
                .map(|field| match field.parse::<u32>() {
                    Ok(n) => (n, String::new()),
                    Err(_) => (u32::MAX, field.to_owned()),
                })
                .collect()
        })
        .unwrap_or_default();
    (numbers, prerelease.is_none(), fields)
}

#[test]
fn releases_are_ordered_as_semver_orders_them() {
    assert!(release_order("5.0.0-beta.1") < release_order("5.0.0-rc.3"));
    assert!(release_order("5.0.0-rc.2") < release_order("5.0.0-rc.3"));
    assert!(release_order("5.0.0-rc.3") < release_order("5.0.0"));
    assert!(release_order("4.7.6") < release_order("5.0.0-beta.1"));
    assert!(release_order("4.7.10") > release_order("4.7.9"));
}
