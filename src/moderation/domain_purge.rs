//! Deleting everything kept of another server.
//!
//! Mastodon: app/services/purge_domain_service.rb
//! Mastodon: app/workers/admin/domain_purge_worker.rb

use crate::state::AppState;

/// `PurgeDomainService`: mark the severance events about the domain purged,
/// delete every account from it, and its custom emoji.
/// `Admin::DomainPurgeWorker`.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DomainPurgeWorker {
    pub domain: String,
}

impl crate::jobs::Job for DomainPurgeWorker {
    const KIND: &'static str = "Admin::DomainPurgeWorker";
    const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT
        .queue(crate::jobs::Queue::Pull)
        .lock(crate::jobs::Lock::UntilExecuted(
            std::time::Duration::from_secs(7 * 24 * 3600),
        ));

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        purge_domain(state, &self.domain).await
    }
}

pub async fn purge_domain(state: &AppState, domain: &str) -> anyhow::Result<()> {
    sqlx::query!(
        r#"UPDATE relationship_severance_events SET purged = true, updated_at = now()
           WHERE type IN (0, 1) AND target_name = $1"#,
        domain
    )
    .execute(&state.db)
    .await?;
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
                reserve_email: false,
                skip_side_effects: true,
                ..Default::default()
            },
        )
        .await?;
    }
    sqlx::query!("DELETE FROM custom_emojis WHERE domain = $1", domain)
        .execute(&state.db)
        .await?;
    Ok(())
}
