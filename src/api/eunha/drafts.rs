//! The posts a member saved in the web client's composer to finish later.
//! Mastodon's clients each keep a draft to themselves; here they are kept with
//! the account, so that one begun on a phone can be finished on a computer.
//!
//!  -  `GET /api/eunha/v1/drafts`: all of them, the last saved first;
//!  -  `POST /api/eunha/v1/drafts`: save one;
//!  -  `PUT /api/eunha/v1/drafts/:id`: save it again: what is left
//!     out stays as it was, and `null` clears it;
//!  -  `DELETE /api/eunha/v1/drafts/:id`: throw it away.
//!
//! A draft's uploads are left to the media vacuum once the draft is gone.
//!
//! Mastodon: none

use std::collections::HashMap;

use axum::{
    extract::Path,
    routing::{get, put},
    Extension, Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::{
    api::eunha::two_factor::signed_in,
    entities::{convert::media_from_db, types::MediaAttachment},
    error::{AppError, AppResult},
    http::extractors::{rails, Params},
    http::middleware::AuthenticatedUser,
    state::AppState,
};

/// How many one member may keep, as many as `ScheduledStatus::TOTAL_LIMIT`.
const TOTAL_LIMIT: i64 = 300;
/// As many files as the composer attaches to a post.
const MEDIA_LIMIT: usize = 4;
/// Characters of text, warning and poll options together. More than a post
/// may have, since a draft may still be too long to post.
const LENGTH_LIMIT: usize = 50_000;

pub fn routes() -> Router {
    Router::new()
        .route("/api/eunha/v1/drafts", get(index).post(create))
        .route("/api/eunha/v1/drafts/{id}", put(update).delete(destroy))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Poll {
    #[serde(default, deserialize_with = "rails::strings")]
    options: Vec<String>,
    expires_in: i64,
    #[serde(default)]
    multiple: bool,
}

#[derive(Debug, sqlx::FromRow)]
struct Row {
    pub(crate) id: i64,
    pub(crate) text: String,
    pub(crate) spoiler_text: Option<String>,
    pub(crate) visibility: Option<String>,
    pub(crate) sensitive: Option<bool>,
    pub(crate) poll: Option<sqlx::types::Json<Poll>>,
    pub(crate) scheduled_at: Option<DateTime<Utc>>,
    pub(crate) in_reply_to_id: Option<i64>,
    pub(crate) quoted_status_id: Option<i64>,
    pub(crate) media_ids: Vec<i64>,
    pub(crate) updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct Draft {
    id: String,
    text: String,
    spoiler_text: Option<String>,
    visibility: Option<String>,
    sensitive: Option<bool>,
    poll: Option<Poll>,
    scheduled_at: Option<DateTime<Utc>>,
    in_reply_to_id: Option<String>,
    quoted_status_id: Option<String>,
    media_attachments: Vec<MediaAttachment>,
    updated_at: DateTime<Utc>,
}

/// What a draft is changed to: a field left out stays as it was, so that a
/// client older than the field does not erase what another wrote in it.
#[derive(Debug, Deserialize)]
pub struct Change {
    #[serde(default, deserialize_with = "given")]
    text: Option<Option<String>>,
    #[serde(default, deserialize_with = "given")]
    spoiler_text: Option<Option<String>>,
    #[serde(default, deserialize_with = "given")]
    visibility: Option<Option<String>>,
    #[serde(default, deserialize_with = "given")]
    sensitive: Option<Option<bool>>,
    #[serde(default, deserialize_with = "given")]
    poll: Option<Option<Poll>>,
    #[serde(default, deserialize_with = "given")]
    scheduled_at: Option<Option<DateTime<Utc>>>,
    #[serde(default, deserialize_with = "given")]
    in_reply_to_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "given")]
    quoted_status_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "given_strings")]
    media_ids: Option<Vec<String>>,
}

/// `null` as `Some(None)`, which a field left out is not.
fn given<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(d).map(Some)
}

fn given_strings<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Vec<String>>, D::Error> {
    rails::strings(d).map(Some)
}

