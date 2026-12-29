//! Accounts as the admin API and webhooks show them.
//!
//! Mastodon: app/serializers/rest/admin/account_serializer.rb

use crate::{
    db::models, entities::types::Account as ApiAccount, error::AppResult, moderation::role::Role,
    state::AppState,
};
use serde::Serialize;

// ── REST::Admin::AccountSerializer ────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct AdminAccount {
    pub id: String,
    pub username: String,
    pub domain: Option<String>,
    pub created_at: String,
    pub email: Option<String>,
    pub ip: Option<String>,
    pub confirmed: Option<bool>,
    pub suspended: bool,
    pub silenced: bool,
    pub sensitized: bool,
    pub disabled: Option<bool>,
    pub approved: Option<bool>,
    pub locale: Option<String>,
    pub invite_request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_by_application_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invited_by_account_id: Option<String>,
    pub ips: Option<Vec<AdminIp>>,
    pub account: ApiAccount,
    pub role: Option<RoleEntity>,
}

/// `REST::Admin::IpSerializer`.
#[derive(Debug, Serialize)]
pub struct AdminIp {
    pub ip: String,
    pub used_at: Option<String>,
}

/// `REST::RoleSerializer`.
#[derive(Debug, Serialize)]
pub struct RoleEntity {
    pub id: String,
    pub name: String,
    pub permissions: String,
    pub color: String,
    pub highlighted: bool,
    pub collection_limit: i32,
}

impl RoleEntity {
    pub fn of(role: &Role) -> Self {
        Self {
            id: role.id.unwrap_or_default().to_string(),
            name: role.name.clone(),
            permissions: role.computed.to_string(),
            color: role.color.clone(),
            highlighted: role.highlighted,
            collection_limit: role.collection_limit,
        }
    }
}

pub(crate) struct UserFacts {
    pub(crate) id: i64,
    pub(crate) email: String,
    pub(crate) confirmed: bool,
    pub(crate) approved: bool,
    pub(crate) disabled: bool,
    pub(crate) locale: Option<String>,
    pub(crate) created_by_application_id: Option<i64>,
    pub(crate) invite_request: Option<String>,
    pub(crate) invited_by_account_id: Option<i64>,
}

pub(crate) async fn user_facts(state: &AppState, account_id: i64) -> AppResult<Option<UserFacts>> {
    Ok(sqlx::query_as!(
        UserFacts,
        r#"SELECT u.id, u.email, (u.confirmed_at IS NOT NULL) AS "confirmed!", u.approved,
                  u.disabled, u.locale, u.created_by_application_id,
                  (SELECT r.text FROM user_invite_requests r WHERE r.user_id = u.id
                   ORDER BY r.id LIMIT 1) AS "invite_request?",
                  inviter.account_id AS "invited_by_account_id?"
           FROM users u
           LEFT JOIN invites i ON i.id = u.invite_id
           LEFT JOIN users inviter ON inviter.id = i.user_id
           WHERE u.account_id = $1"#,
        account_id,
    )
    .fetch_optional(&state.db)
    .await?)
}

/// `REST::Admin::AccountSerializer`.
pub async fn build_admin_account(
    state: &AppState,
    account: &models::Account,
) -> AppResult<AdminAccount> {
    let user = user_facts(state, account.id).await?;
    let role = crate::moderation::role::of_account(&state.db, account.id).await?;
    let ips = match &user {
        Some(u) => Some(
            sqlx::query!(
                r#"SELECT host(ip) AS "ip!", used_at FROM user_ips WHERE user_id = $1
                   ORDER BY used_at DESC"#,
                u.id,
            )
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .map(|r| AdminIp {
                ip: r.ip,
                used_at: r.used_at.map(crate::entities::convert::mastodon_date),
            })
            .collect::<Vec<_>>(),
        ),
        None => None,
    };
    let ip = ips
        .as_ref()
        .and_then(|ips| ips.first())
        .map(|i| i.ip.clone());
    Ok(AdminAccount {
        id: account.id.to_string(),
        username: account.username.clone(),
        domain: account.domain.clone(),
        created_at: crate::entities::convert::mastodon_date(account.created_at),
        email: user.as_ref().map(|u| u.email.clone()),
        ip,
        confirmed: user.as_ref().map(|u| u.confirmed),
        suspended: account.suspended_at.is_some(),
        silenced: account.silenced_at.is_some(),
        sensitized: account.sensitized_at.is_some(),
        disabled: user.as_ref().map(|u| u.disabled),
        approved: user.as_ref().map(|u| u.approved),
        locale: user.as_ref().and_then(|u| u.locale.clone()),
        invite_request: user.as_ref().and_then(|u| u.invite_request.clone()),
        created_by_application_id: user
            .as_ref()
            .and_then(|u| u.created_by_application_id)
            .map(|id| id.to_string()),
        invited_by_account_id: user
            .as_ref()
            .and_then(|u| u.invited_by_account_id)
            .map(|id| id.to_string()),
        ips,
        account: crate::entities::accounts::account_to_api(state, account).await,
        role: role.as_ref().map(RoleEntity::of),
    })
}
