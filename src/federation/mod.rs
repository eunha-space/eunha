//! ActivityPub federation: building, delivering and fetching activities and
//! the objects they carry.
//!
//! Mastodon: none

pub mod activity;
pub mod addressing;
pub mod backfill;
pub mod collections;
pub mod consent;
pub mod context_helper;
pub mod date_time;
pub mod delivery;
pub mod delivery_failures;
pub mod featured;
pub mod featured_collections;
pub mod fetch;
pub mod fetch_resource;
pub mod followers_synchronization;
pub mod forwarder;
pub mod handle;
pub mod inbox;
pub mod instance_actor;
pub mod interactions;
pub mod json_ld;
pub mod json_ld_contexts;
pub mod json_ld_helper;
pub mod keypair;
pub mod local_uri;
pub mod moderation;
pub mod note;
pub mod objects;
pub mod portable;
pub mod process_account;
pub mod relationships;
pub mod relays;
pub mod replies;
pub mod tag;
pub mod tag_manager;
pub mod tagged_collections;
pub mod webfinger;

/// The most `Mention`s an object eunha receives or fetches may hold: each
/// unknown one is an inline fetch in `Create#process_mention`, and a
/// `MentionResolveWorker` with seven retries when that fails. Mastodon has no
/// such limit (the `inbound-payload-limits` divergence); ojak's own default is
/// 500.
pub const MAX_MENTIONS: usize = 100;

/// What eunha holds an inbound activity, and an object it fetches, to:
/// ojak's payload limits, with [`MAX_MENTIONS`].
#[must_use]
pub fn payload_limits() -> ojak::limits::PayloadLimits {
    ojak::limits::PayloadLimits {
        max_mentions: MAX_MENTIONS,
        ..ojak::limits::PayloadLimits::default()
    }
}
