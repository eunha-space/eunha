//! Ads an administrator places in the web client: timeline ads, between a
//! timeline's posts, and sidebar ads, in its right sidebar.
//!
//! Mastodon has none. An ad here is the server's own: its staff write it in
//! the admin's Ads page, and only eunha's web client draws it, under a label
//! that says what it is and who placed it. It is not a post, so
//! the Mastodon API, apps and other servers never see one; nothing there
//! would label it.
//!
//! Nothing about who saw an ad is kept: an impression, a click, a hide and a
//! report each add one to the ad's total for the day ([`count`]). How many
//! times one browser shows an ad a day is counted in that browser. The one
//! thing kept per member is the list of ads they hid, so that an ad they hid
//! stays hidden on their other devices.
//!
//! Mastodon: none

use std::io::Cursor;

use chrono::{DateTime, Utc};
use image::{imageops::FilterType, DynamicImage, ImageDecoder, ImageFormat};
use serde::Serialize;
use serde_yaml::Value as Yaml;
use sqlx::FromRow;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Where an ad goes, as `eunha.ads.placement` keeps it.
pub const TIMELINE: &str = "timeline";
pub const SIDEBAR: &str = "sidebar";

/// The timelines a timeline ad can go in: the web client's home, this server's and
/// other servers' timelines.
pub const TIMELINES: [&str; 3] = ["home", "local", "public"];

/// The picture's size: a link preview's 1.91:1, as the card it is drawn in.
pub const IMAGE_SIZE: (u32, u32) = (1200, 628);

/// The settings, kept in `settings` with the server's others.
pub mod setting {
    /// Whether timeline ads are shown. Off until an administrator turns them
    /// on, as sidebar ads are.
    pub const TIMELINE_ENABLED: &str = "timeline_ads_enabled";
    /// Whether sidebar ads are shown.
    pub const SIDEBAR_ENABLED: &str = "sidebar_ads_enabled";
    /// Posts before a timeline's first ad.
    pub const TIMELINE_FIRST_AFTER: &str = "timeline_ads_first_after";
    /// Posts between one timeline ad and the next, at the least.
    pub const TIMELINE_EVERY: &str = "timeline_ads_every";
    /// Roles whose members see no ads.
    pub const EXEMPT_ROLE_IDS: &str = "ads_exempt_role_ids";
}

/// Times a day one browser shows a sidebar ad in timelines, at most: it may
/// have no limit in the sidebar, but would come up again and again there.
pub const IN_TIMELINES_DAILY: i32 = 2;

pub const DEFAULT_FIRST_AFTER: i64 = 5;
pub const DEFAULT_EVERY: i64 = 15;
/// Bounds on the two: an ad after every post, or before the first, would
/// leave a timeline of ads.
pub const FIRST_AFTER_RANGE: std::ops::RangeInclusive<i64> = 2..=50;
pub const EVERY_RANGE: std::ops::RangeInclusive<i64> = 5..=100;

/// What an administrator set for ads.
#[derive(Debug, Clone, Serialize)]
pub struct Settings {
    pub timeline_enabled: bool,
    pub timeline_first_after: i64,
    pub timeline_every: i64,
    pub sidebar_enabled: bool,
    pub exempt_role_ids: Vec<String>,
}

