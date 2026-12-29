//! Announcements as the API shows them.
//!
//! Mastodon: app/serializers/rest/announcement_serializer.rb

use crate::{
    entities::types::{Announcement, AnnouncementReaction},
    error::AppResult,
    state::AppState,
};

/// `REST::AnnouncementSerializer` of the announcements with these ids, in
/// that order, for `viewer` (with `read` and `me`) or for nobody, as the
/// streaming payload is rendered.
pub async fn render(
    state: &AppState,
    ids: &[i64],
    viewer_id: Option<i64>,
) -> AppResult<Vec<Announcement>> {
    let mut rows = sqlx::query!(
        r#"SELECT id, text, all_day, starts_at, ends_at, published_at, updated_at, status_ids
           FROM announcements WHERE id = ANY($1)"#,
        ids,
    )
    .fetch_all(&state.db)
    .await?;
    rows.sort_by_key(|r| ids.iter().position(|id| *id == r.id));
    let ann_ids: Vec<i64> = rows.iter().map(|r| r.id).collect();

    // Batch-fetch dismissed announcements for the viewer
    let dismissed_set: std::collections::HashSet<i64> = if let Some(vid) = viewer_id {
        sqlx::query_scalar!(
            "SELECT announcement_id FROM announcement_mutes WHERE account_id = $1 AND announcement_id = ANY($2::bigint[])",
            vid, &ann_ids,
        )
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .collect()
    } else {
        std::collections::HashSet::new()
    };

    // `grouped_ordered_announcement_reactions`: by name, first reacted first.
    let all_reactions = sqlx::query!(
        r#"SELECT ar.announcement_id, ar.name,
                  COUNT(*) AS "count!",
                  ce.id AS "emoji_id?", ce.domain AS "emoji_domain?",
                  ce.image_file_name AS "image_file_name?",
                  ce.image_remote_url AS "image_remote_url?",
                  ce.image_storage_schema_version AS "image_storage_schema_version?"
           FROM announcement_reactions ar
           LEFT JOIN custom_emojis ce ON ce.id = ar.custom_emoji_id
           WHERE ar.announcement_id = ANY($1::bigint[])
           GROUP BY ar.announcement_id, ar.name, ce.id
           ORDER BY ar.announcement_id, MIN(ar.created_at)"#,
        &ann_ids,
    )
    .fetch_all(&state.db)
    .await?;

    // Batch-fetch the viewer's own reactions
    let my_reactions: std::collections::HashSet<(i64, String)> = if let Some(vid) = viewer_id {
        sqlx::query!(
            "SELECT announcement_id, name FROM announcement_reactions WHERE account_id = $1 AND announcement_id = ANY($2::bigint[])",
            vid, &ann_ids,
        )
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(|r| (r.announcement_id, r.name))
        .collect()
    } else {
        std::collections::HashSet::new()
    };

    // Group reactions by announcement_id
    let mut reactions_by_ann: std::collections::HashMap<i64, Vec<AnnouncementReaction>> =
        std::collections::HashMap::new();
    for row in all_reactions {
        let me = my_reactions.contains(&(row.announcement_id, row.name.clone()));
        // `REST::ReactionSerializer#url` and `#static_url`, for a custom
        // emoji's reaction.
        let image = row.emoji_id.map(|id| crate::custom_emoji::ImageRef {
            id,
            domain: row.emoji_domain.as_deref(),
            image_file_name: row.image_file_name.as_deref(),
            image_remote_url: row.image_remote_url.as_deref(),
            image_storage_schema_version: row.image_storage_schema_version,
        });
        let domain = &state.instance.web_domain();
        let url = image.map(|i| i.url(&state.storage, domain, "original"));
        let static_url = image.map(|i| i.url(&state.storage, domain, "static"));
        reactions_by_ann
            .entry(row.announcement_id)
            .or_default()
            .push(AnnouncementReaction {
                name: row.name,
                count: row.count,
                me: viewer_id.map(|_| me),
                url,
                static_url,
            });
    }

    let mut result = Vec::with_capacity(rows.len());
    for r in &rows {
        // `statuses`: `Status.with_includes.distributable_visibility.where(id:
        // status_ids)`, public and unlisted posts only.
        let mut statuses = vec![];
        if let Some(status_ids) = r.status_ids.as_ref().filter(|ids| !ids.is_empty()) {
            let found = sqlx::query_as!(
                crate::db::models::Status,
                r#"SELECT
                     id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
                     sensitive, visibility, spoiler_text, reply, language, conversation_id,
                     local, account_id, application_id, in_reply_to_account_id, poll_id,
                     deleted_at, edited_at, trendable, ordered_media_attachment_ids,
                     fetched_replies_at, quote_approval_policy
                  FROM statuses
                   WHERE id = ANY($1) AND deleted_at IS NULL AND visibility IN (0, 1)
                   ORDER BY id"#,
                status_ids,
            )
            .fetch_all(&state.db)
            .await?;
            for status in &found {
                if let Ok(entity) =
                    crate::entities::statuses::serialize_status(state, status, viewer_id).await
                {
                    statuses.push(serde_json::to_value(entity).unwrap_or_default());
                }
            }
        }
        result.push(Announcement {
            id: r.id.to_string(),
            content: crate::entities::formatting::linkify(state, &r.text).await,
            all_day: r.all_day,
            starts_at: r.starts_at.map(crate::entities::convert::mastodon_date),
            ends_at: r.ends_at.map(crate::entities::convert::mastodon_date),
            published_at: r
                .published_at
                .map(crate::entities::convert::mastodon_date)
                .unwrap_or_default(),
            updated_at: crate::entities::convert::mastodon_date(r.updated_at),
            reactions_allowed: state.instance.announcement_reactions_allowed(),
            read: if viewer_id.is_some() {
                Some(dismissed_set.contains(&r.id))
            } else {
                None
            },
            // `Announcement#reactions`: `[] unless reactions_allowed`.
            reactions: if state.instance.announcement_reactions_allowed() {
                reactions_by_ann.remove(&r.id).unwrap_or_default()
            } else {
                vec![]
            },
            statuses,
            tags: vec![],
            emojis: vec![],
            mentions: vec![],
        });
    }
    Ok(result)
}
