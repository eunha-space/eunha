//! What the web client's home timeline draws above a reply, sent with it.
//!
//! Home shows a reply under its conversation's first post and the post it
//! answers, as X does, whose server sends the three as one entry. Fetched
//! after the reply was drawn, the posts above would push down what is under
//! them, so with `with_above` the statuses themselves carry them.
//!
//! Mastodon: none

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::entities::types::Status;
use crate::statuses::visibility::permitted_statuses;
use crate::{error::AppResult, state::AppState};

/// The parameter that asks for it. Without it a response is Mastodon's.
#[derive(Debug, Default, Deserialize)]
pub struct WithAbove {
    #[serde(default, deserialize_with = "crate::extractors::rails::opt_bool")]
    with_above: Option<bool>,
}

impl WithAbove {
    pub fn asked(&self) -> bool {
        self.with_above.unwrap_or(false)
    }
}

/// The conversation above a reply, as far as the viewer may see it.
#[derive(Debug, Clone, Default, Serialize)]
pub struct PostsAbove {
    /// The conversation's first post and the one the reply answers, which may
    /// be the same. None when the viewer may not see the one it answers.
    pub posts: Vec<Status>,
    /// The ids of the posts between the two.
    pub skipped: Vec<String>,
}

/// Sets `above` on every reply in `statuses`, except one that continues its
/// author's own post in the same list: the client draws the two as one row.
/// It reads only what is here, and has no remote thread fetched.
pub async fn attach(
    state: &AppState,
    statuses: &mut [Status],
    viewer_id: Option<i64>,
) -> AppResult<()> {
    let authors: HashMap<&str, &str> = statuses
        .iter()
        .filter(|s| s.reblog.is_none())
        .map(|s| (s.id.as_str(), s.account.id.as_str()))
        .collect();
    // Each reply's place in the list, and the post it answers.
    let replies: Vec<(usize, i64)> = statuses
        .iter()
        .enumerate()
        .filter(|(_, s)| s.reblog.is_none())
        .filter_map(|(at, s)| {
            let parent = s.in_reply_to_id.as_deref()?;
            let continues = authors.get(parent) == Some(&s.account.id.as_str());
            if continues {
                return None;
            }
            Some((at, parent.parse().ok()?))
        })
        .collect();
    if replies.is_empty() {
        return Ok(());
    }

    // Every post above any of them, through posts since deleted, as a
    // thread's context goes. `UNION` walks what they share, or a loop, once.
    let parents: Vec<i64> = replies.iter().map(|(_, parent)| *parent).collect();
    let answers: HashMap<i64, Option<i64>> = sqlx::query!(
        r#"WITH RECURSIVE above(id, in_reply_to_id) AS (
             SELECT id, in_reply_to_id FROM statuses WHERE id = ANY($1)
           UNION
             SELECT s.id, s.in_reply_to_id
             FROM above JOIN statuses s ON s.id = above.in_reply_to_id
           )
           SELECT id AS "id!", in_reply_to_id FROM above"#,
        &parents,
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|row| (row.id, row.in_reply_to_id))
    .collect();
    let ids: Vec<i64> = answers.keys().copied().collect();
    let mut permitted: HashMap<i64, _> = permitted_statuses(state, &ids, viewer_id)
        .await?
        .into_iter()
        .map(|s| (s.id, s))
        .collect();

    let chains: Vec<(usize, Vec<i64>)> = replies
        .into_iter()
        .map(|(at, parent)| {
            let chain = chain(parent, &answers, |id| permitted.contains_key(&id));
            (at, chain)
        })
        .collect();
    let shown: HashSet<i64> = chains
        .iter()
        .flat_map(|(_, chain)| chain.first().into_iter().chain(chain.last()))
        .copied()
        .collect();
    let shown = shown
        .iter()
        .filter_map(|id| permitted.remove(id))
        .collect::<Vec<_>>();
    let rendered: HashMap<String, Status> =
        crate::entities::status_lists::build_status_list_with_filters(state, shown, viewer_id)
            .await?
            .into_iter()
            .map(|s| (s.id.clone(), s))
            .collect();

    for (at, chain) in chains {
        let mut above = PostsAbove::default();
        for (i, id) in chain.iter().enumerate() {
            if i == 0 || i == chain.len() - 1 {
                above.posts.extend(rendered.get(&id.to_string()).cloned());
            } else {
                above.skipped.push(id.to_string());
            }
        }
        statuses[at].above = Some(above);
    }
    Ok(())
}

/// The posts from the conversation's first down to `parent`, of those the
/// viewer may see; none when `parent` is not one of them.
fn chain(
    parent: i64,
    answers: &HashMap<i64, Option<i64>>,
    permitted: impl Fn(i64) -> bool,
) -> Vec<i64> {
    if !permitted(parent) {
        return vec![];
    }
    let mut seen = HashSet::new();
    let mut chain = vec![];
    let mut next = Some(parent);
    while let Some(id) = next.filter(|id| answers.contains_key(id) && seen.insert(*id)) {
        if permitted(id) {
            chain.push(id);
        }
        next = answers[&id];
    }
    chain.reverse();
    chain
}

#[cfg(test)]
mod tests {
    use crate::entities::posts_above::*;

    #[test]
    fn a_chain_goes_from_the_first_post_to_the_one_answered() {
        let answers = HashMap::from([(1, None), (2, Some(1)), (3, Some(2)), (4, Some(3))]);
        assert_eq!(chain(4, &answers, |_| true), [1, 2, 3, 4]);
        assert_eq!(chain(1, &answers, |_| true), [1]);
        // One the viewer may not see is passed over, but not the one answered.
        assert_eq!(chain(4, &answers, |id| id != 2), [1, 3, 4]);
        assert!(chain(4, &answers, |id| id != 4).is_empty());
    }

    #[test]
    fn a_loop_ends() {
        let answers = HashMap::from([(1, Some(2)), (2, Some(1))]);
        assert_eq!(chain(2, &answers, |_| true), [1, 2]);
    }
}
