//! What the API answers with: Mastodon's REST entities, and how accounts and
//! posts become them. Streaming, push, mail and the web pages render with
//! these too.
//!
//! Mastodon: app/serializers/rest/

pub mod accounts;
pub mod admin_accounts;
pub mod admin_reports;
pub mod announcements;
pub mod collections;
pub mod convert;
pub mod feature_approval;
pub mod formatting;
pub mod notifications;
pub mod polls;
pub mod posts_above;
pub mod preview_cards;
pub mod status_lists;
pub mod statuses;
pub mod types;
