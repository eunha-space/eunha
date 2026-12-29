//! A member blocking a whole server.
//!
//! Mastodon: app/services/after_block_domain_from_account_service.rb

use crate::{db::lookup, error::AppResult, state::AppState};

/// `Account#block_domain!` followed by `AfterAccountDomainBlockWorker`:
/// `account_id` blocks `domain`, given lowercased, and its follows and
/// notifications from there go. The home feed is left as it is, as
/// Mastodon leaves it: undoing the follows unmerges those accounts' posts,
/// and the fan-out keeps the domain's boosted posts out from then on.
pub async fn block_domain_for(state: &AppState, account_id: i64, domain: &str) -> AppResult<()> {
    sqlx::query!(
        r#"INSERT INTO account_domain_blocks (account_id, domain, created_at, updated_at) VALUES ($1, $2, now(), now())
           ON CONFLICT (account_id, domain) DO NOTHING"#,
        account_id,
        domain,
    )
    .execute(&state.db)
    .await?;

    after_block_domain(state, account_id, domain).await?;

    // Clear the blocker's notifications originating from that domain
    // (Mastodon clear_notifications!).
    let _ = sqlx::query!(
        r#"DELETE FROM notifications
           WHERE account_id = $1
             AND from_account_id IN (SELECT id FROM accounts WHERE domain = $2)"#,
        account_id,
        domain,
    )
    .execute(&state.db)
    .await;

    Ok(())
}

