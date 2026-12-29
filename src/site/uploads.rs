//! Mastodon's `SiteUpload`: the images an administrator uploads in the
//! server settings (the thumbnail, the mascot, the app icon and the favicon),
//! one `site_uploads` row each, stored where Paperclip stores them
//! (`site_uploads/files/:id_partition/:style/:filename`) with the styles
//! `SiteUpload::STYLES` renders.
//!
//! Mastodon: app/models/site_upload.rb

use std::io::Cursor;

use image::{imageops::FilterType, DynamicImage, ImageDecoder, ImageFormat};
use serde::Serialize;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

/// `Form::AdminSettings::UPLOAD_KEYS`, and eunha's `background`: the
/// picture its web client draws behind every page, as Misskey draws its
/// instance background (`site-background`), with the two it may be swapped
/// for, `background_dark` in the dark theme and `background_portrait` in a
/// window taller than it is wide. They are kept as they were given, as the
/// mascot is.
pub const VARS: [&str; 7] = [
    "thumbnail",
    "mascot",
    "app_icon",
    "favicon",
    "background",
    "background_dark",
    "background_portrait",
];

/// `SiteUpload::FAVICON_SIZES`.
pub const FAVICON_SIZES: [u32; 3] = [16, 32, 48];
/// `SiteUpload::APPLE_ICON_SIZES`.
pub const APPLE_ICON_SIZES: [u32; 11] = [57, 60, 72, 76, 114, 120, 144, 152, 167, 180, 1024];
/// `SiteUpload::ANDROID_ICON_SIZES`.
pub const ANDROID_ICON_SIZES: [u32; 9] = [36, 48, 72, 96, 144, 192, 256, 384, 512];

/// A `site_uploads` row.
#[derive(Debug, Clone)]
pub struct SiteUpload {
    pub id: i64,
    pub var: String,
    pub file_file_name: Option<String>,
    pub file_content_type: Option<String>,
    pub file_file_size: Option<i32>,
    pub blurhash: Option<String>,
    pub meta: Option<serde_json::Value>,
    pub updated_at: chrono::NaiveDateTime,
}

/// A style of an upload: its name in the path, and how it is rendered.
struct Style {
    name: String,
    /// `geometry: "WxH#"`: resized to fill and cropped, as PNG.
    fill: Option<(u32, u32)>,
}

/// `SiteUpload::STYLES[var]`, without the original.
fn styles(var: &str) -> Vec<Style> {
    let square = |size: u32| Style {
        name: size.to_string(),
        fill: Some((size, size)),
    };
    match var {
        "app_icon" => {
            let mut sizes: Vec<u32> = APPLE_ICON_SIZES.to_vec();
            for size in ANDROID_ICON_SIZES {
                if !sizes.contains(&size) {
                    sizes.push(size);
                }
            }
            sizes.into_iter().map(square).collect()
        }
        "favicon" => FAVICON_SIZES.into_iter().map(square).collect(),
        "thumbnail" => vec![
            Style {
                name: "@1x".into(),
                fill: Some((1200, 630)),
            },
            Style {
                name: "@2x".into(),
                fill: Some((2400, 1260)),
            },
        ],
        _ => vec![],
    }
}

impl SiteUpload {
    /// The file name a style is stored under: the original's, with the
    /// style's `png` format as its extension, as Paperclip's `:filename`
    /// interpolates it.
    fn file_name_for(&self, style: &str) -> Option<String> {
        let name = self.file_file_name.as_deref()?;
        if style == "original" || styles(&self.var).iter().all(|s| s.name != style) {
            return Some(name.to_owned());
        }
        let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
        Some(format!("{stem}.png"))
    }

    /// `file.path(style)`, relative to the bucket.
    fn key(&self, style: &str) -> Option<String> {
        Some(format!(
            "site_uploads/files/{}/{}/{}",
            crate::media::int_to_path(self.id),
            style,
            self.file_name_for(style)?
        ))
    }

    /// `full_asset_url(file.url(style))`.
    pub fn url(&self, state: &AppState, style: &str) -> Option<String> {
        self.key(style).map(|key| state.storage.public_url(&key))
    }

    fn keys(&self) -> Vec<String> {
        std::iter::once("original".to_owned())
            .chain(styles(&self.var).into_iter().map(|s| s.name))
            .filter_map(|style| self.key(&style))
            .collect()
    }

