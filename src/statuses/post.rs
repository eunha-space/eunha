//! Writing a post: checking what was sent, storing it, and sending it out.
//!
//! Mastodon: app/services/post_status_service.rb

use crate::{
    db::models::{quote_policy::ForAccount, Account, Status as DbStatus},
    error::{AppError, AppResult},
    http::extractors::rails,
    push,
    state::AppState,
    statuses::{
        mentions::{
            extract_hashtags, extract_mention_handles, keep_mentions, resolve_mention_accounts,
            store_status_mentions, store_statuses_tags,
        },
        updates::inline_quote_instrument,
    },
};
use serde::Deserialize;

#[derive(Debug, Deserialize, Default)]
pub struct PollForm {
    #[serde(default, deserialize_with = "rails::strings")]
    pub options: Vec<String>,
    #[serde(default, deserialize_with = "rails::opt_int")]
    pub expires_in: Option<i64>,
    #[serde(default, deserialize_with = "rails::opt_bool")]
    pub multiple: Option<bool>,
    #[serde(default, deserialize_with = "rails::opt_bool")]
    pub hide_totals: Option<bool>,
}

/// Maximum media attachments per status (Mastodon `Status::MEDIA_ATTACHMENTS_LIMIT`).
pub(crate) const MEDIA_ATTACHMENTS_LIMIT: usize = 4;

/// Poll limits, matching Mastodon's `PollOptionsValidator` /
/// `PollExpirationValidator`.
pub(crate) const POLL_MAX_OPTIONS: usize = 4;

pub(crate) const POLL_MAX_OPTION_CHARS: usize = 50;

pub(crate) const POLL_MIN_EXPIRATION: i64 = 5 * 60; // 5 minutes

pub(crate) const POLL_MAX_EXPIRATION: i64 = 2_629_746; // ActiveSupport `1.month`

/// Ruby's `String#blank?`: empty, or nothing but whitespace.
pub fn blank(s: &str) -> bool {
    s.chars().all(char::is_whitespace)
}

/// `Poll#prepare_options`: `options.map(&:strip).compact_blank`, run before
/// a local poll is validated and saved. (`strip` takes off ASCII whitespace
/// and NUL; `compact_blank` drops any option then blank.)
pub fn prepare_poll_options(options: &[String]) -> Vec<String> {
    options
        .iter()
        .map(|o| crate::ruby::strip(o).to_owned())
        .filter(|o| !blank(o))
        .collect()
}

/// The errors a local `Poll` with these options and `expires_in` fails
/// validation with, in the order Rails adds them: `options` and `expires_at`
/// present, `PollOptionsValidator`, `PollExpirationValidator`. `nested` names
/// the attributes as a status's `poll_attributes` do (`Poll options`), for a
/// poll saved with its status; otherwise as the poll's own (`Options`).
pub(crate) fn poll_errors(
    options: &[String],
    expires_in: Option<i64>,
    nested: bool,
) -> Vec<String> {
    use unicode_segmentation::UnicodeSegmentation;

    let (opts, expires) = if nested {
        ("Poll options", "Poll expires at")
    } else {
        ("Options", "Expires at")
    };
    let mut errors = Vec::new();
    if options.is_empty() {
        errors.push(format!("{opts} can't be blank"));
    }
    if expires_in.is_none() {
        errors.push(format!("{expires} can't be blank"));
    }
    if options.len() <= 1 {
        errors.push(format!("{opts} must have more than one item"));
    }
    if options.len() > POLL_MAX_OPTIONS {
        errors.push(format!(
            "{opts} can't contain more than {POLL_MAX_OPTIONS} items"
        ));
    }
    if options
        .iter()
        .any(|o| o.graphemes(true).count() > POLL_MAX_OPTION_CHARS)
    {
        errors.push(format!(
            "{opts} cannot be longer than {POLL_MAX_OPTION_CHARS} characters each"
        ));
    }
    let mut seen = std::collections::HashSet::new();
    if !options.iter().all(|o| seen.insert(o)) {
        errors.push(format!("{opts} contain duplicate items"));
    }
    match expires_in {
        Some(secs) if secs > POLL_MAX_EXPIRATION => {
            errors.push(format!("{expires} is too far into the future"));
        }
        Some(secs) if secs < POLL_MIN_EXPIRATION => {
            errors.push(format!("{expires} is too soon"));
        }
        _ => {}
    }
    errors
}

/// `poll.save!` for a poll an edit gives: its options prepared, then
/// validated as the poll's own, `Validation failed: …` when it is not valid.
pub(crate) fn validate_poll_form(poll: &PollForm) -> AppResult<Vec<String>> {
    let options = prepare_poll_options(&poll.options);
    let errors = poll_errors(&options, poll.expires_in, false);
    if errors.is_empty() {
        Ok(options)
    } else {
        Err(AppError::Unprocessable(format!(
            "Validation failed: {}",
            errors.join(", ")
        )))
    }
}

