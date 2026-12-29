//! A post's media: what kinds there are, and processing what was uploaded.
//!
//! Mastodon: app/models/media_attachment.rb
//! Mastodon: app/workers/post_process_media_worker.rb

use crate::{
    error::AppError,
    media::{
        picture::{Fit, Picture},
        transcode::{self},
    },
    state::AppState,
};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use image::ImageFormat;
use serde_json::{json, Map, Value};

/// `MediaAttachment::IMAGE_STYLES[:small]`: 640×360.
pub(crate) const SMALL_PIXELS: u64 = 230_400;

/// `MediaAttachment::IMAGE_MIME_TYPES`.
pub const IMAGE_MIME_TYPES: &[&str] = &["image/jpeg", "image/png", "image/gif", "image/webp"];

/// `MediaAttachment::VIDEO_MIME_TYPES`.
pub const VIDEO_MIME_TYPES: &[&str] = &["video/webm", "video/mp4", "video/quicktime", "video/ogg"];

/// `MediaAttachment::AUDIO_MIME_TYPES`.
pub const AUDIO_MIME_TYPES: &[&str] = &[
    "audio/wave",
    "audio/wav",
    "audio/x-wav",
    "audio/x-pn-wave",
    "audio/vnd.wave",
    "audio/ogg",
    "audio/vorbis",
    "audio/mpeg",
    "audio/mp3",
    "audio/webm",
    "audio/flac",
    "audio/aac",
    "audio/m4a",
    "audio/x-m4a",
    "audio/mp4",
    "audio/3gpp",
    "video/x-ms-asf",
];

/// `MediaAttachment::VIDEO_LIMIT`, for video, gifv and audio.
pub const VIDEO_LIMIT: usize = 99 * 1024 * 1024;

pub(crate) const IN_PROGRESS: i32 = 1;

pub(crate) const COMPLETE: i32 = 2;

pub(crate) const FAILED: i32 = 3;

/// `processing_error`.
pub(crate) const PROCESSING_ERROR: &str = "Error processing thumbnail for uploaded media";

/// Why a request was refused.
pub(crate) enum MediaError {
    App(AppError),
    /// `ActiveRecord::RecordInvalid` or `Mastodon::ValidationError`, which
    /// `Api::BaseController` answers with a 422 and the message.
    Invalid(String),
    /// A `Paperclip::Error` while processing, answered with
    /// `processing_error` and a 500.
    Processing,
}

impl<E: Into<AppError>> From<E> for MediaError {
    fn from(error: E) -> Self {
        Self::App(error.into())
    }
}

impl IntoResponse for MediaError {
    fn into_response(self) -> Response {
        match self {
            Self::App(error) => error.into_response(),
            Self::Invalid(message) => AppError::Unprocessable(message).into_response(),
            Self::Processing => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": PROCESSING_ERROR })),
            )
                .into_response(),
        }
    }
}