    /// What the settings API shows of an upload.
    pub fn entity(&self, state: &AppState) -> Entity {
        Entity {
            id: self.id.to_string(),
            var: self.var.clone(),
            url: self.url(state, "original"),
            content_type: self.file_content_type.clone(),
            file_size: self.file_file_size,
            blurhash: self.blurhash.clone(),
            meta: self.meta.clone(),
            updated_at: crate::entities::convert::mastodon_date(self.updated_at),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Entity {
    pub id: String,
    pub var: String,
    pub url: Option<String>,
    pub content_type: Option<String>,
    pub file_size: Option<i32>,
    pub blurhash: Option<String>,
    pub meta: Option<serde_json::Value>,
    pub updated_at: String,
}

/// `SiteUpload.find_by(var:)`, when it has a file.
pub async fn find(state: &AppState, var: &str) -> AppResult<Option<SiteUpload>> {
    Ok(sqlx::query_as!(
        SiteUpload,
        r#"SELECT id, var, file_file_name, file_content_type, file_file_size, blurhash,
                  meta, updated_at
           FROM site_uploads WHERE var = $1 AND file_file_name IS NOT NULL"#,
        var,
    )
    .fetch_optional(&state.db)
    .await?)
}

/// Every upload with a file, by `var`.
pub async fn all(state: &AppState) -> AppResult<Vec<SiteUpload>> {
    Ok(sqlx::query_as!(
        SiteUpload,
        r#"SELECT id, var, file_file_name, file_content_type, file_file_size, blurhash,
                  meta, updated_at
           FROM site_uploads WHERE file_file_name IS NOT NULL ORDER BY var"#,
    )
    .fetch_all(&state.db)
    .await?)
}

/// The most an upload's multipart body may hold, every file and field of a
/// settings page at once: Mastodon sets no limit of its own, and its nginx
/// configuration takes bodies up to `client_max_body_size 99m`.
pub const BODY_LIMIT: usize = 99 * 1024 * 1024;

/// An upload decoded and rendered in its styles, ready to [`store`], and what
/// `set_meta` and the blurhash transcoder record.
pub struct Rendered {
    /// `TypeCorrector`'s content type: the one the bytes are, whatever the
    /// browser said.
    content_type: &'static str,
    original_extension: &'static str,
    data: Vec<u8>,
    styles: Vec<(String, Vec<u8>)>,
    width: u32,
    height: u32,
    blurhash: Option<String>,
}

/// The content types an upload may be, the formats this build decodes.
fn content_type_of(format: ImageFormat) -> Option<&'static str> {
    match format {
        ImageFormat::Jpeg => Some("image/jpeg"),
        ImageFormat::Png => Some("image/png"),
        ImageFormat::Gif => Some("image/gif"),
        ImageFormat::WebP => Some("image/webp"),
        _ => None,
    }
}

/// Whether `data` is an ISO base media file whose brand is HEIF's or AVIF's,
/// as a phone's or a camera's `.heic` and `.hif` are.
fn is_heif(data: &[u8]) -> bool {
    data.get(4..8) == Some(b"ftyp")
        && data.get(8..12).is_some_and(|brand| {
            matches!(
                brand,
                b"heic"
                    | b"heix"
                    | b"hevc"
                    | b"hevx"
                    | b"heim"
                    | b"heis"
                    | b"hevm"
                    | b"hevs"
                    | b"mif1"
                    | b"msf1"
                    | b"avif"
                    | b"avis"
            )
        })
}

/// Decode an upload, turned upright as its Exif orientation says, and render
/// its styles. A failure is the validation message for the setting.
///
/// It takes a second or so for a camera's photo, so call it off the async
/// threads, as [`prepare`] does.
pub fn render(var: &str, content_type: &str, data: Vec<u8>) -> Result<Rendered, String> {
    validate_content_type(content_type)?;
    if is_heif(&data) {
        return Err("HEIC, HEIF and AVIF images are not supported; \
                    export it as JPEG or PNG first"
            .to_owned());
    }
    let invalid = || "File could not be processed".to_owned();
    // The bytes say what the image is, as `TypeCorrector` corrects a
    // browser's guess, which for an unfamiliar extension is none.
    let reader = image::ImageReader::new(Cursor::new(&data))
        .with_guessed_format()
        .map_err(|_| invalid())?;
    let format = reader.format().ok_or_else(invalid)?;
    let content_type = content_type_of(format).ok_or_else(invalid)?;
    let mut decoder = reader.into_decoder().map_err(|_| invalid())?;
    let orientation = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| invalid())?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }

    let fills: Vec<(String, (u32, u32))> = styles(var)
        .into_iter()
        .filter_map(|s| s.fill.map(|fill| (s.name, fill)))
        .collect();
    let mut rendered = Rendered {
        content_type,
        original_extension: crate::media::ext_for_content_type(content_type),
        data: vec![],
        styles: vec![],
        width: image.width(),
        height: image.height(),
        blurhash: None,
    };
    // Shrink a large picture once, cheaply, to twice what the largest style
    // needs, so each style's Lanczos pass reads a few megapixels rather than
    // all of a camera's: twenty styles of a 48-megapixel photo were most of
    // a minute.
    let base = shrunk_for(&image, fills.iter().map(|(_, fill)| *fill));
    let base = base.as_ref().unwrap_or(&image);
    for (name, (width, height)) in fills {
        let resized = base.resize_to_fill(width, height, FilterType::Lanczos3);
        if name == "@1x" {
            // `blurhash: { x_comp: 4, y_comp: 4 }` on the `@1x` style.
            let small = resized.thumbnail(100, 100);
            rendered.blurhash = blurhash::encode(
                4,
                4,
                small.width(),
                small.height(),
                small.to_rgba8().as_raw(),
            )
            .ok();
        }
        rendered.styles.push((name, png(&resized)?));
    }
    rendered.data = data;
    Ok(rendered)
}

/// `image` shrunk, keeping its proportions, to twice the size that covers
/// every fill, when it is larger than that.
fn shrunk_for(
    image: &DynamicImage,
    fills: impl Iterator<Item = (u32, u32)>,
) -> Option<DynamicImage> {
    let (width, height) = (f64::from(image.width()), f64::from(image.height()));
    let scale = fills
        .map(|(w, h)| (f64::from(w) / width).max(f64::from(h) / height))
        .fold(0.0, f64::max)
        * 2.0;
    if scale == 0.0 || scale >= 1.0 {
        return None;
    }
    let (w, h) = (
        ((width * scale).ceil() as u32).max(1),
        ((height * scale).ceil() as u32).max(1),
    );
    Some(image.thumbnail_exact(w, h))
}

fn png(image: &DynamicImage) -> Result<Vec<u8>, String> {
    let mut out = Cursor::new(Vec::new());
    image
        .write_to(&mut out, ImageFormat::Png)
        .map_err(|_| "File could not be processed".to_owned())?;
    Ok(out.into_inner())
}

/// `validates_attachment_content_type :file, content_type: %r{\Aimage/.*\z}`,
/// then processing; a failure is the validation message Mastodon's form shows
/// against the setting.
pub fn validate_content_type(content_type: &str) -> Result<(), String> {
    if content_type.starts_with("image/") {
        Ok(())
    } else {
        Err("File content type is invalid".to_owned())
    }
}

/// [`render`] on a blocking thread.
pub async fn prepare(
    var: &str,
    content_type: &str,
    data: Vec<u8>,
) -> AppResult<Result<Rendered, String>> {
    let (var, content_type) = (var.to_owned(), content_type.to_owned());
    crate::tenants::spawn_cpu(move || render(&var, &content_type, data))
        .await
        .map_err(|e| AppError::Internal(e.into()))
}

/// `upload.file = file; upload.save`: store the original and its styles and
/// record them in the row for `var`, replacing what it had.
pub async fn store(state: &AppState, var: &str, rendered: Rendered) -> AppResult<SiteUpload> {
    let previous = sqlx::query_as!(
        SiteUpload,
        r#"SELECT id, var, file_file_name, file_content_type, file_file_size, blurhash,
                  meta, updated_at
           FROM site_uploads WHERE var = $1"#,
        var,
    )
    .fetch_optional(&state.db)
    .await?;

    // `Attachmentable`'s randomized file name.
    let file_name = format!(
        "{}.{}",
        &uuid::Uuid::new_v4().simple().to_string()[..16],
        rendered.original_extension
    );
    let meta = serde_json::json!({ "width": rendered.width, "height": rendered.height });
    let row = sqlx::query_as!(
        SiteUpload,
        r#"INSERT INTO site_uploads
             (var, file_file_name, file_content_type, file_file_size, file_updated_at,
              blurhash, meta, created_at, updated_at)
           VALUES ($1, $2, $3, $4, now(), $5, $6, now(), now())
           ON CONFLICT (var) DO UPDATE SET
             file_file_name = EXCLUDED.file_file_name,
             file_content_type = EXCLUDED.file_content_type,
             file_file_size = EXCLUDED.file_file_size,
             file_updated_at = EXCLUDED.file_updated_at,
             blurhash = EXCLUDED.blurhash,
             meta = EXCLUDED.meta,
             updated_at = EXCLUDED.updated_at
           RETURNING id, var, file_file_name, file_content_type, file_file_size, blurhash,
                     meta, updated_at"#,
        var,
        file_name,
        rendered.content_type,
        i32::try_from(rendered.data.len()).unwrap_or(i32::MAX),
        rendered.blurhash,
        meta,
    )
    .fetch_one(&state.db)
    .await?;

    // The original and the styles go up together: a camera's photo is tens
    // of megabytes, and an app icon has nineteen styles.
    let original = row
        .key("original")
        .map(|key| (key, rendered.data.as_slice(), rendered.content_type));
    let styles = rendered
        .styles
        .iter()
        .filter_map(|(style, bytes)| Some((row.key(style)?, bytes.as_slice(), "image/png")));
    futures::future::try_join_all(
        original
            .into_iter()
            .chain(styles)
            .map(|(key, bytes, content_type)| async move {
                state.storage.store(bytes, &key, content_type).await
            }),
    )
    .await?;
    if let Some(previous) = previous {
        if previous.file_file_name != row.file_file_name {
            remove_files(state, &previous).await;
        }
    }
    Ok(row)
}