/// The errors a local post fails `Status`'s validations with, in the order
/// Rails adds them: `text` present unless the post has media, is a boost or
/// quotes (`blank?`, so whitespace is no text, and a poll does not count),
/// `StatusLengthValidator`, `DisallowedHashtagsValidator`, then, for a post
/// saved with its poll, the poll's own (`poll_attributes`).
pub async fn status_errors(
    state: &AppState,
    text: &str,
    spoiler_text: &str,
    exempt_from_text: bool,
    poll: Option<(&[String], Option<i64>)>,
) -> AppResult<Vec<String>> {
    let mut errors = Vec::new();
    if !exempt_from_text && blank(text) {
        errors.push("Text can't be blank".to_owned());
    }
    if crate::entities::formatting::countable_length(text, spoiler_text) > 500 {
        errors.push("Text character limit of 500 exceeded".to_owned());
    }
    // `Tag.matching_name(Extractor.extract_hashtags(text)).reject(&:usable?)`.
    let names: Vec<String> = extract_hashtags(text)
        .iter()
        .map(|tag| crate::search::tags::normalize(tag))
        .filter(|name| !name.is_empty())
        .collect();
    if !names.is_empty() {
        let disallowed: Vec<String> = sqlx::query_scalar!(
            "SELECT name FROM tags WHERE lower(name) = ANY($1) AND usable = false ORDER BY id",
            &names,
        )
        .fetch_all(&state.db)
        .await?;
        match disallowed.len() {
            0 => {}
            1 => errors.push(format!(
                "Text contained a disallowed hashtag: {}",
                disallowed[0]
            )),
            _ => errors.push(format!(
                "Text contained the disallowed hashtags: {}",
                disallowed.join(", ")
            )),
        }
    }
    if let Some((options, expires_in)) = poll {
        errors.extend(poll_errors(options, expires_in, true));
    }
    Ok(errors)
}

#[derive(Debug, Deserialize, Default)]
pub struct PostStatusForm {
    #[serde(default, deserialize_with = "rails::opt_string")]
    pub status: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_present")]
    pub in_reply_to_id: Option<String>,
    #[serde(alias = "quote_id", default, deserialize_with = "rails::opt_present")]
    pub quoted_status_id: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_present")]
    pub quote_approval_policy: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_present")]
    pub spoiler_text: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_bool")]
    pub sensitive: Option<bool>,
    #[serde(default, deserialize_with = "rails::opt_present")]
    pub language: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_string")]
    pub visibility: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_present_strings")]
    pub media_ids: Option<Vec<String>>,
    #[serde(default, deserialize_with = "poll_form")]
    pub poll: Option<PollForm>,
    #[serde(default, deserialize_with = "rails::opt_present")]
    pub scheduled_at: Option<String>,
    #[serde(default, deserialize_with = "rails::opt_strings")]
    pub allowed_mentions: Option<Vec<String>>,
    /// Eunha's own: the ids of the accounts the post may mention. A handle of
    /// anyone else in the text is only text (see [`keep_mentions`]).
    #[serde(default, deserialize_with = "rails::opt_strings")]
    pub only_mention: Option<Vec<String>>,
    /// Eunha's own: what a direct message renames its group chat to for
    /// everyone in it, which its text has to say (`crate::statuses::chat_names`).
    #[serde(default, deserialize_with = "rails::opt_present")]
    pub chat_name: Option<String>,
    /// Whom a message sent to a chat reaches, besides its author: every one of
    /// them, or it is refused. Never a parameter of a post, whose recipients
    /// are those its text names (`crate::api::eunha::chats`).
    #[serde(skip)]
    pub to: Option<Vec<i64>>,
}

/// Why [`process_status`] posted nothing.
pub enum PostError {
    App(AppError),
    /// `UnexpectedMentionsError`: the body of the 422 it is answered with.
    UnexpectedMentions(serde_json::Value),
}

impl<E: Into<AppError>> From<E> for PostError {
    fn from(e: E) -> Self {
        Self::App(e.into())
    }
}

/// A post as `PostStatusService#call` is given it, once the controller has
/// looked up what it names.
pub struct Posting<'a> {
    pub account: &'a Account,
    pub application_id: Option<i64>,
    pub form: &'a PostStatusForm,
    /// `validate_media!`'s, in the order asked for.
    pub media_ids: Vec<i64>,
    /// The post quoted (`options[:quoted_status]`).
    pub quoted: Option<DbStatus>,
    /// `options[:quote_approval_policy]`, as the controller made it.
    pub quote_policy: i32,
    /// The id the status is given, so that a caller can tell whether a
    /// failure came before it was written or after.
    pub status_id: i64,
}

