//! The web client's ads, and their administration (`crate::ads`).
//!
//! `GET /api/eunha/v1/ads` gives the web client a timeline's ads and where to
//! put them, or the right sidebar's; the client reports back what was shown,
//! clicked, hidden and reported, each as one more on the ad's total for the
//! day. Administrators with `manage_settings` write the ads and their
//! settings, and work members' reports of them (`crate::ad_reports`), under
//! `/api/eunha/v1/admin/ads`.
//!
//! Mastodon: none

use axum::{
    extract::{DefaultBodyLimit, Multipart, Path, Query},
    http::StatusCode,
    routing::{get, post, put},
    Extension, Json, Router,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_yaml::Value as Yaml;

use crate::{
    ad_reports::{self, Reopened},
    ads::{self, Ad, Event, Fields, Place, Reader, Totals},
    api::mastodon::{
        admin,
        extractors::{rails, Params},
    },
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    state::AppState,
};

/// The largest picture taken, before it is cut down.
const IMAGE_LIMIT: usize = 16 * 1024 * 1024;

pub fn routes() -> Router {
    Router::new()
        .route("/api/eunha/v1/ads", get(index))
        .route("/api/eunha/v1/ads/{id}/impressions", post(impression))
        .route("/api/eunha/v1/ads/{id}/clicks", post(click))
        .route("/api/eunha/v1/ads/{id}/hide", put(hide).delete(unhide))
        .route("/api/eunha/v1/ads/{id}/report", post(report))
        .route(
            "/api/eunha/v1/admin/ads",
            get(admin_index).post(admin_create),
        )
        .route(
            "/api/eunha/v1/admin/ads/settings",
            get(admin_settings).put(admin_update_settings),
        )
        .route("/api/eunha/v1/admin/ads/reports", get(admin_reports))
        .route(
            "/api/eunha/v1/admin/ads/reports/{id}/resolve",
            post(admin_resolve_report),
        )
        .route(
            "/api/eunha/v1/admin/ads/reports/{id}/reopen",
            post(admin_reopen_report),
        )
        .route(
            "/api/eunha/v1/admin/ads/{id}",
            get(admin_show)
                .put(admin_update)
                .patch(admin_update)
                .delete(admin_destroy),
        )
        .route("/api/eunha/v1/admin/ads/{id}/pause", post(admin_pause))
        .route("/api/eunha/v1/admin/ads/{id}/resume", post(admin_resume))
        .route(
            "/api/eunha/v1/admin/ads/{id}/image",
            put(admin_set_image)
                .delete(admin_remove_image)
                .layer(DefaultBodyLimit::max(IMAGE_LIMIT)),
        )
}

// ── for readers ───────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct IndexQuery {
    /// `sidebar`, or `timeline` when it is left out.
    placement: Option<String>,
    timeline: Option<String>,
    language: Option<String>,
    /// `false` when a timeline has no right sidebar beside it, for the sidebar
    /// ads that go there then.
    sidebar: Option<bool>,
}

/// The ads of a timeline, and where the web client puts them, or of the
/// sidebar, which has only the one place.
#[derive(Debug, Serialize)]
pub struct Placement {
    /// Posts before a timeline's first ad.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_after: Option<i64>,
    /// Posts between one timeline ad and the next.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub every: Option<i64>,
    pub ads: Vec<ads::Entity>,
}

/// GET /api/eunha/v1/ads?placement=timeline&timeline=home&language=ko
async fn index(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Query(query): Query<IndexQuery>,
) -> AppResult<Json<Placement>> {
    let reader = Reader {
        account_id: auth.map(|Extension(a)| a.account_id),
    };
    let place = match query.placement.as_deref() {
        None | Some(ads::TIMELINE) => Place::Timeline {
            name: query.timeline.as_deref().unwrap_or("home"),
            sidebar: query.sidebar.unwrap_or(true),
        },
        Some(ads::SIDEBAR) => Place::Sidebar,
        Some(_) => {
            return Err(invalid_error(vec![(
                "placement",
                "is not included in the list".into(),
            )]))
        }
    };
    let (settings, found) =
        ads::for_reader(&state, &reader, place, query.language.as_deref()).await?;
    let timeline = matches!(place, Place::Timeline { .. });
    Ok(Json(Placement {
        first_after: timeline.then_some(settings.timeline_first_after),
        every: timeline.then_some(settings.timeline_every),
        ads: found.iter().map(|ad| ad.entity(&state)).collect(),
    }))
}