pub async fn settings(state: &AppState) -> Settings {
    let integer = |value: Yaml, default: i64, range: &std::ops::RangeInclusive<i64>| {
        value
            .as_i64()
            .or_else(|| value.as_str().and_then(|s| s.trim().parse().ok()))
            .filter(|n| range.contains(n))
            .unwrap_or(default)
    };
    let timeline_enabled = crate::settings::boolean(state, setting::TIMELINE_ENABLED).await;
    let sidebar_enabled = crate::settings::boolean(state, setting::SIDEBAR_ENABLED).await;
    let timeline_first_after = integer(
        crate::settings::get(state, setting::TIMELINE_FIRST_AFTER).await,
        DEFAULT_FIRST_AFTER,
        &FIRST_AFTER_RANGE,
    );
    let timeline_every = integer(
        crate::settings::get(state, setting::TIMELINE_EVERY).await,
        DEFAULT_EVERY,
        &EVERY_RANGE,
    );
    let exempt_role_ids = match crate::settings::get(state, setting::EXEMPT_ROLE_IDS).await {
        Yaml::String(ids) => ids
            .split(',')
            .filter_map(|id| id.trim().parse::<i64>().ok().map(|n| n.to_string()))
            .collect(),
        Yaml::Sequence(ids) => ids
            .into_iter()
            .filter_map(|id| match id {
                Yaml::Number(n) => n.as_i64().map(|n| n.to_string()),
                Yaml::String(s) => s.trim().parse::<i64>().ok().map(|n| n.to_string()),
                _ => None,
            })
            .collect(),
        _ => vec![],
    };
    Settings {
        timeline_enabled,
        timeline_first_after,
        timeline_every,
        sidebar_enabled,
        exempt_role_ids,
    }
}

/// An `eunha.ads` row.
#[derive(Debug, Clone, FromRow)]
pub struct Ad {
    pub id: i64,
    pub advertiser: String,
    pub text: String,
    pub link_url: String,
    pub link_title: String,
    pub link_description: String,
    pub image_file_name: Option<String>,
    pub image_blurhash: Option<String>,
    pub image_description: String,
    pub placement: String,
    /// Empty for a sidebar ad.
    pub timelines: Vec<String>,
    pub language: Option<String>,
    pub signed_out: bool,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    /// None for no limit, which only a sidebar ad may have.
    pub daily_per_member: Option<i32>,
    pub max_impressions: Option<i64>,
    /// Whether readers may hide it.
    pub hideable: bool,
    /// Whether a sidebar ad also goes in timelines where there is no sidebar.
    pub in_timelines: bool,
    pub paused: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const COLUMNS: &str = "id, advertiser, text, link_url, link_title, link_description, \
     image_file_name, image_blurhash, image_description, placement, timelines, language, \
     signed_out, \
     starts_at, ends_at, daily_per_member, max_impressions, hideable, in_timelines, paused, \
     created_at, updated_at";

/// Where an ad stands, as the admin's list says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Running,
    Paused,
    Scheduled,
    Ended,
    /// Shown as many times as it was meant to be.
    Finished,
}

impl Ad {
    /// `eunha/ads/:id_partition/:file`, relative to the bucket.
    fn image_key(&self) -> Option<String> {
        self.image_file_name
            .as_ref()
            .map(|name| format!("eunha/ads/{}/{}", crate::media::int_to_path(self.id), name))
    }

    pub fn image_url(&self, state: &AppState) -> Option<String> {
        self.image_key().map(|key| state.storage.public_url(&key))
    }

    /// The link's host, which the card shows as the advertiser's address.
    pub fn domain(&self) -> String {
        url::Url::parse(&self.link_url)
            .ok()
            .and_then(|url| {
                url.host_str()
                    .map(|h| h.trim_start_matches("www.").to_owned())
            })
            .unwrap_or_default()
    }

    pub fn status(&self, shown: i64, now: DateTime<Utc>) -> Status {
        if self.ends_at.is_some_and(|end| end <= now) {
            Status::Ended
        } else if self.max_impressions.is_some_and(|max| shown >= max) {
            Status::Finished
        } else if self.paused {
            Status::Paused
        } else if self.starts_at.is_some_and(|start| start > now) {
            Status::Scheduled
        } else {
            Status::Running
        }
    }

