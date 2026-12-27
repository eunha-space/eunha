//! The moderation subscriptions an instance's configuration declares
//! (`[[instance.moderation_lists]]`), as a hosting service declares the lists
//! an instance's owner chose on its pages.
//!
//! Each time the instance starts, and so after a reload that changed its
//! configuration, [`DeclaredListsWorker`] subscribes to a declared list it is
//! not subscribed to, reads it at once, and removes a subscription that was
//! declared and no longer is, or every one once the `moderation_subscriptions`
//! feature is off.
//!
//! A declared list only ever suggests, retractions included, until an
//! administrator changes that on the subscription itself. A subscription an
//! administrator made is never touched, even to a declared list. Declared ones
//! are remembered in `eunha.moderation_declared_subscriptions`.
//!
//! Mastodon: none

use anyhow::Result;

use super::{
    action_log::{log_for_subscription, Target},
    lists,
};
use crate::{
    config::{DeclaredModerationList, ModerationListFormat},
    state::AppState,
};

/// After the lists an administrator adds, whose priority starts at 0.
const PRIORITY: i32 = 100;

/// Once at a time, and retried for a day or so while a list cannot be read.
const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT
    .queue(crate::jobs::Queue::Scheduler)
    .retry(12)
    .lock(crate::jobs::Lock::UntilExecuted(
        std::time::Duration::from_secs(60 * 60),
    ));

fn declared(state: &AppState) -> &[DeclaredModerationList] {
    if state.instance.feature_enabled(lists::FEATURE) {
        &state.instance.moderation_lists
    } else {
        &[]
    }
}

/// Queue the reconciliation, when there is anything declared now or before.
pub async fn reconcile_later(state: &AppState) {
    if declared(state).is_empty() {
        let tracked = sqlx::query_scalar!(
            r#"SELECT EXISTS (SELECT 1 FROM eunha.moderation_declared_subscriptions) AS "e!""#
        )
        .fetch_one(&state.db)
        .await;
        match tracked {
            Ok(true) => {}
            Ok(false) => return,
            Err(error) => {
                tracing::warn!(%error, "could not look for declared moderation lists");
                return;
            }
        }
    }
    crate::jobs::push(state, DeclaredListsWorker {}).await;
}

/// eunha's: [`reconcile`].
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DeclaredListsWorker {}

impl crate::jobs::Job for DeclaredListsWorker {
    const KIND: &'static str = "Eunha::Moderation::DeclaredListsWorker";
    const OPTIONS: crate::jobs::Options = OPTIONS;

    async fn perform(self, state: &AppState) -> Result<()> {
        reconcile(state).await
    }
}

/// Bring the declared subscriptions in line with the configuration. A list
/// that could not be read is an error at the end, for the job to be retried.
pub async fn reconcile(state: &AppState) -> Result<()> {
    let actor = crate::federation::instance_actor::representative(state).await?;
    let wanted: Vec<String> = declared(state).iter().map(|l| l.url.clone()).collect();
    let stale = sqlx::query_scalar!(
        "SELECT moderation_subscription_id FROM eunha.moderation_declared_subscriptions
          WHERE NOT (url = ANY($1))",
        &wanted,
    )
    .fetch_all(&state.db)
    .await?;
    for id in stale {
        if let Some(subscription) = lists::find(state, id).await? {
            lists::destroy(state, &subscription, actor).await?;
            tracing::info!(id, "removed a moderation list no longer declared");
        }
    }
    for list in declared(state) {
        subscribe(state, list, actor).await?;
    }

    let unread = lists::all(state)
        .await?
        .into_iter()
        .filter(|s| s.declared && s.last_synced_at.is_none());
    let (mut read, mut failed) = (false, None);
    for subscription in unread {
        if lists::sync(state, &subscription).await {
            read = true;
        } else {
            failed = Some(subscription.url);
        }
    }
    if read {
        lists::process(state).await?;
        lists::mail_suggestions(state).await?;
    }
    match failed {
        Some(url) => anyhow::bail!("could not read the declared moderation list {url}"),
        None => Ok(()),
    }
}

async fn subscribe(state: &AppState, list: &DeclaredModerationList, actor: i64) -> Result<()> {
    let taken = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM moderation_subscriptions WHERE url = $1) AS "e!""#,
        list.url,
    )
    .fetch_one(&state.db)
    .await?;
    if taken {
        return Ok(());
    }
    let name = list.name.as_deref().unwrap_or(&list.url);
    let mut tx = state.db.begin().await?;
    let id = sqlx::query_scalar!(
        r#"INSERT INTO moderation_subscriptions
             (name, url, priority, type, list_action, apply_automatically, preserve_relationships,
              retract_automatically, override_unattributed, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, false, true, false, false, now(), now())
           RETURNING id"#,
        name,
        list.url,
        PRIORITY,
        match list.format {
            ModerationListFormat::CsvList => lists::TYPE_CSV_LIST,
            ModerationListFormat::Json => lists::TYPE_JSON,
        },
        lists::REJECT,
    )
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query!(
        "INSERT INTO eunha.moderation_declared_subscriptions (moderation_subscription_id, url)
         VALUES ($1, $2)",
        id,
        list.url,
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    log_for_subscription(
        &state.db,
        actor,
        "create",
        &Target::moderation_subscription(id, name),
        None,
    )
    .await?;
    tracing::info!(
        id,
        url = list.url,
        "subscribed to a declared moderation list"
    );
    Ok(())
}
