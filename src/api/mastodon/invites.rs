//! Invites over REST: listing, creating and deleting them.
//!
//! Mastodon: app/controllers/api/v1/invites_controller.rb, app/models/invite.rb

use crate::{
    error::{AppError, AppResult},
    http::middleware::{AuthenticatedUser, ResolvedInstance},
    state::AppState,
};
use axum::{
    extract::{Extension, Path},
    http::StatusCode,
    Json,
};
use chrono::NaiveDateTime;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct InviteResponse {
    pub id: String,
    pub code: String,
    pub expires_at: Option<NaiveDateTime>,
    pub max_uses: Option<i32>,
    pub uses: i32,
    pub url: String,
    pub autofollow: bool,
    pub comment: Option<String>,
    pub created_at: NaiveDateTime,
    pub expired: bool,
    pub valid_for_use: bool,
    pub bypass_approval: bool,
    pub grant: Option<InviteGrant>,
    /// Who signed up with it. eunha's own addition, as is this endpoint.
    pub joined: InviteUsage,
}

/// The people behind `uses`, as the invite tree would show them: members by
/// name unless they hide their network, then only counted; sign-ups still
/// awaiting confirmation or approval counted apart, because they have not
/// joined yet (and Mastodon never gives their use back if they never do).
#[derive(Debug, Default, Serialize)]
pub struct InviteUsage {
    pub accounts: Vec<JoinedAccount>,
    pub hidden: i64,
    pub pending: i64,
}

#[derive(Debug, Serialize)]
pub struct JoinedAccount {
    pub id: String,
    pub acct: String,
}

#[derive(Debug, Serialize)]
pub struct InviteGrant {
    pub id: String,
    pub created_at: NaiveDateTime,
    pub granted_by: Option<String>,
}

pub async fn list_invites(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<InviteResponse>>> {
    auth.require_scope("read:accounts")?;
    // No permission check, where Mastodon's `InvitesController#index`
    // authorizes `:invite, :create?`. There the list is the page you create
    // invites from, so losing the permission takes the page with it; here an
    // admin can mint codes *into* a member's account, and a member who cannot
    // create one still has to be able to read what they were given.
    let rows = sqlx::query!(
        r#"SELECT id, code, expires_at, max_uses, uses, autofollow, comment, created_at
           FROM invites
           WHERE user_id = (SELECT id FROM users WHERE account_id = $1)
           ORDER BY created_at DESC"#,
        auth.account_id,
    )
    .fetch_all(&state.db)
    .await?;

    let functional = inviter_functional(&state, auth.account_id).await?;
    let now = chrono::Utc::now().naive_utc();
    let role_bypass = crate::moderation::role::computed_permissions(&state, auth.account_id)
        .await?
        .1
        & super::admin::perm::INVITE_BYPASS_APPROVAL
        != 0;
    let grants: Vec<(i64, String, NaiveDateTime, Option<String>)> = sqlx::query_as(
        "SELECT gi.invite_id, g.id::text, g.created_at, a.username
         FROM eunha.granted_invites gi JOIN eunha.invite_grants g ON g.id = gi.grant_id
         LEFT JOIN public.accounts a ON a.id = g.granted_by_account_id
         JOIN public.invites i ON i.id = gi.invite_id
         WHERE i.user_id = (SELECT id FROM public.users WHERE account_id = $1)",
    )
    .bind(auth.account_id)
    .fetch_all(&state.db)
    .await?;
    let mut grants: std::collections::HashMap<i64, InviteGrant> = grants
        .into_iter()
        .map(|(invite_id, id, created_at, granted_by)| {
            (
                invite_id,
                InviteGrant {
                    id,
                    created_at,
                    granted_by,
                },
            )
        })
        .collect();
    let mut usage = invite_usage(&state, rows.iter().map(|r| r.id).collect()).await?;
    let invites = rows
        .into_iter()
        .map(|r| InviteResponse {
            joined: usage.remove(&r.id).unwrap_or_default(),
            bypass_approval: role_bypass || grants.contains_key(&r.id),
            grant: grants.remove(&r.id),
            url: invite_url(instance.web_domain(), &r.code),
            id: r.id.to_string(),
            code: r.code,
            expires_at: r.expires_at,
            max_uses: r.max_uses,
            uses: r.uses,
            autofollow: r.autofollow,
            comment: r.comment,
            created_at: r.created_at,
            expired: r.expires_at.is_some_and(|e| e < now),
            valid_for_use: functional
                && r.max_uses.is_none_or(|m| r.uses < m)
                && r.expires_at.is_none_or(|e| e >= now),
        })
        .collect();

    Ok(Json(invites))
}

/// How many fresh codes to try before giving up on a collision. With 57^8
/// possible codes, even a second attempt is vanishingly rare.
pub(crate) const CODE_ATTEMPTS: usize = 8;

/// Mastodon Invite::COMMENT_SIZE_LIMIT.
const COMMENT_SIZE_LIMIT: usize = 420;

/// A form, a JSON body or the query string, as Mastodon's params would be.
#[derive(Debug, Deserialize, Default)]
pub struct CreateInviteRequest {
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_i32")]
    pub max_uses: Option<i32>,
    /// Seconds from now until expiry; None = never expires.
    #[serde(default, deserialize_with = "crate::http::extractors::rails::opt_int")]
    pub expires_in: Option<i64>,
    /// Auto-follow the inviter when the new account is created.
    #[serde(default, deserialize_with = "crate::http::extractors::rails::bool")]
    pub autofollow: bool,
    #[serde(
        default,
        deserialize_with = "crate::http::extractors::rails::opt_string"
    )]
    pub comment: Option<String>,
}

