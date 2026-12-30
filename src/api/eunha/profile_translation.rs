//! `POST /api/eunha/v1/accounts/:id/translate`: an account's bio and
//! profile fields in the reader's language. Mastodon translates posts only.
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
    accounts::find::find_visible_account,
    api::{
        eunha::two_factor::signed_in,
        mastodon::translations::{requested_locale, translate_error, TranslateParams},
    },
    entities::accounts::render_account,
    error::{AppError, AppResult},
    http::extractors::Params,
    http::middleware::AuthenticatedUser,
    i18n::{
        language_detection,
        translation::{self, Source},
    },
    state::AppState,
};

pub fn routes() -> Router {
    Router::new().route("/api/eunha/v1/accounts/{id}/translate", post(create))
}

/// The bio and every field, as they were where there was nothing to translate.
/// A target is chosen, and the answer cached or refused, as for a post (`crate::i18n::translation`).
pub async fn create(
    state: AppState,
    auth: Option<Extension<AuthenticatedUser>>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Params(params): Params<TranslateParams>,
) -> AppResult<Response> {
    let (account_id, user_id) = signed_in(auth, "read:accounts")?;
    let account = find_visible_account(&state, id).await?;
    let api = render_account(&state, &account).await;
    let shortcodes: Vec<String> = api.emojis.iter().map(|e| e.shortcode.clone()).collect();
    let mut texts = Vec::new();
    // A link or a handle is the same in any language, and is not paid for.
    let mut add = |source: Source, html: &str| {
        if language_detection::has_prose(html) {
            texts.push((
                source,
                translation::wrap_emoji_shortcodes(html, &shortcodes),
            ));
        }
    };
    add(Source::Content, &api.note);
    for (index, field) in api.fields.iter().enumerate() {
        add(
            Source::FieldName(index),
            &translation::html_escape(&field.name),
        );
        add(Source::FieldValue(index), &field.value);
    }
    // Nothing written, or a suspended account's profile, which is blanked.
    if texts.is_empty() {
        return Err(AppError::NotFound);
    }
    let target = requested_locale(&state, Some(user_id), &headers, params.lang()).await?;
    let translated = match translation::translate_status(
        &state,
        &texts,
        true,
        &target,
        account_id,
        Some(user_id),
    )
    .await
    {
        Ok(translated) => translated,
        Err(e) => return Ok(translate_error(&state, e)),
    };
    let content = if translated.content.is_empty() {
        api.note
    } else {
        translated.content
    };
    let fields: Vec<_> = api
        .fields
        .into_iter()
        .enumerate()
        .map(|(index, field)| {
            serde_json::json!({
                "name": translated.field_names.get(&index).unwrap_or(&field.name),
                "value": translated.field_values.get(&index).unwrap_or(&field.value),
            })
        })
        .collect();
    Ok(Json(serde_json::json!({
        "detected_source_language": translated.detected_source_language,
        "language": translated.language,
        "provider": translated.provider,
        "content": content,
        "fields": fields,
    }))
    .into_response())
}