async fn remove_files(state: &AppState, upload: &SiteUpload) {
    for key in upload.keys() {
        if let Err(error) = state.storage.delete(&key).await {
            tracing::warn!(%error, key, "could not remove a site upload's file");
        }
    }
}

/// `SiteUpload.find(id).destroy!`: the row and its files.
pub async fn destroy(state: &AppState, id: i64) -> AppResult<()> {
    let upload = sqlx::query_as!(
        SiteUpload,
        r#"SELECT id, var, file_file_name, file_content_type, file_file_size, blurhash,
                  meta, updated_at
           FROM site_uploads WHERE id = $1"#,
        id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    sqlx::query!("DELETE FROM site_uploads WHERE id = $1", id)
        .execute(&state.db)
        .await?;
    remove_files(state, &upload).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::site::uploads::*;

    fn upload(var: &str) -> SiteUpload {
        SiteUpload {
            id: 3,
            var: var.into(),
            file_file_name: Some("abcdef.jpg".into()),
            file_content_type: Some("image/jpeg".into()),
            file_file_size: Some(1),
            blurhash: None,
            meta: None,
            updated_at: chrono::NaiveDateTime::default(),
        }
    }

    #[test]
    fn styles_are_png_beside_the_original() {
        let thumbnail = upload("thumbnail");
        assert_eq!(
            thumbnail.key("@1x").unwrap(),
            "site_uploads/files/000/000/003/@1x/abcdef.png"
        );
        assert_eq!(
            thumbnail.key("original").unwrap(),
            "site_uploads/files/000/000/003/original/abcdef.jpg"
        );
        assert_eq!(upload("app_icon").keys().len(), 1 + 18);
        assert_eq!(upload("mascot").keys().len(), 1);
    }

    fn png_bytes(width: u32, height: u32) -> Vec<u8> {
        png(&DynamicImage::new_rgb8(width, height)).unwrap()
    }

    #[test]
    fn the_bytes_say_what_an_upload_is() {
        // A browser sends an extension it does not know as octet-stream,
        // which is no `image/*`, as Mastodon's validation says.
        assert!(render("favicon", "application/octet-stream", png_bytes(8, 8)).is_err());
        let rendered = render("favicon", "image/jpeg", png_bytes(8, 8)).unwrap();
        assert_eq!(rendered.content_type, "image/png");
        assert_eq!(rendered.original_extension, "png");
        assert_eq!(rendered.styles.len(), 3);
    }

    #[test]
    fn heif_is_refused_with_a_reason() {
        let mut heic = vec![0, 0, 0, 24];
        heic.extend_from_slice(b"ftypheic");
        heic.extend_from_slice(&[0; 12]);
        let error = render("thumbnail", "image/heic", heic).err().unwrap();
        assert!(error.contains("HEIF"), "{error}");
    }

    #[test]
    fn a_large_picture_is_shrunk_once_to_twice_its_largest_style() {
        let image = DynamicImage::new_rgb8(8000, 6000);
        let base = shrunk_for(&image, [(1024, 1024), (16, 16)].into_iter()).unwrap();
        assert_eq!((base.width(), base.height()), (2731, 2048));
        // A small one is used as it is.
        let small = DynamicImage::new_rgb8(1500, 1500);
        assert!(shrunk_for(&small, [(1024, 1024)].into_iter()).is_none());
        let rendered = render("thumbnail", "image/png", png_bytes(3000, 2000)).unwrap();
        assert_eq!((rendered.width, rendered.height), (3000, 2000));
        assert!(rendered.blurhash.is_some());
    }
}