pub async fn create_invite(
    state: AppState,
    Extension(ResolvedInstance(instance)): Extension<ResolvedInstance>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(req): crate::http::extractors::Params<CreateInviteRequest>,
) -> AppResult<Json<InviteResponse>> {
    auth.require_scope("write:accounts")?;
    require_invite_users(&state, auth.account_id).await?;
    require_invites_admit(&state, &instance).await?;

    let comment = req.comment.filter(|c| !c.is_empty());
    if comment
        .as_ref()
        .is_some_and(|c| c.chars().count() > COMMENT_SIZE_LIMIT)
    {
        return Err(AppError::Unprocessable(format!(
            "Validation failed: Comment is too long (maximum is {COMMENT_SIZE_LIMIT} characters)"
        )));
    }

    let expires_at = req
        .expires_in
        .map(|s| chrono::Utc::now().naive_utc() + chrono::Duration::seconds(s));

    // `Invite#set_code` samples until no invite has the code. A collision
    // here is the same retry, with the unique index deciding.
    let mut row = None;
    for _ in 0..CODE_ATTEMPTS {
        row = sqlx::query!(
            r#"INSERT INTO invites (code, user_id, max_uses, expires_at, autofollow, comment, created_at, updated_at)
               VALUES ($1, (SELECT id FROM users WHERE account_id = $2), $3, $4, $5, $6, now(), now())
               ON CONFLICT (code) DO NOTHING
               RETURNING id, code, expires_at, max_uses, uses, autofollow, comment, created_at"#,
            generate_code(),
            auth.account_id,
            req.max_uses,
            expires_at,
            req.autofollow,
            comment,
        )
        .fetch_optional(&state.db)
        .await?;
        if row.is_some() {
            break;
        }
    }
    let row = row.ok_or_else(|| AppError::Internal(anyhow::anyhow!("no free invite code")))?;

    Ok(Json(InviteResponse {
        joined: InviteUsage::default(),
        grant: None,
        bypass_approval: super::signup::invite_bypasses_approval(&state, row.id).await,
        url: invite_url(instance.web_domain(), &row.code),
        id: row.id.to_string(),
        code: row.code,
        expires_at: row.expires_at,
        max_uses: row.max_uses,
        uses: row.uses,
        autofollow: row.autofollow,
        comment: row.comment,
        created_at: row.created_at,
        expired: row
            .expires_at
            .is_some_and(|e| e < chrono::Utc::now().naive_utc()),
        valid_for_use: row.max_uses.is_none_or(|m| row.uses < m)
            && row
                .expires_at
                .is_none_or(|e| e >= chrono::Utc::now().naive_utc())
            && inviter_functional(&state, auth.account_id).await?,
    }))
}

