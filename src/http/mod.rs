//! What every HTTP request passes through before a handler has it: the
//! middleware, the client's address, the rate limits, and the parameters.
//!
//! Mastodon: none

pub mod cookies;
pub mod extractors;
pub mod middleware;
pub mod rate_limit;
pub mod remote_ip;