/// Refuses a message that would not reach all of `to`, before it is written: a
/// handle that names nobody, or somebody the author blocks, is otherwise left
/// out of a post without a word, and the others alone would be sent it.
async fn check_reaches(
    state: &AppState,
    author: i64,
    to: &[i64],
    mentioned: &[(String, Account)],
) -> AppResult<()> {
    let named = to
        .iter()
        .all(|id| mentioned.iter().any(|(_, account)| account.id == *id));
    let blocks: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM blocks
                        WHERE account_id = $1 AND target_account_id = ANY($2))
             OR EXISTS (SELECT 1 FROM account_domain_blocks d
                        JOIN accounts a ON a.domain = d.domain
                        WHERE d.account_id = $1 AND a.id = ANY($2))",
    )
    .bind(author)
    .bind(to)
    .fetch_one(&state.db)
    .await?;
    if named && !blocks {
        return Ok(());
    }
    Err(AppError::Unprocessable(
        "This message cannot reach everyone in the chat".into(),
    ))
}

/// What a post with `chat_name` renames its chat to: a direct message to two or
/// more others, whose text has the name, so that everyone in the chat is told
/// who renamed it, whatever software they read it with.
fn new_chat_name(
    name: &str,
    visibility: &str,
    text: &str,
    author: &Account,
    mentioned: &[(String, Account)],
) -> AppResult<String> {
    use crate::statuses::chat_names;

    let name = chat_names::clean(name);
    let others: std::collections::HashSet<i64> = mentioned
        .iter()
        .map(|(_, account)| account.id)
        .filter(|&id| id != author.id)
        .collect();
    let error = if visibility != "direct" || others.len() < 2 {
        "Only a chat with two or more other people has a name".to_owned()
    } else if name.is_empty() {
        "Name can't be blank".to_owned()
    } else if name.chars().count() > chat_names::MAX_LENGTH {
        chat_names::too_long()
    } else if !chat_names::says(text, &name) {
        "The message has to say what it renames the chat to".to_owned()
    } else {
        return Ok(name);
    };
    Err(AppError::Unprocessable(error))
}