    pub fn entity(&self, state: &AppState) -> Entity {
        Entity {
            id: self.id.to_string(),
            placement: self.placement.clone(),
            advertiser: self.advertiser.clone(),
            domain: self.domain(),
            text: self.text.clone(),
            link: Link {
                url: self.link_url.clone(),
                title: self.link_title.clone(),
                description: self.link_description.clone(),
            },
            image: self.image_url(state).map(|url| Image {
                url,
                blurhash: self.image_blurhash.clone(),
                description: self.image_description.clone(),
            }),
            daily_per_member: self.daily_per_member,
            hideable: self.hideable,
        }
    }
}

/// What the web client is given of an ad.
#[derive(Debug, Clone, Serialize)]
pub struct Entity {
    pub id: String,
    /// `sidebar` in a timeline too, for a sidebar ad standing in there.
    pub placement: String,
    pub advertiser: String,
    pub domain: String,
    pub text: String,
    pub link: Link,
    pub image: Option<Image>,
    /// None for no limit.
    pub daily_per_member: Option<i32>,
    /// Whether its menu offers to hide it.
    pub hideable: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Link {
    pub url: String,
    pub title: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Image {
    pub url: String,
    pub blurhash: Option<String>,
    pub description: String,
}

/// Who is reading, as far as choosing their ads goes.
pub struct Reader {
    pub account_id: Option<i64>,
}

/// Where the web client is about to draw ads.
#[derive(Debug, Clone, Copy)]
pub enum Place<'a> {
    Timeline {
        name: &'a str,
        /// Whether the right sidebar is on screen beside it.
        sidebar: bool,
    },
    Sidebar,
}

/// The ads to draw in `place` for `reader`, in the interface `language`: none
/// when that placement is off or the reader's role sees none, else every
/// running ad for that place and language that the reader has not hidden. A
/// hide of an ad that can no longer be hidden does not count.
///
/// A timeline with no sidebar beside it also gets the sidebar ads set to go
/// there, by the sidebar ads' switch, at most [`IN_TIMELINES_DAILY`] a day.
pub async fn for_reader(
    state: &AppState,
    reader: &Reader,
    place: Place<'_>,
    language: Option<&str>,
) -> AppResult<(Settings, Vec<Ad>)> {
    let settings = settings(state).await;
    let (timeline, timeline_ads, sidebar_ads) = match place {
        Place::Timeline { name, sidebar } => {
            let known = TIMELINES.contains(&name);
            (
                Some(name),
                known && settings.timeline_enabled,
                known && settings.sidebar_enabled && !sidebar,
            )
        }
        Place::Sidebar => (None, false, settings.sidebar_enabled),
    };
    if !timeline_ads && !sidebar_ads {
        return Ok((settings, vec![]));
    }
    if let Some(account_id) = reader.account_id {
        let role: Option<Option<i64>> =
            sqlx::query_scalar("SELECT role_id FROM users WHERE account_id = $1")
                .bind(account_id)
                .fetch_optional(&state.db)
                .await?;
        if let Some(Some(role)) = role {
            if settings.exempt_role_ids.contains(&role.to_string()) {
                return Ok((settings, vec![]));
            }
        }
    }
    // `en-GB` reads the ads for `en`, as the web client's languages are.
    let language = language
        .map(|l| l.split(['-', '_']).next().unwrap_or(l).to_ascii_lowercase())
        .filter(|l| !l.is_empty());
    let mut ads = sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM eunha.ads a
         WHERE NOT a.paused
           AND (($4 AND a.placement = '{TIMELINE}' AND $1 = ANY (a.timelines))
                OR ($5 AND a.placement = '{SIDEBAR}' AND ($1::text IS NULL OR a.in_timelines)))
           AND (a.starts_at IS NULL OR a.starts_at <= now())
           AND (a.ends_at IS NULL OR a.ends_at > now())
           AND (a.language IS NULL OR a.language = $2)
           AND ($3::bigint IS NOT NULL OR a.signed_out)
           AND (a.max_impressions IS NULL OR a.max_impressions >
                (SELECT coalesce(sum(shown), 0) FROM eunha.ad_counts c WHERE c.ad_id = a.id))
           AND (NOT a.hideable OR NOT EXISTS
                (SELECT 1 FROM eunha.ad_hides h
                 WHERE h.ad_id = a.id AND h.account_id = $3))
         ORDER BY a.id"
    )))
    .bind(timeline)
    .bind(language)
    .bind(reader.account_id)
    .bind(timeline_ads)
    .bind(sidebar_ads)
    .fetch_all(&state.db)
    .await?;
    if timeline.is_some() {
        for ad in ads.iter_mut().filter(|ad| ad.placement == SIDEBAR) {
            ad.daily_per_member = Some(
                ad.daily_per_member
                    .map_or(IN_TIMELINES_DAILY, |n| n.min(IN_TIMELINES_DAILY)),
            );
        }
    }
    Ok((settings, ads))
}

