//! Polls: showing one and voting in it.
//!
//! Mastodon: app/controllers/api/v1/polls_controller.rb
//! Mastodon: app/controllers/api/v1/polls/votes_controller.rb
//! Mastodon: app/serializers/rest/poll_serializer.rb
//! Mastodon: app/services/vote_service.rb
//! Mastodon: app/workers/poll_expiration_notify_worker.rb

use crate::{
    db::{lookup, models},
    entities::{polls::serialize_many, types::Poll},
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    state::AppState,
    statuses::polls::{count_vote, notify_expiration_at},
};
use axum::extract::{Extension, Json, Path};
use serde::Deserialize;

// ── GET /api/v1/polls/:id ─────────────────────────────────────────────────

pub async fn get_poll(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Poll>> {
    let viewer = auth.as_ref().map(|Extension(a)| a.account_id);
    let mut poll = fetch_shown_poll(&state, id, viewer).await?;
    // `refresh_poll`: `FetchRemotePollService` for a signed-in user when the
    // poll is `possibly_stale?`.
    let signed_in = auth
        .as_ref()
        .is_some_and(|Extension(a)| a.user_id.is_some());
    if signed_in && possibly_stale(&state, &poll).await? {
        let viewer = auth.as_ref().map(|Extension(a)| a.account_id);
        if let Err(error) =
            crate::federation::inbox::fetch_remote_poll(&state, poll.status_id, viewer).await
        {
            // `rescue_from(*Mastodon::HTTP_CONNECTION_ERRORS)`.
            if crate::federation::inbox::unanswered(&error) {
                return Err(AppError::ServiceUnavailable(
                    "Remote data could not be fetched".into(),
                ));
            }
            return Err(error);
        }
        poll = fetch_poll(&state, id).await?;
    }
    let viewer_id = auth.map(|Extension(a)| a.account_id);
    poll_from_db(&state, &poll, viewer_id).await.map(Json)
}

/// `Poll::MAKE_FETCH_HAPPEN`.
const MAKE_FETCH_HAPPEN: chrono::Duration = chrono::Duration::minutes(1);

/// `Poll#possibly_stale?`: a remote poll not fetched since it closed, nor in
/// the last minute.
async fn possibly_stale(state: &AppState, poll: &models::Poll) -> AppResult<bool> {
    let remote = sqlx::query_scalar!(
        r#"SELECT (domain IS NOT NULL) AS "remote!" FROM accounts WHERE id = $1"#,
        poll.account_id,
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(false);
    let last_fetched_before_expiration = match (poll.last_fetched_at, poll.expires_at) {
        (Some(fetched), Some(expires)) => fetched < expires,
        _ => true,
    };
    let time_passed_since_last_fetch = poll
        .last_fetched_at
        .is_none_or(|fetched| fetched < chrono::Utc::now().naive_utc() - MAKE_FETCH_HAPPEN);
    Ok(remote && last_fetched_before_expiration && time_passed_since_last_fetch)
}

// ── POST /api/v1/polls/:id/votes ──────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct PollVoteForm {
    /// Option indices. Accepted as numbers or as strings, because Mastodon
    /// accepts both — Rails coerces `"1"` to `1` without comment, and a client
    /// that sends form-encoded parameters has only strings to send. Requiring
    /// numbers turned a vote a Mastodon server would have counted into a 422.
    #[serde(deserialize_with = "deserialize_choices")]
    pub choices: Vec<i32>,
}

fn deserialize_choices<'de, D>(deserializer: D) -> Result<Vec<i32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de::Error as _;

    let raw = Vec::<serde_json::Value>::deserialize(deserializer)?;
    raw.into_iter()
        .map(|value| match value {
            serde_json::Value::Number(n) => n
                .as_i64()
                .and_then(|i| i32::try_from(i).ok())
                .ok_or_else(|| D::Error::custom("choice out of range")),
            serde_json::Value::String(s) => s
                .parse::<i32>()
                .map_err(|_| D::Error::custom("choice is not a number")),
            _ => Err(D::Error::custom("choice is not a number")),
        })
        .collect()
}

