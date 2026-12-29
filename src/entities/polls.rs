//! Polls as the API shows them.
//!
//! Mastodon: app/serializers/rest/poll_serializer.rb

use crate::{
    db::models,
    entities::types::{Poll, PollOption},
    error::AppResult,
    state::AppState,
};

/// `REST::PollSerializer` for `polls`, by poll id: the tallies Mastodon keeps
/// (`cached_tallies`, `votes_count`, `voters_count`) — a remote poll's as its
/// server reported them, a local one's as each vote raised them — shown when
/// `show_totals_now?`, the custom emojis its options use, and, for a viewer,
/// `voted` and `own_votes`.
pub async fn serialize_many(
    state: &AppState,
    polls: &[models::Poll],
    viewer_id: Option<i64>,
) -> AppResult<std::collections::HashMap<i64, Poll>> {
    use std::collections::HashMap;

    if polls.is_empty() {
        return Ok(HashMap::new());
    }
    let poll_ids: Vec<i64> = polls.iter().map(|p| p.id).collect();
    let mut own: HashMap<i64, Vec<i32>> = HashMap::new();
    if let Some(viewer) = viewer_id {
        // `votes.where(account:).pluck(:choice)`.
        for vote in sqlx::query!(
            "SELECT poll_id, choice FROM poll_votes
             WHERE poll_id = ANY($1::bigint[]) AND account_id = $2 ORDER BY id",
            &poll_ids,
            viewer,
        )
        .fetch_all(&state.db)
        .await?
        {
            own.entry(vote.poll_id).or_default().push(vote.choice);
        }
    }
    // `CustomEmoji.from_text(options.join(' '), account.domain)`.
    let account_ids: Vec<i64> = polls.iter().map(|p| p.account_id).collect();
    let domains: HashMap<i64, Option<String>> = sqlx::query!(
        "SELECT id, domain FROM accounts WHERE id = ANY($1)",
        &account_ids,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|r| (r.id, r.domain))
    .collect();
    let texts: Vec<(i64, Option<String>, String)> = polls
        .iter()
        .map(|p| {
            (
                p.id,
                domains.get(&p.account_id).cloned().flatten(),
                p.options.join(" "),
            )
        })
        .collect();
    let mut emojis = crate::entities::convert::emojis_from_texts(state, &texts).await;

    let now = chrono::Utc::now().naive_utc();
    Ok(polls
        .iter()
        .map(|poll| {
            // `Expireable#expired?`.
            let expired = poll.expires_at.is_some_and(|at| at < now);
            let show_totals_now = expired || !poll.hide_totals;
            let options = poll
                .options
                .iter()
                .enumerate()
                .map(|(i, title)| PollOption {
                    title: title.clone(),
                    votes_count: show_totals_now
                        .then(|| poll.cached_tallies.get(i).copied().unwrap_or(0)),
                })
                .collect();
            let (voted, own_votes) = match viewer_id {
                Some(viewer) => {
                    let choices = own.remove(&poll.id).unwrap_or_default();
                    // `Poll#voted?`: the author counts as having voted.
                    (
                        Some(viewer == poll.account_id || !choices.is_empty()),
                        Some(choices),
                    )
                }
                None => (None, None),
            };
            (
                poll.id,
                Poll {
                    id: poll.id.to_string(),
                    expires_at: poll.expires_at.map(crate::entities::convert::mastodon_date),
                    expired,
                    multiple: poll.multiple,
                    votes_count: poll.votes_count,
                    voters_count: poll.voters_count,
                    options,
                    emojis: emojis.remove(&poll.id).unwrap_or_default(),
                    voted,
                    own_votes,
                },
            )
        })
        .collect())
}
