//! What the API answers with: Mastodon's REST entities, and how accounts and
//! posts become them. Streaming, push, mail and the web pages render with
//! these too.
//!
//! Mastodon: app/serializers/rest/

pub mod convert;
pub mod feature_approval;
pub mod formatting;
pub mod statuses;
pub mod types;
