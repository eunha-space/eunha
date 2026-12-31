//! Direct conversations: adding a post to its readers', and showing them.
//!
//! Mastodon: app/models/account_conversation.rb
//! Mastodon: app/workers/push_conversation_worker.rb

use crate::{
    db::lookup,
    entities::{
        accounts::batch_accounts_to_api, status_lists::build_status_list_with_filters,
        types::Conversation,
    },
    error::{AppError, AppResult},
    state::AppState,
};

// Mastodon's conversation id is the `account_conversations` row's own id, not
// the `conversation_id` it points at. The two differ whenever a thread's
// participant set changes: the table is unique on
// (account_id, conversation_id, participant_account_ids), so one account can
// hold several rows for one conversation. Serving `conversation_id` handed the
// client duplicate ids, and a client that keys rows by id — as every one does —
// renders and deletes the wrong ones.
pub struct ConvRow {
    pub(crate) id: i64,
    pub(crate) unread: bool,
    pub(crate) participant_account_ids: Vec<i64>,
    pub(crate) last_status_id: Option<i64>,
}

/// `AccountConversation.add_status(recipient, status)`: the status into the
/// recipient's conversation with everyone else it involves (its author and
/// those it mentions, not silently), unread unless the recipient wrote it,
/// and streamed. A status already in it changes nothing.
pub async fn add_status(state: &AppState, recipient_id: i64, status_id: i64) {
    if let Err(error) = try_add_status(state, recipient_id, status_id).await {
        tracing::warn!(%error, status_id, "could not add a status to a conversation");
    }
}