pub async fn vote_poll(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<PollVoteForm>,
) -> AppResult<Json<Poll>> {
    auth.require_scope("write:statuses")?;
    let poll = fetch_shown_poll(&state, id, Some(auth.account_id)).await?;
    // `PollPolicy#vote?`: neither the voter nor the poll's author blocking
    // the other.
    let blocked = sqlx::query_scalar!(
        r#"SELECT EXISTS (
             SELECT 1 FROM blocks
             WHERE (account_id = $1 AND target_account_id = $2)
                OR (account_id = $2 AND target_account_id = $1)
           ) AS "e!""#,
        auth.account_id,
        poll.account_id,
    )
    .fetch_one(&state.db)
    .await?;
    if blocked {
        return Err(AppError::Forbidden);
    }

    // `VoteService`: the votes made under `with_redis_lock("vote:<poll>:<account>")`,
    // which, held by another, raises `RaceConditionError`.
    let lock = crate::redis::lock::try_acquire_lockable(
        &state,
        &format!("vote:{id}:{}", auth.account_id),
        crate::redis::lock::DEFAULT_TTL_MS,
    )
    .await
    .ok_or_else(|| {
        AppError::ServiceUnavailable(
            "There was a temporary problem serving your request, please try again".into(),
        )
    })?;
    let created_votes = Box::pin(cast_votes(&state, &poll, auth.account_id, &form.choices)).await;
    lock.release().await;
    let created_votes = created_votes?;

    // `VoteService`: `ActivityTracker.increment('activity:interactions')`.
    if !form.choices.is_empty() {
        crate::monitoring::activity_tracker::increment(
            &state,
            crate::monitoring::activity_tracker::INTERACTIONS,
        )
        .await;
    }

    // `if @poll.account.local?` `distribute_poll!`, else `deliver_votes!`.
    let poll_is_local = sqlx::query_scalar!(
        r#"SELECT (domain IS NULL) AS "local!" FROM accounts WHERE id = $1"#,
        poll.account_id,
    )
    .fetch_one(&state.db)
    .await?;
    if poll_is_local {
        // `distribute_poll!`: `return if @poll.hide_totals?`, then
        // `DistributePollUpdateWorker.perform_in(3.minutes, …)`.
        if !poll.hide_totals {
            crate::jobs::push_in(
                &state,
                std::time::Duration::from_secs(3 * 60),
                crate::federation::inbox::create::DistributePollUpdateWorker {
                    status_id: poll.status_id,
                },
            )
            .await;
        }
    } else {
        if let Err(e) = federate_poll_votes(&state, &poll, auth.account_id, &created_votes).await {
            tracing::warn!(poll_id = id, error = %e, "failed to enqueue ActivityPub poll vote");
        }
        // `queue_final_poll_check!`: `PollExpirationNotifyWorker
        // .perform_at(@poll.expires_at + 5.minutes, @poll.id) if @poll.expires?`.
        if let Some(expires_at) = poll.expires_at {
            notify_expiration_at(&state, poll.id, expires_at + chrono::Duration::minutes(5)).await;
        }
    }

    let poll = fetch_poll(&state, id).await?;
    poll_from_db(&state, &poll, Some(auth.account_id))
        .await
        .map(Json)
}

/// What `VoteService` does under its lock: whether the account voted
/// already, then, in one transaction, a vote for each choice, each validated
/// as `VoteValidator` validates it; one that is not valid keeps none of them.
/// The votes are counted once they are all made (`after_create_commit`).
/// The votes made, by id and choice.
async fn cast_votes(
    state: &AppState,
    poll: &models::Poll,
    account_id: i64,
    choices: &[i32],
) -> AppResult<Vec<(i64, i32)>> {
    let id = poll.id;
    let expired = poll
        .expires_at
        .is_some_and(|e| e < chrono::Utc::now().naive_utc());
    let already_voted = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM poll_votes WHERE poll_id = $1 AND account_id = $2) AS "e!""#,
        id,
        account_id,
    )
    .fetch_one(&state.db)
    .await?;

    let mut tx = state.db.begin().await?;
    let mut created_votes: Vec<(i64, i32)> = Vec::new();
    for &choice in choices {
        // `VoteValidator`, in its order, every error it finds.
        let mut errors: Vec<&str> = Vec::new();
        if expired {
            errors.push("The poll has already ended");
        }
        if choice < 0 || usize::try_from(choice).is_ok_and(|c| c >= poll.options.len()) {
            errors.push("The chosen vote option does not exist");
        }
        if account_id == poll.account_id {
            errors.push("You cannot vote in your own polls");
        }
        // `additional_voting_not_allowed?`: the same choice again on a
        // poll with several, any vote again on one with one, the votes made
        // just before in this transaction counting.
        let voted_again = sqlx::query_scalar!(
            r#"SELECT EXISTS (
                 SELECT 1 FROM poll_votes
                 WHERE poll_id = $1 AND account_id = $2 AND (NOT $3 OR choice = $4)
               ) AS "e!""#,
            id,
            account_id,
            poll.multiple,
            choice,
        )
        .fetch_one(&mut *tx)
        .await?;
        if voted_again {
            errors.push("You have already voted on this poll");
        }
        if !errors.is_empty() {
            return Err(AppError::Unprocessable(format!(
                "Validation failed: {}",
                errors.join(", ")
            )));
        }
        let vote = sqlx::query!(
            r#"INSERT INTO poll_votes (poll_id, account_id, choice, created_at, updated_at)
               VALUES ($1, $2, $3, now(), now())
               RETURNING id, choice"#,
            id,
            account_id,
            choice,
        )
        .fetch_one(&mut *tx)
        .await?;
        created_votes.push((vote.id, vote.choice));
    }
    tx.commit().await?;

    // `increment_counter_cache` for each vote, and `increment_voters_count!
    // unless already_voted`.
    let mut new_voter = !already_voted;
    for &(_, choice) in &created_votes {
        count_vote(&state.db, id, choice, std::mem::take(&mut new_voter)).await?;
    }
    Ok(created_votes)
}
// ── Helpers ────────────────────────────────────────────────────────────────

