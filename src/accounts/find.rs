//! Finding the account a request names.
//!
//! Mastodon: app/controllers/api/v1/accounts_controller.rb

use crate::{
    db::{lookup, models::Account},
    error::{AppError, AppResult},
    state::AppState,
};

/// `Account.without_requested_deletion.find(id)`, the `set_account` of
/// `AccountsController` and of the controllers under `Accounts::`: an
/// account whose deletion was asked for is a 404, like one that never was.
/// A suspended one is found, and is served as the blanked tombstone.
pub async fn find_account(state: &AppState, id: i64) -> AppResult<Account> {
    let account = fetch_account(state, id).await?;
    if account.is_deleted() {
        return Err(AppError::NotFound);
    }
    Ok(account)
}

/// [`find_account`], then `AccountsController`'s `check_account_approval`
/// and `check_account_confirmation`: a local account whose user is
/// unconfirmed, pending approval, or gone is a 404 too.
pub async fn find_visible_account(state: &AppState, id: i64) -> AppResult<Account> {
    let account = find_account(state, id).await?;
    if account.domain.is_none() {
        let approval_required = crate::settings::registrations_mode(state)
            .await
            .approval_required();
        let ok = sqlx::query_scalar!(
            r#"SELECT u.confirmed_at IS NOT NULL
                 AND (u.approved OR NOT $2) AS "ok!"
               FROM users u
               WHERE u.account_id = $1"#,
            account.id,
            approval_required,
        )
        .fetch_optional(&state.db)
        .await?;
        match ok {
            None | Some(false) => return Err(AppError::NotFound),
            _ => {}
        }
    }
    Ok(account)
}

// ── Helpers ────────────────────────────────────────────────────────────────

pub async fn fetch_account(state: &AppState, id: i64) -> AppResult<Account> {
    lookup::account(&state.db, id)
        .await?
        .ok_or(AppError::NotFound)
}