/// `PostStatusService#process_status!` and `postprocess_status!`: the
/// status written, tagged, distributed and federated. Nothing is written
/// before every check has passed.
pub async fn process_status(state: &AppState, posting: Posting<'_>) -> Result<DbStatus, PostError> {
    let Posting {
        account,
        application_id,
        form,
        media_ids: parsed_media_ids,
        quoted,
        quote_policy,
        status_id,
    } = posting;
    let state = state.clone();
    let (text, spoiler_text) = promote_spoiler_text(form, quoted.is_some());
    // `@options[:spoiler_text].present?`, as it was before any promotion.
    let spoiler_was_present = form.spoiler_text.as_deref().is_some_and(|s| !blank(s));
    // `poll_attributes`, its options as `Poll#prepare_options` leaves them.
    let poll_options = form
        .poll
        .as_ref()
        .map(|p| (prepare_poll_options(&p.options), p.expires_in));

    // Reject an unrecognized visibility rather than silently coercing it (the
    // fallback maps unknown strings to `direct`, which would turn a typo into a
    // DM). Mastodon only accepts these client-settable visibilities.
    if let Some(v) = form.visibility.as_deref() {
        if !matches!(v, "public" | "unlisted" | "private" | "direct") {
            return Err(AppError::Unprocessable(format!(
                "Validation failed: Visibility is not included in the list: {v}"
            ))
            .into());
        }
    }

    crate::accounts::protected::check(&state.db, account.id, form.visibility.as_deref()).await?;

    // Fall back to the user's stored posting defaults when the form omits them.
    let defaults = crate::accounts::preferences::user_defaults(&state, account.id).await;
    let mut visibility = form
        .visibility
        .as_deref()
        .map(str::to_owned)
        .unwrap_or(defaults.privacy);
    // A silenced account cannot post publicly: Mastodon downgrades public to
    // unlisted so the post stays out of public and federated timelines.
    if visibility == "public" && account.silenced_at.is_some() {
        visibility = "unlisted".to_string();
    }
    // Mastodon forces sensitive when a content warning is present
    // (PostStatusService: `sensitive || spoiler_text.present?`).
    let sensitive = form.sensitive.unwrap_or(defaults.sensitive) || spoiler_was_present;
    // Mastodon's `valid_locale_cascade(options[:language], user's preferred
    // posting language, I18n.default_locale)` — a status always ends up with a
    // language, so a client offering a translation or filtering by one has
    // something to read. eunha stopped at the user's setting and left it null.
    let language = crate::i18n::languages::valid_locale_cascade(&[
        form.language.as_deref(),
        defaults.language.as_deref(),
        Some(state.instance.default_locale()),
    ]);
    let in_reply_to_id = form
        .in_reply_to_id
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());

    // The thread (`Status#thread`, a boost's original in its place) and
    // `carried_over_reply_to_account_id`.
    let (in_reply_to_id, in_reply_to_account_id) = if let Some(parent_id) = in_reply_to_id {
        let Some(thread) = crate::statuses::conversation::thread(&state.db, parent_id).await?
        else {
            return Err(AppError::Unprocessable("in_reply_to_id does not exist".into()).into());
        };
        (Some(thread.id), thread.reply_to_account_id(account.id))
    } else {
        (None, None)
    };

    // Quoting a followers-only post forces the quote down to followers-only,
    // so the quoted content is never exposed to a wider audience than the
    // original (Mastodon PostStatusService#preprocess_attributes).
    let quoted_author_id = quoted.as_ref().map(|q| q.account_id);
    let quote_of_id = quoted.as_ref().map(|q| q.id);
    if quoted
        .as_ref()
        .is_some_and(|q| q.visibility == crate::db::models::vis::PRIVATE)
        && matches!(visibility.as_str(), "public" | "unlisted")
    {
        visibility = "private".to_string();
    }

    let hashtags = extract_hashtags(&text);
    let mention_handles = extract_mention_handles(&text);
    let mut resolved =
        resolve_mention_accounts(&state, &mention_handles, &state.instance.local_domain).await;
    keep_mentions(&mut resolved, form.only_mention.as_deref());
    if let Some(to) = &form.to {
        check_reaches(&state, account.id, to, &resolved).await?;
    }

    // Safeguard: if the caller passed allowed_mentions, reject the post if any resolved
    // mentions are not in that list (mirrors Mastodon's PostStatusService#safeguard_mentions!).
    if let Some(ref allowed_ids) = form.allowed_mentions {
        let unexpected: Vec<serde_json::Value> = resolved
            .iter()
            .filter(|(_, acct)| !allowed_ids.iter().any(|aid| aid == &acct.id.to_string()))
            .map(|(_, acct)| serde_json::json!({ "id": acct.id.to_string(), "acct": acct.acct() }))
            .collect();
        if !unexpected.is_empty() {
            let body = serde_json::json!({
                "error": "These accounts will be mentioned, but you did not explicitly select them",
                "unexpected_accounts": unexpected,
            });
            return Err(PostError::UnexpectedMentions(body));
        }
    }

    let chat_name = match form.chat_name.as_deref() {
        Some(name) => Some(new_chat_name(name, &visibility, &text, account, &resolved)?),
        None => None,
    };

    // Mastodon safeguard_private_mention_quote!, after safeguard_mentions!: a
    // direct post that quotes someone else's status must mention that author,
    // otherwise they would be quoted into a conversation they cannot see.
    if visibility == "direct" {
        if let Some(qauthor) = quoted_author_id {
            if qauthor != account.id && !resolved.iter().any(|(_, a)| a.id == qauthor) {
                return Err(AppError::Unprocessable(
                    "Validation failed: Cannot quote a non-mentioned user in a Private Mention post."
                        .into(),
                ).into());
            }
        }
    }

    // `attach_quote!`'s `Quote.create`, which `Quote#validate_visibility`
    // refuses for someone else's post that is not public or unlisted. The
    // quote is not saved, so neither is the status it would have saved
    // first, and `ensure_quoted_access` raises `RecordNotSaved` creating a
    // mention on it: a 500 upstream, a 422 here.
    if quoted.as_ref().is_some_and(|q| {
        q.account_id != account.id
            && !matches!(
                q.visibility,
                crate::db::models::vis::PUBLIC | crate::db::models::vis::UNLISTED
            )
    }) {
        return Err(AppError::Unprocessable(
            "Validation failed: Quoted status is not visible to everyone".into(),
        )
        .into());
    }

    // `@status.save!`: `Status`'s validations, the poll's with them.
    let errors = status_errors(
        &state,
        &text,
        &spoiler_text,
        !parsed_media_ids.is_empty() || quoted.is_some(),
        poll_options
            .as_ref()
            .map(|(options, expires_in)| (options.as_slice(), *expires_in)),
    )
    .await?;
    if !errors.is_empty() {
        return Err(
            AppError::Unprocessable(format!("Validation failed: {}", errors.join(", "))).into(),
        );
    }

    let uri = crate::federation::tag::status_uri(
        state.instance.web_domain(),
        account.id,
        account.id_scheme,
        &account.username,
        status_id,
    );
    // Human permalink — always the /@username form, independent of id_scheme.
    let human_url = format!(
        "https://{}/@{}/{}",
        state.instance.web_domain(),
        account.username,
        status_id
    );

    let is_reply = in_reply_to_id.is_some();
    let visibility_int = crate::db::models::vis::from_str(&visibility);
    // `downgrade_quote_policy` for a post only some may see.
    let quote_policy_int = if matches!(
        visibility_int,
        crate::db::models::vis::PUBLIC | crate::db::models::vis::UNLISTED
    ) {
        quote_policy
    } else {
        0
    };
    crate::http::rate_limit::record(&state, account.id, crate::http::rate_limit::STATUSES).await?;
    let status = sqlx::query_as!(
        DbStatus,
        r#"INSERT INTO statuses
             (id, account_id, application_id, text, spoiler_text, visibility,
              language, sensitive, in_reply_to_id, in_reply_to_account_id, reply, uri, url,
              quote_approval_policy, ordered_media_attachment_ids, local, created_at, updated_at)
           VALUES ($1,$2,$10,$3,$4,$5,$6,$7,$8,$9,$12,$11,$14,$13,$15, true, now(), now())
           RETURNING
             id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
             sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
             account_id, application_id, in_reply_to_account_id, poll_id, deleted_at, edited_at,
             trendable, ordered_media_attachment_ids, fetched_replies_at, quote_approval_policy
         "#,
        status_id,
        account.id,
        text,
        spoiler_text,
        visibility_int,
        language,
        sensitive,
        in_reply_to_id,
        in_reply_to_account_id,
        application_id,
        uri,
        is_reply,
        quote_policy_int,
        human_url,
        &parsed_media_ids,
    )
    .fetch_one(&state.db)
    .await?;

    // `attach_quote!`: `Quote.create(quoted_status:, status:)`, accepted at
    // once when the quoted post is ours (the policy was checked above); a
    // remote author is asked (`QuoteRequestWorker`, below), and the request
    // is named under the quoter (`Quote#set_activity_uri`).
    //
    // No approval is needed to show a quote of a public post
    // (`crate::statuses::quotes::shown_unapproved`). A remote author is asked only for
    // Mastodon's readers, who are shown no quote without a stamp; not when
    // their policy has already answered, and never about a followers-only
    // post, which asking would hand to them.
    let mut quote_row: Option<crate::statuses::quotes::Quote> = None;
    if let Some(quoted_status) = quoted.as_ref() {
        let qid = quoted_status.id;
        let quoted = sqlx::query!(
            "SELECT s.account_id, a.domain FROM statuses s JOIN accounts a ON a.id = s.account_id WHERE s.id = $1",
            qid,
        )
        .fetch_one(&state.db)
        .await?;
        let quoted_is_remote = quoted.domain.is_some();
        let policy = quote_policy_for(&state, account, quoted_status).await?;
        let allowed = policy.is_some_and(|p| p != ForAccount::Denied)
            && (visibility_int != crate::db::models::vis::PRIVATE
                || quoted.account_id == account.id);
        let activity_uri = (quoted_is_remote && allowed).then(|| {
            format!(
                "{}/quote_requests/{}",
                crate::federation::tag::account_uri_of(state.instance.web_domain(), account),
                uuid::Uuid::new_v4()
            )
        });
        // `accept! if @quoted_status.local? && StatusPolicy#quote?`, which
        // counts the quote and lists it to its author: not a followers-only
        // one.
        let quote_state = if !quoted_is_remote && allowed {
            crate::db::models::quote_state::ACCEPTED
        } else {
            crate::db::models::quote_state::PENDING
        };
        let quote_id = sqlx::query_scalar!(
            r#"INSERT INTO quotes (id, status_id, quoted_status_id, account_id, quoted_account_id, activity_uri, state, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
               ON CONFLICT DO NOTHING
               RETURNING id"#,
            crate::db::snowflake::next_id(),
            status.id,
            qid,
            account.id,
            quoted.account_id,
            activity_uri,
            quote_state,
        )
        .fetch_optional(&state.db)
        .await?;
        if let Some(quote_id) = quote_id {
            crate::statuses::quotes::created(&state.db, Some(qid), quote_state).await;
            quote_row = crate::statuses::quotes::find(&state.db, quote_id).await?;
        }
    }

    // Store tags and mentions
    store_statuses_tags(&state, status.id, account.id, &hashtags).await?;
    store_status_mentions(&state, status.id, &resolved).await?;
    // `status.quote.ensure_quoted_access`
    if let Some(quote) = &quote_row {
        crate::statuses::quotes::ensure_quoted_access(&state.db, quote).await;
    }

    // `set_conversation` and `update_conversation`.
    crate::statuses::conversation::assign(&state.db, status.id).await?;

    // What happened, not what to count: the rules live in `counters`.
    if let Err(e) = crate::accounts::counters::on_status_created(
        &state.db,
        account.id,
        visibility_int,
        in_reply_to_id,
        status.created_at,
    )
    .await
    {
        tracing::error!(status_id = status.id, error = %e, "failed to count a new status");
    }
    // `Status#update_statistics` and `PostStatusService#bump_potential_friendship!`.
    crate::monitoring::activity_tracker::local_status_created(&state, visibility_int).await;
    if in_reply_to_id.is_some() && in_reply_to_account_id != Some(account.id) {
        crate::monitoring::activity_tracker::increment(
            &state,
            crate::monitoring::activity_tracker::INTERACTIONS,
        )
        .await;
    }
    // `update_index('statuses', :proper)` and the account's stats.
    crate::search::elasticsearch::indexing::status(&state, status.id).await;
    crate::search::elasticsearch::indexing::account(&state, account.id).await;

    // Attach media (IDs already validated above)
    for media_id in &parsed_media_ids {
        sqlx::query!(
            "UPDATE media_attachments SET status_id = $1
             WHERE id = $2 AND account_id = $3 AND status_id IS NULL",
            status.id,
            media_id,
            account.id
        )
        .execute(&state.db)
        .await?;
    }

    // Create poll if requested (options already validated above)
    if let Some(ref poll_form) = form.poll {
        let expires_at = poll_form
            .expires_in
            .map(|secs| chrono::Utc::now().naive_utc() + chrono::Duration::seconds(secs));
        let poll_options: Vec<String> = poll_options
            .as_ref()
            .map(|(o, _)| o.clone())
            .unwrap_or_default();
        let poll_id = sqlx::query_scalar!(
            // `PostStatusService#poll_attributes` (`voters_count: 0`) and
            // `Poll#prepare_cached_tallies`, a zero for each option.
            r#"INSERT INTO polls
                 (status_id, account_id, options, multiple, hide_totals, expires_at,
                  cached_tallies, votes_count, voters_count, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6,
                       ARRAY(SELECT 0::bigint FROM unnest($3::varchar[])), 0, 0, now(), now())
               RETURNING id"#,
            status.id,
            account.id,
            &poll_options as &[String],
            poll_form.multiple.unwrap_or(false),
            poll_form.hide_totals.unwrap_or(false),
            expires_at,
        )
        .fetch_one(&state.db)
        .await?;
        // `PollExpirationNotifyWorker.perform_at(@status.poll.expires_at, …)`.
        if let Some(expires_at) = expires_at {
            crate::statuses::polls::notify_expiration_at(&state, poll_id, expires_at).await;
        }
        // Link the poll back onto the status, mirroring the federation ingest
        // path so `statuses.poll_id` is consistently populated for local polls.
        sqlx::query!(
            "UPDATE statuses SET poll_id = $1 WHERE id = $2",
            poll_id,
            status.id,
        )
        .execute(&state.db)
        .await?;
    }

    let mut status = status;
    status.uri = Some(uri.clone());

    // `LinkCrawlWorker.perform_async(@status.id)`.
    crate::preview_card::crawl(&state, status.id).await;
    // `process_email_subscriptions!`
    crate::email::subscriptions::status_posted(
        &state,
        &crate::email::subscriptions::PostedStatus {
            id: status.id,
            account_id: account.id,
            visibility: visibility.clone(),
            in_reply_to_id,
            in_reply_to_account_id,
        },
    )
    .await;

    // The first message of a group chat gives everyone the name its author
    // gave it, and one that renames the chat its new one: before it is in
    // anyone's chats, where the mention's notification puts it, or goes to
    // other servers.
    if let Some(name) = &chat_name {
        crate::statuses::chat_names::rename_for_everyone(
            &state.db,
            account.id,
            status.id,
            name,
            status.created_at,
        )
        .await?;
    } else if visibility == "direct" {
        crate::statuses::chat_names::share_first(&state.db, account.id, status.id).await?;
    }

    let mut notified = std::collections::HashSet::new();
    // `notify_mentioned_accounts!`: the accounts it mentions, and only
    // those; a reply's parent author is told only if mentioned.
    for (_, mentioned) in &resolved {
        if mentioned.id == account.id || notified.contains(&mentioned.id) {
            continue;
        }
        push::create_and_push(&state, mentioned.id, account.id, "mention", Some(status.id)).await;
        notified.insert(mentioned.id);
    }

    // `notify_quoted_account!`: a local author whose post this quotes,
    // accepted or not, so that they can take their post out of it. They hear
    // of a followers-only one only as a follower.
    if let Some(quote) = &quote_row {
        crate::statuses::quotes::notify(&state, quote).await;
    }

    // The "bell" — `FeedInsertWorker#notify?` — is the fan-out's
    // (`crate::feed::distribute`).

    // Fan-out to follower feeds and list feeds in background (non-blocking)
    crate::feed::distribute_later(&state, status.id).await;

    // A direct message lets in what those it goes to had sent.
    if visibility == "direct" {
        crate::push::requests::accept_requests_from_recipients(&state, account.id, status.id).await;
    }

    // Federate outgoing statuses to remote inboxes
    if matches!(
        visibility.as_str(),
        "public" | "unlisted" | "private" | "direct"
    ) && crate::federation::keypair::has_signing_key(&state, account.id)
        .await
        .unwrap_or(false)
    {
        let domain = &state.instance.web_domain();
        let actor_url = crate::federation::tag::account_uri_of(domain, account);
        let key_id = format!("{}#main-key", actor_url);

        // Build the Create(Note) from the persisted status so the wire shape
        // matches what we serve at the note's own URI (content, media
        // attachments, and the mention/hashtag/emoji tag array).
        let Some(bundle) = crate::federation::note::build_note(&state, domain, status.id).await?
        else {
            return Err(AppError::Internal(anyhow::anyhow!(
                "failed to build Note for status {}",
                status.id
            ))
            .into());
        };
        // Keep a copy of the (context-less) Note to inline as the QuoteRequest
        // `instrument` below, before the bundle is consumed by `into_create`.
        let quote_note = quote_of_id.map(|_| bundle.note.clone());
        let activity = bundle.into_create();

        // `QuoteRequestWorker`: ask a remote quoted author for consent, at
        // their own inbox (`quoted_account.inbox_url`).
        if let Some(quote) = quote_row.as_ref().filter(|q| q.activity_uri.is_some()) {
            let quoted = match quote.quoted_status_id {
                Some(qid) => {
                    sqlx::query!(
                        r#"SELECT s.uri AS "uri?", a.inbox_url
                       FROM statuses s JOIN accounts a ON a.id = s.account_id
                       WHERE s.id = $1"#,
                        qid,
                    )
                    .fetch_optional(&state.db)
                    .await?
                }
                None => None,
            };
            if let Some(quoted) = quoted.filter(|q| !q.inbox_url.is_empty()) {
                if let (Some(quoted_status_uri), Some(request_uri)) =
                    (quoted.uri, quote.activity_uri.as_deref())
                {
                    if let Ok(mut qr) = crate::federation::consent::quote_request(
                        request_uri,
                        &actor_url,
                        &quoted_status_uri,
                        &uri,
                    ) {
                        // Inline the quote Note as `instrument` (Mastodon's
                        // `allow_post_inlining`): the quoted author's server
                        // validates the request against the embedded object
                        // rather than dereferencing it, so quoting works even
                        // for non-public posts it cannot fetch from us.
                        if let Some(note) = quote_note.clone() {
                            inline_quote_instrument(&mut qr, note);
                        }
                        // `Quote#sign?` (`QuoteRequestWorker`).
                        if let Err(e) = crate::federation::delivery::deliver_to_inboxes_signed(
                            &state,
                            qr,
                            vec![quoted.inbox_url],
                            key_id.clone(),
                            crate::federation::delivery::LinkedData::UnlessAuthorizedFetch,
                        )
                        .await
                        {
                            tracing::warn!(error = %e, "failed to enqueue QuoteRequest");
                        }
                    }
                }
            }
        }

        // Reach the full status audience (StatusReachFinder): followers +
        // mentions + replied-to author + quoted author + relays (public).
        use crate::db::models::vis;
        let vis_int = vis::from_str(&visibility);
        let inboxes = crate::federation::delivery::status_reach_inboxes(
            &state,
            status.id,
            account.id,
            in_reply_to_account_id,
            matches!(vis_int, vis::PUBLIC | vis::UNLISTED),
            false,
            vis_int == vis::PUBLIC,
            matches!(vis_int, vis::PUBLIC | vis::UNLISTED | vis::PRIVATE),
            None,
            &[],
        )
        .await
        .unwrap_or_default();
        if !inboxes.is_empty() {
            let signed = crate::federation::delivery::LinkedData::for_status(
                matches!(vis_int, vis::PUBLIC | vis::UNLISTED),
                crate::federation::delivery::LinkedData::UnlessAuthorizedFetch,
            );
            let synchronize = crate::federation::followers_synchronization::synchronizes(
                &state, account.id, vis_int,
            )
            .await;
            if let Err(e) = crate::federation::delivery::deliver_status_to_inboxes(
                &state,
                activity,
                inboxes,
                key_id,
                signed,
                synchronize,
            )
            .await
            {
                tracing::warn!(error = %e, "failed to enqueue status delivery");
            }
        }
    }

    // `PostStatusService#postprocess_status!`: `Trends.tags.register`.
    crate::trends::register_tags(&state, status.id).await;

    // `after_create_commit :trigger_create_webhooks` for a local status.
    crate::moderation::webhooks::trigger(
        &state,
        "status.created",
        crate::moderation::webhooks::Object::Status(status.id),
    )
    .await;
    crate::fasp::events::status_created(&state, status.id).await;
    Ok(status)
}

