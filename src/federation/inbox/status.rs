//! Inbound status-lifecycle activities: `Delete` (tombstone a remote status),
//! `Announce` (boost), `Like` (favourite), and `Update` (edit a remote status,
//! sync its poll). Includes notify_status_author, shared by Announce and Like.
//!
//! Mastodon: app/lib/activitypub/activity/delete.rb
//! Mastodon: app/lib/activitypub/activity/announce.rb
//! Mastodon: app/lib/activitypub/activity/like.rb
//! Mastodon: app/lib/activitypub/activity/update.rb
//! Mastodon: app/services/activitypub/process_status_update_service.rb

use serde_json::Value;

use crate::{
    error::AppResult,
    federation::{
        inbox::{
            acquire_create_lock, attachment::preview_card_link, delete_arrived_first, delete_later,
            fetch_remote_status, resolve_or_fetch_remote_account, same_host, sync_remote_poll,
        },
        json_ld_helper::{ids, type_is},
    },
    state::AppState,
};

/// `ActivityPub::Activity::Delete#perform`: the sender itself
/// (`delete_person`), an authorization to feature it that it gave
/// (`delete_feature_authorization!`), or else one of its statuses or a quote
/// stamp it gave (`delete_object`).
pub(crate) async fn handle_delete(
    state: &AppState,
    _instance: &crate::config::InstanceConfig,
    activity: &Value,
) -> AppResult<()> {
    let actor_uri = activity.get("actor").and_then(|a| a.as_str()).unwrap_or("");
    let Some(uri) = activity
        .get("object")
        .and_then(crate::federation::json_ld::value_or_id)
    else {
        return Ok(());
    };
    // `@account`, the sender, whom the inbox knows.
    let Some(account_id) = sqlx::query_scalar!(
        "SELECT id FROM accounts WHERE uri = $1 AND domain IS NOT NULL ORDER BY id LIMIT 1",
        actor_uri,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };

    // `delete_person`, once at a time (`delete_in_progress:#{@account.id}`,
    // held two hours, and skipped by whoever finds it held): purged
    // outright, without announcing anything back over ActivityPub.
    if uri == actor_uri {
        let Some(lock) = crate::redis::lock::try_acquire_lockable(
            state,
            &format!("delete_in_progress:{account_id}"),
            2 * 60 * 60 * 1000,
        )
        .await
        else {
            return Ok(());
        };
        let deleted = crate::accounts::deletion::call(
            state,
            account_id,
            crate::accounts::deletion::Options {
                reserve_username: false,
                skip_activitypub: true,
                ..Default::default()
            },
        )
        .await;
        lock.release().await;
        deleted.map_err(crate::error::AppError::Internal)?;
        tracing::debug!(actor_uri, "purged remote account on Delete(actor)");
        return Ok(());
    }

    // `delete_feature_authorization!`: the item of a local collection
    // featuring the sender, by the authorization it gave
    // (`CollectionItem.local.find_by(approval_uri:, account_id: @account.id)`),
    // revoked (`DeleteCollectionItemService` with `revoke: true`).
    if let Some(item) = sqlx::query!(
        r#"SELECT ci.id
           FROM collection_items ci JOIN collections c ON c.id = ci.collection_id
           WHERE c.local AND ci.approval_uri = $1 AND ci.account_id = $2
           ORDER BY ci.id LIMIT 1"#,
        uri,
        account_id,
    )
    .fetch_optional(&state.db)
    .await?
    {
        crate::collections::delete_item(state, item.id, true).await?;
        return Ok(());
    }

    // `delete_object`, once at a time for a URI
    // (`delete_status_in_progress:#{object_uri}`, skipped when held).
    let Some(lock) = crate::redis::lock::try_acquire_lockable(
        state,
        &format!("delete_status_in_progress:{uri}"),
        crate::redis::lock::DEFAULT_TTL_MS,
    )
    .await
    else {
        return Ok(());
    };
    let result = delete_object(state, activity, actor_uri, account_id, uri).await;
    // Released as the block `with_redis_lock` runs ends.
    lock.release().await;
    result
}

/// `Delete#delete_object`, under its lock.
async fn delete_object(
    state: &AppState,
    activity: &Value,
    actor_uri: &str,
    account_id: i64,
    uri: &str,
) -> AppResult<()> {
    // On the sender's own host, the URI is remembered as deleted, so that a
    // `Create` of it arriving late is skipped (`delete_later!`, under the
    // `create:` lock a concurrent `Create` holds while it stores the status),
    // and tombstoned.
    if same_host(actor_uri, uri) {
        let create_lock = acquire_create_lock(state, uri).await;
        delete_later(state, actor_uri, uri).await;
        if let Some(lock) = create_lock {
            lock.release().await;
        }
        // `Tombstone.find_or_create_by(uri:, account: @account)`.
        sqlx::query!(
            r#"INSERT INTO tombstones (id, account_id, uri, created_at, updated_at)
               SELECT $1, $2, $3::text, now(), now()
               WHERE NOT EXISTS (SELECT 1 FROM tombstones WHERE uri = $3::text AND account_id = $2)"#,
            crate::db::snowflake::next_id(),
            account_id,
            uri,
        )
        .execute(&state.db)
        .await?;
    }

    // `case @object['type']`: a `QuoteAuthorization` is a stamp taken back
    // (`revoke_quote`), a `Note` or `Question` a status, and anything else
    // whichever of the two it turns out to be.
    let object_type = activity
        .get("object")
        .and_then(|o| o.get("type"))
        .and_then(|t| t.as_str());
    match object_type {
        Some("QuoteAuthorization") => {
            crate::federation::inbox::quote::revoke_by_stamp(state, activity, actor_uri, uri)
                .await?;
        }
        Some("Note" | "Question") => {
            delete_status(state, activity, account_id, uri).await?;
        }
        _ => {
            if !delete_status(state, activity, account_id, uri).await? {
                crate::federation::inbox::quote::revoke_by_stamp(state, activity, actor_uri, uri)
                    .await?;
            }
        }
    }
    Ok(())
}

