//! `BlockDomainService`, `UnblockDomainService` and `ClearDomainMediaService`:
//! what an admin domain block does to the accounts already known from it.
//!
//! Mastodon: app/services/block_domain_service.rb
//! Mastodon: app/services/unblock_domain_service.rb
//! Mastodon: app/services/clear_domain_media_service.rb

use anyhow::Result;

use crate::db::models::domain_severity;
use crate::state::AppState;

struct Block {
    id: i64,
    domain: String,
    severity: Option<i32>,
    reject_media: bool,
    created_at: chrono::NaiveDateTime,
}

async fn load(state: &AppState, id: i64) -> Result<Option<Block>> {
    Ok(sqlx::query_as!(
        Block,
        "SELECT id, domain, severity, reject_media, created_at FROM domain_blocks WHERE id = $1",
        id
    )
    .fetch_optional(&state.db)
    .await?)
}

/// `Account.by_domain_and_subdomains(domain)` as a SQL condition on `a.domain`.
const BY_DOMAIN: &str = "(a.domain = $1 OR a.domain LIKE '%.' || $1)";

/// `DomainBlockWorker` → `BlockDomainService#call(domain_block, update:)`.
/// `DomainBlockWorker`.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DomainBlockWorker {
    pub domain_block_id: i64,
    #[serde(default)]
    pub update: bool,
}

impl crate::jobs::Job for DomainBlockWorker {
    const KIND: &'static str = "DomainBlockWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> Result<()> {
        block(state, self.domain_block_id, self.update).await
    }
}

/// `AfterUnallowDomainWorker`.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct AfterUnallowDomainWorker {
    pub domain: String,
}

impl crate::jobs::Job for AfterUnallowDomainWorker {
    const KIND: &'static str = "AfterUnallowDomainWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT;

    async fn perform(self, state: &AppState) -> Result<()> {
        after_unallow(state, &self.domain).await
    }
}

pub async fn block(state: &AppState, id: i64, update: bool) -> Result<()> {
    let Some(block) = load(state, id).await? else {
        return Ok(());
    };
    let severity = block.severity.unwrap_or(domain_severity::SILENCE);
    let mut event = None;

    // `process_domain_block!`
    if severity == domain_severity::SILENCE {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE accounts a SET silenced_at = $2 WHERE {BY_DOMAIN} AND a.silenced_at IS NULL"
        )))
        .bind(&block.domain)
        .bind(block.created_at)
        .execute(&state.db)
        .await?;
    } else if severity == domain_severity::SUSPEND {
        event = suspend_accounts(state, &block).await?;
    }

    if update {
        // `process_retroactive_updates!`: undo what an earlier severity did.
        if severity != domain_severity::SILENCE {
            unsilence_from(state, &block).await?;
        }
        if severity != domain_severity::SUSPEND {
            unsuspend_from(state, &block).await?;
        }
    }

    if severity == domain_severity::SUSPEND {
        // `PurgeCustomEmojiWorker`: account images and attachments went with
        // the accounts.
        sqlx::query("DELETE FROM custom_emojis WHERE domain = $1 OR domain LIKE '%.' || $1")
            .bind(&block.domain)
            .execute(&state.db)
            .await?;
    } else if block.reject_media {
        clear_media(state, block.id).await?;
    }

    // `notify_of_severed_relationships!`
    if let Some(event_id) = event {
        super::severance::notify_affected(state, event_id).await?;
    }
    Ok(())
}

