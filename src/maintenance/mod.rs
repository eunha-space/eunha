//! Clean-ups that run on a schedule, and shutting an instance down.
//!
//! Mastodon: none

pub mod auto_close_registrations;
pub mod collection_item_cleanup;
pub mod ip_cleanup;
pub mod self_destruct;
pub mod vacuum;