/// `AfterBlockDomainFromAccountService`'s follow work: the blocker's follows
/// of the domain are undone, its followers there and their pending requests
/// rejected, each told so, and the severed follows recorded and notified.
pub(crate) async fn after_block_domain(
    state: &AppState,
    account_id: i64,
    domain: &str,
) -> AppResult<()> {
    use crate::federation::{activity, delivery, tag};

    let me = lookup::existing_account(&state.db, account_id).await?;
    let my_url = tag::account_uri_of(state.instance.web_domain(), &me);
    let key_id = tag::key_id_of(state.instance.web_domain(), &me);

    let severs = sqlx::query_scalar!(
        r#"SELECT EXISTS (
             SELECT 1 FROM follows f JOIN accounts a ON a.id = f.target_account_id
             WHERE f.account_id = $1 AND a.domain = $2
             UNION ALL
             SELECT 1 FROM follows f JOIN accounts a ON a.id = f.account_id
             WHERE f.target_account_id = $1 AND a.domain = $2
           ) AS "e!""#,
        account_id,
        domain,
    )
    .fetch_one(&state.db)
    .await?;
    let event = if severs {
        let event = crate::moderation::severance::create(
            &state.db,
            crate::moderation::severance::kind::USER_DOMAIN_BLOCK,
            domain,
        )
        .await?;
        crate::moderation::severance::record_follows_with_domain(
            &state.db, event, account_id, domain,
        )
        .await?;
        Some(event)
    } else {
        None
    };

    // `remove_follows!`: `UnfollowService` for each, which unmerges the
    // followed account from the home feed and the lists that held it —
    // memberships that go with the follow, so they are read first.
    let mut lists_holding: std::collections::HashMap<i64, Vec<i64>> =
        std::collections::HashMap::new();
    for row in sqlx::query!(
        r#"SELECT la.list_id, la.account_id FROM list_accounts la
           JOIN lists l ON l.id = la.list_id
           JOIN accounts a ON a.id = la.account_id
           WHERE l.account_id = $1 AND a.domain = $2"#,
        account_id,
        domain,
    )
    .fetch_all(&state.db)
    .await?
    {
        lists_holding
            .entry(row.account_id)
            .or_default()
            .push(row.list_id);
    }
    let following = sqlx::query!(
        r#"DELETE FROM follows f USING accounts a
           WHERE f.target_account_id = a.id AND f.account_id = $1 AND a.domain = $2
           RETURNING f.id, f.uri, a.id AS target_id, a.uri AS target_uri, a.inbox_url, a.shared_inbox_url, a.protocol"#,
        account_id,
        domain,
    )
    .fetch_all(&state.db)
    .await?;
    for follow in following {
        // `AccountStat`'s `update_index('accounts', :account)`.
        crate::search::elasticsearch::indexing::accounts(state, &[account_id, follow.target_id])
            .await;
        crate::accounts::counters::on_follow_removed(state, account_id, follow.target_id).await?;
        crate::feed::home::unmerge_from_home_and_lists(
            state,
            follow.target_id,
            account_id,
            lists_holding.remove(&follow.target_id).unwrap_or_default(),
        )
        .await;
        let follow_uri = follow
            .uri
            .unwrap_or_else(|| format!("{my_url}#follows/{}", follow.id));
        let inbox = if follow.shared_inbox_url.is_empty() {
            follow.inbox_url
        } else {
            follow.shared_inbox_url
        };
        // `UnfollowService`: an `Undo` only to an account speaking
        // ActivityPub.
        let activitypub = follow.protocol == crate::db::models::PROTOCOL_ACTIVITYPUB;
        if let (Some(target_uri), false, true) = (follow.target_uri, inbox.is_empty(), activitypub)
        {
            let undo = activity::undo_follow(
                &format!("{my_url}#follows/{}/undo", follow.id),
                &my_url,
                &follow_uri,
                &my_url,
                &target_uri,
            )?;
            delivery::deliver_to_inboxes(state, undo, vec![inbox], key_id.clone()).await?;
        }
    }

    // `reject_existing_followers!` and `reject_pending_follow_requests!`.
    let followers = sqlx::query!(
        r#"DELETE FROM follows f USING accounts a
           WHERE f.account_id = a.id AND f.target_account_id = $1 AND a.domain = $2
           RETURNING f.id, f.uri, a.id AS follower_id, a.uri AS follower_uri, a.inbox_url, a.protocol"#,
        account_id,
        domain,
    )
    .fetch_all(&state.db)
    .await?;
    let requests = sqlx::query!(
        r#"DELETE FROM follow_requests f USING accounts a
           WHERE f.account_id = a.id AND f.target_account_id = $1 AND a.domain = $2
           RETURNING f.id, f.uri, a.uri AS follower_uri, a.inbox_url, a.protocol"#,
        account_id,
        domain,
    )
    .fetch_all(&state.db)
    .await?;
    let mut rejects = vec![];
    for f in followers {
        // `AccountStat`'s `update_index('accounts', :account)`.
        crate::search::elasticsearch::indexing::accounts(state, &[f.follower_id, account_id]).await;
        crate::accounts::counters::on_follow_removed(state, f.follower_id, account_id).await?;
        // `return unless follow.account.activitypub?`.
        if f.protocol == crate::db::models::PROTOCOL_ACTIVITYPUB {
            rejects.push((f.id, f.uri, f.follower_uri, f.inbox_url));
        }
    }
    for r in requests {
        if r.protocol == crate::db::models::PROTOCOL_ACTIVITYPUB {
            rejects.push((r.id, r.uri, r.follower_uri, r.inbox_url));
        }
    }
    for (id, uri, follower_uri, inbox) in rejects {
        let (Some(follower_uri), false) = (follower_uri, inbox.is_empty()) else {
            continue;
        };
        let follow_uri = uri.unwrap_or_else(|| format!("{follower_uri}#follows/{id}"));
        let reject = activity::reject_follow(
            &format!("{my_url}#rejects/follows/{id}"),
            &my_url,
            &follow_uri,
            &follower_uri,
            &my_url,
        )?;
        delivery::deliver_to_inboxes(state, reject, vec![inbox], key_id.clone()).await?;
    }

    // `clear_notification_permissions!`
    sqlx::query!(
        r#"DELETE FROM notification_permissions
           WHERE account_id = $1 AND from_account_id IN (SELECT id FROM accounts WHERE domain = $2)"#,
        account_id,
        domain,
    )
    .execute(&state.db)
    .await?;

    // `notify_of_severed_relationships!`
    if let Some(event) = event {
        crate::moderation::severance::notify_affected(state, event)
            .await
            .map_err(crate::error::AppError::Internal)?;
    }
    Ok(())
}