/// `SecureRandom.hex(8)`, which `obfuscate_file_name` names a file with.
pub(crate) fn random_stem() -> String {
    uuid::Uuid::new_v4().as_bytes()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `Attachmentable#appropriate_extension`: the upload's own extension when
/// it is one of its type's, else the type's first.
pub(crate) fn extension(content_type: &str, file_name: Option<&str>) -> String {
    let extensions = mime_guess::get_mime_extensions_str(content_type).unwrap_or_default();
    let own = file_name
        .and_then(|name| name.rsplit_once('.'))
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .filter(|ext| extensions.contains(&ext.as_str()));
    let extension = own.unwrap_or_else(|| {
        match content_type {
            "image/jpeg" => "jpeg",
            "image/png" => "png",
            "image/gif" => "gif",
            "image/webp" => "webp",
            "video/mp4" => "mp4",
            "audio/mpeg" => "mp3",
            other => crate::media::ext_for_content_type(other),
        }
        .to_owned()
    });
    match extension.as_str() {
        "jpe" | "jfif" => "jpeg".to_owned(),
        _ => extension,
    }
}

pub(crate) fn file_key(media_id: i64, style: &str, name: &str) -> String {
    format!(
        "media_attachments/files/{}/{style}/{name}",
        crate::media::int_to_path(media_id)
    )
}

pub(crate) fn thumbnail_key(media_id: i64, name: &str) -> String {
    format!(
        "media_attachments/thumbnails/{}/original/{name}",
        crate::media::int_to_path(media_id)
    )
}

/// `{width, height, size, aspect}`, `MediaAttachment#image_geometry`.
pub(crate) fn image_geometry(w: u32, h: u32) -> Value {
    json!({
        "width": w,
        "height": h,
        "size": format!("{w}x{h}"),
        "aspect": f64::from(w) / f64::from(h),
    })
}

/// What a media attachment's row records of its files.
#[derive(Default)]
pub(crate) struct Files {
    pub(crate) kind: i32,
    pub(crate) file_file_name: Option<String>,
    pub(crate) file_content_type: Option<String>,
    pub(crate) file_file_size: Option<i32>,
    pub(crate) thumbnail: Option<StoredThumbnail>,
    pub(crate) meta: Map<String, Value>,
    pub(crate) blurhash: Option<String>,
    pub(crate) processing: i32,
    /// The original kept to be transcoded by the queue, and as what.
    pub(crate) job: Option<(String, &'static str, String)>,
}

pub(crate) struct StoredThumbnail {
    pub(crate) file_name: String,
    pub(crate) content_type: &'static str,
    pub(crate) size: i32,
}

pub(crate) async fn store_transcoded(
    state: &AppState,
    media_id: i64,
    stem: &str,
    transcoded: &transcode::Transcoded,
    files: &mut Files,
) -> Result<(), MediaError> {
    let name = format!("{stem}.{}", transcoded.ext);
    state
        .storage
        .store(
            &transcoded.bytes,
            &file_key(media_id, "original", &name),
            transcoded.content_type,
        )
        .await?;
    files.file_file_name = Some(name);
    files.file_content_type = Some(transcoded.content_type.into());
    files.file_file_size = Some(transcoded.bytes.len() as i32);
    files.processing = COMPLETE;
    Ok(())
}

/// A thumbnail through `THUMBNAIL_STYLES`: the small style's 230,400
/// pixels, its blurhash and its colours (`ColorExtractor`). `None` when it
/// is no image this build reads.
pub(crate) async fn process_thumbnail(data: Vec<u8>) -> Option<Thumbnail> {
    crate::tenants::spawn_cpu(move || {
        let picture = Picture::decode(&data)?;
        let mut small = thumbnail(
            &picture,
            Fit::Pixels(SMALL_PIXELS),
            picture.thumbnail_format(),
        )?;
        small.colors = crate::media::colors::extract(picture.image());
        Some(small)
    })
    .await
    .ok()
    .flatten()
}

/// Store `processed` as the attachment's thumbnail, removing the one it
/// had, and record it: its geometry as `meta.small`, its colours, and its
/// blurhash as the attachment's.
pub(crate) async fn replace_thumbnail(
    state: &AppState,
    media_id: i64,
    files: &mut Files,
    processed: Thumbnail,
) -> Result<(), MediaError> {
    let name = format!(
        "{}.{}",
        random_stem(),
        extension(processed.content_type, None)
    );
    state
        .storage
        .store(
            &processed.bytes,
            &thumbnail_key(media_id, &name),
            processed.content_type,
        )
        .await?;
    if let Some(old) = files.thumbnail.take() {
        let _ = state
            .storage
            .delete(&thumbnail_key(media_id, &old.file_name))
            .await;
    }
    files.thumbnail = Some(StoredThumbnail {
        file_name: name,
        content_type: processed.content_type,
        size: processed.bytes.len() as i32,
    });
    files.meta.insert("small".into(), processed.meta);
    match processed.colors {
        Some(colors) => files.meta.insert("colors".into(), colors),
        None => files.meta.remove("colors"),
    };
    files.blurhash = Some(processed.blurhash);
    Ok(())
}

pub(crate) struct Thumbnail {
    pub(crate) bytes: Vec<u8>,
    pub(crate) content_type: &'static str,
    pub(crate) meta: Value,
    pub(crate) blurhash: String,
    pub(crate) colors: Option<Value>,
}

/// A rendition of `picture` fitted to `fit`, blurhashed from itself as
/// Mastodon's `BlurhashTranscoder` does.
pub(crate) fn thumbnail(picture: &Picture, fit: Fit, format: ImageFormat) -> Option<Thumbnail> {
    let small = picture.rendition(fit, format)?;
    let blurhash = blurhash::encode(
        4,
        4,
        small.width(),
        small.height(),
        small.image.to_rgba8().as_raw(),
    )
    .ok()?;
    Some(Thumbnail {
        content_type: small.content_type(),
        meta: image_geometry(small.width(), small.height()),
        bytes: small.bytes,
        blurhash,
        colors: None,
    })
}

// ── Media processing queue (eunha.media_processing_jobs) ───────────────────

pub(crate) const MEDIA_QUEUE_IDLE: std::time::Duration = std::time::Duration::from_secs(2);

pub(crate) const MEDIA_QUEUE_ERROR_IDLE: std::time::Duration = std::time::Duration::from_secs(10);

/// Drain the durable media-processing queue until the instance is stopped.
pub async fn run_media_queue(state: AppState) {
    let worker_id = format!("media-{}", std::process::id());
    let ceiling = state.config.workers.sanitized().queue_idle_poll();
    while !state.stop.is_cancelled() {
        match run_media_queue_batch(&state, &worker_id).await {
            Ok(0) => {
                let due = next_media_job_due(&state).await.unwrap_or_else(|error| {
                    tracing::warn!(%error, "could not find when the next media job is due");
                    Some(MEDIA_QUEUE_ERROR_IDLE)
                });
                crate::jobs::background::idle_until(
                    &state.queues.media,
                    &state.stop,
                    due.map(|due| due.max(MEDIA_QUEUE_IDLE)),
                    ceiling,
                )
                .await;
            }
            Ok(_) => {}
            Err(e) => {
                tracing::error!(error = %e, "media processing queue batch failed");
                crate::jobs::background::rest(&state.stop, MEDIA_QUEUE_ERROR_IDLE).await;
            }
        }
    }
}

/// How long until a media job can next be claimed: the earliest `run_at` of
/// those waiting, or when a claimed one's lock goes stale. `None` when there
/// are none.
pub(crate) async fn next_media_job_due(
    state: &AppState,
) -> anyhow::Result<Option<std::time::Duration>> {
    let seconds = sqlx::query_scalar::<_, Option<f64>>(
        "SELECT EXTRACT(EPOCH FROM min(CASE WHEN locked_at IS NULL THEN run_at
                                            ELSE locked_at + interval '10 minutes' END)
                      - now())::float8
         FROM eunha.media_processing_jobs",
    )
    .fetch_one(&state.db)
    .await?;
    Ok(seconds.map(|seconds| std::time::Duration::from_secs_f64(seconds.max(0.0))))
}

