//! `Admin::ServerChecksController` and `Admin::IgnoredServerChecksController`:
//! the Server Health page, as an API, each check worded as its page words it;
//! and `Api::V2::Admin::ServerChecksController`, the list as 5.0.0-rc.3 serves
//! it to apps.
//!
//! Mastodon: app/controllers/api/v2/admin/server_checks_controller.rb
//! Mastodon: app/serializers/rest/admin/server_check_serializer.rb
//! Mastodon: app/controllers/admin/server_checks_controller.rb
//! Mastodon: app/controllers/admin/ignored_server_checks_controller.rb
//! Mastodon: app/helpers/admin/server_checks_helper.rb
//! Mastodon: app/policies/admin/server_check_policy.rb
//! Mastodon: app/views/admin/server_checks/index.html.haml

use axum::{
    extract::{Extension, Path},
    Json,
};
use serde::Serialize;
use serde_json::Value;

use crate::{
    error::{AppError, AppResult},
    http::middleware::AuthenticatedUser,
    moderation::role::{self, flag},
    monitoring::server_checks::{self, severity, status, Check},
    state::AppState,
};

#[derive(Debug, Serialize)]
pub struct ServerCheck {
    pub key: &'static str,
    /// `critical`, `warning`, `suggestion`, `error`, `unprocessed`,
    /// `completed` or `ignored`.
    pub category: &'static str,
    pub ignored: bool,
    pub title: &'static str,
    pub lead: Option<String>,
    /// `admin_server_check_setup_path`: a page here, or documentation.
    pub setup_url: Option<&'static str>,
    pub checked_at: Option<String>,
    pub data: Value,
}

/// `admin.server_checks.checks.<key>.<status>.title`.
fn title(key: &str, check_status: i16) -> &'static str {
    match (key, check_status) {
        ("database_schema", status::ERROR) => "There was an error checking the database schema",
        ("database_schema", status::OK) => "There are no database migrations pending",
        ("database_schema", status::PENDING) => "There are pending database migrations",
        ("database_schema", status::RUNNING) => "Your server is checking the database schema",
        ("database_schema", _) => "Your server hasn't checked the database schema yet",
        ("elastic_search", status::ERROR) => {
            "There was an error checking Elasticsearch configuration"
        }
        ("elastic_search", status::OK) => "Elasticsearch is configured without issues",
        ("elastic_search", status::PENDING) => "There are issues with Elasticsearch",
        ("elastic_search", status::RUNNING) => "The server is checking Elasticsearch configuration",
        ("elastic_search", _) => "The server hasn't checked Elasticsearch configuration yet",
        ("media_privacy", status::ERROR) => {
            "There was an error checking your server's media privacy"
        }
        ("media_privacy", status::OK) => "Your server media privacy is secure",
        ("media_privacy", status::PENDING) => "The privacy of your users is at risk",
        ("media_privacy", status::RUNNING) => "The server is checking its privacy status",
        ("media_privacy", _) => "The server hasn't checked its privacy status yet",
        ("rules", status::ERROR) => "There was an error checking your server rules",
        ("rules", status::OK) => "Your server rules are set",
        ("rules", status::PENDING) => "Set up server rules",
        ("rules", status::RUNNING) => "The server is checking your rules",
        ("rules", _) => "The server hasn't checked if there are any rules yet",
        ("sidekiq_process", status::ERROR) => "There was an error checking the job queues",
        ("sidekiq_process", status::OK) => "The job queues are being worked",
        ("sidekiq_process", status::PENDING) => "Please review your job workers",
        ("sidekiq_process", status::RUNNING) => "The server is checking the job queues",
        ("sidekiq_process", _) => "The server hasn't checked the job queues yet",
        ("software_version", status::ERROR) => "There was an error checking for software updates",
        ("software_version", status::OK) => "Your instance is up to date",
        ("software_version", status::PENDING) => "Update your instance",
        ("software_version", status::RUNNING) => {
            "The server is checking if there is any software update pending"
        }
        _ => "The server hasn't checked software updates yet",
    }
}