pub(crate) async fn try_add_status(
    state: &AppState,
    recipient_id: i64,
    status_id: i64,
) -> sqlx::Result<()> {
    let Some(status) = sqlx::query!(
        "SELECT account_id, conversation_id FROM statuses WHERE id = $1",
        status_id
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    let Some(conversation_id) = status.conversation_id else {
        return Ok(());
    };
    // `participants_from_status`.
    let mut participants: Vec<i64> = sqlx::query_scalar!(
        "SELECT account_id FROM mentions WHERE status_id = $1 AND NOT silent",
        status_id
    )
    .fetch_all(&state.db)
    .await?;
    participants.push(status.account_id);
    participants.sort_unstable();
    participants.dedup();
    participants.retain(|&id| id != recipient_id);
    let row = sqlx::query_scalar!(
        r#"INSERT INTO account_conversations
             (account_id, conversation_id, participant_account_ids, status_ids, last_status_id, unread)
           VALUES ($1, $2, $3, ARRAY[$4::bigint], $4, $5)
           ON CONFLICT (account_id, conversation_id, participant_account_ids) DO UPDATE
             SET status_ids = (SELECT array_agg(id ORDER BY id)
                               FROM unnest(array_append(account_conversations.status_ids, $4)) AS id),
                 last_status_id = GREATEST(account_conversations.last_status_id, $4),
                 unread = EXCLUDED.unread,
                 lock_version = account_conversations.lock_version + 1
             WHERE NOT ($4 = ANY(account_conversations.status_ids))
           RETURNING id"#,
        recipient_id,
        conversation_id,
        &participants,
        status_id,
        status.account_id != recipient_id,
    )
    .fetch_optional(&state.db)
    .await?;
    // `after_commit :push_to_streaming_api`.
    if let Some(row) = row {
        push_to_streaming(state, row).await;
    }
    Ok(())
}

/// Whom `viewer`'s chat with `participants` is with, as Eunha's chats name it
/// (`crate::api::eunha::chats`): everyone else in it, whether or not their
/// account is still here, or the viewer alone for their notes to themself.
#[must_use]
pub fn chat_account_ids(participants: &[i64], viewer: i64) -> Vec<String> {
    if participants.is_empty() {
        return vec![viewer.to_string()];
    }
    participants.iter().map(i64::to_string).collect()
}

/// `AccountConversation#push_to_streaming_api` (`after_commit`) and
/// `PushConversationWorker`: the conversation as rendered for its account, to
/// the account's `direct` stream, when somebody streams it. Eunha's adds the
/// chat's `account_ids`.
pub async fn push_to_streaming(state: &AppState, row_id: i64) {
    let Ok(Some(row)) = sqlx::query!(
        "SELECT account_id, unread, participant_account_ids, last_status_id FROM account_conversations WHERE id = $1",
        row_id
    )
    .fetch_optional(&state.db)
    .await
    else {
        return;
    };
    let channel = format!("timeline:direct:{}", row.account_id);
    if !state.streaming.is_subscribed(&channel).await {
        return;
    }
    let account_ids = chat_account_ids(&row.participant_account_ids, row.account_id);
    let Ok(conversation) = build_conversation_response(
        state,
        row.account_id,
        row_id,
        row.unread,
        row.participant_account_ids,
        row.last_status_id,
    )
    .await
    else {
        return;
    };
    if let Ok(mut payload) = serde_json::to_value(&conversation) {
        payload["account_ids"] = serde_json::json!(account_ids);
        state
            .streaming
            .publish(
                &channel,
                serde_json::json!({"event": "conversation", "payload": payload}),
            )
            .await;
    }
}

pub(crate) async fn build_conversation_response(
    state: &AppState,
    viewer_account_id: i64,
    row_id: i64,
    unread: bool,
    participant_account_ids: Vec<i64>,
    last_status_id: Option<i64>,
) -> AppResult<Conversation> {
    let row = ConvRow {
        id: row_id,
        unread,
        participant_account_ids,
        last_status_id,
    };
    render_conversations(state, viewer_account_id, std::slice::from_ref(&row))
        .await?
        .pop()
        .ok_or(AppError::NotFound)
}

/// `REST::ConversationSerializer` for each of `rows`, as `viewer` reads them:
/// the participants as `REST::AccountSerializer` writes any account, and the
/// last status as `REST::StatusSerializer` writes any status, with the
/// viewer's filter matches (`StatusRelationshipsPresenter`), its quote and
/// its application — the same rendering the timelines use. Every account in
/// it has `feature_approval.current_user` set for the viewer.
pub async fn render_conversations(
    state: &AppState,
    viewer: i64,
    rows: &[ConvRow],
) -> AppResult<Vec<Conversation>> {
    use std::collections::{HashMap, HashSet};

    let participant_ids: Vec<i64> = rows
        .iter()
        .flat_map(|r| r.participant_account_ids.iter().copied())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let participants: HashMap<i64, crate::entities::types::Account> = if participant_ids.is_empty()
    {
        HashMap::new()
    } else {
        let accounts = lookup::accounts(&state.db, &participant_ids).await?;
        let ids: Vec<i64> = accounts.iter().map(|a| a.id).collect();
        ids.into_iter()
            .zip(batch_accounts_to_api(state, &accounts).await)
            .collect()
    };

    let last_status_ids: Vec<i64> = rows.iter().filter_map(|r| r.last_status_id).collect();
    let last_statuses: HashMap<i64, crate::entities::types::Status> = if last_status_ids.is_empty()
    {
        HashMap::new()
    } else {
        let statuses = lookup::statuses(&state.db, &last_status_ids).await?;
        build_status_list_with_filters(state, statuses, Some(viewer))
            .await?
            .into_iter()
            .filter_map(|s| Some((s.id.parse().ok()?, s)))
            .collect()
    };

    let mut result: Vec<Conversation> = rows
        .iter()
        .map(|row| Conversation {
            id: row.id.to_string(),
            unread: row.unread,
            accounts: row
                .participant_account_ids
                .iter()
                .filter_map(|id| participants.get(id).cloned())
                .collect(),
            // `get`, not `remove`: two rows of one conversation may name the
            // same last status.
            last_status: row
                .last_status_id
                .and_then(|sid| last_statuses.get(&sid))
                .cloned(),
        })
        .collect();

    let mut accounts = Vec::new();
    let mut statuses = Vec::new();
    for conversation in result.iter_mut() {
        accounts.extend(conversation.accounts.iter_mut());
        statuses.extend(conversation.last_status.as_mut());
    }
    crate::entities::feature_approval::hydrate_entities(state, viewer, accounts, statuses).await;
    Ok(result)
}