/// Something that happened to an ad, added to its total for the day.
#[derive(Debug, Clone, Copy)]
pub enum Event {
    Shown,
    Clicked,
    Hidden,
    Reported,
}

impl Event {
    fn column(self) -> &'static str {
        match self {
            Event::Shown => "shown",
            Event::Clicked => "clicked",
            Event::Hidden => "hidden",
            Event::Reported => "reported",
        }
    }
}

/// One more of `event` on today's total for the ad; false for an ad that is
/// not there.
pub async fn count(state: &AppState, ad_id: i64, event: Event) -> AppResult<bool> {
    let column = event.column();
    let result = sqlx::query(sqlx::AssertSqlSafe(format!(
        "INSERT INTO eunha.ad_counts (ad_id, day, {column})
         SELECT id, (now() AT TIME ZONE 'UTC')::date, 1 FROM eunha.ads WHERE id = $1
         ON CONFLICT (ad_id, day) DO UPDATE SET {column} = eunha.ad_counts.{column} + 1"
    )))
    .bind(ad_id)
    .execute(&state.db)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Hide an ad from a member; true when it was not hidden already.
pub async fn hide(state: &AppState, account_id: i64, ad_id: i64) -> AppResult<bool> {
    let result = sqlx::query(
        "INSERT INTO eunha.ad_hides (account_id, ad_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING",
    )
    .bind(account_id)
    .bind(ad_id)
    .execute(&state.db)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Undo [`hide`]: the ad is shown to them again, and the day's hidden count
/// goes back down by the one it went up.
pub async fn unhide(state: &AppState, account_id: i64, ad_id: i64) -> AppResult<()> {
    let removed = sqlx::query("DELETE FROM eunha.ad_hides WHERE account_id = $1 AND ad_id = $2")
        .bind(account_id)
        .bind(ad_id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if removed > 0 {
        sqlx::query(
            "UPDATE eunha.ad_counts SET hidden = hidden - 1
             WHERE ad_id = $1 AND day = (now() AT TIME ZONE 'UTC')::date AND hidden > 0",
        )
        .bind(ad_id)
        .execute(&state.db)
        .await?;
    }
    Ok(())
}

// ── administration ─────────────────────────────────────────────────────────

/// An ad's totals over the last 30 days, and every time it was shown.
#[derive(Debug, Clone, Default, Serialize, FromRow)]
pub struct Totals {
    pub shown: i64,
    pub clicked: i64,
    pub hidden: i64,
    pub reported: i64,
    pub shown_ever: i64,
}

pub async fn all(state: &AppState) -> AppResult<Vec<(Ad, Totals)>> {
    let ads = sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM eunha.ads ORDER BY id DESC"
    )))
    .fetch_all(&state.db)
    .await?;
    let mut out = Vec::with_capacity(ads.len());
    for ad in ads {
        let totals = totals(state, ad.id).await?;
        out.push((ad, totals));
    }
    Ok(out)
}

pub async fn find(state: &AppState, id: i64) -> AppResult<Option<Ad>> {
    Ok(sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM eunha.ads WHERE id = $1"
    )))
    .bind(id)
    .fetch_optional(&state.db)
    .await?)
}