fn data_str<'a>(data: &'a Value, key: &str) -> &'a str {
    data[key].as_str().unwrap_or_default()
}

/// `admin_server_check_lead`, with the commands eunha's own.
fn lead(check: &Check) -> Option<String> {
    if check.status == status::ERROR {
        return Some(data_str(&check.data, "error").to_owned());
    }
    if check.status != status::PENDING {
        return None;
    }
    let data = &check.data;
    let text = match (check.key, data_str(data, "reason")) {
        ("database_schema", _) => {
            "Please run them to ensure the application behaves as expected".to_owned()
        }
        ("rules", _) => {
            "Your server has no published rules. Clear rules help moderation and set expectations"
                .to_owned()
        }
        ("sidekiq_process", _) => format!(
            "Jobs have been waiting in the {} queue(s) with nothing working them",
            data_str(data, "missing_queues_str")
        ),
        ("media_privacy", _) => "Your object storage is misconfigured".to_owned(),
        ("software_version", "urgent") => {
            "A critical update is available, please update as quickly as possible".to_owned()
        }
        ("software_version", "patch") => "There is a bugfix update available".to_owned(),
        ("software_version", _) => "There is a new version available".to_owned(),
        (_, "analysis_index_mismatch") => format!(
            "Elasticsearch index analyzer settings are outdated. Please run eunha search deploy --only-mapping --only {}",
            data_str(data, "mismatched_specifications_indexes_str")
        ),
        (_, "cluster_health_red") => {
            "Elasticsearch cluster is unhealthy (red status), search features are unavailable"
                .to_owned()
        }
        (_, "cluster_health_yellow") => {
            "Elasticsearch cluster is unhealthy (yellow status), you may want to investigate the reason"
                .to_owned()
        }
        (_, "index_mismatch") => format!(
            "Elasticsearch index mappings are outdated. Please run eunha search deploy --only {}",
            data_str(data, "mismatched_indexes_str")
        ),
        (_, "preset") => {
            "Your Elasticsearch cluster has more than one node, but Eunha is not configured to use them"
                .to_owned()
        }
        (_, "preset_single_node") => {
            "Your Elasticsearch cluster has only one node, the preset should be set to single_node_cluster"
                .to_owned()
        }
        (_, "version_check") => format!(
            "Elasticsearch {} is running while {} is required",
            data_str(data, "running_version"),
            data_str(data, "required_version")
        ),
        _ => "Could not connect to Elasticsearch. Please check that it is running, or disable full-text search"
            .to_owned(),
    };
    Some(text)
}

/// `admin_server_check_setup_path`.
fn setup_url(check: &Check) -> Option<&'static str> {
    match check.key {
        "rules" => Some("/admin/rules"),
        "software_version" => Some("/admin/software_updates"),
        "media_privacy" => Some("https://docs.joinmastodon.org/admin/optional/object-storage/#S3"),
        "elastic_search"
            if matches!(
                data_str(&check.data, "reason"),
                "preset_single_node" | "preset"
            ) =>
        {
            Some("https://docs.joinmastodon.org/admin/elasticsearch/#scaling")
        }
        _ => None,
    }
}

/// `admin_server_check_setup_url`: [`setup_url`], with a page here made
/// absolute on the web domain.
fn absolute_setup_url(check: &Check, web_domain: &str) -> Option<String> {
    setup_url(check).map(|url| {
        if url.starts_with('/') {
            format!("https://{web_domain}{url}")
        } else {
            url.to_owned()
        }
    })
}

/// `Admin::ServerCheck#status`'s enum name.
fn status_name(check_status: i16) -> &'static str {
    match check_status {
        status::RUNNING => "running",
        status::OK => "ok",
        status::PENDING => "pending",
        status::ERROR => "error",
        _ => "unprocessed",
    }
}