/// `set_quoted_status`: `Status.find(quoted_status_id)&.proper`, then
/// `authorize(@quoted_status, :quote?)`; any failure is the same 404.
/// `@text` and the content warning as `preprocess_attributes!` leaves them:
/// a content warning with no text, on a post that quotes nothing, becomes
/// the text, and the post has no content warning.
pub(crate) fn promote_spoiler_text(form: &PostStatusForm, quotes: bool) -> (String, String) {
    let text = form.status.clone().unwrap_or_default();
    let spoiler_text = form.spoiler_text.clone().unwrap_or_default();
    if blank(&text) && !blank(&spoiler_text) && !quotes {
        (spoiler_text, String::new())
    } else {
        (text, spoiler_text)
    }
}

/// `StatusPolicy#quote?`: `show? && !blocking_author?`, or `None`, and then
/// `quote_policy_for_account(current_account)`.
pub(crate) async fn quote_policy_for(
    state: &AppState,
    account: &Account,
    quoted: &DbStatus,
) -> AppResult<Option<ForAccount>> {
    let Some(relation) = sqlx::query!(
        r#"SELECT
             (a.suspended_at IS NOT NULL OR a.requested_deletion_at IS NOT NULL) AS "unavailable!",
             EXISTS (SELECT 1 FROM follows WHERE account_id = $1 AND target_account_id = $2) AS "follows_author!",
             EXISTS (SELECT 1 FROM follows WHERE account_id = $2 AND target_account_id = $1) AS "followed_by_author!",
             EXISTS (SELECT 1 FROM blocks
                     WHERE (account_id = $1 AND target_account_id = $2)
                        OR (account_id = $2 AND target_account_id = $1)) AS "blocked!",
             EXISTS (SELECT 1 FROM mentions WHERE status_id = $3 AND account_id = $1) AS "mentioned!"
           FROM accounts a WHERE a.id = $2"#,
        account.id,
        quoted.account_id,
        quoted.id,
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(None);
    };
    let own = account.id == quoted.account_id;
    use crate::db::models::vis;
    let shown = !relation.unavailable
        && match quoted.visibility {
            vis::DIRECT | vis::LIMITED => own || relation.mentioned,
            vis::PRIVATE => own || relation.follows_author,
            _ => own || !relation.blocked,
        };
    // `quote_policy_for_account` denies a direct post, not a limited one,
    // which `Quote#validate_visibility` refuses later unless it is one's own.
    if !shown || (relation.blocked && !own) || quoted.visibility == vis::DIRECT {
        return Ok(None);
    }
    Ok(Some(crate::db::models::quote_policy::for_account(
        quoted.quote_approval_policy,
        own,
        relation.follows_author,
        relation.followed_by_author,
    )))
}

