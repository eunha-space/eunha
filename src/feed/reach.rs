//! Whose posts the public feeds show a reader.
//!
//! Mastodon: app/models/public_feed.rb

use crate::{error::AppResult, http::middleware::AuthenticatedUser, state::AppState};

/// Which feed's access settings apply: the live feeds (`PublicFeed`) or the
/// hashtag and link feeds (`TagFeed`, `LinkFeed`).
#[derive(Clone, Copy)]
pub enum FeedKind {
    Live,
    Topic,
}

/// What a public, hashtag or link feed may show the viewer.
pub struct FeedReach {
    /// `incompatible_feed_settings?`: nothing at all.
    pub nothing: bool,
    pub local_only: bool,
    pub remote_only: bool,
}

/// The `require_user!, if: :require_auth?` of the timeline controllers, then
/// `PublicFeed`'s reading of the `*_feed_access` settings: `public` for
/// anyone, `authenticated` for functional users, `disabled` for those whose
/// role may `view_feeds`.
pub async fn feed_reach(
    state: &AppState,
    auth: Option<&AuthenticatedUser>,
    kind: FeedKind,
    local: bool,
    remote: bool,
) -> AppResult<FeedReach> {
    let (local_var, remote_var) = match kind {
        FeedKind::Live => ("local_live_feed_access", "remote_live_feed_access"),
        FeedKind::Topic => ("local_topic_feed_access", "remote_topic_feed_access"),
    };
    let local_setting = crate::settings::string(state, local_var).await;
    let remote_setting = crate::settings::string(state, remote_var).await;
    let require_auth = if local {
        local_setting != "public"
    } else if remote {
        remote_setting != "public"
    } else {
        local_setting != "public" || remote_setting != "public"
    };
    if require_auth {
        crate::http::middleware::require_user(auth)?;
    }
    let local_access = feed_access(state, auth, &local_setting).await;
    let remote_access = feed_access(state, auth, &remote_setting).await;
    let local_only = (local && !remote) || !remote_access;
    let remote_only = (remote && !local) || !local_access;
    Ok(FeedReach {
        nothing: (local_only && !local_access) || (remote_only && !remote_access),
        local_only,
        remote_only,
    })
}

/// `PublicFeed#user_has_access_to_feed?`.
pub(crate) async fn feed_access(
    state: &AppState,
    auth: Option<&AuthenticatedUser>,
    setting: &str,
) -> bool {
    let user = auth.filter(|a| a.user_id.is_some());
    match setting {
        "public" => true,
        "authenticated" => {
            user.is_some_and(|a| a.standing == crate::http::middleware::Standing::Functional)
        }
        "disabled" => match user {
            Some(a) => crate::moderation::role::acting(&state.db, a.account_id)
                .await
                .is_ok_and(|role| role.can(&[crate::moderation::role::flag::VIEW_FEEDS])),
            None => false,
        },
        _ => false,
    }
}