/// `suspend_accounts!`: suspend every account from the domain not already
/// unavailable (`without_suspended`, which also leaves out an account whose
/// deletion was requested), then purge each, recording the follows it severs.
///
/// The severance event is `domain_block_event`, made the first time an
/// account is purged; a block that purges nobody makes none, and so notifies
/// nobody. Returns it, if it was made.
async fn suspend_accounts(state: &AppState, block: &Block) -> Result<Option<i64>> {
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE accounts a SET suspended_at = $2, suspension_origin = 0
         WHERE {BY_DOMAIN} AND a.suspended_at IS NULL AND a.requested_deletion_at IS NULL"
    )))
    .bind(&block.domain)
    .bind(block.created_at)
    .execute(&state.db)
    .await?;
    let mut event = None;
    let accounts: Vec<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT a.id FROM accounts a WHERE {BY_DOMAIN} AND a.suspended_at = $2 ORDER BY a.id"
    )))
    .bind(&block.domain)
    .bind(block.created_at)
    .fetch_all(&state.db)
    .await?;
    for account_id in accounts {
        let event_id = match event {
            Some(id) => id,
            None => {
                let id = super::severance::create(
                    &state.db,
                    super::severance::kind::DOMAIN_BLOCK,
                    &block.domain,
                )
                .await?;
                event = Some(id);
                id
            }
        };
        crate::accounts::deletion::call(
            state,
            account_id,
            crate::accounts::deletion::Options {
                reserve_username: true,
                suspended_at: Some(block.created_at),
                relationship_severance_event: Some(event_id),
                ..Default::default()
            },
        )
        .await?;
    }
    Ok(event)
}

async fn unsilence_from(state: &AppState, block: &Block) -> Result<()> {
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE accounts a SET silenced_at = NULL WHERE {BY_DOMAIN} AND a.silenced_at = $2"
    )))
    .bind(&block.domain)
    .bind(block.created_at)
    .execute(&state.db)
    .await?;
    Ok(())
}

async fn unsuspend_from(state: &AppState, block: &Block) -> Result<()> {
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE accounts a SET suspended_at = NULL, suspension_origin = NULL
         WHERE {BY_DOMAIN} AND a.suspended_at = $2"
    )))
    .bind(&block.domain)
    .bind(block.created_at)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// `UnblockDomainService#call`: lift what the block did, then remove it.
pub async fn unblock(state: &AppState, id: i64) -> Result<()> {
    let Some(block) = load(state, id).await? else {
        return Ok(());
    };
    let severity = block.severity.unwrap_or(domain_severity::SILENCE);
    if severity != domain_severity::NOOP {
        unsilence_from(state, &block).await?;
    }
    if severity == domain_severity::SUSPEND {
        unsuspend_from(state, &block).await?;
    }
    sqlx::query!("DELETE FROM domain_blocks WHERE id = $1", id)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// `UnallowDomainService#suspend_accounts!`, in limited federation mode: the
/// accounts of a domain taken off the allow list are suspended at once, before
/// [`after_unallow`] deletes them. Only the domain itself, as Mastodon's
/// `Account.where(domain:)` has it, and every account of it, suspended before
/// or not, from now.
pub async fn suspend_unallowed(state: &AppState, domain: &str) -> Result<()> {
    sqlx::query!(
        "UPDATE accounts SET suspended_at = now(), updated_at = now() WHERE domain = $1",
        domain
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

/// `AfterUnallowDomainService`: delete every account of a domain taken off
/// the allow list in limited federation mode, without reserving its username.
pub async fn after_unallow(state: &AppState, domain: &str) -> Result<()> {
    if domain.is_empty() {
        return Ok(());
    }
    let accounts = sqlx::query_scalar!(
        "SELECT id FROM accounts WHERE domain = $1 ORDER BY id",
        domain
    )
    .fetch_all(&state.db)
    .await?;
    for account_id in accounts {
        crate::accounts::deletion::call(
            state,
            account_id,
            crate::accounts::deletion::Options {
                reserve_username: false,
                ..Default::default()
            },
        )
        .await?;
    }
    Ok(())
}

/// `ClearDomainMediaService`: forget the cached images and attachments of the
/// domain's accounts (their remote URLs stay), and its custom emoji.
pub async fn clear_media(state: &AppState, id: i64) -> Result<()> {
    let Some(block) = load(state, id).await? else {
        return Ok(());
    };
    if !block.reject_media {
        return Ok(());
    }
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE accounts a SET avatar_file_name = NULL, avatar_content_type = NULL,
                avatar_file_size = NULL, avatar_updated_at = NULL,
                header_file_name = NULL, header_content_type = NULL,
                header_file_size = NULL, header_updated_at = NULL
         WHERE {BY_DOMAIN}"
    )))
    .bind(&block.domain)
    .execute(&state.db)
    .await?;
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE media_attachments m SET file_file_name = NULL, file_content_type = NULL,
                file_file_size = NULL, file_updated_at = NULL,
                thumbnail_file_name = NULL, thumbnail_content_type = NULL,
                thumbnail_file_size = NULL, thumbnail_updated_at = NULL
         FROM accounts a WHERE m.account_id = a.id AND {BY_DOMAIN}"
    )))
    .bind(&block.domain)
    .execute(&state.db)
    .await?;
    sqlx::query("DELETE FROM custom_emojis WHERE domain = $1 OR domain LIKE '%.' || $1")
        .bind(&block.domain)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// `ProcessAccountService#create_account`: an account first seen from a