/// `set_poll`: `Poll.find` and `authorize @poll.status, :show?`, either
/// failing as a 404.
async fn fetch_shown_poll(
    state: &AppState,
    id: i64,
    viewer: Option<i64>,
) -> AppResult<models::Poll> {
    let poll = fetch_poll(state, id).await?;
    let status = lookup::status(&state.db, poll.status_id)
        .await?
        .ok_or(AppError::NotFound)?;
    match viewer {
        Some(viewer) => {
            crate::statuses::visibility::check_status_visible(state, &status, viewer).await?
        }
        None => crate::statuses::visibility::check_status_public(state, &status).await?,
    }
    Ok(poll)
}

async fn fetch_poll(state: &AppState, id: i64) -> AppResult<models::Poll> {
    sqlx::query_as!(
        models::Poll,
        "SELECT
                                   id, account_id, status_id, expires_at, options,
                                   cached_tallies, multiple, hide_totals, votes_count,
                                   last_fetched_at, created_at, updated_at, lock_version,
                                   voters_count
                                   FROM polls WHERE id = $1",
        id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)
}

async fn federate_poll_votes(
    state: &AppState,
    poll: &models::Poll,
    voter_id: i64,
    votes: &[(i64, i32)],
) -> anyhow::Result<()> {
    if votes.is_empty() {
        return Ok(());
    }

    let voter = sqlx::query!(
        "SELECT username, id_scheme FROM accounts WHERE id = $1 AND domain IS NULL",
        voter_id,
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(voter) = voter else {
        return Ok(());
    };
    if !crate::federation::keypair::has_signing_key(state, voter_id)
        .await
        .unwrap_or(false)
    {
        return Ok(());
    }

    let remote = sqlx::query!(
        r#"SELECT owner.uri AS owner_uri, owner.inbox_url,
                  s.uri AS "status_uri?"
           FROM accounts owner
           JOIN statuses s ON s.id = $1
           WHERE owner.id = $2 AND owner.domain IS NOT NULL"#,
        poll.status_id,
        poll.account_id,
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(remote) = remote else {
        return Ok(());
    };
    let Some(status_uri) = remote.status_uri.filter(|s| !s.is_empty()) else {
        return Ok(());
    };

    // `@poll.account.inbox_url`, its own inbox.
    let inbox = remote.inbox_url;
    if inbox.is_empty() {
        return Ok(());
    }

    let actor = crate::federation::tag::account_uri(
        state.instance.web_domain(),
        voter_id,
        voter.id_scheme,
        &voter.username,
    );
    let key_id = format!("{actor}#main-key");
    let owner_uri = remote.owner_uri;

    for (vote_id, choice) in votes {
        let Some(option_name) = poll.options.get(*choice as usize) else {
            continue;
        };
        // `VoteSerializer`: a local vote has no `uri` of its own, and is named
        // under its voter.
        let vote_uri = format!("{actor}#votes/{vote_id}");

        let activity = serde_json::json!({
            "@context": "https://www.w3.org/ns/activitystreams",
            "id": format!("{vote_uri}/activity"),
            "type": "Create",
            "actor": actor,
            "to": owner_uri,
            "object": {
                "id": vote_uri,
                "type": "Note",
                "name": option_name,
                "attributedTo": actor,
                "inReplyTo": status_uri,
                "to": owner_uri,
            }
        });

        crate::federation::delivery::deliver_to_inboxes(
            state,
            activity,
            vec![inbox.clone()],
            key_id.clone(),
        )
        .await?;
    }

    Ok(())
}

async fn poll_from_db(
    state: &AppState,
    poll: &models::Poll,
    viewer_id: Option<i64>,
) -> AppResult<Poll> {
    serialize_many(state, std::slice::from_ref(poll), viewer_id)
        .await?
        .remove(&poll.id)
        .ok_or(AppError::NotFound)
}