pub async fn totals(state: &AppState, id: i64) -> AppResult<Totals> {
    Ok(sqlx::query_as::<_, Totals>(
        "SELECT
           coalesce(sum(shown) FILTER (WHERE day > current_date - 30), 0)::bigint AS shown,
           coalesce(sum(clicked) FILTER (WHERE day > current_date - 30), 0)::bigint AS clicked,
           coalesce(sum(hidden) FILTER (WHERE day > current_date - 30), 0)::bigint AS hidden,
           coalesce(sum(reported) FILTER (WHERE day > current_date - 30), 0)::bigint AS reported,
           coalesce(sum(shown), 0)::bigint AS shown_ever
         FROM eunha.ad_counts WHERE ad_id = $1",
    )
    .bind(id)
    .fetch_one(&state.db)
    .await?)
}

/// What an administrator writes of an ad.
#[derive(Debug, Clone)]
pub struct Fields {
    pub advertiser: String,
    pub text: String,
    pub link_url: String,
    pub link_title: String,
    pub link_description: String,
    pub image_description: String,
    pub placement: String,
    /// Empty for a sidebar ad.
    pub timelines: Vec<String>,
    pub language: Option<String>,
    pub signed_out: bool,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    /// None for no limit, which only a sidebar ad may have.
    pub daily_per_member: Option<i32>,
    pub max_impressions: Option<i64>,
    /// Whether readers may hide it.
    pub hideable: bool,
    /// Whether a sidebar ad also goes in timelines where there is no sidebar.
    pub in_timelines: bool,
    pub paused: bool,
}

pub const ADVERTISER_LIMIT: usize = 60;
pub const TEXT_LIMIT: usize = 280;
pub const TITLE_LIMIT: usize = 100;
pub const DESCRIPTION_LIMIT: usize = 200;

impl Fields {
    /// Mastodon's validation errors, field by field, as `AppError::Invalid`
    /// gives them.
    pub fn errors(&self) -> Vec<(&'static str, String)> {
        let mut errors = vec![];
        let blank = |s: &str| s.trim().is_empty();
        let too_long = |s: &str, max: usize| s.chars().count() > max;
        if blank(&self.advertiser) {
            errors.push(("advertiser", "can't be blank".into()));
        } else if too_long(&self.advertiser, ADVERTISER_LIMIT) {
            errors.push((
                "advertiser",
                format!("is too long (maximum is {ADVERTISER_LIMIT} characters)"),
            ));
        }
        if too_long(&self.text, TEXT_LIMIT) {
            errors.push((
                "text",
                format!("is too long (maximum is {TEXT_LIMIT} characters)"),
            ));
        }
        match url::Url::parse(self.link_url.trim()) {
            Ok(url) if matches!(url.scheme(), "https" | "http") && url.host_str().is_some() => {}
            _ => errors.push(("link_url", "is invalid".into())),
        }
        // A timeline ad's link is drawn as a preview, which is nothing without
        // a title; the sidebar's ad does without.
        let previewed = self.placement != SIDEBAR || self.in_timelines;
        if previewed && blank(&self.link_title) {
            errors.push(("link_title", "can't be blank".into()));
        } else if too_long(&self.link_title, TITLE_LIMIT) {
            errors.push((
                "link_title",
                format!("is too long (maximum is {TITLE_LIMIT} characters)"),
            ));
        }
        for (key, value) in [
            ("link_description", &self.link_description),
            ("image_description", &self.image_description),
        ] {
            if too_long(value, DESCRIPTION_LIMIT) {
                errors.push((
                    key,
                    format!("is too long (maximum is {DESCRIPTION_LIMIT} characters)"),
                ));
            }
        }
        if self.placement == SIDEBAR {
            // In every page's sidebar: it has no timelines to be wrong.
        } else if self.placement != TIMELINE {
            errors.push(("placement", "is not included in the list".into()));
        } else if self.timelines.is_empty() {
            errors.push(("timelines", "can't be blank".into()));
        } else if self
            .timelines
            .iter()
            .any(|t| !TIMELINES.contains(&t.as_str()))
        {
            errors.push(("timelines", "is not included in the list".into()));
        }
        if let Some(language) = &self.language {
            if !(2..=3).contains(&language.len())
                || !language.chars().all(|c| c.is_ascii_lowercase())
            {
                errors.push(("language", "is not included in the list".into()));
            }
        }
        if let (Some(start), Some(end)) = (self.starts_at, self.ends_at) {
            if end <= start {
                errors.push(("ends_at", "must be after the start".into()));
            }
        }
        // Without a limit, a timeline ad would come up again and again between
        // posts; a sidebar ad only stays where it is.
        if !self
            .daily_per_member
            .map_or(self.placement == SIDEBAR, |n| (1..=20).contains(&n))
        {
            errors.push(("daily_per_member", "must be between 1 and 20".into()));
        }
        if self.max_impressions.is_some_and(|n| n < 1) {
            errors.push(("max_impressions", "must be greater than 0".into()));
        }
        errors
    }
}