/// `delete_status`: the sender's own status, by the URI or the object's
/// `atomUri` (`Status.find_by(uri:, account: @account)`), forwarded to the
/// followers of the local accounts that shared it and then removed
/// (`RemoveStatusService` with `redraft: false`, which takes it off every
/// feed and removes the boosts of it). Says whether there was one.
async fn delete_status(
    state: &AppState,
    activity: &Value,
    account_id: i64,
    uri: &str,
) -> AppResult<bool> {
    let atom_uri = activity
        .get("object")
        .filter(|o| o.is_object())
        .and_then(|o| o.get("atomUri"))
        .and_then(|u| u.as_str())
        .filter(|u| !u.trim().is_empty());
    let mut target = None;
    for candidate in std::iter::once(uri).chain(atom_uri) {
        target = sqlx::query_scalar!(
            "SELECT id FROM statuses
             WHERE uri = $1 AND account_id = $2 AND deleted_at IS NULL",
            candidate,
            account_id,
        )
        .fetch_optional(&state.db)
        .await?;
        if target.is_some() {
            break;
        }
    }
    let Some(status_id) = target else {
        return Ok(false);
    };
    // `forwarder.forward! if forwarder.forwardable?`, before the status goes.
    if crate::federation::forwarder::forwardable(state, activity, status_id).await {
        crate::federation::forwarder::forward(state, account_id, activity, status_id).await;
    }
    crate::statuses::remove::call(
        state,
        status_id,
        crate::statuses::remove::Options {
            redraft: false,
            ..crate::statuses::remove::Options::default()
        },
    )
    .await?;
    Ok(true)
}

/// `RemoveStatusService` with `redraft: false` for a remote status whose
/// server says it is gone (`FetchRemoteStatusService#fetch_status`).
pub(crate) async fn remove_remote_status(state: &AppState, status_id: i64) -> AppResult<()> {
    crate::statuses::remove::call(
        state,
        status_id,
        crate::statuses::remove::Options::default(),
    )
    .await?;
    Ok(())
}

/// `ActivityPub::Activity::Announce#perform`: the checks that only read,
/// then the rest under its lock.
///
/// `request_id` is the chain of fetches this `Announce` was found in, when it
/// was fetched as another `Announce`'s object: fetching what it boosts counts
/// against the same chain, as `fetch_remote_original_status` passes
/// `@options[:request_id]` on, so that a chain of boosts of boosts ends.
pub(crate) async fn handle_announce(
    state: &AppState,
    _instance: &crate::config::InstanceConfig,
    activity: &Value,
    request_id: Option<&str>,
) -> AppResult<()> {
    let actor_uri = activity.get("actor").and_then(|a| a.as_str()).unwrap_or("");
    let object = activity.get("object");
    let announce_uri = activity.get("id").and_then(|i| i.as_str()).unwrap_or("");

    // Skip an Announce whose Undo already arrived out of order.
    if delete_arrived_first(state, actor_uri, announce_uri).await {
        return Ok(());
    }

    // object can be a URI string or an embedded object
    let boosted_uri = object.and_then(|o| {
        if o.is_string() {
            o.as_str()
        } else {
            o.get("id").and_then(|i| i.as_str())
        }
    });

    let Some(boosted_uri) = boosted_uri else {
        return Ok(());
    };
    if actor_uri.is_empty() || announce_uri.is_empty() {
        return Ok(());
    }
    // The boost is stored under the `Announce`'s id, which has to be the
    // booster's to give: one on another host would take that URI from the
    // post or boost it belongs to.
    if crate::federation::json_ld::non_matching_uri_hosts(actor_uri, announce_uri) {
        tracing::debug!(announce_uri, "Announce: id not on the booster's host");
        return Ok(());
    }

    let booster_id = match resolve_or_fetch_remote_account(state, actor_uri).await {
        Ok(id) => id,
        Err(_) => return Ok(()),
    };

    // `Announce#requested_through_relay?`: relayed to us by an enabled
    // bidirectional relay, or sent by one.
    let requested_through_relay = activity
        .get(crate::federation::inbox::THROUGH_RELAY)
        .is_some_and(|flag| flag == &Value::Bool(true))
        || crate::federation::relays::forwards_to_us(state, booster_id).await;

    // Find the boosted status in our database.
    let original_id = sqlx::query_scalar!(
        "SELECT id FROM statuses WHERE uri = $1 AND deleted_at IS NULL",
        boosted_uri,
    )
    .fetch_optional(&state.db)
    .await?;

    // `Announce#related_to_local_activity?`: the booster has followers here,
    // came through a relay, or boosted a local post.
    let followed_by_local_accounts =
        crate::federation::inbox::followed_by_local_accounts(state, activity, booster_id).await?;
    let reblog_of_local_status = match original_id {
        Some(id) => sqlx::query_scalar!(
            r#"SELECT (a.domain IS NULL) AS "local!" FROM statuses s
               JOIN accounts a ON a.id = s.account_id WHERE s.id = $1"#,
            id,
        )
        .fetch_optional(&state.db)
        .await?
        .unwrap_or(false),
        None => false,
    };
    if !(followed_by_local_accounts || requested_through_relay || reblog_of_local_status) {
        tracing::debug!(announce_uri, "Announce: not related to local activity");
        return Ok(());
    }

    // `with_redis_lock("announce:#{value_or_id(@object)}")`, taken once the
    // checks above have passed, as Mastodon takes it, so that two copies of
    // one boost are not both stored.
    let Some(object_id) = object.and_then(crate::federation::json_ld::value_or_id) else {
        return Ok(());
    };
    let lock = crate::federation::inbox::acquire_lockable_or_retry(
        state,
        &format!("announce:{object_id}"),
    )
    .await?;
    let result = Box::pin(store_boost(
        state,
        activity,
        Announce {
            actor_uri,
            announce_uri,
            boosted_uri,
            booster_id,
            requested_through_relay,
            request_id,
        },
    ))
    .await;
    lock.release().await;
    result
}

/// What [`handle_announce`] found out before taking its lock.
struct Announce<'a> {
    actor_uri: &'a str,
    announce_uri: &'a str,
    boosted_uri: &'a str,
    booster_id: i64,
    requested_through_relay: bool,
    request_id: Option<&'a str>,
}

