//! What a member's filters may hold, and telling their open clients that they
//! changed.
//!
//! Mastodon: app/models/custom_filter.rb

use crate::state::AppState;

pub async fn publish_filters_changed(state: &AppState, account_id: i64) {
    state.streaming.filters_changed(account_id).await;
}

/// Maximum filter title length (Mastodon `CustomFilter::TITLE_LENGTH_LIMIT`).
pub const FILTER_TITLE_MAX: usize = 256;

/// Valid filter contexts (Mastodon `CustomFilter::VALID_CONTEXTS`).
pub const VALID_FILTER_CONTEXTS: &[&str] =
    &["home", "notifications", "public", "thread", "account"];