pub async fn create(state: &AppState, fields: &Fields) -> AppResult<Ad> {
    Ok(sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "INSERT INTO eunha.ads
           (advertiser, text, link_url, link_title, link_description, image_description,
            timelines, language, signed_out, starts_at, ends_at, daily_per_member,
            max_impressions, paused, placement, hideable,
            in_timelines)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING {COLUMNS}"
    )))
    .bind(fields.advertiser.trim())
    .bind(fields.text.trim())
    .bind(fields.link_url.trim())
    .bind(fields.link_title.trim())
    .bind(fields.link_description.trim())
    .bind(fields.image_description.trim())
    .bind(&fields.timelines)
    .bind(&fields.language)
    .bind(fields.signed_out)
    .bind(fields.starts_at)
    .bind(fields.ends_at)
    .bind(fields.daily_per_member)
    .bind(fields.max_impressions)
    .bind(fields.paused)
    .bind(&fields.placement)
    .bind(fields.hideable)
    .bind(fields.in_timelines)
    .fetch_one(&state.db)
    .await?)
}

pub async fn update(state: &AppState, id: i64, fields: &Fields) -> AppResult<Option<Ad>> {
    Ok(sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "UPDATE eunha.ads SET
           advertiser = $2, text = $3, link_url = $4, link_title = $5,
           link_description = $6, image_description = $7, timelines = $8, language = $9,
           signed_out = $10, starts_at = $11, ends_at = $12, daily_per_member = $13,
           max_impressions = $14, paused = $15, placement = $16, hideable = $17,
           in_timelines = $18,
           updated_at = now()
         WHERE id = $1
         RETURNING {COLUMNS}"
    )))
    .bind(id)
    .bind(fields.advertiser.trim())
    .bind(fields.text.trim())
    .bind(fields.link_url.trim())
    .bind(fields.link_title.trim())
    .bind(fields.link_description.trim())
    .bind(fields.image_description.trim())
    .bind(&fields.timelines)
    .bind(&fields.language)
    .bind(fields.signed_out)
    .bind(fields.starts_at)
    .bind(fields.ends_at)
    .bind(fields.daily_per_member)
    .bind(fields.max_impressions)
    .bind(fields.paused)
    .bind(&fields.placement)
    .bind(fields.hideable)
    .bind(fields.in_timelines)
    .fetch_optional(&state.db)
    .await?)
}

pub async fn set_paused(state: &AppState, id: i64, paused: bool) -> AppResult<Option<Ad>> {
    Ok(sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "UPDATE eunha.ads SET paused = $2, updated_at = now() WHERE id = $1 RETURNING {COLUMNS}"
    )))
    .bind(id)
    .bind(paused)
    .fetch_optional(&state.db)
    .await?)
}