/// `PostStatusService#validate_media!`: the account's uploads not yet on a
/// status that `media_ids` names, in the order it names them. An upload on a
/// scheduled status counts as free, as upstream's `where(status_id: nil)`
/// has it. A refusal is `Mastodon::ValidationError`'s 422, which carries the
/// message without `Validation failed:`.
///
/// With `editing`, `UpdateStatusService#validate_media!`: the edited
/// status's own uploads count too, and one on a scheduled status does not.
pub async fn validate_media(
    state: &AppState,
    account_id: i64,
    media_ids: Option<&[String]>,
    editing: Option<i64>,
) -> AppResult<Vec<i64>> {
    let Some(ids) = media_ids.filter(|ids| !ids.is_empty()) else {
        return Ok(vec![]);
    };
    if ids.len() > MEDIA_ATTACHMENTS_LIMIT {
        return Err(AppError::Unprocessable(format!(
            "Cannot attach more than {MEDIA_ATTACHMENTS_LIMIT} files"
        )));
    }
    let wanted: Vec<i64> = ids.iter().map(|id| crate::ruby::to_i(id)).collect();
    let rows = sqlx::query!(
        r#"SELECT id, "type", processing FROM media_attachments
           WHERE account_id = $1 AND id = ANY($2)
             AND (status_id IS NULL OR status_id = $3)
             AND ($3::bigint IS NULL OR scheduled_status_id IS NULL)"#,
        account_id,
        &wanted,
        editing,
    )
    .fetch_all(&state.db)
    .await?;
    let not_found: Vec<String> = wanted
        .iter()
        .filter(|id| !rows.iter().any(|r| r.id == **id))
        .map(i64::to_string)
        .collect();
    if !not_found.is_empty() {
        return Err(AppError::Unprocessable(format!(
            "Media {} not found or already attached to another post",
            not_found.join(", ")
        )));
    }
    // `audio_or_video?`: audio (4) or video (2), not gifv.
    if rows.len() > 1 && rows.iter().any(|r| matches!(r.r#type, 2 | 4)) {
        return Err(AppError::Unprocessable(
            "Cannot attach a video to a post that already contains images".into(),
        ));
    }
    // `not_processed?`: processing set and not `complete` (2).
    if rows.iter().any(|r| r.processing.is_some_and(|p| p != 2)) {
        return Err(AppError::Unprocessable(
            "Cannot attach files that have not finished processing. Try again in a moment!".into(),
        ));
    }
    let mut found = Vec::with_capacity(wanted.len());
    for id in wanted {
        if !found.contains(&id) {
            found.push(id);
        }
    }
    Ok(found)
}

/// `poll`: a hash of its parameters; anything else (a form's lone `poll=`)
/// is none.
pub fn poll_form<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<PollForm>, D::Error> {
    match serde_json::Value::deserialize(d)? {
        serde_json::Value::Object(map) => serde_json::from_value(serde_json::Value::Object(map))
            .map(Some)
            .map_err(serde::de::Error::custom),
        _ => Ok(None),
    }
}
