//! `POST /api/eunha/v1/accounts/:id/translate`: an account's bio in the
//! reader's language. Mastodon translates posts only.
//!
//! Mastodon: none

use axum::{
    extract::Path,
    http::HeaderMap,
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};

use crate::{
    api::{
        eunha::two_factor::signed_in,
        mastodon::{
            accounts::{find_visible_account, render_account},
            extractors::Params,
            translations::{requested_locale, translate_error, TranslateParams},
        },
    },
    error::{AppError, AppResult},
    middleware::AuthenticatedUser,
    state::AppState,
    translation::{self, Source},
};

pub fn routes() -> Router {
    Router::new().route("/api/eunha/v1/accounts/{id}/translate", post(create))
}

/// The bio as a post's translation has its content, chosen a target, cached
/// and refused as that is (`crate::translation`).
pub async fn create(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Params(params): Params<TranslateParams>,
) -> AppResult<Response> {
    let (_, user_id) = signed_in(auth, "read:accounts")?;
    let account = find_visible_account(&state, id).await?;
    let api = render_account(&state, &account).await;
    // Nothing written, or a suspended account's, which is blanked.
    if api.note.trim().is_empty() {
        return Err(AppError::NotFound);
    }
    let shortcodes: Vec<String> = api.emojis.iter().map(|e| e.shortcode.clone()).collect();
    let texts = [(
        Source::Content,
        translation::wrap_emoji_shortcodes(&api.note, &shortcodes),
    )];
    let target = requested_locale(&state, Some(user_id), &headers, params.lang()).await?;
    let translated = match translation::translate_status(&state, &texts, true, &target).await {
        Ok(translated) => translated,
        Err(e) => return Ok(translate_error(e)),
    };
    Ok(Json(serde_json::json!({
        "detected_source_language": translated.detected_source_language,
        "language": translated.language,
        "provider": translated.provider,
        "content": translated.content,
    }))
    .into_response())
}