/// Remove an ad, its totals, the hides of it and its picture.
pub async fn destroy(state: &AppState, id: i64) -> AppResult<()> {
    let ad = find(state, id).await?.ok_or(AppError::NotFound)?;
    sqlx::query("DELETE FROM eunha.ads WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    remove_image_file(state, &ad).await;
    Ok(())
}

/// A picture, decoded, turned upright and cut to [`IMAGE_SIZE`].
pub struct Rendered {
    pub jpeg: Vec<u8>,
    pub blurhash: Option<String>,
}

/// Render an uploaded picture; a failure is the message for the field.
pub fn render(data: &[u8]) -> Result<Rendered, String> {
    let invalid = || "could not be processed".to_owned();
    let reader = image::ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|_| invalid())?;
    if reader.format().is_none() {
        return Err("is not an image eunha can read; use JPEG, PNG, GIF or WebP".into());
    }
    let mut decoder = reader.into_decoder().map_err(|_| invalid())?;
    let orientation = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| invalid())?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    let (width, height) = IMAGE_SIZE;
    let filled = image.resize_to_fill(width, height, FilterType::Lanczos3);
    let small = filled.thumbnail(100, 100);
    let blurhash = blurhash::encode(
        4,
        3,
        small.width(),
        small.height(),
        small.to_rgba8().as_raw(),
    )
    .ok();
    let mut jpeg = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(filled.to_rgb8())
        .write_to(&mut jpeg, ImageFormat::Jpeg)
        .map_err(|_| invalid())?;
    Ok(Rendered {
        jpeg: jpeg.into_inner(),
        blurhash,
    })
}

/// Store a rendered picture as the ad's, replacing the one it had.
pub async fn set_image(state: &AppState, ad: &Ad, rendered: Rendered) -> AppResult<Ad> {
    let file_name = format!("{}.jpg", &uuid::Uuid::new_v4().simple().to_string()[..16]);
    let key = format!(
        "eunha/ads/{}/{}",
        crate::media::int_to_path(ad.id),
        file_name
    );
    state
        .storage
        .store(&rendered.jpeg, &key, "image/jpeg")
        .await?;
    let updated = sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "UPDATE eunha.ads SET image_file_name = $2, image_blurhash = $3, updated_at = now()
         WHERE id = $1 RETURNING {COLUMNS}"
    )))
    .bind(ad.id)
    .bind(&file_name)
    .bind(&rendered.blurhash)
    .fetch_one(&state.db)
    .await?;
    remove_image_file(state, ad).await;
    Ok(updated)
}

/// Take the ad's picture away.
pub async fn remove_image(state: &AppState, ad: &Ad) -> AppResult<Ad> {
    let updated = sqlx::query_as::<_, Ad>(sqlx::AssertSqlSafe(format!(
        "UPDATE eunha.ads SET image_file_name = NULL, image_blurhash = NULL, updated_at = now()
         WHERE id = $1 RETURNING {COLUMNS}"
    )))
    .bind(ad.id)
    .fetch_one(&state.db)
    .await?;
    remove_image_file(state, ad).await;
    Ok(updated)
}