/// Claim and run the jobs that are due; how many there were.
pub async fn run_media_queue_batch(state: &AppState, worker_id: &str) -> anyhow::Result<usize> {
    // Claim due jobs, re-claiming any whose lock went stale (crashed worker).
    let jobs = sqlx::query!(
        r#"WITH picked AS (
             SELECT id FROM eunha.media_processing_jobs
             WHERE run_at <= now()
               AND (locked_at IS NULL OR locked_at < now() - interval '10 minutes')
             ORDER BY run_at ASC, id ASC
             LIMIT 4
             FOR UPDATE SKIP LOCKED
           )
           UPDATE eunha.media_processing_jobs j
           SET locked_at = now(), locked_by = $1, updated_at = now()
           FROM picked
           WHERE j.id = picked.id
           RETURNING j.id, j.media_id, j.media_type, j.source_key, j.attempts, j.max_attempts"#,
        worker_id,
    )
    .fetch_all(&state.db)
    .await?;

    let count = jobs.len();
    for job in jobs {
        process_media_job(
            state,
            job.id,
            job.media_id,
            &job.media_type,
            &job.source_key,
            job.attempts,
            job.max_attempts,
        )
        .await;
    }
    Ok(count)
}

/// `PostProcessMediaWorker`: the original transcoded, and for audio its
/// cover art made the thumbnail. The row is `in_progress` meanwhile, and
/// `complete` after, with the new `meta` merged over what it had.
pub(crate) async fn process_queued(
    state: &AppState,
    media_id: i64,
    media_type: &str,
    source_key: &str,
) -> anyhow::Result<()> {
    let Some(row) = sqlx::query_as!(
        crate::db::models::MediaAttachment,
        r#"SELECT
         id, status_id, file_file_name, file_content_type, file_file_size, file_updated_at,
         remote_url, created_at, updated_at, shortcode, "type", file_meta, account_id,
         description, scheduled_status_id, blurhash, processing, file_storage_schema_version,
         thumbnail_file_name, thumbnail_content_type, thumbnail_file_size, thumbnail_updated_at,
         thumbnail_remote_url, thumbnail_storage_schema_version
         FROM media_attachments WHERE id = $1"#,
        media_id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    sqlx::query!(
        "UPDATE media_attachments SET processing = $2, updated_at = now() WHERE id = $1",
        media_id,
        IN_PROGRESS,
    )
    .execute(&state.db)
    .await?;
    let data = state
        .storage
        .get(source_key)
        .await
        .map_err(|e| anyhow::anyhow!("fetch source: {e}"))?;
    let audio = media_type == "audio";
    let movie = transcode::probe(&data).await;
    anyhow::ensure!(movie.valid(), "unsupported file");
    let transcoded = transcode::transcode(&data, &movie, audio, false).await?;

    let stem = row
        .file_file_name
        .as_deref()
        .filter(|name| !name.is_empty())
        .map(|name| {
            name.rsplit_once('.')
                .map_or(name, |(stem, _)| stem)
                .to_owned()
        })
        .unwrap_or_else(random_stem);
    let mut files = Files {
        kind: row.r#type.unwrap_or(TYPE_UNKNOWN),
        meta: row
            .file_meta
            .as_ref()
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
        blurhash: row.blurhash.clone(),
        thumbnail: row
            .thumbnail_file_name
            .clone()
            .filter(|name| !name.is_empty())
            .map(|file_name| StoredThumbnail {
                file_name,
                content_type: "",
                size: 0,
            }),
        ..Files::default()
    };
    let original = if audio {
        transcode::probe(&transcoded.bytes).await
    } else {
        movie
    };
    files.meta.insert("original".into(), original.meta());
    store_transcoded(state, media_id, &stem, &transcoded, &mut files)
        .await
        .map_err(|_| anyhow::anyhow!("store original"))?;
    let mut thumbnail_changed = false;
    if audio {
        if let Some(cover) = transcode::cover_art(&data).await {
            if let Some(processed) = process_thumbnail(cover).await {
                replace_thumbnail(state, media_id, &mut files, processed)
                    .await
                    .map_err(|_| anyhow::anyhow!("store thumbnail"))?;
                thumbnail_changed = true;
            }
        }
    }
    let new_key = file_key(
        media_id,
        "original",
        files.file_file_name.as_deref().unwrap_or_default(),
    );
    let thumbnail = files.thumbnail.as_ref().filter(|_| thumbnail_changed);
    sqlx::query!(
        r#"UPDATE media_attachments
           SET file_file_name = $2, file_content_type = $3, file_file_size = $4,
               file_updated_at = now(), file_meta = $5, blurhash = $6, processing = $7,
               thumbnail_file_name = CASE WHEN $8 THEN $9 ELSE thumbnail_file_name END,
               thumbnail_content_type = CASE WHEN $8 THEN $10 ELSE thumbnail_content_type END,
               thumbnail_file_size = CASE WHEN $8 THEN $11 ELSE thumbnail_file_size END,
               thumbnail_updated_at = CASE WHEN $8 THEN now() ELSE thumbnail_updated_at END,
               thumbnail_storage_schema_version =
                 CASE WHEN $8 THEN 1 ELSE thumbnail_storage_schema_version END,
               updated_at = now()
           WHERE id = $1"#,
        media_id,
        files.file_file_name,
        files.file_content_type,
        files.file_file_size,
        Value::Object(files.meta),
        files.blurhash,
        COMPLETE,
        thumbnail_changed,
        thumbnail.map(|t| t.file_name.clone()),
        thumbnail.map(|t| t.content_type),
        thumbnail.map(|t| t.size),
    )
    .execute(&state.db)
    .await?;
    // The original as it came, unless the transcode kept its name.
    if new_key != source_key {
        let _ = state.storage.delete(source_key).await;
    }
    Ok(())
}

pub(crate) async fn process_media_job(
    state: &AppState,
    id: i64,
    media_id: i64,
    media_type: &str,
    source_key: &str,
    attempts: i32,
    max_attempts: i32,
) {
    match process_queued(state, media_id, media_type, source_key).await {
        Ok(()) => {
            let _ = sqlx::query!("DELETE FROM eunha.media_processing_jobs WHERE id = $1", id)
                .execute(&state.db)
                .await;
        }
        Err(e) => {
            let next = attempts + 1;
            let err = crate::error::sanitize_error_text(&e.to_string());
            if next >= max_attempts {
                tracing::warn!(media_id, error = %err, "media processing failed permanently");
                let _ = sqlx::query!(
                    "UPDATE media_attachments SET processing = $2, updated_at = now() WHERE id = $1",
                    media_id,
                    FAILED,
                )
                .execute(&state.db)
                .await;
                let _ = sqlx::query!("DELETE FROM eunha.media_processing_jobs WHERE id = $1", id)
                    .execute(&state.db)
                    .await;
            } else {
                // Exponential backoff: 30s, 60s, 120s, …
                let backoff = 30_i64 << (next.clamp(1, 6) - 1);
                let run_at = chrono::Utc::now() + chrono::Duration::seconds(backoff);
                let _ = sqlx::query!(
                    r#"UPDATE eunha.media_processing_jobs
                       SET attempts = $2, run_at = $3, locked_at = NULL, locked_by = NULL,
                           last_error = $4, updated_at = now()
                       WHERE id = $1"#,
                    id,
                    next,
                    run_at,
                    err,
                )
                .execute(&state.db)
                .await;
                tracing::warn!(media_id, attempts = next, error = %err, "media processing failed; will retry");
            }
        }
    }
}

/// `MediaAttachment`'s `type` enum: `{ image: 0, gifv: 1, video: 2,
/// unknown: 3, audio: 4 }`.
pub const TYPE_IMAGE: i32 = 0;

pub const TYPE_GIFV: i32 = 1;

pub const TYPE_VIDEO: i32 = 2;

pub const TYPE_UNKNOWN: i32 = 3;

pub const TYPE_AUDIO: i32 = 4;

pub fn media_type_str(type_int: Option<i32>) -> &'static str {
    match type_int {
        Some(TYPE_IMAGE) => "image",
        Some(TYPE_GIFV) => "gifv",
        Some(TYPE_VIDEO) => "video",
        Some(TYPE_AUDIO) => "audio",
        _ => "unknown",
    }
}
