//! Favouriting a post, and taking it back.
//!
//! Mastodon: app/services/favourite_service.rb
//! Mastodon: app/services/unfavourite_service.rb

use crate::{
    accounts::find::fetch_account,
    error::AppResult,
    push,
    state::AppState,
    statuses::{
        protected_interactions::{self, Audience},
        visibility::fetch_status_with_account,
    },
};

/// The id of a favourite's `Like`, `ActivityPub::LikeSerializer#id`: the
/// actor's URI, `#likes/` and the `favourites` row's id. The `Undo` of it is
/// this with `/undo`.
pub fn like_id(actor_url: &str, favourite_id: i64) -> String {
    format!("{actor_url}#likes/{favourite_id}")
}

/// `FavouriteService#call`: `account_id`'s favourite of the post `id`, which
/// the caller has checked they may see, with an emoji when it is a reaction
/// (`crate::statuses::reactions`). A favourite already there is left, reaction and all.
pub async fn favourite(
    state: &AppState,
    account_id: i64,
    id: i64,
    reaction: Option<&crate::statuses::reactions::Reaction>,
) -> AppResult<()> {
    let state = state.clone();
    let (status, account) = fetch_status_with_account(&state, id).await?;
    let audience = protected_interactions::audience(&state.db, account_id, &status).await?;
    let mut tx = state.db.begin().await?;
    let favourite_id = sqlx::query_scalar!(
        "INSERT INTO favourites (account_id, status_id, created_at, updated_at) VALUES ($1,$2, now(), now()) ON CONFLICT DO NOTHING RETURNING id",
        account_id, id
    )
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(favourite_id) = favourite_id {
        protected_interactions::record_favourite(&mut tx, favourite_id, audience).await?;
    }
    tx.commit().await?;
    let favourited = favourite_id.is_some();
    // One made before keeps the audience it was made with.
    let audience = if favourited {
        audience
    } else {
        protected_interactions::of_favourite(&state.db, account_id, id).await?
    };
    if let (Some(favourite_id), Some(reaction)) = (favourite_id, reaction) {
        crate::statuses::reactions::attach(&state, favourite_id, reaction, None, false).await?;
    }
    if favourited {
        if audience == Audience::Open {
            crate::fasp::events::favourite_created(&state, id).await;
        }
        // `FavouriteService#increment_statistics`, for a new favourite.
        crate::monitoring::activity_tracker::increment(
            &state,
            crate::monitoring::activity_tracker::INTERACTIONS,
        )
        .await;
    }
    // `Favourite`'s `update_index('statuses', :status)`.
    crate::search::elasticsearch::indexing::status_interaction(&state, id).await;

    sqlx::query!(
        r#"INSERT INTO status_stats (status_id, favourites_count, created_at, updated_at)
           VALUES ($1, (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)), now(), now())
           ON CONFLICT (status_id) DO UPDATE
             SET favourites_count = (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)),
                 untrusted_favourites_count = CASE WHEN status_stats.untrusted_favourites_count IS NULL THEN NULL ELSE LEAST(GREATEST(status_stats.untrusted_favourites_count + (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)) - status_stats.favourites_count, 0), 100000000) END,
                 updated_at = now()"#,
        id
    )
    .execute(&state.db)
    .await?;
    // `FavouriteService`: `Trends.statuses.register`, for a new favourite.
    if favourited {
        if audience == Audience::Open {
            crate::trends::register_status(&state, id).await;
        }
        crate::streaming::fan_out::message_reacted(&state, id).await;
    }

    // Notify status author
    let from_account = fetch_account(&state, account_id).await?;
    if audience.tells_author() {
        push::create_and_push(&state, status.account_id, account_id, "favourite", Some(id)).await;
    }

    // `FavouriteService#create_notification`: a new favourite of a remote
    // account's post is a `Like` to that account's own inbox, if it speaks
    // ActivityPub (`status.account.activitypub?`). One of a direct message
    // goes to everyone it is between (`crate::statuses::reactions::inboxes`).
    let inboxes = match favourite_id {
        Some(_) if audience.tells_author() => {
            crate::statuses::reactions::inboxes(&state, &status, &account, account_id, false)
                .await?
        }
        _ => Vec::new(),
    };
    if let Some(favourite_id) = favourite_id.filter(|_| !inboxes.is_empty()) {
        if crate::federation::keypair::has_signing_key(&state, from_account.id)
            .await
            .unwrap_or(false)
        {
            let domain = state.instance.web_domain().to_owned();
            let actor_url = crate::federation::tag::account_uri_of(&domain, &from_account);
            // `ActivityPub::LikeSerializer#id`.
            let like_id = like_id(&actor_url, favourite_id);
            let status_uri = crate::statuses::quotes::status_uri(&state, id)
                .await?
                .unwrap_or_default();
            let like = match reaction {
                Some(reaction) => {
                    let (content, tag) =
                        crate::statuses::reactions::activity_fields(&state, reaction).await?;
                    crate::federation::activity::reaction_like(
                        &like_id,
                        &actor_url,
                        &status_uri,
                        &content,
                        tag,
                    )?
                }
                None => crate::federation::activity::like(&like_id, &actor_url, &status_uri)?,
            };
            let key_id = format!("{}#main-key", actor_url);
            if let Err(e) =
                crate::federation::delivery::deliver_to_inboxes(&state, like, inboxes, key_id).await
            {
                tracing::warn!(error = %e, "failed to enqueue Like delivery");
            }
        }
    }

    Ok(())
}