/// The block `Announce#perform` runs under its lock: `status_from_object`,
/// and the boost of it stored.
async fn store_boost(state: &AppState, activity: &Value, announce: Announce<'_>) -> AppResult<()> {
    let Announce {
        actor_uri,
        announce_uri,
        boosted_uri,
        booster_id,
        requested_through_relay,
        request_id,
    } = announce;
    let object = activity.get("object");
    // `status_from_uri(object_uri)`, read again now that the lock is held.
    let mut original_id = sqlx::query_scalar!(
        "SELECT id FROM statuses WHERE uri = $1 AND deleted_at IS NULL",
        boosted_uri,
    )
    .fetch_optional(&state.db)
    .await?;

    // `status_from_object`: an embedded self-boost is taken as the `Create`
    // it is; anything else is fetched, on behalf of a local follower of the
    // booster (`fetch_remote_original_status`).
    if original_id.is_none() {
        let embedded_self_boost = object
            .filter(|o| o.is_object() && crate::federation::inbox::status_parser::is_status_type(o))
            .filter(|o| {
                let attributed = match o.get("attributedTo") {
                    Some(Value::Array(items)) => items.first(),
                    other => other,
                };
                attributed
                    .and_then(crate::federation::json_ld::value_or_id)
                    .is_some_and(|a| a == actor_uri)
            });
        if let Some(embedded) = embedded_self_boost {
            let virtual_create = serde_json::json!({
                "type": "Create",
                "actor": actor_uri,
                "object": embedded,
            });
            Box::pin(crate::federation::inbox::create::create(
                state,
                &virtual_create,
                &crate::federation::inbox::create::CreateOptions {
                    fetched: true,
                    request_id: request_id.map(str::to_owned),
                    ..Default::default()
                },
            ))
            .await?;
            original_id = sqlx::query_scalar!(
                "SELECT id FROM statuses WHERE uri = $1 AND deleted_at IS NULL",
                boosted_uri,
            )
            .fetch_optional(&state.db)
            .await?;
        } else if boosted_uri.starts_with("http") {
            if crate::federation::local_uri::is_local(state, boosted_uri) {
                return Ok(());
            }
            original_id = crate::federation::inbox::fetch_remote_status_with(
                state,
                boosted_uri,
                crate::federation::inbox::FetchOptions {
                    on_behalf_of: crate::federation::json_ld::local_follower(state, booster_id)
                        .await,
                    request_id: request_id.map(str::to_owned),
                    ..Default::default()
                },
            )
            .await?
            .map(|(id, _)| id);
        } else if let Some(url) = object
            .and_then(|o| o.get("url"))
            .and_then(Value::as_str)
            .filter(|url| !url.trim().is_empty())
        {
            original_id = fetch_remote_status(state, url).await?;
        }
    }

    let Some(mut original_id) = original_id else {
        return Ok(());
    };
    // `announceable?`: the booster's own post, or a public or unlisted one.
    let announceable = sqlx::query_scalar!(
        r#"SELECT (account_id = $2 OR visibility IN (0, 1)) AS "ok!" FROM statuses WHERE id = $1"#,
        original_id,
        booster_id,
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(false);
    if !announceable {
        return Ok(());
    }
    // `return if requested_through_relay?`: an enabled relay's Announce brings
    // the post here, and is not a boost.
    if requested_through_relay {
        return Ok(());
    }
    if let Some(unwrapped_id) = sqlx::query_scalar!(
        "SELECT reblog_of_id FROM statuses WHERE id = $1 AND deleted_at IS NULL",
        original_id,
    )
    .fetch_optional(&state.db)
    .await?
    .flatten()
    {
        original_id = unwrapped_id;
    }
    // `Status.find_by(account: @account, reblog: original_status)`: a boost
    // the booster already made stands.
    let already_boosted = sqlx::query_scalar!(
        r#"SELECT EXISTS(SELECT 1 FROM statuses
             WHERE account_id = $1 AND reblog_of_id = $2 AND deleted_at IS NULL) AS "e!""#,
        booster_id,
        original_id,
    )
    .fetch_one(&state.db)
    .await?;
    if already_boosted {
        return Ok(());
    }

    let published = activity
        .get("published")
        .and_then(|p| p.as_str())
        .and_then(crate::federation::date_time::to_datetime)
        .unwrap_or_else(|| chrono::Utc::now().naive_utc());

    // Derive the boost's visibility from the Announce's own `to`/`cc` audience,
    // mirroring Mastodon's ActivityPub::Activity::Announce#visibility_from_audience
    // (public collection in `to` → public, in `cc` → unlisted, a followers
    // collection → private, otherwise direct) instead of assuming public.
    let announce_to = ids(activity.get("to"));
    let announce_cc = ids(activity.get("cc"));
    let booster_followers: String = sqlx::query_scalar!(
        "SELECT followers_url FROM accounts WHERE id = $1",
        booster_id
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or_default();
    let visibility =
        crate::db::models::vis::of_remote(&announce_to, &announce_cc, &booster_followers);

    let boost_id = crate::db::snowflake::next_id();
    let inserted = sqlx::query_scalar!(
        r#"INSERT INTO statuses
             (id, account_id, reblog_of_id, visibility, uri, url, local, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5, false, $6, now())
           ON CONFLICT (uri) WHERE uri IS NOT NULL AND uri != '' DO NOTHING
           RETURNING id"#,
        boost_id,
        booster_id,
        original_id,
        visibility,
        announce_uri,
        published,
    )
    .fetch_optional(&state.db)
    .await?;

    // A boost is a status of the booster's. `inserted` is `None` when the
    // announce was already recorded, which is how a redelivery counts once.
    if let Some(boost_id) = inserted {
        // `set_conversation`: a boost starts a conversation of its own.
        crate::statuses::conversation::assign(&state.db, boost_id).await?;
        if let Err(e) = crate::accounts::counters::on_status_created(
            &state.db, booster_id, visibility, None, published,
        )
        .await
        {
            tracing::error!(booster_id, error = %e, "failed to count a federated boost");
        }
        crate::search::elasticsearch::indexing::status(state, original_id).await;
        crate::search::elasticsearch::indexing::account(state, booster_id).await;
    }

    // Update the original status's reblogs_count
    let _ = sqlx::query!(
        r#"INSERT INTO status_stats (status_id, reblogs_count, created_at, updated_at)
           VALUES ($1, 1, now(), now())
           ON CONFLICT (status_id) DO UPDATE
             SET reblogs_count = (SELECT COUNT(*) FROM statuses s
                                  WHERE s.reblog_of_id = $1 AND s.deleted_at IS NULL
                                    AND NOT EXISTS (SELECT 1 FROM eunha.protected_reblogs p WHERE p.reblog_id = s.id)),
                 untrusted_reblogs_count = CASE WHEN status_stats.untrusted_reblogs_count IS NULL THEN NULL ELSE LEAST(GREATEST(status_stats.untrusted_reblogs_count + (SELECT COUNT(*) FROM statuses s
                                  WHERE s.reblog_of_id = $1 AND s.deleted_at IS NULL
                                    AND NOT EXISTS (SELECT 1 FROM eunha.protected_reblogs p WHERE p.reblog_id = s.id)) - status_stats.reblogs_count, 0), 100000000) END,
                 updated_at = now()"#,
        original_id,
    )
    .execute(&state.db)
    .await;

    // `ActivityPub::Activity::Announce`: `Trends.register!`.
    if let Some(boost_id) = inserted {
        crate::trends::register(state, boost_id).await;
        crate::fasp::events::status_created(state, boost_id).await;
    }

    // Notify the local author that a remote account boosted their post
    // (Mastodon notifies via LocalNotificationWorker on an incoming Announce).
    notify_status_author(state, original_id, booster_id, "reblog").await;

    // Fan the boost into followers' home and list feeds so it appears
    // immediately, not only after a feed repopulate. Mirrors the local reblog
    // path (mastodon::statuses::reblog_status) and the incoming-post path
    // (handle_create). Skipped when the Announce was a duplicate (no row
    // inserted) so we never push a non-existent status id, and — like
    // Mastodon's ActivityPub::Activity::Announce#distribute, which only
    // enqueues DistributionWorker when the reblog is within_realtime_window? —
    // skipped for boosts older than the 6h real-time window so backfilled
    // announces don't resurface at the top of feeds.
    let within_realtime_window =
        chrono::Utc::now().naive_utc() - published < chrono::Duration::hours(6);
    if let (Some(boost_id), true) = (inserted, within_realtime_window) {
        crate::feed::distribute_later(state, boost_id).await;
    }

    Ok(())
}

pub(crate) async fn handle_like(
    state: &AppState,
    _instance: &crate::config::InstanceConfig,
    activity: &Value,
) -> AppResult<()> {
    let actor_uri = activity.get("actor").and_then(|a| a.as_str()).unwrap_or("");
    let activity_uri = activity.get("id").and_then(|i| i.as_str()).unwrap_or("");
    let object_uri = activity
        .get("object")
        .and_then(crate::federation::json_ld::value_or_id)
        .unwrap_or("");

    // Skip a Like whose Undo already arrived out of order.
    if delete_arrived_first(state, actor_uri, activity_uri).await {
        return Ok(());
    }

    // `status_from_uri(object_uri)`, fetching nothing: only a favourite of a
    // local post is recorded (`return if original_status.nil? ||
    // !original_status.account.local?`), or one of a direct message by
    // somebody it is between.
    let Some(status_id) = crate::federation::inbox::kept_status(state, object_uri).await? else {
        return Ok(());
    };
    if !crate::statuses::reactions::accepts(state, status_id, actor_uri).await? {
        return Ok(());
    }

    let account_id = match resolve_or_fetch_remote_account(state, actor_uri).await {
        Ok(id) => id,
        Err(_) => return Ok(()),
    };

    // An emoji reaction, a `Like` carrying an emoji or an `EmojiReact`, is
    // the favourite with its emoji kept beside it (`crate::statuses::reactions`). An
    // `EmojiReact` without a reaction eunha can read is nothing.
    let emoji_react = activity.get("type").and_then(Value::as_str) == Some("EmojiReact");
    let actor_domain = url::Url::parse(actor_uri)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned));
    let reaction =
        crate::statuses::reactions::from_activity(state, activity, actor_domain.as_deref()).await?;
    if emoji_react && reaction.is_none() {
        return Ok(());
    }

    let inserted = sqlx::query_scalar!(
        "INSERT INTO favourites (account_id, status_id, created_at, updated_at) VALUES ($1,$2, now(), now()) ON CONFLICT DO NOTHING RETURNING id",
        account_id,
        status_id
    )
    .fetch_optional(&state.db)
    .await?;
    let favourited = inserted.is_some();
    let favourite_id = match inserted {
        Some(id) => Some(id),
        None => {
            sqlx::query_scalar::<_, i64>(
                "SELECT id FROM favourites WHERE account_id = $1 AND status_id = $2",
            )
            .bind(account_id)
            .bind(status_id)
            .fetch_optional(&state.db)
            .await?
        }
    };
    if let Some(favourite_id) = favourite_id {
        match &reaction {
            // The favourite is the `EmojiReact`'s own only when it made it.
            Some(reaction) => {
                crate::statuses::reactions::attach(
                    state,
                    favourite_id,
                    reaction,
                    Some(activity_uri).filter(|u| !u.is_empty()),
                    emoji_react && favourited,
                )
                .await?;
            }
            // A plain `Like` of what an `EmojiReact` favourited makes the
            // favourite the `Like`'s, to outlast the reaction's `Undo`.
            None => crate::statuses::reactions::keep_favourite(state, favourite_id).await?,
        }
    }
    if favourited {
        crate::fasp::events::favourite_created(state, status_id).await;
    }
    crate::search::elasticsearch::indexing::status_interaction(state, status_id).await;

    sqlx::query!(
        r#"INSERT INTO status_stats (status_id, favourites_count, created_at, updated_at)
           VALUES ($1, (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)), now(), now())
           ON CONFLICT (status_id) DO UPDATE
             SET favourites_count = (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)),
                 untrusted_favourites_count = CASE WHEN status_stats.untrusted_favourites_count IS NULL THEN NULL ELSE LEAST(GREATEST(status_stats.untrusted_favourites_count + (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)) - status_stats.favourites_count, 0), 100000000) END,
                 updated_at = now()"#,
        status_id
    )
    .execute(&state.db)
    .await?;
    // `ActivityPub::Activity::Like`: `Trends.statuses.register`.
    if favourited {
        crate::trends::register_status(state, status_id).await;
    }
    if favourited || reaction.is_some() {
        crate::streaming::fan_out::message_reacted(state, status_id).await;
    }

    // Notify the local author that a remote account favourited their post
    // (Mastodon notifies the author via LocalNotificationWorker on an incoming
    // Like). create_and_push no-ops for a remote recipient and dedups.
    notify_status_author(state, status_id, account_id, "favourite").await;

    Ok(())
}