/// blocked domain starts out suspended or limited from the block's time.
pub async fn apply_to_new_account(state: &AppState, account_id: i64, domain: &str) -> Result<()> {
    let Some(rule) = crate::federation::moderation::lookup(state, domain).await else {
        return Ok(());
    };
    let created_at: Option<chrono::NaiveDateTime> = sqlx::query_scalar!(
        r#"SELECT created_at FROM domain_blocks
           WHERE domain <> '' AND ($1 = domain OR $1 LIKE '%.' || domain)
           ORDER BY char_length(domain) DESC LIMIT 1"#,
        domain.to_lowercase(),
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(created_at) = created_at else {
        return Ok(());
    };
    if rule.severity == domain_severity::SUSPEND {
        sqlx::query!(
            "UPDATE accounts SET suspended_at = $2, suspension_origin = 0 WHERE id = $1",
            account_id,
            created_at
        )
        .execute(&state.db)
        .await?;
    } else if rule.severity == domain_severity::SILENCE {
        sqlx::query!(
            "UPDATE accounts SET silenced_at = $2 WHERE id = $1",
            account_id,
            created_at
        )
        .execute(&state.db)
        .await?;
    }
    Ok(())
}

/// `DomainBlock#stricter_than?`.
pub fn stricter_than(
    severity: i32,
    reject_media: bool,
    reject_reports: bool,
    other: &crate::federation::moderation::DomainBlock,
) -> bool {
    if severity == domain_severity::SUSPEND {
        return true;
    }
    if other.severity == domain_severity::SUSPEND
        && (severity == domain_severity::SILENCE || severity == domain_severity::NOOP)
    {
        return false;
    }
    if other.severity == domain_severity::SILENCE && severity == domain_severity::NOOP {
        return false;
    }
    (reject_media || !other.reject_media) && (reject_reports || !other.reject_reports)
}

/// `DomainBlockWorker.perform_async`; run in place under the tests'
/// synchronous switch, so they see the block take effect.
pub async fn spawn_block(state: &AppState, id: i64, update: bool) {
    if crate::feed::sync_fanout() {
        if let Err(error) = crate::moderation::domain_block::block(state, id, update).await {
            tracing::warn!(domain_block = id, %error, "BlockDomainService failed");
        }
    } else {
        crate::jobs::push(
            state,
            crate::moderation::domain_block::DomainBlockWorker {
                domain_block_id: id,
                update,
            },
        )
        .await;
    }
}

/// `AfterUnallowDomainWorker.perform_async`, run in place under the tests'
/// synchronous switch as [`spawn_block`] is.
pub(crate) async fn spawn_after_unallow(state: &AppState, domain: String) {
    if crate::feed::sync_fanout() {
        if let Err(error) = crate::moderation::domain_block::after_unallow(state, &domain).await {
            tracing::warn!(domain, %error, "AfterUnallowDomainService failed");
        }
    } else {
        crate::jobs::push(
            state,
            crate::moderation::domain_block::AfterUnallowDomainWorker { domain },
        )
        .await;
    }
}

/// `UnallowDomainService`: in limited federation mode the domain's accounts
/// are suspended, and deleted afterwards (`AfterUnallowDomainWorker`);
/// otherwise the allow just goes.
pub async fn unallow_domain(state: &AppState, id: i64, domain: &str) -> anyhow::Result<()> {
    let limited = state.instance.limited_federation_mode;
    if limited {
        crate::moderation::domain_block::suspend_unallowed(state, domain).await?;
    }
    sqlx::query!("DELETE FROM domain_allows WHERE id = $1", id)
        .execute(&state.db)
        .await?;
    if limited {
        spawn_after_unallow(state, domain.to_owned()).await;
    }
    Ok(())
}