impl Change {
    /// All that `kept` is once changed, but for the files of its own it keeps,
    /// one of which may be gone by now.
    fn of(self, kept: Row) -> Body {
        let id = |id: Option<i64>| id.map(|id| id.to_string());
        Body {
            text: self.text.map_or(kept.text, Option::unwrap_or_default),
            spoiler_text: self.spoiler_text.unwrap_or(kept.spoiler_text),
            visibility: self.visibility.unwrap_or(kept.visibility),
            sensitive: self.sensitive.unwrap_or(kept.sensitive),
            poll: self.poll.unwrap_or(kept.poll.map(|poll| poll.0)),
            scheduled_at: self.scheduled_at.unwrap_or(kept.scheduled_at),
            in_reply_to_id: self.in_reply_to_id.unwrap_or(id(kept.in_reply_to_id)),
            quoted_status_id: self.quoted_status_id.unwrap_or(id(kept.quoted_status_id)),
            media_ids: self.media_ids.unwrap_or_default(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct Body {
    #[serde(default)]
    text: String,
    spoiler_text: Option<String>,
    visibility: Option<String>,
    sensitive: Option<bool>,
    poll: Option<Poll>,
    scheduled_at: Option<DateTime<Utc>>,
    in_reply_to_id: Option<String>,
    quoted_status_id: Option<String>,
    #[serde(default, deserialize_with = "rails::strings")]
    media_ids: Vec<String>,
}

/// `rows` with their uploads. One since deleted, or taken by a post, is left
/// out.
async fn serialize(state: &AppState, account_id: i64, rows: Vec<Row>) -> AppResult<Vec<Draft>> {
    let ids: Vec<i64> = rows.iter().flat_map(|row| row.media_ids.clone()).collect();
    let media: HashMap<i64, MediaAttachment> = if ids.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, crate::db::models::MediaAttachment>(
            r#"SELECT
             id, status_id, file_file_name, file_content_type, file_file_size, file_updated_at,
             remote_url, created_at, updated_at, shortcode, "type", file_meta, account_id,
             description, scheduled_status_id, blurhash, processing, file_storage_schema_version,
             thumbnail_file_name, thumbnail_content_type, thumbnail_file_size, thumbnail_updated_at,
             thumbnail_remote_url, thumbnail_storage_schema_version
             FROM media_attachments
             WHERE id = ANY($1) AND account_id = $2
               AND status_id IS NULL AND scheduled_status_id IS NULL"#,
        )
        .bind(&ids)
        .bind(account_id)
        .fetch_all(&state.db)
        .await?
        .iter()
        .map(|m| (m.id, media_from_db(&state.urls, m)))
        .collect()
    };
    Ok(rows
        .into_iter()
        .map(|row| Draft {
            id: row.id.to_string(),
            text: row.text,
            spoiler_text: row.spoiler_text,
            visibility: row.visibility,
            sensitive: row.sensitive,
            poll: row.poll.map(|poll| poll.0),
            scheduled_at: row.scheduled_at,
            in_reply_to_id: row.in_reply_to_id.map(|id| id.to_string()),
            quoted_status_id: row.quoted_status_id.map(|id| id.to_string()),
            media_attachments: row
                .media_ids
                .iter()
                .filter_map(|id| media.get(id).cloned())
                .collect(),
            updated_at: row.updated_at,
        })
        .collect())
}

fn invalid(message: &str) -> AppError {
    AppError::Unprocessable(format!("Validation failed: {message}"))
}

fn parse_id(id: Option<String>) -> AppResult<Option<i64>> {
    id.filter(|id| !id.is_empty())
        .map(|id| id.parse().map_err(|_| invalid("Post is invalid")))
        .transpose()
}

/// What `body` saves: everything but the draft's id, account and times.
async fn validate(state: &AppState, account_id: i64, body: Body) -> AppResult<Row> {
    let options = body.poll.iter().flat_map(|poll| &poll.options);
    let length: usize = options
        .chain([&body.text])
        .chain(&body.spoiler_text)
        .map(|text| text.chars().count())
        .sum();
    if length > LENGTH_LIMIT {
        return Err(invalid("Draft is too long"));
    }
    if body
        .visibility
        .as_deref()
        .is_some_and(|v| !["public", "unlisted", "private", "direct"].contains(&v))
    {
        return Err(invalid("Visibility is invalid"));
    }
    if body.media_ids.len() > MEDIA_LIMIT {
        return Err(invalid("Cannot attach more than 4 files"));
    }
    let media_ids = body
        .media_ids
        .iter()
        .map(|id| id.parse().map_err(|_| invalid("Media is invalid")))
        .collect::<AppResult<Vec<i64>>>()?;
    if !media_ids.is_empty() {
        let own: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM media_attachments
             WHERE id = ANY($1) AND account_id = $2
               AND status_id IS NULL AND scheduled_status_id IS NULL",
        )
        .bind(&media_ids)
        .bind(account_id)
        .fetch_one(&state.db)
        .await?;
        if own != media_ids.len() as i64 {
            return Err(invalid("Media is invalid"));
        }
    }
    Ok(Row {
        id: 0,
        text: body.text,
        spoiler_text: body.spoiler_text,
        visibility: body.visibility,
        sensitive: body.sensitive,
        poll: body.poll.map(sqlx::types::Json),
        scheduled_at: body.scheduled_at,
        in_reply_to_id: parse_id(body.in_reply_to_id)?,
        quoted_status_id: parse_id(body.quoted_status_id)?,
        media_ids,
        updated_at: Utc::now(),
    })
}

async fn index(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<Draft>>> {
    let (account_id, _) = signed_in(auth, "read:statuses")?;
    let rows = sqlx::query_as::<_, Row>(
        "SELECT * FROM eunha.drafts WHERE account_id = $1 ORDER BY updated_at DESC, id DESC",
    )
    .bind(account_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(serialize(&state, account_id, rows).await?))
}

async fn saved(state: &AppState, account_id: i64, row: Row) -> AppResult<Json<Draft>> {
    let mut drafts = serialize(state, account_id, vec![row]).await?;
    drafts.pop().map(Json).ok_or(AppError::NotFound)
}

async fn create(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(body): Params<Body>,
) -> AppResult<Json<Draft>> {
    let (account_id, _) = signed_in(auth, "write:statuses")?;
    let draft = validate(&state, account_id, body).await?;
    let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM eunha.drafts WHERE account_id = $1")
        .bind(account_id)
        .fetch_one(&state.db)
        .await?;
    if kept >= TOTAL_LIMIT {
        return Err(invalid("You have reached the limit of 300 drafts"));
    }
    let row = sqlx::query_as::<_, Row>(
        "INSERT INTO eunha.drafts
           (account_id, text, spoiler_text, visibility, sensitive, poll, scheduled_at,
            in_reply_to_id, quoted_status_id, media_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *",
    )
    .bind(account_id)
    .bind(draft.text)
    .bind(draft.spoiler_text)
    .bind(draft.visibility)
    .bind(draft.sensitive)
    .bind(draft.poll)
    .bind(draft.scheduled_at)
    .bind(draft.in_reply_to_id)
    .bind(draft.quoted_status_id)
    .bind(draft.media_ids)
    .fetch_one(&state.db)
    .await?;
    saved(&state, account_id, row).await
}

async fn update(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(change): Params<Change>,
) -> AppResult<Json<Draft>> {
    let (account_id, _) = signed_in(auth, "write:statuses")?;
    let mut tx = state.db.begin().await?;
    let kept = sqlx::query_as::<_, Row>(
        "SELECT * FROM eunha.drafts WHERE id = $1 AND account_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let files = change.media_ids.is_none().then(|| kept.media_ids.clone());
    let mut draft = validate(&state, account_id, change.of(kept)).await?;
    if let Some(files) = files {
        draft.media_ids = files;
    }
    let row = sqlx::query_as::<_, Row>(
        "UPDATE eunha.drafts SET
           text = $3, spoiler_text = $4, visibility = $5, sensitive = $6, poll = $7,
           scheduled_at = $8, in_reply_to_id = $9, quoted_status_id = $10, media_ids = $11,
           updated_at = now()
         WHERE id = $1 AND account_id = $2
         RETURNING *",
    )
    .bind(id)
    .bind(account_id)
    .bind(draft.text)
    .bind(draft.spoiler_text)
    .bind(draft.visibility)
    .bind(draft.sensitive)
    .bind(draft.poll)
    .bind(draft.scheduled_at)
    .bind(draft.in_reply_to_id)
    .bind(draft.quoted_status_id)
    .bind(draft.media_ids)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    saved(&state, account_id, row).await
}

async fn destroy(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<serde_json::Value>> {
    let (account_id, _) = signed_in(auth, "write:statuses")?;
    let deleted = sqlx::query("DELETE FROM eunha.drafts WHERE id = $1 AND account_id = $2")
        .bind(id)
        .bind(account_id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if deleted == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(serde_json::json!({})))
}