/// Notify a status's author that `actor_id` interacted with it (favourite or
/// reblog from a remote account). No-ops if the author is remote.
async fn notify_status_author(
    state: &AppState,
    status_id: i64,
    actor_id: i64,
    notification_type: &'static str,
) {
    let Ok(Some(author_id)) = sqlx::query_scalar!(
        "SELECT account_id FROM statuses WHERE id = $1 AND deleted_at IS NULL",
        status_id,
    )
    .fetch_optional(&state.db)
    .await
    else {
        return;
    };
    crate::push::create_and_push(
        state,
        author_id,
        actor_id,
        notification_type,
        Some(status_id),
    )
    .await;
}

pub(crate) async fn handle_update(
    state: &AppState,
    _instance: &crate::config::InstanceConfig,
    activity: &Value,
) -> AppResult<()> {
    // `@account.schedule_refresh_if_stale!`.
    if let Some(sender) = activity.get("actor").and_then(|a| a.as_str()) {
        if let Some(id) = sqlx::query_scalar!(
            "SELECT id FROM accounts WHERE uri = $1 AND domain IS NOT NULL ORDER BY id LIMIT 1",
            sender
        )
        .fetch_optional(&state.db)
        .await?
        {
            crate::federation::process_account::schedule_refresh_if_stale(state, id).await;
        }
    }
    let fetched_object;
    let object = match activity.get("object") {
        Some(o) if o.is_object() => o,
        Some(o) if o.is_string() => {
            let Some(uri) = o.as_str() else {
                return Ok(());
            };
            fetched_object = match crate::federation::fetch::signed_get_json(state, uri).await {
                Ok(v) => v,
                Err(_) => return Ok(()),
            };
            &fetched_object
        }
        _ => return Ok(()),
    };

    // `equals_or_includes_any?(@object['type'], %w(Application Group …))`:
    // an actor may have several types.
    let obj_type = if crate::federation::fetch_resource::type_matches(
        object,
        &crate::federation::fetch_resource::ACTOR_TYPES,
    ) {
        "Person"
    } else if crate::federation::inbox::status_parser::is_status_type(object) {
        // `supported_object_type? || converted_object_type?`.
        "Note"
    } else {
        object.get("type").and_then(|t| t.as_str()).unwrap_or("")
    };
    match obj_type {
        "FeaturedCollection" => {
            // `update_collection`: one of the sender's own, from its own
            // host (`ProcessFeaturedCollectionService`).
            let actor_uri = activity.get("actor").and_then(|a| a.as_str()).unwrap_or("");
            let object_uri = object.get("id").and_then(Value::as_str).unwrap_or("");
            if actor_uri.is_empty() || !same_host(actor_uri, object_uri) {
                tracing::debug!(
                    object_uri,
                    "refused an Update of a collection off its sender's host"
                );
                return Ok(());
            }
            if let Ok(owner_id) = resolve_or_fetch_remote_account(state, actor_uri).await {
                crate::federation::featured_collections::process_featured_collection(
                    state, owner_id, actor_uri, object,
                )
                .await
                .map_err(crate::error::AppError::Internal)?;
            }
        }
        "Person" | "Service" | "Application" | "Group" | "Organization" => {
            let actor_uri = object.get("id").and_then(|i| i.as_str()).unwrap_or("");
            if actor_uri.is_empty() {
                return Ok(());
            }
            // An actor updates itself and nobody else. Without this, any server
            // could rewrite any account's profile and public key, and then sign
            // as that account.
            if Some(actor_uri) != activity.get("actor").and_then(|a| a.as_str()) {
                tracing::warn!(
                    object = actor_uri,
                    "refused an Update of an actor other than its sender"
                );
                return Ok(());
            }

            update_remote_actor(state, object).await?;
        }
        "Note" => {
            let note_uri = object.get("id").and_then(|i| i.as_str()).unwrap_or("");
            if note_uri.is_empty() {
                return Ok(());
            }

            let text = crate::federation::inbox::status_parser::processed_text(state, object);
            let spoiler_text =
                crate::federation::inbox::status_parser::processed_spoiler_text(object);
            // `@account.sensitized? || @status_parser.sensitive`.
            let sensitive = object
                .get("sensitive")
                .and_then(|s| s.as_bool())
                .unwrap_or(false)
                || sqlx::query_scalar!(
                    r#"SELECT (sensitized_at IS NOT NULL) AS "s!" FROM accounts
                       WHERE uri = $1 AND domain IS NOT NULL"#,
                    activity
                        .get("actor")
                        .and_then(|a| a.as_str())
                        .unwrap_or_default(),
                )
                .fetch_optional(&state.db)
                .await?
                .unwrap_or(false);
            // `StatusParser#language`.
            let language = crate::federation::inbox::status_parser::language(object);
            let edited_at = object
                .get("updated")
                .and_then(|p| p.as_str())
                .and_then(crate::federation::date_time::to_datetime);

            // `ProcessStatusUpdateService`: the post's quote policy as it now is.
            let actor_account: Option<i64> = sqlx::query_scalar!(
                "SELECT id FROM accounts WHERE uri = $1 AND domain IS NOT NULL",
                activity
                    .get("actor")
                    .and_then(|a| a.as_str())
                    .unwrap_or_default(),
            )
            .fetch_optional(&state.db)
            .await?;
            let quote_policy = match actor_account {
                Some(id) => {
                    Some(crate::federation::inbox::remote_quote_policy(state, id, object).await)
                }
                None => None,
            };
            let previous = sqlx::query!(
                "SELECT id, text, spoiler_text, edited_at FROM statuses WHERE uri = $1 AND deleted_at IS NULL",
                note_uri
            )
            .fetch_optional(&state.db)
            .await?;
            // `handle_explicit_update!` when the post says it was edited
            // since we last had it, `handle_implicit_update!` otherwise.
            let explicit = match (edited_at, previous.as_ref().and_then(|p| p.edited_at)) {
                (Some(new), Some(old)) => new > old,
                (Some(_), None) => true,
                (None, _) => false,
            };
            // `already_updated_more_recently?`, and an update older than the
            // edit we hold, are both left alone.
            if let Some(old) = previous.as_ref().and_then(|p| p.edited_at) {
                if edited_at.is_none_or(|new| new < old) {
                    return Ok(());
                }
            }
            if previous.is_some() && !explicit {
                return implicit_status_update(state, activity, object, note_uri, quote_policy)
                    .await;
            }
            // `update_quote!` raises on a stamp it cannot read, inside the
            // transaction the whole edit is made in: nothing of it is kept,
            // and the activity is tried again.
            if previous.is_some() {
                if let Some(error) = crate::federation::inbox::quote::QuoteFields::unreadable(
                    object,
                    state.instance.web_domain(),
                ) {
                    return Err(error);
                }
            }
            // `update_poll!` saving a `Question` with no option raises
            // `RecordInvalid` inside the edit's transaction, and none of the
            // edit is kept.
            if crate::federation::inbox::poll_parser::PollParser::parse(object)
                .is_some_and(|poll| poll.options.is_empty())
            {
                tracing::debug!(note_uri, "refused an edit whose poll has no options");
                return Ok(());
            }
            let text_changed = previous
                .as_ref()
                .is_some_and(|p| p.text != text || p.spoiler_text != spoiler_text);
            // `record_previous_edit!`: the original as it is before this
            // edit, kept for the history if the post has none yet and the
            // edit turns out significant.
            let previous_edit = match &previous {
                Some(p) => {
                    let mut conn = state.db.acquire().await?;
                    if crate::statuses::snapshot::has_edits(&mut conn, p.id).await? {
                        None
                    } else {
                        crate::statuses::snapshot::build(&mut conn, p.id).await?
                    }
                }
                None => None,
            };
            // `update_poll!`'s `poll_parser.significantly_changes?`, or a
            // poll the edit takes away.
            let poll_changed = match &previous {
                Some(p) => {
                    let before = sqlx::query!(
                        "SELECT options, multiple FROM polls WHERE status_id = $1",
                        p.id
                    )
                    .fetch_optional(&state.db)
                    .await?;
                    match (
                        crate::federation::inbox::poll_parser::PollParser::parse(object),
                        before,
                    ) {
                        (Some(poll), Some(before)) => {
                            poll.options != before.options || poll.multiple != before.multiple
                        }
                        (Some(poll), None) => !poll.options.is_empty() || poll.multiple,
                        (None, before) => before.is_some(),
                    }
                }
                None => false,
            };
            // `edited_at` waits for `significant_changes?`.
            let updated = sqlx::query!(
                r#"UPDATE statuses
                   SET text = $2, spoiler_text = $3, sensitive = $4, language = $5,
                       updated_at = now(),
                       quote_approval_policy = COALESCE($7, quote_approval_policy)
                   WHERE uri = $1 AND deleted_at IS NULL
                     -- Only the sender's own status: any server could
                     -- otherwise rewrite any status it named.
                     AND account_id = (
                         SELECT id FROM accounts WHERE uri = $6 AND domain IS NOT NULL
                     )
                   RETURNING id, account_id"#,
                note_uri,
                text,
                spoiler_text,
                sensitive,
                language,
                activity
                    .get("actor")
                    .and_then(|a| a.as_str())
                    .unwrap_or_default(),
                quote_policy,
            )
            .fetch_optional(&state.db)
            .await?;

            if updated.is_none() {
                return create_from_update(state, activity, object).await;
            }

            let Some(row) = updated else {
                return Ok(());
            };
            crate::fasp::events::status_updated(state, row.id).await;

            // `update_media_attachments!`: each attachment the object lists,
            // the one the status already had at its URL updated in place, a
            // new one created; at most `MEDIA_ATTACHMENTS_LIMIT`. Those no
            // longer listed stay attached, for the history, and the order is
            // recorded.
            let attachments = crate::federation::inbox::attachment::attachments_of(object);
            let previous_media = sqlx::query!(
                r#"SELECT id, remote_url, thumbnail_remote_url, description
                   FROM media_attachments WHERE status_id = $1 ORDER BY id"#,
                row.id
            )
            .fetch_all(&state.db)
            .await?;
            // `ordered_media_attachment_ids || previous_media_attachments.map(&:id)`.
            let previous_media_ids: Vec<i64> = sqlx::query_scalar!(
                "SELECT ordered_media_attachment_ids FROM statuses WHERE id = $1",
                row.id
            )
            .fetch_one(&state.db)
            .await?
            .map_or_else(|| previous_media.iter().map(|m| m.id).collect(), Vec::from);
            let mut media_changed = false;
            let skip_download =
                crate::federation::moderation::account_media_rejected(state, row.account_id).await;
            let mut media_ids: Vec<i64> = Vec::new();
            for att in &attachments {
                if media_ids.len() >= 4 {
                    break;
                }
                let Some(media) = crate::federation::inbox::attachment::remote_media(att) else {
                    continue;
                };
                // `skip_download`: a new attachment from a domain blocked
                // with `reject_media` is recorded without its file.
                let media = if skip_download {
                    media.not_downloaded()
                } else {
                    media
                };
                let focus = media
                    .file_meta
                    .as_ref()
                    .and_then(|meta| meta.get("focus"))
                    .cloned();
                if let Some(previous) = previous_media
                    .iter()
                    .find(|m| m.remote_url == media.remote_url && !media_ids.contains(&m.id))
                {
                    // `media_attachment_parser.significantly_changes?`.
                    if previous.thumbnail_remote_url != media.thumbnail_remote_url
                        || previous.description != media.description
                    {
                        media_changed = true;
                    }
                    sqlx::query!(
                        r#"UPDATE media_attachments
                           SET description = $2, thumbnail_remote_url = $3, blurhash = $4,
                               file_meta = CASE WHEN $5::jsonb IS NULL THEN file_meta
                                   ELSE jsonb_set(COALESCE(file_meta::jsonb, '{}'::jsonb), '{focus}', $5::jsonb)::json END,
                               status_id = $6, updated_at = now()
                           WHERE id = $1"#,
                        previous.id,
                        media.description,
                        media.thumbnail_remote_url,
                        media.blurhash,
                        focus,
                        row.id,
                    )
                    .execute(&state.db)
                    .await?;
                    media_ids.push(previous.id);
                    continue;
                }
                let media_id = crate::db::snowflake::next_id();
                if let Ok(id) = sqlx::query_scalar!(
                    r#"INSERT INTO media_attachments (id, account_id, status_id, remote_url, description, blurhash, type, thumbnail_remote_url, file_content_type, file_meta, processing, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, 2, now(), now()) RETURNING id"#,
                    media_id, row.account_id, row.id, media.remote_url, media.description, media.blurhash, media.kind, media.thumbnail_remote_url, media.file_content_type, media.file_meta,
                ).fetch_one(&state.db).await { media_ids.push(id); }
            }
            sqlx::query!(
                "UPDATE statuses SET ordered_media_attachment_ids = $1 WHERE id = $2",
                &media_ids,
                row.id
            )
            .execute(&state.db)
            .await?;
            if media_ids != previous_media_ids {
                media_changed = true;
            }
            // `update_immediate_attributes!`: `@significant_changes`, the
            // text, content warning, attachments or poll changed, and below
            // the quote.
            let significant = text_changed || media_changed || poll_changed;

            // Replace hashtags
            let previous_tags: Vec<i64> = sqlx::query_scalar!(
                "DELETE FROM statuses_tags WHERE status_id = $1 RETURNING tag_id",
                row.id
            )
            .fetch_all(&state.db)
            .await?;
            let mut current_tags: Vec<i64> = vec![];
            let tags_arr: Vec<Value> = match object.get("tag") {
                Some(Value::Array(arr)) => arr.clone(),
                Some(obj @ Value::Object(_)) => vec![obj.clone()],
                _ => vec![],
            };
            for tag in tags_arr.iter().filter(|t| type_is(t, "Hashtag")) {
                let name = match tag
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(|n| n.trim_start_matches('#').to_lowercase())
                    .filter(|n| !n.is_empty())
                {
                    Some(n) => n,
                    None => continue,
                };
                if let Ok(Some(tid)) = crate::tags::find_or_create(&state.db, &name).await {
                    let _ = sqlx::query!(
                        "UPDATE tags SET last_status_at = now(), updated_at = now() WHERE id = $1",
                        tid
                    )
                    .execute(&state.db)
                    .await;
                    let _ = sqlx::query!("INSERT INTO statuses_tags (status_id, tag_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", row.id, tid)
                        .execute(&state.db).await;
                    crate::search::elasticsearch::indexing::tags(state, &[tid]).await;
                    if !current_tags.contains(&tid) {
                        current_tags.push(tid);
                    }
                }
            }
            // `update_mentions!`: whoever it now tags is mentioned, and not
            // silently; whoever it no longer tags stays mentioned, silently,
            // as taking back access from someone already told would confuse
            // more than it helps. An account that cannot be fetched for now
            // is tried again later.
            let mut mentioned: Vec<i64> = Vec::new();
            let mut unresolved: Vec<String> = Vec::new();
            for href in tags_arr
                .iter()
                .filter(|t| type_is(t, "Mention"))
                .filter_map(|t| t.get("href").and_then(Value::as_str))
                .filter(|href| !href.trim().is_empty())
            {
                match resolve_or_fetch_remote_account(state, href).await {
                    Ok(id) => {
                        if !mentioned.contains(&id) {
                            mentioned.push(id);
                        }
                    }
                    Err(error)
                        if crate::federation::inbox::create::fetch_failed_for_now(&error) =>
                    {
                        if !unresolved.iter().any(|u| u == href) {
                            unresolved.push(href.to_owned());
                        }
                    }
                    Err(_) => {}
                }
            }
            for &id in &mentioned {
                sqlx::query!(
                    r#"INSERT INTO mentions (status_id, account_id, silent, created_at, updated_at)
                       VALUES ($1, $2, false, now(), now())
                       ON CONFLICT (account_id, status_id) DO UPDATE SET silent = false, updated_at = now()"#,
                    row.id,
                    id,
                )
                .execute(&state.db)
                .await?;
            }
            sqlx::query!(
                "UPDATE mentions SET silent = true WHERE status_id = $1 AND NOT (account_id = ANY($2))",
                row.id,
                &mentioned,
            )
            .execute(&state.db)
            .await?;
            for uri in unresolved {
                crate::federation::inbox::create::resolve_mention_later(state, row.id, uri, None)
                    .await;
            }

            // `update_tags!`: the featured tags the edit added or took away.
            if let Some(counted) = sqlx::query!(
                "SELECT visibility, created_at FROM statuses WHERE id = $1",
                row.id
            )
            .fetch_optional(&state.db)
            .await?
            {
                if let Err(error) = crate::accounts::featured_tags::update_for_status(
                    &state.db,
                    row.account_id,
                    row.id,
                    counted.visibility,
                    counted.created_at,
                    &previous_tags,
                    &current_tags,
                )
                .await
                {
                    tracing::warn!(%error, "could not move an edited status's featured tags");
                }
            }
            // `update_tagged_objects!`.
            crate::federation::tagged_collections::update(state, row.id, object).await;
            // An edit: `update_index('statuses', :proper)`.
            crate::search::elasticsearch::indexing::status(state, row.id).await;

            sync_remote_poll(state, row.id, row.account_id, object, true).await?;
            // `update_counts!`.
            crate::federation::inbox::status_parser::store_untrusted_counts(state, row.id, object)
                .await?;

            // `update_quote!` or `update_quote_approval!`, then
            // `broadcast_updates!`: for an edit that changed something, and
            // for an implicit update that moved the quote. An edit that adds,
            // drops or replaces its quote (`@quote_changed`) is significant.
            // Mastodon means it to be, but sets `@significant_changes` in
            // `update_immediate_attributes!`, before `update_metadata!` runs
            // `update_quote!`, so there it never is: see the
            // `remote-edit-quote-change-significant` divergence.
            let quote_moved = crate::federation::inbox::quote::update_quote(
                state,
                row.id,
                row.account_id,
                object,
                activity.get("@context"),
                explicit,
            )
            .await?;
            let significant = significant || (explicit && quote_moved);
            if significant {
                // `@status.edited_at = @status_parser.edited_at if
                // significant_changes?`, then `create_edits!`: the original
                // into the history if it had none, then this version, by
                // its author.
                let mut conn = state.db.acquire().await?;
                let created_at = sqlx::query_scalar!(
                    "UPDATE statuses SET edited_at = COALESCE($2, edited_at) WHERE id = $1 RETURNING created_at",
                    row.id,
                    edited_at,
                )
                .fetch_one(&mut *conn)
                .await?;
                if let Some(original) = &previous_edit {
                    original.save(&mut conn, row.id, None, created_at).await?;
                }
                crate::statuses::snapshot::create_edit(&mut conn, row.id, row.account_id).await?;
                drop(conn);
                // `reset_preview_card!`: the card is fetched again, from the
                // `Link` attachment if there is one.
                crate::preview_card::reset(state, row.id).await;
                crate::preview_card::crawl_later(
                    state,
                    row.id,
                    preview_card_link(&attachments).map(str::to_owned),
                )
                .await;
            }
            if if explicit { significant } else { quote_moved } {
                crate::statuses::quotes::distribute_update(state, row.id, false).await;
            }
            // `forward_activity! if significant_changes? &&
            // @status_parser.edited_at > last_edit_date`.
            if explicit
                && significant
                && crate::federation::forwarder::forwardable(state, activity, row.id).await
            {
                crate::federation::forwarder::forward(state, row.account_id, activity, row.id)
                    .await;
            }
        }
        _ => {}
    }

    Ok(())
}

