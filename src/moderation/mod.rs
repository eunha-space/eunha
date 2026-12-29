//! Moderation: Mastodon's roles and policies, the admin action log, account
//! actions and strikes, and what suspending an account sets in motion.
//!
//! Mastodon: none

pub mod account_action;
pub mod action_log;
pub mod appeal;
pub mod declared_lists;
pub mod domain_block;
pub mod domain_purge;
pub mod fires;
pub mod history;
pub mod lists;
pub mod moderation_action;
pub mod notification_policy;
pub mod remote;
pub mod report_service;
pub mod role;
pub mod rules;
pub mod severance;
pub mod signup;
pub mod suspension;
pub mod warning;
pub mod webhooks;

/// `Report::COMMENT_SIZE_LIMIT`, for local reports.
pub const COMMENT_SIZE_LIMIT: usize = 1_000;