async fn counted(state: &AppState, id: i64, event: Event) -> AppResult<StatusCode> {
    if ads::count(state, id, event).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound)
    }
}

/// POST /api/eunha/v1/ads/:id/impressions: the ad was on screen.
async fn impression(state: AppState, Path(id): Path<i64>) -> AppResult<StatusCode> {
    counted(&state, id, Event::Shown).await
}

/// POST /api/eunha/v1/ads/:id/clicks: its link was opened.
async fn click(state: AppState, Path(id): Path<i64>) -> AppResult<StatusCode> {
    counted(&state, id, Event::Clicked).await
}

fn reader(auth: Option<Extension<AuthenticatedUser>>) -> AppResult<AuthenticatedUser> {
    let Some(Extension(auth)) = auth else {
        return Err(AppError::Unauthorized);
    };
    auth.require_scope("write:accounts")?;
    Ok(auth)
}

/// PUT /api/eunha/v1/ads/:id/hide: never show this ad to me again. Refused
/// for an ad the staff made one nobody can hide.
async fn hide(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<StatusCode> {
    let auth = reader(auth)?;
    if !found(&state, id).await?.hideable {
        return Err(AppError::Forbidden);
    }
    if ads::hide(&state, auth.account_id, id).await? {
        ads::count(&state, id, Event::Hidden).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/eunha/v1/ads/:id/hide: show it to me again.
async fn unhide(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<StatusCode> {
    let auth = reader(auth)?;
    ads::unhide(&state, auth.account_id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub struct ReportForm {
    /// One of [`ad_reports::CATEGORIES`], or `other` when it is left out.
    #[serde(default, deserialize_with = "rails::opt_string")]
    category: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    comment: Option<String>,
}

/// POST /api/eunha/v1/ads/:id/report: tell the staff something is wrong
/// with this ad, and what.
async fn report(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(form): Params<ReportForm>,
) -> AppResult<StatusCode> {
    let auth = reader(auth)?;
    let ad = found(&state, id).await?;
    let category = form.category.filter(|c| !c.is_empty());
    let category = category.as_deref().unwrap_or("other");
    let comment = form.comment.unwrap_or_default();
    let comment = comment.trim();
    let mut errors = vec![];
    if !ad_reports::CATEGORIES.contains(&category) {
        errors.push(("category", "is not included in the list".into()));
    }
    if comment.chars().count() > ad_reports::COMMENT_LIMIT {
        errors.push((
            "comment",
            format!(
                "is too long (maximum is {} characters)",
                ad_reports::COMMENT_LIMIT
            ),
        ));
    }
    invalid(errors)?;
    ad_reports::file(&state, auth.account_id, &ad, category, comment).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── administration ────────────────────────────────────────────────────────

async fn require_admin(
    state: &AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    scope: &str,
) -> AppResult<AuthenticatedUser> {
    let Some(Extension(auth)) = auth else {
        return Err(AppError::Unauthorized);
    };
    auth.require_scope(scope)?;
    admin::require_permission(state, auth.account_id, admin::perm::MANAGE_SETTINGS).await?;
    Ok(auth)
}

/// What the admin's Ads page is given of an ad.
#[derive(Debug, Serialize)]
pub struct AdminAd {
    #[serde(flatten)]
    pub ad: ads::Entity,
    pub timelines: Vec<String>,
    pub language: Option<String>,
    pub signed_out: bool,
    pub in_timelines: bool,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    pub max_impressions: Option<i64>,
    pub paused: bool,
    pub status: ads::Status,
    /// The last 30 days, and every time it was shown.
    pub totals: Totals,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn admin_entity(state: &AppState, ad: &Ad, totals: Totals) -> AdminAd {
    AdminAd {
        ad: ad.entity(state),
        timelines: ad.timelines.clone(),
        language: ad.language.clone(),
        signed_out: ad.signed_out,
        in_timelines: ad.in_timelines,
        starts_at: ad.starts_at,
        ends_at: ad.ends_at,
        max_impressions: ad.max_impressions,
        paused: ad.paused,
        status: ad.status(totals.shown_ever, Utc::now()),
        totals,
        created_at: ad.created_at,
        updated_at: ad.updated_at,
    }
}

async fn admin_entity_of(state: &AppState, ad: &Ad) -> AppResult<AdminAd> {
    let totals = ads::totals(state, ad.id).await?;
    Ok(admin_entity(state, ad, totals))
}

#[derive(Debug, Serialize)]
pub struct AdminIndex {
    pub settings: ads::Settings,
    pub ads: Vec<AdminAd>,
}

/// GET /api/eunha/v1/admin/ads
async fn admin_index(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<AdminIndex>> {
    require_admin(&state, auth, "admin:read").await?;
    let settings = ads::settings(&state).await;
    let all = ads::all(&state).await?;
    Ok(Json(AdminIndex {
        settings,
        ads: all
            .into_iter()
            .map(|(ad, totals)| admin_entity(&state, &ad, totals))
            .collect(),
    }))
}

/// GET /api/eunha/v1/admin/ads/settings
async fn admin_settings(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<ads::Settings>> {
    require_admin(&state, auth, "admin:read").await?;
    Ok(Json(ads::settings(&state).await))
}

#[derive(Debug, Deserialize)]
pub struct SettingsForm {
    #[serde(default, deserialize_with = "rails::opt_bool")]
    timeline_enabled: Option<bool>,
    #[serde(default, deserialize_with = "rails::opt_int")]
    timeline_first_after: Option<i64>,
    #[serde(default, deserialize_with = "rails::opt_int")]
    timeline_every: Option<i64>,
    #[serde(default, deserialize_with = "rails::opt_bool")]
    sidebar_enabled: Option<bool>,
    #[serde(default, deserialize_with = "rails::opt_strings")]
    exempt_role_ids: Option<Vec<String>>,
}

fn invalid(errors: Vec<(&'static str, String)>) -> AppResult<()> {
    if errors.is_empty() {
        Ok(())
    } else {
        Err(invalid_error(errors))
    }
}

/// Mastodon's `ValidationErrorFormatter` body for `errors`.
fn invalid_error(errors: Vec<(&'static str, String)>) -> AppError {
    let summary = errors
        .iter()
        .map(|(key, message)| format!("{} {message}", humanize(key)))
        .collect::<Vec<_>>()
        .join(", ");
    let mut details = serde_json::Map::new();
    for (key, message) in errors {
        details
            .entry(key)
            .or_insert_with(|| serde_json::Value::Array(vec![]))
            .as_array_mut()
            .expect("an array")
            .push(serde_json::json!({ "error": "ERR_INVALID", "description": message }));
    }
    AppError::Invalid(serde_json::json!({
        "error": format!("Validation failed: {summary}"),
        "details": details,
    }))
}

/// `"link_url"` as Rails' `humanize` writes it: `"Link url"`.
fn humanize(key: &str) -> String {
    let words = key.replace('_', " ");
    let mut chars = words.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// PUT /api/eunha/v1/admin/ads/settings
async fn admin_update_settings(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(form): Params<SettingsForm>,
) -> AppResult<Json<ads::Settings>> {
    require_admin(&state, auth, "admin:write").await?;
    let mut errors = vec![];
    if form
        .timeline_first_after
        .is_some_and(|n| !ads::FIRST_AFTER_RANGE.contains(&n))
    {
        errors.push((
            "timeline_first_after",
            format!(
                "must be between {} and {}",
                ads::FIRST_AFTER_RANGE.start(),
                ads::FIRST_AFTER_RANGE.end()
            ),
        ));
    }
    if form
        .timeline_every
        .is_some_and(|n| !ads::EVERY_RANGE.contains(&n))
    {
        errors.push((
            "timeline_every",
            format!(
                "must be between {} and {}",
                ads::EVERY_RANGE.start(),
                ads::EVERY_RANGE.end()
            ),
        ));
    }
    let role_ids: Option<Vec<i64>> = match &form.exempt_role_ids {
        None => None,
        Some(ids) => {
            let parsed: Result<Vec<i64>, _> = ids
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(str::parse::<i64>)
                .collect();
            match parsed {
                Ok(ids) => Some(ids),
                Err(_) => {
                    errors.push(("exempt_role_ids", "is invalid".into()));
                    None
                }
            }
        }
    };
    invalid(errors)?;

    let mut tx = state.db.begin().await?;
    let save = |e: anyhow::Error| AppError::Internal(e);
    for (key, enabled) in [
        (ads::setting::TIMELINE_ENABLED, form.timeline_enabled),
        (ads::setting::SIDEBAR_ENABLED, form.sidebar_enabled),
    ] {
        if let Some(enabled) = enabled {
            crate::settings::set_in(&mut *tx, key, Yaml::from(enabled))
                .await
                .map_err(save)?;
        }
    }
    if let Some(n) = form.timeline_first_after {
        crate::settings::set_in(&mut *tx, ads::setting::TIMELINE_FIRST_AFTER, Yaml::from(n))
            .await
            .map_err(save)?;
    }
    if let Some(n) = form.timeline_every {
        crate::settings::set_in(&mut *tx, ads::setting::TIMELINE_EVERY, Yaml::from(n))
            .await
            .map_err(save)?;
    }
    if let Some(ids) = role_ids {
        // A list is kept as `1,2`: `settings::set_in` writes a scalar after
        // the document marker, which a block sequence cannot follow.
        let value = Yaml::from(ids.iter().map(i64::to_string).collect::<Vec<_>>().join(","));
        crate::settings::set_in(&mut *tx, ads::setting::EXEMPT_ROLE_IDS, value)
            .await
            .map_err(save)?;
    }
    tx.commit().await?;
    crate::settings::changed(&state).await;
    Ok(Json(ads::settings(&state).await))
}

/// An ad as the New ad and edit forms send it.
#[derive(Debug, Deserialize)]
pub struct AdForm {
    #[serde(default, deserialize_with = "rails::opt_string")]
    advertiser: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    text: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    link_url: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    link_title: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    link_description: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    image_description: Option<String>,
    /// `timeline` or `sidebar`.
    #[serde(default, deserialize_with = "rails::opt_string")]
    placement: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_strings")]
    timelines: Option<Vec<String>>,
    /// An empty one for any language.
    #[serde(default, deserialize_with = "rails::opt_string")]
    language: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_bool")]
    signed_out: Option<bool>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    starts_at: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    ends_at: Option<String>,
    /// Empty for no limit, which only a sidebar ad may have.
    #[serde(default, deserialize_with = "rails::opt_string")]
    daily_per_member: Option<String>,
    /// Empty for no limit.
    #[serde(default, deserialize_with = "rails::opt_string")]
    max_impressions: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_bool")]
    hideable: Option<bool>,
    /// For a sidebar ad alone.
    #[serde(default, deserialize_with = "rails::opt_bool")]
    in_timelines: Option<bool>,
    #[serde(default, deserialize_with = "rails::opt_bool")]
    paused: Option<bool>,
}

/// A time as the form gives it: RFC 3339, or a bare date taken as the start
/// of that day in UTC. Empty is none.
fn parse_time(value: Option<&str>) -> Result<Option<DateTime<Utc>>, ()> {
    let Some(value) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if let Ok(time) = DateTime::parse_from_rfc3339(value) {
        return Ok(Some(time.with_timezone(&Utc)));
    }
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .map(|t| Some(t.and_utc()))
        .ok_or(())
}

impl AdForm {
    /// The fields, over what the ad had when it is an edit; with the
    /// errors the form's own values have.
    fn fields(self, base: Option<&Ad>) -> (Fields, Vec<(&'static str, String)>) {
        let mut errors = vec![];
        let starts_at = match parse_time(self.starts_at.as_deref()) {
            Ok(t) => t,
            Err(()) => {
                errors.push(("starts_at", "is invalid".into()));
                None
            }
        };
        let ends_at = match parse_time(self.ends_at.as_deref()) {
            Ok(t) => t,
            Err(()) => {
                errors.push(("ends_at", "is invalid".into()));
                None
            }
        };
        let max_impressions = match self.max_impressions.as_deref().map(str::trim) {
            None => base.and_then(|b| b.max_impressions),
            Some("") => None,
            Some(n) => match n.replace(',', "").parse::<i64>() {
                Ok(n) => Some(n),
                Err(_) => {
                    errors.push(("max_impressions", "is not a number".into()));
                    None
                }
            },
        };
        let text = |given: Option<String>, had: Option<&String>| {
            given.or_else(|| had.cloned()).unwrap_or_default()
        };
        let placement = self
            .placement
            .or_else(|| base.map(|b| b.placement.clone()))
            .unwrap_or_else(|| ads::TIMELINE.into());
        let daily_per_member = match self.daily_per_member.as_deref().map(str::trim) {
            // Unless told otherwise, a new sidebar ad has no limit, and an ad
            // without one gets the usual limit when it moves to a timeline.
            None => base
                .and_then(|b| b.daily_per_member)
                .or((placement != ads::SIDEBAR).then_some(2)),
            Some("") => None,
            Some(n) => match n.parse::<i32>() {
                Ok(n) => Some(n),
                Err(_) => {
                    errors.push(("daily_per_member", "is not a number".into()));
                    // One error is enough.
                    Some(1)
                }
            },
        };
        let in_timelines = placement == ads::SIDEBAR
            && self
                .in_timelines
                .or(base.map(|b| b.in_timelines))
                .unwrap_or(false);
        let timelines = if placement == ads::SIDEBAR {
            vec![]
        } else {
            self.timelines
                .map(|t| {
                    t.into_iter()
                        .map(|s| s.trim().to_owned())
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .or_else(|| base.map(|b| b.timelines.clone()))
                .unwrap_or_else(|| vec!["home".into(), "local".into()])
        };
        let fields = Fields {
            advertiser: text(self.advertiser, base.map(|b| &b.advertiser)),
            text: text(self.text, base.map(|b| &b.text)),
            link_url: text(self.link_url, base.map(|b| &b.link_url)),
            link_title: text(self.link_title, base.map(|b| &b.link_title)),
            link_description: text(self.link_description, base.map(|b| &b.link_description)),
            image_description: text(self.image_description, base.map(|b| &b.image_description)),
            placement,
            in_timelines,
            timelines,
            language: match self.language {
                Some(l) if l.trim().is_empty() => None,
                Some(l) => Some(l.trim().to_ascii_lowercase()),
                None => base.and_then(|b| b.language.clone()),
            },
            signed_out: self
                .signed_out
                .or(base.map(|b| b.signed_out))
                .unwrap_or(false),
            starts_at: if self.starts_at.is_some() {
                starts_at
            } else {
                base.and_then(|b| b.starts_at)
            },
            ends_at: if self.ends_at.is_some() {
                ends_at
            } else {
                base.and_then(|b| b.ends_at)
            },
            daily_per_member,
            max_impressions,
            hideable: self.hideable.or(base.map(|b| b.hideable)).unwrap_or(true),
            paused: self.paused.or(base.map(|b| b.paused)).unwrap_or(false),
        };
        (fields, errors)
    }
}

/// POST /api/eunha/v1/admin/ads
async fn admin_create(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(form): Params<AdForm>,
) -> AppResult<Json<AdminAd>> {
    require_admin(&state, auth, "admin:write").await?;
    let (fields, mut errors) = form.fields(None);
    errors.extend(fields.errors());
    invalid(errors)?;
    let ad = ads::create(&state, &fields).await?;
    Ok(Json(admin_entity(&state, &ad, Totals::default())))
}

#[derive(Debug, Deserialize)]
pub struct ReportsQuery {
    resolved: Option<bool>,
    ad_id: Option<i64>,
    max_id: Option<i64>,
}

/// GET /api/eunha/v1/admin/ads/reports: the open reports, or with
/// `resolved=true` the others, newest first.
async fn admin_reports(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Query(query): Query<ReportsQuery>,
) -> AppResult<Json<Vec<ad_reports::Entity>>> {
    require_admin(&state, auth, "admin:read").await?;
    let resolved = query.resolved.unwrap_or(false);
    Ok(Json(
        ad_reports::list(&state, resolved, query.ad_id, query.max_id).await?,
    ))
}

/// POST /api/eunha/v1/admin/ads/reports/:id/resolve
async fn admin_resolve_report(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<StatusCode> {
    let auth = require_admin(&state, auth, "admin:write").await?;
    if ad_reports::resolve(&state, id, auth.account_id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound)
    }
}

/// POST /api/eunha/v1/admin/ads/reports/:id/reopen
async fn admin_reopen_report(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<StatusCode> {
    require_admin(&state, auth, "admin:write").await?;
    match ad_reports::reopen(&state, id).await? {
        Reopened::Done => Ok(StatusCode::NO_CONTENT),
        Reopened::Missing => Err(AppError::NotFound),
        Reopened::Superseded => Err(invalid_error(vec![(
            "account",
            "has a newer open report of this ad".into(),
        )])),
    }
}

async fn found(state: &AppState, id: i64) -> AppResult<Ad> {
    ads::find(state, id).await?.ok_or(AppError::NotFound)
}

/// GET /api/eunha/v1/admin/ads/:id
async fn admin_show(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<AdminAd>> {
    require_admin(&state, auth, "admin:read").await?;
    let ad = found(&state, id).await?;
    Ok(Json(admin_entity_of(&state, &ad).await?))
}

/// PUT /api/eunha/v1/admin/ads/:id
async fn admin_update(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
    Params(form): Params<AdForm>,
) -> AppResult<Json<AdminAd>> {
    require_admin(&state, auth, "admin:write").await?;
    let ad = found(&state, id).await?;
    let (fields, mut errors) = form.fields(Some(&ad));
    errors.extend(fields.errors());
    invalid(errors)?;
    let ad = ads::update(&state, id, &fields)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(admin_entity_of(&state, &ad).await?))
}

/// DELETE /api/eunha/v1/admin/ads/:id
async fn admin_destroy(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<StatusCode> {
    require_admin(&state, auth, "admin:write").await?;
    ads::destroy(&state, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn paused(
    state: AppState,
    id: i64,
    auth: Option<Extension<AuthenticatedUser>>,
    paused: bool,
) -> AppResult<Json<AdminAd>> {
    require_admin(&state, auth, "admin:write").await?;
    let ad = ads::set_paused(&state, id, paused)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(admin_entity_of(&state, &ad).await?))
}

/// POST /api/eunha/v1/admin/ads/:id/pause
async fn admin_pause(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<AdminAd>> {
    paused(state, id, auth, true).await
}

/// POST /api/eunha/v1/admin/ads/:id/resume
async fn admin_resume(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<AdminAd>> {
    paused(state, id, auth, false).await
}

/// PUT /api/eunha/v1/admin/ads/:id/image, a multipart form with `image`.
async fn admin_set_image(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
    mut multipart: Multipart,
) -> AppResult<Json<AdminAd>> {
    require_admin(&state, auth, "admin:write").await?;
    let ad = found(&state, id).await?;
    state.growth_limits.require_media()?;
    let mut data: Option<Vec<u8>> = None;
    while let Ok(Some(field)) = multipart.next_field().await {
        if field.name() == Some("image") {
            if let Ok(bytes) = field.bytes().await {
                if !bytes.is_empty() {
                    data = Some(bytes.to_vec());
                }
            }
        }
    }
    let Some(data) = data else {
        return Err(invalid_error(vec![("image", "can't be blank".into())]));
    };
    let rendered = crate::tenants::spawn_cpu(move || ads::render(&data))
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    let rendered = match rendered {
        Ok(rendered) => rendered,
        Err(message) => return Err(invalid_error(vec![("image", message)])),
    };
    let ad = ads::set_image(&state, &ad, rendered).await?;
    Ok(Json(admin_entity_of(&state, &ad).await?))
}

/// DELETE /api/eunha/v1/admin/ads/:id/image
async fn admin_remove_image(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<AdminAd>> {
    require_admin(&state, auth, "admin:write").await?;
    let ad = found(&state, id).await?;
    let ad = ads::remove_image(&state, &ad).await?;
    Ok(Json(admin_entity_of(&state, &ad).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn humanize_reads_as_rails_does() {
        assert_eq!(humanize("link_url"), "Link url");
    }

    #[test]
    fn a_bare_date_is_its_start_in_utc() {
        let time = parse_time(Some("2027-01-15")).unwrap().unwrap();
        assert_eq!(time.to_rfc3339(), "2027-01-15T00:00:00+00:00");
        assert_eq!(parse_time(Some("")), Ok(None));
        assert!(parse_time(Some("soon")).is_err());
    }
}
