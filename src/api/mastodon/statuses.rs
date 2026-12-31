//! Statuses: showing and deleting them, and who may quote them.
//!
//! Mastodon: app/controllers/api/v1/statuses_controller.rb
//! Mastodon: app/controllers/api/v1/statuses/interaction_policies_controller.rb
//! Mastodon: app/services/remove_status_service.rb

use crate::{
    accounts::find::fetch_account,
    db::{
        lookup,
        models::{Account, Status as DbStatus},
    },
    entities::{
        accounts::{batch_account_emojis, batch_account_roles},
        convert::account_from_db,
        statuses::{
            apply_filters, build_viewer_context, fetch_reblog_data, fetch_status_media,
            serialize_status_for_viewer,
        },
        types::{PaginationParams, Status, StatusContext, StatusEdit, StatusSource},
    },
    error::{AppError, AppResult},
    http::extractors::rails,
    http::middleware::{AuthenticatedUser, ResolvedInstance},
    state::AppState,
    statuses::{
        mentions::{
            extract_hashtags, extract_mention_handles, keep_mentions, resolve_mention_accounts,
            store_status_mentions, store_statuses_tags,
        },
        post::{
            blank, prepare_poll_options, status_errors, validate_media, validate_poll_form,
            PollForm, PostStatusForm,
        },
        updates::federate_status_update,
        visibility::{check_status_public, check_status_visible, fetch_status_with_account},
    },
};
use axum::{
    extract::{Extension, FromRequest, Path, Query, RawQuery},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;

pub mod interactions;
pub(crate) mod post;
pub use post::{create, post_status};
pub(crate) mod context;
pub use context::get_status_context;
pub(crate) mod edit;
pub(crate) use edit::status_edits;
pub use edit::{edit_status, get_status_history, get_status_source};
pub(crate) mod quotes;
pub use quotes::{get_status_quotes, revoke_quote};

// ── GET /api/v1/statuses (batch) ──────────────────────────────────────────

pub async fn get_statuses_batch(
    state: AppState,
    RawQuery(qs): RawQuery,
    Query(with_above): Query<crate::entities::posts_above::WithAbove>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Vec<Status>>> {
    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);

    let ids: Vec<i64> = url::form_urlencoded::parse(qs.as_deref().unwrap_or("").as_bytes())
        .filter(|(k, _)| k == "id[]" || k == "id")
        .filter_map(|(_, v)| v.parse::<i64>().ok())
        .collect();

    if ids.len() > 20 {
        return Err(AppError::Unprocessable("Too many IDs requested".into()));
    }

    if ids.is_empty() {
        return Ok(Json(vec![]));
    }

    // `Status.permitted_statuses_from_ids(ids, current_account, stable:
    // true)`: what `StatusFilter` lets the viewer see, in the order asked.
    let visible = crate::statuses::visibility::permitted_statuses(&state, &ids, viewer_id).await?;

    let mut out =
        crate::entities::status_lists::build_status_list_with_filters(&state, visible, viewer_id)
            .await?;
    if with_above.asked() {
        crate::entities::posts_above::attach(&state, &mut out, viewer_id).await?;
    }
    Ok(Json(out))
}

// ── GET /api/v1/statuses/:id ──────────────────────────────────────────────

pub async fn get_status(
    state: AppState,
    Path(id): Path<i64>,
    auth: Option<Extension<AuthenticatedUser>>,
) -> AppResult<Json<Status>> {
    // `Status.find`, under the default scope: a status that was discarded but
    // kept for moderators is not found, as one destroyed is not.
    let (status, account) = fetch_status_with_account(&state, id).await?;

    let viewer_id = auth.as_ref().map(|Extension(a)| a.account_id);

    // Block check: if viewer is not the author and there's a block in either direction, 404.
    if let Some(vid) = viewer_id {
        if vid != status.account_id {
            let blocked = sqlx::query_scalar!(
                r#"SELECT 1 FROM blocks
                   WHERE (account_id = $1 AND target_account_id = $2)
                      OR (account_id = $2 AND target_account_id = $1)"#,
                vid,
                status.account_id
            )
            .fetch_optional(&state.db)
            .await?
            .is_some();
            if blocked {
                return Err(AppError::NotFound);
            }
        }
    }

    match status.visibility {
        crate::db::models::vis::PRIVATE => {
            let is_author = viewer_id == Some(status.account_id);
            let is_follower = if let Some(vid) = viewer_id {
                sqlx::query_scalar!(
                    "SELECT 1 as e FROM follows WHERE account_id = $1 AND target_account_id = $2",
                    vid,
                    status.account_id
                )
                .fetch_optional(&state.db)
                .await?
                .is_some()
            } else {
                false
            };
            // Being mentioned is not enough: followers only.
            if !is_author && !is_follower {
                return Err(AppError::NotFound);
            }
        }
        crate::db::models::vis::DIRECT | crate::db::models::vis::LIMITED
            if viewer_id != Some(status.account_id) =>
        {
            let is_mentioned = if let Some(vid) = viewer_id {
                sqlx::query_scalar!(
                    "SELECT 1 as e FROM mentions WHERE status_id = $1 AND account_id = $2",
                    id,
                    vid,
                )
                .fetch_optional(&state.db)
                .await?
                .is_some()
            } else {
                false
            };
            if !is_mentioned {
                return Err(AppError::NotFound);
            }
        }
        _ => {}
    }

    let media = fetch_status_media(&state, id).await?;
    let reblog = fetch_reblog_data(&state, &status).await?;
    let viewer_ctx = if let Some(Extension(auth)) = auth {
        Some(build_viewer_context(&state, auth.account_id, id).await?)
    } else {
        None
    };
    // `show_application?`: the author's setting, or the author asking.
    let application = crate::entities::statuses::fetch_status_applications(
        &state,
        &[status.id],
        viewer_ctx.as_ref().map(|c| c.account_id),
    )
    .await
    .remove(&status.id);

    let viewer_id = viewer_ctx.as_ref().map(|c| c.account_id);
    let mut s = crate::entities::statuses::build_status_with_app(
        &state,
        &status,
        &account,
        media,
        reblog,
        viewer_ctx,
        application,
    )
    .await?;
    if let Some(viewer_id) = viewer_id {
        apply_filters(&state, viewer_id, &status, &mut s).await;
    }
    Ok(Json(s))
}

// ── DELETE /api/v1/statuses/:id ────────────────────────────────────────────

/// `status`, rendered as `s` for `viewer_id`, as `REST::StatusSerializer`
/// renders it with `source_requested: true`. The option reaches every
/// serializer under it: each post, the boosted and quoted ones included,
/// has its source `text` in place of `content`, and the quote
/// (`REST::BaseQuoteSerializer#quoted_status`) and its post's own
/// (`REST::ShallowQuoteSerializer#quoted_status_id`) show their post even
/// when they are not accepted.
async fn source_requested(
    state: &AppState,
    status: &DbStatus,
    mut s: crate::entities::types::Status,
    viewer_id: i64,
) -> AppResult<serde_json::Value> {
    use crate::entities::statuses::{hydrate_without_quotes, render_quotes, QuoteRendering};
    let rendering = QuoteRendering {
        source_requested: true,
        ..QuoteRendering::STATUS
    };
    let proper = if s.reblog.is_some() {
        s.reblog.as_deref_mut().unwrap()
    } else {
        &mut s
    };
    let proper_id = status.reblog_of_id.unwrap_or(status.id);
    if let Some((_, mut quote)) = render_quotes(state, &[proper_id], Some(viewer_id), rendering)
        .await?
        .remove(&proper_id)
    {
        if let Some(quoted) = quote.quoted_status.as_deref_mut() {
            hydrate_without_quotes(state, vec![quoted], Some(viewer_id)).await;
        }
        proper.quote = Some(quote);
    }

    let mut value = serde_json::to_value(&s).map_err(|e| AppError::Internal(e.into()))?;
    fn ids(value: &serde_json::Value, out: &mut Vec<i64>) {
        out.extend(value["id"].as_str().and_then(|id| id.parse::<i64>().ok()));
        for nested in [&value["reblog"], &value["quote"]["quoted_status"]] {
            if nested.is_object() {
                ids(nested, out);
            }
        }
    }
    let mut status_ids = Vec::new();
    ids(&value, &mut status_ids);
    let texts: std::collections::HashMap<i64, String> =
        sqlx::query_as::<_, (i64, String)>("SELECT id, text FROM statuses WHERE id = ANY($1)")
            .bind(&status_ids)
            .fetch_all(&state.db)
            .await?
            .into_iter()
            .collect();
    fn source(value: &mut serde_json::Value, texts: &std::collections::HashMap<i64, String>) {
        let id = value["id"].as_str().and_then(|id| id.parse::<i64>().ok());
        if let Some(fields) = value.as_object_mut() {
            fields.remove("content");
            let text = id
                .and_then(|id| texts.get(&id))
                .cloned()
                .unwrap_or_default();
            fields.insert("text".to_owned(), serde_json::Value::String(text));
        }
        if value["reblog"].is_object() {
            source(&mut value["reblog"], texts);
        }
        if value["quote"]["quoted_status"].is_object() {
            source(&mut value["quote"]["quoted_status"], texts);
        }
    }
    source(&mut value, &texts);
    Ok(value)
}

#[derive(Debug, Default, Deserialize)]
pub struct DeleteStatusParams {
    #[serde(default)]
    pub delete_media: Option<crate::http::extractors::FlexBool>,
}

/// `Api::V1::StatusesController#destroy`: the status rendered as it was, then
/// discarded with its boosts and unpinned, and removed by
/// `RemovalWorker`, which keeps its media for a redraft unless
/// `delete_media` is given. eunha removes it before answering.
pub async fn delete_status(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(params): crate::http::extractors::Params<DeleteStatusParams>,
) -> AppResult<Json<serde_json::Value>> {
    auth.require_scope("write:statuses")?;
    let (status, _account) = fetch_status_with_account(&state, id).await?;
    // Mastodon scopes to `current_account.statuses.find`, so another user's
    // status is a 404 (not 403) — it also avoids confirming the status exists.
    if status.account_id != auth.account_id {
        return Err(AppError::NotFound);
    }

    // Rendered before `discard_with_reblogs`, for the media's own URLs, for
    // the author asking (`favourited`, `pinned` and the rest), and with
    // `source_requested: true`, which reaches the serializers of what the
    // post carries too: the source `text` in place of `content` on each
    // post, and its quote's post shown whatever the quote's state.
    let s = serialize_status_for_viewer(&state, &status, auth.account_id).await?;
    let s = source_requested(&state, &status, s, auth.account_id).await?;

    crate::statuses::remove::discard_with_reblogs(&state, &status).await?;
    sqlx::query!("DELETE FROM status_pins WHERE status_id = $1", id)
        .execute(&state.db)
        .await?;
    let delete_media = params.delete_media.is_some_and(|b| b.0);
    crate::statuses::remove::call(
        &state,
        id,
        crate::statuses::remove::Options {
            redraft: !delete_media,
            ..Default::default()
        },
    )
    .await?;

    Ok(Json(s))
}

// ── PATCH /api/v1/statuses/:id/interaction_policy ─────────────────────────

#[derive(Debug, serde::Deserialize, Default)]
pub struct InteractionPolicyForm {
    pub quote_approval_policy: Option<String>,
}

/// `Api::V1::Statuses::InteractionPoliciesController#update`.
pub async fn update_interaction_policy(
    state: AppState,
    Path(id): Path<i64>,
    Extension(auth): Extension<AuthenticatedUser>,
    crate::http::extractors::Params(form): crate::http::extractors::Params<InteractionPolicyForm>,
) -> AppResult<Json<Status>> {
    auth.require_scope("write:statuses")?;
    let (status, account) = fetch_status_with_account(&state, id).await?;
    // `set_status`: `authorize @status, :show?` hides what the caller may not
    // see; then `authorize @status, :update?`.
    check_status_visible(&state, &status, auth.account_id).await?;
    if status.account_id != auth.account_id {
        return Err(AppError::Forbidden);
    }
    // `quote_approval_policy`, else the user's default.
    let requested = match form.quote_approval_policy.filter(|p| !p.is_empty()) {
        Some(p) => p,
        None => {
            crate::accounts::preferences::user_defaults(&state, auth.account_id)
                .await
                .quote_policy
        }
    };
    // `raise ActiveRecord::RecordInvalid`, with no record to name.
    let mut policy = crate::db::models::quote_policy::from_api(&requested)
        .ok_or_else(|| AppError::Unprocessable("Record invalid".into()))?;
    // `downgrade_quote_policy`: a local post no one else may see allows no
    // quotes.
    if !matches!(
        status.visibility,
        crate::db::models::vis::PUBLIC | crate::db::models::vis::UNLISTED
    ) {
        policy = 0;
    }
    let changed = policy != status.quote_approval_policy;
    if changed {
        sqlx::query!(
            "UPDATE statuses SET quote_approval_policy = $1, updated_at = now() WHERE id = $2",
            policy,
            id,
        )
        .execute(&state.db)
        .await?;
        // `@status.update!`: its `after_update_commit`s.
        crate::moderation::webhooks::status_updated(&state, id).await;
        crate::fasp::events::status_updated(&state, id).await;
    }
    let status = lookup::status_or_discarded(&state.db, id)
        .await?
        .ok_or(sqlx::Error::RowNotFound)?;
    if changed {
        // `broadcast_updates!`: local timelines, without notifying anyone, and
        // the servers that have it.
        crate::statuses::quotes::distribute_update(&state, id, true).await;
        if let Err(error) = federate_status_update(&state, id, &account, &status).await {
            tracing::warn!(
                status_id = id,
                ?error,
                "could not federate a quote policy change"
            );
        }
    }
    Ok(Json(
        serialize_status_for_viewer(&state, &status, auth.account_id).await?,
    ))
}

#[cfg(test)]
mod inline_quote_tests {
    use crate::statuses::updates::inline_quote_instrument;
    use serde_json::json;

    #[test]
    fn inlines_note_and_merges_context() {
        // A QuoteRequest as ojak-vocab emits it: compound @context declaring the
        // FEP-044f `QuoteRequest` term, with `instrument` as a bare URI.
        let mut request = json!({
            "@context": [
                "https://www.w3.org/ns/activitystreams",
                { "QuoteRequest": "https://w3id.org/fep/044f#QuoteRequest" }
            ],
            "type": "QuoteRequest",
            "id": "https://seoul.earth/users/sohu/quote_requests/1",
            "actor": "https://seoul.earth/users/sohu",
            "object": "https://hackers.pub/ap/notes/abc",
            "instrument": "https://seoul.earth/users/sohu/statuses/1",
        });
        // The context-less Note we inline (as `NoteBundle::note` is built).
        let note = json!({
            "id": "https://seoul.earth/users/sohu/statuses/1",
            "type": "Note",
            "attributedTo": "https://seoul.earth/users/sohu",
            "quote": "https://hackers.pub/ap/notes/abc",
            "quoteUri": "https://hackers.pub/ap/notes/abc",
        });

        inline_quote_instrument(&mut request, note.clone());

        // The instrument is now the embedded Note object, not a URI.
        assert_eq!(request["instrument"], note);
        assert_eq!(
            request["instrument"]["quote"],
            "https://hackers.pub/ap/notes/abc"
        );

        // The request context keeps the QuoteRequest term and gains the Note's
        // JSON-LD terms so the embedded fields resolve.
        let terms = &request["@context"][1];
        assert_eq!(
            terms["QuoteRequest"],
            "https://w3id.org/fep/044f#QuoteRequest"
        );
        assert_eq!(
            terms["quote"],
            json!({ "@id": "https://w3id.org/fep/044f#quote", "@type": "@id" })
        );
        assert_eq!(terms["Hashtag"], "as:Hashtag");
        assert_eq!(terms["sensitive"], "as:sensitive");
    }
}