/// `Admin::ServerCheck#severity`'s enum name.
fn severity_name(check_severity: i16) -> &'static str {
    match check_severity {
        severity::CRITICAL => "critical",
        severity::WARNING => "warning",
        _ => "suggestion",
    }
}

/// `REST::Admin::ServerCheckSerializer`.
#[derive(Debug, Serialize)]
pub struct ServerCheckV2 {
    pub key: &'static str,
    pub status: &'static str,
    pub ignored: bool,
    pub severity: &'static str,
    pub category: &'static str,
    pub checked_at: Option<String>,
    pub title: &'static str,
    /// `admin_server_check_lead`: why a pending check wants attention, or what
    /// went wrong in one that failed.
    pub explanation: Option<String>,
    pub setup_url: Option<String>,
}

fn api_time(check: &Check) -> Option<String> {
    check
        .checked_at
        .map(|at| at.and_utc().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
}

/// The checks the acting user may see, as `Admin::ServerCheck.checks_for`
/// prepares them, behind `Admin::ServerCheckPolicy#index?`.
async fn visible_checks(state: &AppState, auth: &AuthenticatedUser) -> AppResult<Vec<Check>> {
    // A hosted instance's server is its host's to watch: the page is not
    // there, which is how the web client knows to leave it out.
    if state.instance.hosted {
        return Err(AppError::NotFound);
    }
    auth.require_scope("admin:read")?;
    let acting = role::acting(&state.db, auth.account_id).await?;
    role::authorize(acting.can(&[flag::VIEW_DASHBOARD]))?;
    server_checks::checks_for(state, &acting)
        .await
        .map_err(AppError::Internal)
}

/// `GET /api/v2/admin/server_checks`.
pub async fn list_server_checks_v2(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<ServerCheckV2>>> {
    let checks = visible_checks(&state, &auth).await?;
    let web_domain = state.instance.web_domain();
    Ok(Json(
        checks
            .iter()
            .map(|check| ServerCheckV2 {
                key: check.key,
                status: status_name(check.status),
                ignored: check.ignored,
                severity: severity_name(check.severity),
                category: check.category(),
                checked_at: api_time(check),
                title: title(check.key, check.status),
                explanation: lead(check),
                setup_url: absolute_setup_url(check, web_domain),
            })
            .collect(),
    ))
}

/// `GET /api/v1/admin/server_checks`.
pub async fn list_server_checks(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
) -> AppResult<Json<Vec<ServerCheck>>> {
    let checks = visible_checks(&state, &auth).await?;
    Ok(Json(
        checks
            .iter()
            .map(|check| ServerCheck {
                key: check.key,
                category: check.category(),
                ignored: check.ignored,
                title: title(check.key, check.status),
                lead: lead(check),
                setup_url: setup_url(check),
                checked_at: api_time(check),
                data: check.data.clone(),
            })
            .collect(),
    ))
}

async fn set_ignored(
    state: AppState,
    auth: AuthenticatedUser,
    key: String,
    ignored: bool,
) -> AppResult<Json<Value>> {
    if state.instance.hosted {
        return Err(AppError::NotFound);
    }
    auth.require_scope("admin:write")?;
    let acting = role::acting(&state.db, auth.account_id).await?;
    role::authorize(server_checks::authorized(&key, &acting))?;
    server_checks::set_ignored(&state, &key, ignored)
        .await
        .map_err(AppError::Internal)?;
    Ok(Json(serde_json::json!({})))
}

/// `POST /api/v1/admin/server_checks/:key/ignore`.
pub async fn ignore_server_check(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(key): Path<String>,
) -> AppResult<Json<Value>> {
    set_ignored(state, auth, key, true).await
}

/// `DELETE /api/v1/admin/server_checks/:key/ignore`.
pub async fn restore_server_check(
    state: AppState,
    Extension(auth): Extension<AuthenticatedUser>,
    Path(key): Path<String>,
) -> AppResult<Json<Value>> {
    set_ignored(state, auth, key, false).await
}