async fn remove_image_file(state: &AppState, ad: &Ad) {
    if let Some(key) = ad.image_key() {
        if let Err(error) = state.storage.delete(&key).await {
            tracing::warn!(%error, key, "could not remove an ad's picture");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields() -> Fields {
        Fields {
            advertiser: "Hanbit Coffee".into(),
            text: "20% off".into(),
            link_url: "https://hanbitcoffee.kr/beans".into(),
            link_title: "Browse beans".into(),
            link_description: String::new(),
            image_description: String::new(),
            placement: TIMELINE.into(),
            timelines: vec!["home".into()],
            language: Some("ko".into()),
            signed_out: false,
            starts_at: None,
            ends_at: None,
            daily_per_member: Some(2),
            max_impressions: None,
            hideable: true,
            in_timelines: false,
            paused: false,
        }
    }

    #[test]
    fn valid_fields_have_no_errors() {
        assert!(fields().errors().is_empty());
    }

    #[test]
    fn a_link_must_be_a_web_address() {
        let mut f = fields();
        f.link_url = "javascript:alert(1)".into();
        assert_eq!(f.errors()[0].0, "link_url");
    }

    #[test]
    fn timelines_must_be_known() {
        let mut f = fields();
        f.timelines = vec!["notifications".into()];
        assert_eq!(f.errors()[0].0, "timelines");
    }

    #[test]
    fn a_sidebar_ad_needs_no_timeline() {
        let mut f = fields();
        f.placement = SIDEBAR.into();
        f.timelines = vec![];
        assert!(f.errors().is_empty());
        f.placement = "footer".into();
        assert_eq!(f.errors()[0].0, "placement");
    }

    #[test]
    fn only_an_ad_kept_to_the_sidebar_may_have_no_link_title() {
        let mut f = fields();
        f.link_title = String::new();
        assert_eq!(f.errors()[0].0, "link_title");
        f.placement = SIDEBAR.into();
        assert!(f.errors().is_empty());
        f.in_timelines = true;
        assert_eq!(f.errors()[0].0, "link_title");
    }

    #[test]
    fn only_a_sidebar_ad_may_have_no_daily_limit() {
        let mut f = fields();
        f.daily_per_member = None;
        assert_eq!(f.errors()[0].0, "daily_per_member");
        f.placement = SIDEBAR.into();
        assert!(f.errors().is_empty());
        f.daily_per_member = Some(0);
        assert_eq!(f.errors()[0].0, "daily_per_member");
    }

    #[test]
    fn an_end_before_the_start_is_refused() {
        let mut f = fields();
        f.starts_at = Some(Utc::now());
        f.ends_at = Some(Utc::now() - chrono::Duration::days(1));
        assert_eq!(f.errors()[0].0, "ends_at");
    }

    #[test]
    fn status_reads_the_dates_the_count_and_the_switch() {
        let now = Utc::now();
        let ad = Ad {
            id: 1,
            advertiser: String::new(),
            text: String::new(),
            link_url: "https://www.example.com/a".into(),
            link_title: String::new(),
            link_description: String::new(),
            image_file_name: None,
            image_blurhash: None,
            image_description: String::new(),
            placement: TIMELINE.into(),
            timelines: vec![],
            language: None,
            signed_out: false,
            starts_at: Some(now + chrono::Duration::days(1)),
            ends_at: None,
            daily_per_member: Some(2),
            max_impressions: Some(10),
            hideable: true,
            in_timelines: false,
            paused: false,
            created_at: now,
            updated_at: now,
        };
        assert_eq!(ad.domain(), "example.com");
        assert_eq!(ad.status(0, now), Status::Scheduled);
        assert_eq!(ad.status(10, now), Status::Finished);
        let started = Ad {
            starts_at: None,
            ..ad.clone()
        };
        assert_eq!(started.status(0, now), Status::Running);
        let paused = Ad {
            paused: true,
            ..started.clone()
        };
        assert_eq!(paused.status(0, now), Status::Paused);
        let ended = Ad {
            ends_at: Some(now - chrono::Duration::hours(1)),
            ..started
        };
        assert_eq!(ended.status(0, now), Status::Ended);
    }

    #[test]
    fn a_picture_is_cut_to_a_link_preview() {
        let mut png = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(800, 800)
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        let rendered = render(&png.into_inner()).unwrap();
        let decoded = image::load_from_memory(&rendered.jpeg).unwrap();
        assert_eq!((decoded.width(), decoded.height()), IMAGE_SIZE);
        assert!(render(b"not a picture").is_err());
    }
}