/// `Update#update_status` for a status we do not hold from the sender:
/// `return if @status.nil? && (@account.suspended? || object_too_old?)`,
/// then `Create.new(@json, @account, **@options).perform` — the updated
/// object taken as the `Create` it would have come in, delivered like the
/// `Update` was.
async fn create_from_update(state: &AppState, activity: &Value, object: &Value) -> AppResult<()> {
    let sender = activity
        .get("actor")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let suspended = sqlx::query_scalar!(
        r#"SELECT (suspended_at IS NOT NULL) AS "s!" FROM accounts
           WHERE uri = $1 AND domain IS NOT NULL ORDER BY id LIMIT 1"#,
        sender,
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(false);
    // `object_too_old?`: published more than a day ago (`OBJECT_AGE_THRESHOLD`).
    let too_old = object
        .get("published")
        .and_then(Value::as_str)
        .and_then(crate::federation::date_time::to_datetime)
        .is_some_and(|p| p < chrono::Utc::now().naive_utc() - chrono::Duration::days(1));
    if suspended || too_old {
        return Ok(());
    }
    let mut create = activity.clone();
    create["type"] = Value::String("Create".into());
    Box::pin(crate::federation::inbox::create::create(
        state,
        &create,
        &crate::federation::inbox::create::CreateOptions::default(),
    ))
    .await
}

/// `ProcessStatusUpdateService#handle_implicit_update!`: an update that does
/// not say the status was edited since we last had it — a status fetched
/// again, say — leaves its text, media and tags as they are, and refreshes
/// only its quote policy, its poll's tallies and its quote's approval.
async fn implicit_status_update(
    state: &AppState,
    activity: &Value,
    object: &Value,
    note_uri: &str,
    quote_policy: Option<i32>,
) -> AppResult<()> {
    let sender = activity
        .get("actor")
        .and_then(|a| a.as_str())
        .unwrap_or_default();
    // `update_interaction_policies!`, which moves `updated_at` only when the
    // policy changed.
    let row = sqlx::query!(
        r#"UPDATE statuses
           SET quote_approval_policy = COALESCE($2, quote_approval_policy),
               updated_at = CASE
                   WHEN quote_approval_policy IS DISTINCT FROM COALESCE($2, quote_approval_policy)
                   THEN now() ELSE updated_at END
           WHERE uri = $1 AND deleted_at IS NULL
             AND account_id = (
                 SELECT id FROM accounts WHERE uri = $3 AND domain IS NOT NULL
             )
           RETURNING id, account_id"#,
        note_uri,
        quote_policy,
        sender,
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(row) = row else {
        return create_from_update(state, activity, object).await;
    };
    // `update_poll!(allow_significant_changes: false)`; a poll that is not
    // valid raises, and nothing after it runs.
    if !sync_remote_poll(state, row.id, row.account_id, object, false).await? {
        return Ok(());
    }
    // `update_counts!`.
    crate::federation::inbox::status_parser::store_untrusted_counts(state, row.id, object).await?;
    // `update_quote_approval!`, then `broadcast_updates!` if the quote
    // changed state.
    if crate::federation::inbox::quote::update_quote(
        state,
        row.id,
        row.account_id,
        object,
        activity.get("@context"),
        false,
    )
    .await?
    {
        crate::statuses::quotes::distribute_update(state, row.id, false).await;
    }
    Ok(())
}

/// Mastodon's `ActivityPub::Activity::Update#update_account`: the sender
/// describes itself anew, and `ProcessAccountService` stores what it says.
/// The caller has made sure the document is the sender's own.
pub(crate) async fn update_remote_actor(state: &AppState, object: &Value) -> AppResult<()> {
    let actor_uri = object.get("id").and_then(|i| i.as_str()).unwrap_or("");
    if actor_uri.is_empty() {
        return Ok(());
    }
    let Some(account) = sqlx::query_as!(
        crate::db::models::Account,
        "SELECT
         id, username, domain, public_key, created_at, updated_at, note, display_name, uri, url,
         avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
         header_file_name, header_content_type, header_file_size, header_updated_at,
         avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
         outbox_url, shared_inbox_url, followers_url, protocol, memorial, moved_to_account_id,
         featured_collection_url, fields, actor_type, discoverable, also_known_as, silenced_at,
         suspended_at, hide_collections, avatar_storage_schema_version,
         header_storage_schema_version, suspension_origin, sensitized_at, trendable,
         reviewed_at, requested_review_at, indexable, attribution_domains, following_url,
         id_scheme, feature_approval_policy, avatar_description, header_description, show_media,
         show_media_replies, show_featured, collections_url, requested_deletion_at
         FROM accounts WHERE uri = $1 AND domain IS NOT NULL ORDER BY id LIMIT 1",
        actor_uri,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    if let Err(error) = crate::federation::process_account::process(
        state,
        object,
        crate::federation::process_account::Options {
            account: Some(&account),
            signed_with_known_key: true,
            ..Default::default()
        },
    )
    .await
    {
        tracing::debug!(actor_uri, %error, "Update of an actor not stored");
    }
    Ok(())
}