/// `UnfavouriteService#call`: `account_id`'s favourite of the post `id`
/// undone, and its reaction with it.
pub async fn unfavourite(state: &AppState, account_id: i64, id: i64) -> AppResult<()> {
    let state = state.clone();
    let (s, account) = fetch_status_with_account(&state, id).await?;

    let audience = protected_interactions::of_favourite(&state.db, account_id, id).await?;
    let unfavourited = sqlx::query_scalar!(
        "DELETE FROM favourites WHERE account_id = $1 AND status_id = $2 RETURNING id",
        account_id,
        id
    )
    .fetch_optional(&state.db)
    .await?;
    if let Some(favourite_id) = unfavourited {
        // `Favourite`'s `has_one :notification, dependent: :destroy`.
        crate::statuses::remove::destroy_notification_of(&state.db, "Favourite", favourite_id)
            .await?;
        crate::statuses::cleanup::invalidate_cleanup_info(
            &state,
            account_id,
            id,
            crate::statuses::cleanup::Undone::Unfav,
        )
        .await;
    }
    crate::search::elasticsearch::indexing::status_interaction(&state, id).await;

    sqlx::query!(
        r#"UPDATE status_stats SET favourites_count = (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)),
               untrusted_favourites_count = CASE WHEN untrusted_favourites_count IS NULL THEN NULL ELSE LEAST(GREATEST(untrusted_favourites_count + (SELECT COUNT(*) FROM favourites f WHERE f.status_id = $1 AND NOT EXISTS (SELECT 1 FROM eunha.protected_favourites p WHERE p.favourite_id = f.id)) - favourites_count, 0), 100000000) END,
               updated_at = now()
           WHERE status_id = $1"#,
        id
    )
    .execute(&state.db)
    .await?;
    if unfavourited.is_some() {
        crate::streaming::fan_out::message_reacted(&state, id).await;
    }

    // `UnfavouriteService`: the favourite undone, of a remote account's
    // post, is an `Undo(Like)` to that account's own inbox, if it speaks
    // ActivityPub, or to everyone a direct message is between, as its `Like`
    // was. An author who was not told of it is not told that it is gone.
    let inboxes = match unfavourited {
        Some(_) if audience.tells_author() => {
            crate::statuses::reactions::inboxes(&state, &s, &account, account_id, true).await?
        }
        _ => Vec::new(),
    };
    if let Some(favourite_id) = unfavourited.filter(|_| !inboxes.is_empty()) {
        if let Some(actor_row) = sqlx::query!(
            "SELECT username, id_scheme FROM accounts WHERE id = $1 AND domain IS NULL",
            account_id,
        )
        .fetch_optional(&state.db)
        .await?
        {
            if crate::federation::keypair::has_signing_key(&state, account_id)
                .await
                .unwrap_or(false)
            {
                let domain = state.instance.web_domain().to_owned();
                let actor_url = crate::federation::tag::account_uri(
                    &domain,
                    account_id,
                    actor_row.id_scheme,
                    &actor_row.username,
                );
                // `ActivityPub::UndoLikeSerializer#id`, and its `Like`'s.
                let like_id = like_id(&actor_url, favourite_id);
                let status_uri = crate::statuses::quotes::status_uri(&state, id)
                    .await?
                    .unwrap_or_default();
                let undo_id = format!("{like_id}/undo");
                let undo = crate::federation::activity::undo_like(
                    &undo_id,
                    &actor_url,
                    &like_id,
                    &status_uri,
                )?;
                let key_id = format!("{}#main-key", actor_url);
                if let Err(e) =
                    crate::federation::delivery::deliver_to_inboxes(&state, undo, inboxes, key_id)
                        .await
                {
                    tracing::warn!(error = %e, "failed to enqueue Undo(Like) delivery");
                }
            }
        }
    }

    Ok(())
}
