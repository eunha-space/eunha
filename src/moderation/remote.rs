//! A remote account's own server suspending it, as `ActivityPub::
//! ProcessAccountService#set_suspension!` reads it from the actor's
//! `suspended` property.
//!
//! Mastodon: app/services/activitypub/process_account_service.rb
//! Mastodon: app/services/unsuspend_account_service.rb

use anyhow::Result;

use crate::accounts::deletion::suspension_origin;
use crate::db::models::Account;
use crate::state::AppState;

/// `set_suspension!` and `after_suspension_change!`: follow the actor's
/// `suspended` flag, unless a moderator here suspended the account, which only
/// a moderator here undoes. Returns whether the account is suspended now.
pub async fn set_suspension(state: &AppState, account: &Account, suspended: bool) -> Result<bool> {
    let is_suspended = account.suspended_at.is_some();
    if is_suspended && account.suspension_origin != Some(suspension_origin::REMOTE) {
        return Ok(true);
    }
    if is_suspended && !suspended {
        crate::accounts::deletion::unsuspend(state, account.id).await?;
        super::suspension::unsuspend_later(state, account.id).await;
        Ok(false)
    } else if !is_suspended && suspended {
        crate::accounts::deletion::suspend(state, account.id, suspension_origin::REMOTE, true)
            .await?;
        super::suspension::suspend_later(state, account.id).await;
        Ok(true)
    } else {
        Ok(is_suspended)
    }
}

/// `UnsuspendAccountService#refresh_remote_account!`: fetch the actor again and
/// take its suspension state from what its server says now.
///
/// Boxed, as a `Send` future: it can set off `UnsuspendAccountService`, which
/// calls it, and the compiler cannot see through that cycle.
pub fn refresh<'a>(
    state: &'a AppState,
    account: &'a Account,
) -> futures::future::BoxFuture<'a, Result<()>> {
    Box::pin(refresh_inner(state, account))
}

async fn refresh_inner(state: &AppState, account: &Account) -> Result<()> {
    let Some(uri) = account.stored_uri() else {
        return Ok(());
    };
    let actor = crate::federation::fetch::signed_get_json(state, uri).await?;
    if actor.get("id").and_then(|id| id.as_str()) != Some(uri) {
        return Ok(());
    }
    let suspended = actor
        .get("suspended")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    set_suspension(state, account, suspended).await?;
    Ok(())
}