pub async fn delete_invite(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    auth.require_scope("write:accounts")?;
    // Mastodon's `InvitePolicy#destroy?` is `owner? || role.can?(:manage_invites)`:
    // your own invites always, anyone's with the moderation permission.
    let manages_invites = super::admin::require_permission(
        &state,
        auth.account_id,
        super::admin::perm::MANAGE_INVITES,
    )
    .await
    .is_ok();

    // Match Mastodon's InvitesController#destroy, which calls Expireable#expire!
    // (`touch(:expires_at)`) rather than deleting the row — this keeps the invite
    // around so `users.invite_id` edges (and the invite tree) survive.
    let expired = sqlx::query!(
        "UPDATE invites SET expires_at = now(), updated_at = now()
         WHERE id = $1
           AND ($3::boolean OR user_id = (SELECT id FROM users WHERE account_id = $2))",
        id,
        auth.account_id,
        manages_invites,
    )
    .execute(&state.db)
    .await?;

    if expired.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }

    Ok(StatusCode::OK)
}

// ── helpers ────────────────────────────────────────────────────────────────

/// [`InviteUsage`] for each of `invite_ids`, from `users.invite_id`.
async fn invite_usage(
    state: &AppState,
    invite_ids: Vec<i64>,
) -> AppResult<std::collections::HashMap<i64, InviteUsage>> {
    let rows: Vec<(i64, i64, String, bool, bool)> = sqlx::query_as(
        "SELECT u.invite_id, a.id, a.username,
                (u.confirmed_at IS NOT NULL AND u.approved) AS joined,
                COALESCE(a.hide_collections, false) AS hidden
         FROM public.users u JOIN public.accounts a ON a.id = u.account_id
         WHERE u.invite_id = ANY($1)
           AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL
         ORDER BY u.created_at",
    )
    .bind(&invite_ids)
    .fetch_all(&state.db)
    .await?;
    let mut usage: std::collections::HashMap<i64, InviteUsage> = Default::default();
    for (invite_id, account_id, username, joined, hidden) in rows {
        let entry = usage.entry(invite_id).or_default();
        if !joined {
            entry.pending += 1;
        } else if hidden {
            entry.hidden += 1;
        } else {
            entry.accounts.push(JoinedAccount {
                id: account_id.to_string(),
                acct: username,
            });
        }
    }
    Ok(usage)
}

/// Mastodon's `InvitePolicy#create?`: `role.can?(:invite_users)`.
///
/// The permission is on the everyone role by default (`Flags::DEFAULT`), so out
/// of the box every member may invite, as upstream. An instance that would
/// rather hand invites out itself clears that bit on the everyone role
/// (`user_roles` id -99) and leaves it to staff, whose own roles carry it —
/// this is a setting, not a feature that gets turned off.
async fn require_invite_users(state: &AppState, account_id: i64) -> AppResult<()> {
    super::admin::require_permission(state, account_id, super::admin::perm::INVITE_USERS).await
}

/// No invite is made that would admit no one, staff's own and those they hand
/// out included ([`crate::settings::Snapshot::invites_admit`]).
pub(crate) async fn require_invites_admit(
    state: &AppState,
    instance: &crate::config::InstanceConfig,
) -> AppResult<()> {
    if crate::settings::Snapshot::load(state)
        .await
        .invites_admit(instance)
    {
        return Ok(());
    }
    Err(AppError::ForbiddenMsg(
        if instance.oidc.only() {
            "Invites cannot be used on this server: its single sign-on is the only way in"
        } else {
            "Invites are not needed on this server: anyone may sign up"
        }
        .into(),
    ))
}

pub fn generate_code() -> String {
    use rand::RngExt;
    // Mastodon VALID_CODE_CHARACTERS: a-z A-Z 0-9 minus the homoglyphs 0 1 I l O,
    // sampled into an 8-character code.
    const CHARS: &[u8] = b"abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut rng = rand::rng();
    (0..8)
        .map(|_| CHARS[rng.random_range(0..CHARS.len())] as char)
        .collect()
}

/// `public_invite_url(invite_code:)`, Mastodon's `/invite/:invite_code`, so a
/// link handed out here keeps working if the instance goes back to Mastodon,
/// and links Mastodon handed out keep working here.
pub fn invite_url(domain: &str, code: &str) -> String {
    format!("https://{domain}/invite/{code}")
}

/// `Invite#valid_for_use?`'s `user&.functional?`.
async fn inviter_functional(state: &AppState, account_id: i64) -> AppResult<bool> {
    Ok(
        crate::auth::user_standing::UserStanding::of_account(&state.db, account_id)
            .await?
            .is_some_and(|standing| standing.functional()),
    )
}
