//! The streaming half of Mastodon's status distribution: what
//! `FanOutOnWriteService` (through `FeedInsertWorker`, `FeedManager` and
//! `PushUpdateWorker`) and `RemoveStatusService` publish on the `timeline:*`
//! channels, and the other Rails publishers that render for one account —
//! notifications, conversations and announcements.
//!
//! eunha's feeds are built elsewhere (`crate::feed`); this only decides, for
//! the accounts and lists somebody is streaming, what Mastodon would have
//! pushed to them. That is decided per subscriber rather than per follower,
//! which gives the same messages, since Mastodon only pushes to a timeline
//! with a subscriber (`push_update_required?`).
//!
//! Mastodon: app/services/fan_out_on_write_service.rb, app/lib/feed_manager.rb
//! Mastodon: app/workers/feed_insert_worker.rb
//! Mastodon: app/workers/push_update_worker.rb
//! Mastodon: app/services/remove_status_service.rb
//! Mastodon: app/services/notify_service.rb
//! Mastodon: app/models/account_conversation.rb
//! Mastodon: app/workers/publish_scheduled_announcement_worker.rb

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::api::mastodon::feature_approval::Approvals;
use crate::db::models::{vis, Status as DbStatus};
use crate::state::AppState;

/// `Status::REAL_TIME_WINDOW`: a remote post older than this is stored but not
/// distributed.
const REAL_TIME_WINDOW_HOURS: i64 = 6;

use crate::home_feed::ACTIVE_DAYS;

/// What a status needs for the feed filters.
struct Subject {
    status: DbStatus,
    local: bool,
    author_silenced: bool,
    author_domain: Option<String>,
    /// The boosted post's author and domain; `None` for a boost whose post is
    /// gone as much as for a post that is no boost.
    reblog: Option<(i64, Option<String>)>,
    /// `crutches[:active_mentions]` for the status and the post it boosts.
    mentions: Vec<i64>,
    tag_names: Vec<String>,
    tag_ids: Vec<i64>,
    /// Whom the status opens by mentioning (`crate::leading_mention`).
    leading_mention: Option<crate::leading_mention::LeadingMention>,
    /// For a reply to its author's own post, the thread above it.
    self_thread: Option<crate::feed::SelfThread>,
}

impl Subject {
    /// Whether the status is a reply, or opens with someone else's mention.
    fn addressed(&self) -> bool {
        self.status.reply || self.status.in_reply_to_id.is_some() || self.leading_mention.is_some()
    }

    /// Whom it replies to, or whom it opens by mentioning; `None` when that
    /// account is not known here.
    fn addressee(&self) -> Option<i64> {
        let st = &self.status;
        crate::leading_mention::addressed_to(
            st.reply || st.in_reply_to_id.is_some(),
            st.in_reply_to_account_id,
            self.leading_mention,
        )
    }

    /// Whether it replies to its author's own post.
    fn self_reply(&self) -> bool {
        let st = &self.status;
        (st.reply || st.in_reply_to_id.is_some())
            && st.in_reply_to_account_id == Some(st.account_id)
    }
}

async fn subject(state: &AppState, status_id: i64) -> anyhow::Result<Option<Subject>> {
    let Some(status) = sqlx::query_as!(
        DbStatus,
        "SELECT
                                                  id, uri, text, created_at, updated_at,
                                                  in_reply_to_id, reblog_of_id, url, sensitive,
                                                  visibility, spoiler_text, reply, language,
                                                  conversation_id, local, account_id,
                                                  application_id, in_reply_to_account_id,
                                                  poll_id, deleted_at, edited_at, trendable,
                                                  ordered_media_attachment_ids,
                                                  fetched_replies_at, quote_approval_policy
                                                  FROM statuses WHERE id = $1",
        status_id
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(None);
    };
    let author = sqlx::query!(
        r#"SELECT domain, silenced_at IS NOT NULL AS "silenced!",
                  suspended_at IS NOT NULL AS "suspended!"
           FROM accounts WHERE id = $1"#,
        status.account_id
    )
    .fetch_one(&state.db)
    .await?;
    let reblog = match status.reblog_of_id {
        Some(id) => sqlx::query!(
            r#"SELECT s.account_id, a.domain, a.suspended_at IS NOT NULL AS "suspended!"
               FROM statuses s JOIN accounts a ON a.id = s.account_id
               WHERE s.id = $1 AND s.deleted_at IS NULL"#,
            id
        )
        .fetch_optional(&state.db)
        .await?
        .map(|r| (r.account_id, r.domain, r.suspended)),
        None => None,
    };
    // `return if @status.proper.account.suspended?`
    let proper_suspended = match &reblog {
        Some((_, _, suspended)) => *suspended,
        None => author.suspended,
    };
    if proper_suspended {
        return Ok(None);
    }
    let mention_of: Vec<i64> = std::iter::once(status.id)
        .chain(status.reblog_of_id)
        .collect();
    let mentions = sqlx::query_scalar!(
        "SELECT account_id FROM mentions WHERE status_id = ANY($1) AND NOT silent",
        &mention_of
    )
    .fetch_all(&state.db)
    .await?;
    let tags = sqlx::query!(
        r#"SELECT t.id, t.name FROM statuses_tags st JOIN tags t ON t.id = st.tag_id
           WHERE st.status_id = $1"#,
        status.id
    )
    .fetch_all(&state.db)
    .await?;
    let leading_mention = crate::leading_mention::leading_mentions(
        &state.db,
        &[crate::leading_mention::Opening {
            id: status.id,
            account_id: status.account_id,
            reply: status.reply || status.in_reply_to_id.is_some(),
            local: author.domain.is_none(),
            text: &status.text,
        }],
    )
    .await
    .remove(&status.id);
    let is_self_reply = (status.reply || status.in_reply_to_id.is_some())
        && status.in_reply_to_account_id == Some(status.account_id);
    let self_thread = if is_self_reply {
        crate::feed::self_threads(&state.db, &[status.id])
            .await?
            .remove(&status.id)
    } else {
        None
    };
    Ok(Some(Subject {
        leading_mention,
        self_thread,
        local: author.domain.is_none(),
        author_silenced: author.silenced,
        author_domain: author.domain,
        reblog: reblog.map(|(id, domain, _)| (id, domain)),
        mentions,
        tag_names: tags.iter().map(|t| t.name.clone()).collect(),
        tag_ids: tags.iter().map(|t| t.id).collect(),
        status,
    }))
}

/// The status rendered for `viewer`, as the REST API renders it, which is
/// what `StatusCacheHydrator#hydrate` reproduces; or for nobody, as
/// `InlineRenderer.render(status, nil, :status)` renders it.
async fn render(state: &AppState, status: &DbStatus, viewer: Option<i64>) -> Option<Value> {
    let mut payload = render_unapproved(state, status, viewer).await?;
    if let Some(viewer) = viewer {
        crate::api::mastodon::feature_approval::hydrate(state, viewer, &mut payload).await;
    }
    Some(payload)
}

/// [`render`] with `feature_approval.current_user` left as for nobody.
async fn render_unapproved(
    state: &AppState,
    status: &DbStatus,
    viewer: Option<i64>,
) -> Option<Value> {
    let rendered = crate::api::mastodon::timelines::build_status_list_with_filters(
        state,
        vec![status.clone()],
        viewer,
    )
    .await
    .ok()?;
    serde_json::to_value(rendered.into_iter().next()?).ok()
}

/// One status rendered for each of several accounts, as [`render`] renders it.
///
/// Mastodon renders a status once and has `StatusCacheHydrator` put in what is
/// each receiver's own. Here the accounts for whom nothing in it is their own
/// share one render, and `feature_approval` is put in for each; a render is
/// some twenty queries, and a post reaches everyone who is streaming. The rest
/// (its author, whoever has favourited it, filters words…) each get theirs.
struct Renders<'a> {
    state: &'a AppState,
    status: &'a DbStatus,
    /// The accounts that can share a render, with whether they follow the
    /// author of what is shown and are followed by them, which its
    /// `quote_approval` tells: one render for each.
    shared: HashMap<i64, (bool, bool)>,
    rendered: HashMap<(bool, bool), Option<(Value, Approvals)>>,
}

impl<'a> Renders<'a> {
    async fn new(
        state: &'a AppState,
        status: &'a DbStatus,
        mut viewers: Vec<i64>,
    ) -> anyhow::Result<Self> {
        viewers.sort_unstable();
        viewers.dedup();
        let shared = if viewers.len() > 1 {
            sharing(state, status, &viewers).await?
        } else {
            HashMap::new()
        };
        Ok(Self {
            state,
            status,
            shared,
            rendered: HashMap::new(),
        })
    }

    async fn for_viewer(&mut self, viewer: i64) -> Option<Value> {
        let Some(&standing) = self.shared.get(&viewer) else {
            return render(self.state, self.status, Some(viewer)).await;
        };
        if let std::collections::hash_map::Entry::Vacant(entry) = self.rendered.entry(standing) {
            let rendered = match render_unapproved(self.state, self.status, Some(viewer)).await {
                Some(payload) => {
                    let viewers: Vec<i64> = self
                        .shared
                        .iter()
                        .filter(|(_, other)| **other == standing)
                        .map(|(&viewer, _)| viewer)
                        .collect();
                    let approvals = Approvals::read(self.state, &viewers, &payload).await;
                    Some((payload, approvals))
                }
                None => None,
            };
            entry.insert(rendered);
        }
        let (payload, approvals) = self.rendered.get(&standing)?.as_ref()?;
        let mut payload = payload.clone();
        approvals.apply(viewer, &mut payload);
        Some(payload)
    }
}

/// Which of `viewers` read `status` alike but for `feature_approval`, for
/// [`Renders`]. Everything the serializers ask of the viewer has to be here;
/// a post they ask more of (a direct one, a quote, one with collections) is
/// shared by nobody.
async fn sharing(
    state: &AppState,
    status: &DbStatus,
    viewers: &[i64],
) -> anyhow::Result<HashMap<i64, (bool, bool)>> {
    if !matches!(
        status.visibility,
        vis::PUBLIC | vis::UNLISTED | vis::PRIVATE
    ) {
        return Ok(HashMap::new());
    }
    let ids: Vec<i64> = std::iter::once(status.id)
        .chain(status.reblog_of_id)
        .collect();
    let rows: Vec<(i64, bool, bool)> = sqlx::query_as(
        r#"WITH shown AS (
             SELECT id, account_id, conversation_id, reblog_of_id
             FROM statuses WHERE id = ANY($2)
           )
           SELECT v.id,
                  EXISTS (SELECT 1 FROM follows f JOIN shown o ON o.id = $3
                          WHERE f.account_id = v.id AND f.target_account_id = o.account_id),
                  EXISTS (SELECT 1 FROM follows f JOIN shown o ON o.id = $3
                          WHERE f.account_id = o.account_id AND f.target_account_id = v.id)
           FROM unnest($1::bigint[]) AS v(id)
           WHERE NOT EXISTS (SELECT 1 FROM quotes q WHERE q.status_id = ANY($2))
             AND NOT EXISTS (SELECT 1 FROM tagged_objects t WHERE t.status_id = ANY($2))
             AND NOT EXISTS (SELECT 1 FROM shown o WHERE o.id = $3 AND o.reblog_of_id IS NOT NULL)
             AND NOT EXISTS (SELECT 1 FROM shown o WHERE o.account_id = v.id)
             AND NOT EXISTS (SELECT 1 FROM favourites f
                             WHERE f.account_id = v.id AND f.status_id = ANY($2))
             AND NOT EXISTS (SELECT 1 FROM statuses b
                             WHERE b.account_id = v.id AND b.reblog_of_id = ANY($2)
                               AND b.deleted_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM bookmarks b
                             WHERE b.account_id = v.id AND b.status_id = ANY($2))
             AND NOT EXISTS (SELECT 1 FROM conversation_mutes m
                             JOIN shown o ON o.conversation_id = m.conversation_id
                             WHERE m.account_id = v.id)
             AND NOT EXISTS (SELECT 1 FROM poll_votes pv JOIN polls p ON p.id = pv.poll_id
                             WHERE pv.account_id = v.id AND p.status_id = ANY($2))
             AND NOT EXISTS (SELECT 1 FROM custom_filters cf
                             WHERE cf.account_id = v.id
                               AND (cf.expires_at IS NULL OR cf.expires_at > now()))
             AND NOT EXISTS (SELECT 1 FROM preview_cards_statuses ps
                             JOIN preview_cards c ON c.id = ps.preview_card_id
                             WHERE ps.status_id = ANY($2)
                               AND c.unverified_author_account_id = v.id)"#,
    )
    .bind(viewers)
    .bind(&ids)
    .bind(status.reblog_of_id.unwrap_or(status.id))
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(viewer, follows, followed)| (viewer, (follows, followed)))
        .collect())
}

fn status_event(update: bool) -> &'static str {
    if update {
        "status.update"
    } else {
        "update"
    }
}

/// Tells the chat a direct message is in that its reactions changed: a
/// `status.update` to each member it is between who is streaming, rendered for
/// them, reactions and all. Mastodon says nothing of a favourite but its
/// notification; a chat shows them under its messages.
pub async fn message_reacted(state: &AppState, status_id: i64) {
    let people = sqlx::query_scalar::<_, i64>(
        r#"SELECT a.id FROM statuses s
           JOIN accounts a ON a.domain IS NULL AND (
               a.id = s.account_id
               OR a.id IN (SELECT m.account_id FROM mentions m
                           WHERE m.status_id = s.id AND NOT m.silent))
           WHERE s.id = $1 AND s.visibility = $2 AND s.deleted_at IS NULL"#,
    )
    .bind(status_id)
    .bind(vis::DIRECT)
    .fetch_all(&state.db)
    .await;
    let people = match people {
        Ok(people) if people.is_empty() => return,
        Ok(people) => people,
        Err(error) => {
            tracing::warn!(status_id, %error, "could not read whom a message is between");
            return;
        }
    };
    let bus = &state.streaming;
    for account_id in bus.subscribed_ids("timeline:", people).await {
        // Not to a member who may no longer see it, such as one who has since
        // blocked its author.
        let Ok(found) = crate::api::mastodon::statuses::permitted_statuses(
            state,
            &[status_id],
            Some(account_id),
        )
        .await
        else {
            continue;
        };
        let Some(status) = found.first() else {
            continue;
        };
        if let Some(payload) = render(state, status, Some(account_id)).await {
            bus.publish(
                &format!("timeline:{account_id}"),
                json!({"event": "status.update", "payload": payload}),
            )
            .await;
        }
    }
}

/// `push_to_home`'s streaming message for one account the status just went
/// into the home feed of (`FeedInsertWorker` on its own), when that account
/// is streaming its home.
pub async fn home_inserted(state: &AppState, status_id: i64, receiver: i64) {
    let Ok(Some(s)) = subject(state, status_id).await else {
        return;
    };
    let bus = &state.streaming;
    if bus
        .subscribed_ids("timeline:", vec![receiver])
        .await
        .is_empty()
    {
        return;
    }
    if let Some(payload) = render(state, &s.status, Some(receiver)).await {
        bus.publish(
            &format!("timeline:{receiver}"),
            json!({"event": status_event(false), "payload": payload}),
        )
        .await;
    }
}

/// `DistributionWorker` → `FanOutOnWriteService#call`, for its streaming
/// messages: the author's own home, followers' homes and lists, followers of
/// its hashtags, the mentioned accounts on an edit, and the public and
/// hashtag streams. Call it after the feeds were written, with what
/// `add_to_feed` answered for each (`pushed`): a home or list gets the
/// update only where the status went in, as `push_to_home` and
/// `push_to_list` stream it.
pub async fn distribute(
    state: &AppState,
    status_id: i64,
    update: bool,
    pushed: &crate::feed::Pushed,
) {
    if let Err(error) = try_distribute(state, status_id, update, pushed).await {
        tracing::warn!(%error, status_id, "could not stream a status");
    }
}

async fn try_distribute(
    state: &AppState,
    status_id: i64,
    update: bool,
    fed: &crate::feed::Pushed,
) -> anyhow::Result<()> {
    let Some(s) = subject(state, status_id).await? else {
        return Ok(());
    };
    if s.status.deleted_at.is_some() {
        return Ok(());
    }
    // `ActivityPub::Activity#distribute`: only a post that arrived in real
    // time is distributed.
    if !s.local
        && !update
        && chrono::Utc::now().naive_utc() - s.status.created_at
            > chrono::Duration::hours(REAL_TIME_WINDOW_HOURS)
    {
        return Ok(());
    }
    let bus = &state.streaming;
    let event = status_event(update);

    // Home timelines: `deliver_to_self!`, `deliver_to_all_followers!`,
    // `deliver_to_mentioned_followers!` and `deliver_to_hashtag_followers!`,
    // each a `FeedInsertWorker` that filters and then `push_to_home`s.
    let broadcastable =
        s.status.visibility == vis::PUBLIC && s.status.reblog_of_id.is_none() && !s.author_silenced;
    // Who is local, signed in recently, and the author, a follower or a
    // follower of one of its hashtags; then, as `push_update_required?`
    // asks, who among them is streaming their home.
    let candidates = sqlx::query_scalar!(
        r#"SELECT u.account_id FROM users u JOIN accounts a ON a.id = u.account_id
           WHERE a.domain IS NULL
             AND u.current_sign_in_at >= now() - make_interval(days => $4)
             AND (u.account_id = $1
                  OR EXISTS (SELECT 1 FROM follows f
                             WHERE f.account_id = u.account_id AND f.target_account_id = $1)
                  OR ($2 AND EXISTS (SELECT 1 FROM tag_follows tf
                                     WHERE tf.account_id = u.account_id AND tf.tag_id = ANY($3))))"#,
        s.status.account_id,
        broadcastable,
        &s.tag_ids,
        ACTIVE_DAYS,
    )
    .fetch_all(&state.db)
    .await?;
    // A home gets the update only where the status went into its feed.
    let mut receivers = bus.subscribed_ids("timeline:", candidates).await;
    receivers.retain(|&receiver| fed.home(receiver));

    // `deliver_to_lists!`.
    let mut lists = vec![];
    if matches!(
        s.status.visibility,
        vis::PUBLIC | vis::UNLISTED | vis::PRIVATE
    ) {
        let holding = sqlx::query_scalar!(
            "SELECT DISTINCT list_id FROM list_accounts WHERE account_id = $1",
            s.status.account_id
        )
        .fetch_all(&state.db)
        .await?;
        for list_id in bus.subscribed_ids("timeline:list:", holding).await {
            if !fed.list(list_id) {
                continue;
            }
            lists.extend(distributing_list(state, list_id, s.status.account_id).await?);
        }
    }

    // `notify_mentioned_accounts!` on an edit: the edit reaches the mentioned
    // accounts' notification streams, whether or not it reached their homes.
    let mut mentioned = vec![];
    if update {
        let accounts = sqlx::query_scalar!(
            r#"SELECT m.account_id FROM mentions m JOIN accounts a ON a.id = m.account_id
               JOIN statuses s ON s.id = m.status_id
               WHERE m.status_id = $1 AND NOT m.silent AND a.domain IS NULL
                 AND (s.visibility <> 2 OR EXISTS (
                       SELECT 1 FROM follows f
                       WHERE f.account_id = m.account_id AND f.target_account_id = s.account_id))"#,
            s.status.id
        )
        .fetch_all(&state.db)
        .await?;
        for account_id in accounts {
            if bus.is_online(account_id).await {
                mentioned.push(account_id);
            }
        }
    }

    let mut viewers: Vec<i64> = receivers.clone();
    viewers.extend(lists.iter().map(|list| list.account_id));
    let crutches = crutches(state, &s, &viewers).await?;
    viewers.extend(&mentioned);
    let mut renders = Renders::new(state, &s.status, viewers).await?;

    for receiver in receivers {
        let Some(c) = crutches.get(&receiver) else {
            continue;
        };
        for kind in home_deliveries(&s, receiver, broadcastable, c) {
            let pushed = match kind {
                // `push_to_home`'s `own_post?` and `own_boost?`.
                Delivery::Self_ => {
                    crate::feed::displays_own_status(
                        &state.db,
                        receiver,
                        s.status.reblog_of_id.is_some(),
                    )
                    .await
                }
                Delivery::Follower => filter_from_home(state, &s, receiver, None, c)
                    .await?
                    .is_none(),
                Delivery::Tags => !filter_from_tags(&s, receiver, c),
            };
            if !pushed {
                continue;
            }
            if let Some(payload) = renders.for_viewer(receiver).await {
                bus.publish(
                    &format!("timeline:{receiver}"),
                    json!({"event": event, "payload": payload}),
                )
                .await;
            }
        }
    }
    for list in lists {
        let Some(c) = crutches.get(&list.account_id) else {
            continue;
        };
        if filter_from_list(state, &s, &list).await?
            || filter_from_home(state, &s, list.account_id, Some(&list), c)
                .await?
                .is_some()
        {
            continue;
        }
        if let Some(payload) = renders.for_viewer(list.account_id).await {
            bus.publish(
                &format!("timeline:list:{}", list.id),
                json!({"event": event, "payload": payload}),
            )
            .await;
        }
    }
    for account_id in mentioned {
        if let Some(payload) = renders.for_viewer(account_id).await {
            bus.publish(
                &format!("timeline:{account_id}:notifications"),
                json!({"event": "status.update", "payload": payload}),
            )
            .await;
        }
    }

    // `fan_out_to_public_streams! if broadcastable?`.
    if broadcastable {
        let mut channels: Vec<String> = vec![];
        for name in &s.tag_names {
            let name = name.to_lowercase();
            channels.push(format!("timeline:hashtag:{name}"));
            if s.local {
                channels.push(format!("timeline:hashtag:{name}:local"));
            }
        }
        // `return if @status.reply? && @status.in_reply_to_account_id != @account.id`
        // A post opening with someone else's mention counts as a reply to
        // them (`crate::leading_mention`).
        let reply_to_other = s.addressed() && s.addressee() != Some(s.status.account_id);
        let mut media_channels = false;
        if !reply_to_other {
            channels.push("timeline:public".into());
            channels.push(if s.local {
                "timeline:public:local".into()
            } else {
                "timeline:public:remote".into()
            });
            media_channels = true;
        }
        if bus.subscribed(&channels).await.into_iter().any(|yes| yes)
            || (media_channels && any_media_subscriber(state).await)
        {
            if let Some(payload) = render(state, &s.status, None).await {
                let with_media = payload["media_attachments"]
                    .as_array()
                    .is_some_and(|m| !m.is_empty());
                if media_channels && with_media {
                    channels.push("timeline:public:media".into());
                    channels.push(if s.local {
                        "timeline:public:local:media".into()
                    } else {
                        "timeline:public:remote:media".into()
                    });
                }
                let message = json!({"event": event, "payload": payload});
                for channel in channels {
                    bus.publish(&channel, message.clone()).await;
                }
            }
        }
    }
    Ok(())
}

async fn any_media_subscriber(state: &AppState) -> bool {
    state
        .streaming
        .subscribed(&[
            "timeline:public:media".into(),
            "timeline:public:local:media".into(),
            "timeline:public:remote:media".into(),
        ])
        .await
        .into_iter()
        .any(|yes| yes)
}

enum Delivery {
    /// `deliver_to_self!`: no filter.
    Self_,
    /// A `home` `FeedInsertWorker`: `FeedManager#filter_from_home`.
    Follower,
    /// A `tags` `FeedInsertWorker`: `FeedManager#filter_from_tags?`.
    Tags,
}

/// The `FeedInsertWorker`s `FanOutOnWriteService` queues for `receiver`, a
/// local account signed in recently. One account can get two — a follower
/// who also follows one of the post's hashtags — and Mastodon then pushes the
/// update twice.
fn home_deliveries(
    s: &Subject,
    receiver: i64,
    broadcastable: bool,
    crutches: &Crutches,
) -> Vec<Delivery> {
    let mut deliveries = vec![];
    if receiver == s.status.account_id {
        // `deliver_to_self!` (`if @account.local?`; the receiver is local).
        deliveries.push(Delivery::Self_);
    } else {
        let reaches_followers = matches!(
            s.status.visibility,
            vis::PUBLIC | vis::UNLISTED | vis::PRIVATE
        );
        // Otherwise `deliver_to_mentioned_followers!`.
        if crutches.follows && (reaches_followers || crutches.mentioned) {
            deliveries.push(Delivery::Follower);
        }
    }
    // `deliver_to_hashtag_followers!`, the author included.
    if broadcastable && crutches.follows_tag {
        deliveries.push(Delivery::Tags);
    }
    deliveries
}

struct DistributingList {
    id: i64,
    account_id: i64,
    /// `enum :replies_policy, { list: 0, followed: 1, none: 2 }`.
    replies_policy: i32,
}

/// The list, when it is among the author's `lists_for_local_distribution`:
/// it holds the author through a follow, or belongs to the author, and its
/// owner signed in recently.
async fn distributing_list(
    state: &AppState,
    list_id: i64,
    author_id: i64,
) -> anyhow::Result<Option<DistributingList>> {
    Ok(sqlx::query_as!(
        DistributingList,
        r#"SELECT l.id, l.account_id, l.replies_policy
           FROM lists l
           JOIN list_accounts la ON la.list_id = l.id
           JOIN users u ON u.account_id = l.account_id
           WHERE l.id = $1 AND la.account_id = $2
             AND (la.follow_id IS NOT NULL OR l.account_id = $2)
             AND u.current_sign_in_at >= now() - make_interval(days => $3)
           LIMIT 1"#,
        list_id,
        author_id,
        ACTIVE_DAYS,
    )
    .fetch_optional(&state.db)
    .await?)
}

/// `FeedManager#filter_from_list?`.
async fn filter_from_list(
    state: &AppState,
    s: &Subject,
    list: &DistributingList,
) -> anyhow::Result<bool> {
    let st = &s.status;
    let reply_to = s.addressee();
    if s.addressed() && reply_to != Some(st.account_id) {
        let mut should_filter = reply_to != Some(list.account_id);
        should_filter &= list.replies_policy != 1;
        if should_filter && list.replies_policy == 0 {
            let listed = match reply_to {
                Some(target) => sqlx::query_scalar!(
                    r#"SELECT EXISTS (SELECT 1 FROM list_accounts WHERE list_id = $1 AND account_id = $2) AS "e!""#,
                    list.id,
                    target
                )
                .fetch_one(&state.db)
                .await?,
                None => false,
            };
            should_filter &= !listed;
        }
        return Ok(should_filter);
    }
    Ok(false)
}

#[derive(Debug, PartialEq, Eq)]
enum Filtered {
    Filter,
    SkipHome,
}

/// `FeedManager#build_crutches` for one status and one account it may reach:
/// everything the filters ask of what is between the two.
#[derive(Debug, sqlx::FromRow)]
struct Crutches {
    receiver: i64,
    /// Of the receiver's follow of the author, if any.
    follows: bool,
    languages: Vec<String>,
    hides_reblogs: bool,
    /// Whether the status mentions the receiver, silently or not.
    mentioned: bool,
    /// Whether they follow one of its hashtags.
    follows_tag: bool,
    /// `crutches[:exclusive_list_users]`: the author is in an exclusive list
    /// of theirs.
    exclusive: bool,
    /// `crutches[:blocking]` and `crutches[:muting]`, every mute, expired or
    /// not: of the author or anyone mentioned, and then of the boosted
    /// post's author too.
    blocks_any: bool,
    blocks_any_or_boosted: bool,
    blocked_by_author: bool,
    blocked_by_boosted: bool,
    blocks_author_domain: bool,
    blocks_boosted_domain: bool,
    /// `crutches[:following]`, of those a reply is to.
    following: Vec<i64>,
}

/// The [`Crutches`] of each of `receivers`, read together.
async fn crutches(
    state: &AppState,
    s: &Subject,
    receivers: &[i64],
) -> anyhow::Result<HashMap<i64, Crutches>> {
    if receivers.is_empty() {
        return Ok(HashMap::new());
    }
    let mut targets = s.mentions.clone();
    targets.push(s.status.account_id);
    let boosted = s.reblog.as_ref();
    let mut addressees: Vec<i64> = s.addressee().into_iter().collect();
    if let Some(thread) = &s.self_thread {
        addressees.extend(&thread.addressees);
    }
    let rows: Vec<Crutches> = sqlx::query_as(
        r#"SELECT r.id AS receiver,
                  f.id IS NOT NULL AS follows,
                  COALESCE(f.languages, '{}')::text[] AS languages,
                  COALESCE(NOT f.show_reblogs, false) AS hides_reblogs,
                  EXISTS (SELECT 1 FROM mentions m
                          WHERE m.status_id = $3 AND m.account_id = r.id) AS mentioned,
                  EXISTS (SELECT 1 FROM tag_follows t
                          WHERE t.account_id = r.id AND t.tag_id = ANY($4)) AS follows_tag,
                  EXISTS (SELECT 1 FROM list_accounts la JOIN lists l ON l.id = la.list_id
                          WHERE l.account_id = r.id AND l.exclusive
                            AND la.account_id = $2) AS exclusive,
                  b.hit AS blocks_any,
                  b.hit OR EXISTS (SELECT 1 FROM blocks
                                   WHERE account_id = r.id AND target_account_id = $6)
                        OR EXISTS (SELECT 1 FROM mutes
                                   WHERE account_id = r.id AND target_account_id = $6)
                      AS blocks_any_or_boosted,
                  EXISTS (SELECT 1 FROM blocks
                          WHERE account_id = $2 AND target_account_id = r.id) AS blocked_by_author,
                  EXISTS (SELECT 1 FROM blocks
                          WHERE account_id = $6 AND target_account_id = r.id) AS blocked_by_boosted,
                  EXISTS (SELECT 1 FROM account_domain_blocks
                          WHERE account_id = r.id AND domain = $7) AS blocks_author_domain,
                  EXISTS (SELECT 1 FROM account_domain_blocks
                          WHERE account_id = r.id AND domain = $8) AS blocks_boosted_domain,
                  ARRAY(SELECT target_account_id FROM follows
                        WHERE account_id = r.id AND target_account_id = ANY($9)) AS following
           FROM (SELECT DISTINCT unnest($1::bigint[]) AS id) r
           LEFT JOIN follows f ON f.account_id = r.id AND f.target_account_id = $2
           CROSS JOIN LATERAL (
               SELECT EXISTS (SELECT 1 FROM blocks
                              WHERE account_id = r.id AND target_account_id = ANY($5))
                   OR EXISTS (SELECT 1 FROM mutes
                              WHERE account_id = r.id AND target_account_id = ANY($5)) AS hit
           ) b"#,
    )
    .bind(receivers)
    .bind(s.status.account_id)
    .bind(s.status.id)
    .bind(&s.tag_ids)
    .bind(&targets)
    .bind(boosted.map(|(id, _)| *id))
    .bind(s.author_domain.as_deref())
    .bind(boosted.and_then(|(_, domain)| domain.as_deref()))
    .bind(&addressees)
    .fetch_all(&state.db)
    .await?;
    Ok(rows.into_iter().map(|c| (c.receiver, c)).collect())
}

/// `FeedManager#filter_from_home`, with the crutches `build_crutches` makes
/// for one status (`list` for a list feed).
async fn filter_from_home(
    state: &AppState,
    s: &Subject,
    receiver: i64,
    list: Option<&DistributingList>,
    crutches: &Crutches,
) -> anyhow::Result<Option<Filtered>> {
    let st = &s.status;
    if receiver == st.account_id {
        return Ok(None);
    }
    let is_reply = st.reply || st.in_reply_to_id.is_some();
    if is_reply && (st.in_reply_to_id.is_none() || st.in_reply_to_account_id.is_none()) {
        return Ok(Some(Filtered::Filter));
    }
    if list.is_none() && crutches.exclusive {
        return Ok(Some(Filtered::SkipHome));
    }
    // `crutches[:languages]`.
    if let Some(language) = st.language.as_deref().filter(|l| !l.is_empty()) {
        let languages = &crutches.languages;
        if !languages.is_empty() && !languages.iter().any(|l| l == language) {
            return Ok(Some(Filtered::Filter));
        }
    }
    if st.reblog_of_id.is_some() && s.reblog.is_none() {
        return Ok(Some(Filtered::Filter));
    }
    if crutches.blocks_any_or_boosted || crutches.blocked_by_author {
        return Ok(Some(Filtered::Filter));
    }
    let should_filter = if s.addressed() && s.mentions.contains(&receiver) {
        // eunha, after X: a reply that mentions the receiver reaches them.
        false
    } else if s.addressed() && s.self_reply() {
        // eunha, after X: a reply to oneself only as the continuation of a
        // thread of one's own (`crate::feed::SelfThread`).
        match &s.self_thread {
            Some(thread) => {
                let followed = following_any(state, list, &thread.addressees, crutches).await?;
                thread.filtered(receiver, |a| followed.contains(&a))
            }
            None => true,
        }
    } else if let (true, Some(reply_to)) = (s.addressed(), s.addressee()) {
        let following = following_any(state, list, &[reply_to], crutches)
            .await?
            .contains(&reply_to);
        !following && receiver != reply_to && st.account_id != reply_to
    } else if s.addressed() {
        // It opens by mentioning an account that is not known here, whom
        // nobody here follows.
        true
    } else if s.reblog.is_some() {
        crutches.hides_reblogs || crutches.blocked_by_boosted || crutches.blocks_boosted_domain
    } else {
        false
    };
    Ok(should_filter.then_some(Filtered::Filter))
}

/// Which of `targets` count as followed for a reply reaching `receiver`'s
/// home (`crutches[:following]`), or one of their lists, as its
/// `replies_policy` says.
async fn following_any(
    state: &AppState,
    list: Option<&DistributingList>,
    targets: &[i64],
    crutches: &Crutches,
) -> anyhow::Result<Vec<i64>> {
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    Ok(match list {
        Some(list) if list.replies_policy == 0 => {
            sqlx::query_scalar!(
                "SELECT account_id FROM list_accounts WHERE list_id = $1 AND account_id = ANY($2)",
                list.id,
                targets
            )
            .fetch_all(&state.db)
            .await?
        }
        Some(list) if list.replies_policy != 1 => Vec::new(),
        _ => targets
            .iter()
            .copied()
            .filter(|target| crutches.following.contains(target))
            .collect(),
    })
}

/// `FeedManager#filter_from_tags?`.
fn filter_from_tags(s: &Subject, receiver: i64, crutches: &Crutches) -> bool {
    receiver == s.status.account_id
        || crutches.blocks_any
        || crutches.blocked_by_author
        || crutches.blocks_author_domain
}

/// `RemoveStatusService#call`, for its streaming messages: `delete` to the
/// homes and lists the status was pushed to, and, unless `skip_streaming`,
/// to the accounts it mentions and the public and hashtag streams. Each boost
/// of it is removed by a `RemoveStatusService` of its own
/// ([`crate::remove_status`]). Call it after the status was discarded and
/// before the feeds let go of it.
pub async fn remove(state: &AppState, status_id: i64, skip_streaming: bool) {
    if let Err(error) = try_remove(state, status_id, true, skip_streaming).await {
        tracing::warn!(%error, status_id, "could not stream a deletion");
    }
}

/// `BatchedRemoveStatusService`'s streaming messages for one status: the
/// homes, lists and public and hashtag streams, but not the mentioned
/// accounts, and its boosts are removed by the caller.
pub async fn remove_batched(state: &AppState, status_id: i64) {
    if let Err(error) = try_remove(state, status_id, false, false).await {
        tracing::warn!(%error, status_id, "could not stream a deletion");
    }
}

/// `remove_from_self if @account.local?`, `remove_from_followers` and
/// `remove_from_lists`: `FeedManager#unpush_from_home` and
/// `#unpush_from_list`, which publish `delete` only where `remove_from_feed`
/// takes the status out: a feed that holds it (`crate::feed::home_holds`).
async fn unpush(
    state: &AppState,
    status_id: i64,
    author_id: i64,
    local: bool,
) -> anyhow::Result<()> {
    let bus = &state.streaming;
    {
        let candidates = sqlx::query_scalar!(
            r#"SELECT u.account_id FROM users u
               WHERE (u.account_id = $1 AND $2)
                  OR (u.current_sign_in_at >= now() - make_interval(days => $3)
                      AND EXISTS (SELECT 1 FROM follows f
                                  WHERE f.account_id = u.account_id AND f.target_account_id = $1))"#,
            author_id,
            local,
            ACTIVE_DAYS,
        )
        .fetch_all(&state.db)
        .await?;
        for account_id in bus.subscribed_ids("timeline:", candidates).await {
            if crate::feed::home_holds(
                &mut state.redis.clone(),
                &state.redis_keys,
                account_id,
                status_id,
            )
            .await
            {
                bus.delete(&format!("timeline:{account_id}"), status_id)
                    .await;
            }
        }
    }

    {
        let candidates = sqlx::query_scalar!(
            r#"SELECT DISTINCT l.id FROM lists l
               JOIN list_accounts la ON la.list_id = l.id
               JOIN users u ON u.account_id = l.account_id
               WHERE la.account_id = $1
                 AND (la.follow_id IS NOT NULL OR l.account_id = $1)
                 AND u.current_sign_in_at >= now() - make_interval(days => $2)"#,
            author_id,
            ACTIVE_DAYS,
        )
        .fetch_all(&state.db)
        .await?;
        for list_id in bus.subscribed_ids("timeline:list:", candidates).await {
            if crate::feed::list_holds(
                &mut state.redis.clone(),
                &state.redis_keys,
                list_id,
                status_id,
            )
            .await
            {
                bus.delete(&format!("timeline:list:{list_id}"), status_id)
                    .await;
            }
        }
    }
    Ok(())
}

/// `mentions` is a `RemoveStatusService`, which also streams to the
/// mentioned accounts (`remove_from_mentions`); `skip_streaming` leaves out
/// the mentioned, hashtag and public streams, as its option of that name does.
async fn try_remove(
    state: &AppState,
    status_id: i64,
    mentions: bool,
    skip_streaming: bool,
) -> anyhow::Result<()> {
    let Some(status) = sqlx::query!(
        r#"SELECT s.id, s.account_id, s.visibility, s.reblog_of_id,
                  a.domain IS NULL AS "local!",
                  EXISTS (SELECT 1 FROM media_attachments m
                          WHERE m.status_id = s.id
                            AND (s.ordered_media_attachment_ids IS NULL
                                 OR m.id = ANY(s.ordered_media_attachment_ids))) AS "with_media!"
           FROM statuses s JOIN accounts a ON a.id = s.account_id WHERE s.id = $1"#,
        status_id
    )
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(());
    };
    let bus = &state.streaming;
    unpush(state, status.id, status.account_id, status.local).await?;

    // A boost mentions nobody and carries no hashtags or media.
    if status.reblog_of_id.is_some() || skip_streaming {
        return Ok(());
    }

    // `remove_from_mentions`.
    if mentions {
        let mentioned = sqlx::query_scalar!(
            "SELECT account_id FROM mentions WHERE status_id = $1 AND NOT silent",
            status.id
        )
        .fetch_all(&state.db)
        .await?;
        for account_id in mentioned {
            bus.delete(&format!("timeline:{account_id}"), status.id)
                .await;
        }
    }

    if status.visibility == vis::PUBLIC {
        // `remove_from_hashtags`.
        let tags = sqlx::query_scalar!(
            r#"SELECT t.name FROM statuses_tags st JOIN tags t ON t.id = st.tag_id
               WHERE st.status_id = $1"#,
            status.id
        )
        .fetch_all(&state.db)
        .await?;
        for name in tags {
            let name = name.to_lowercase();
            bus.delete(&format!("timeline:hashtag:{name}"), status.id)
                .await;
            if status.local {
                bus.delete(&format!("timeline:hashtag:{name}:local"), status.id)
                    .await;
            }
        }
        // `remove_from_public` and `remove_from_media if @status.with_media?`.
        let scope = if status.local { "local" } else { "remote" };
        bus.delete("timeline:public", status.id).await;
        bus.delete(&format!("timeline:public:{scope}"), status.id)
            .await;
        if status.with_media {
            bus.delete("timeline:public:media", status.id).await;
            bus.delete(&format!("timeline:public:{scope}:media"), status.id)
                .await;
        }
    }
    Ok(())
}

/// `NotifyService#push_notification!`'s streaming half: the notification as
/// rendered for its recipient, when the recipient is streaming.
pub async fn notification(state: &AppState, recipient_id: i64, notification_id: i64) {
    if !state.streaming.is_online(recipient_id).await {
        return;
    }
    let Some(rendered) =
        crate::api::mastodon::notifications::render_notification(state, notification_id).await
    else {
        return;
    };
    if let Ok(mut payload) = serde_json::from_str::<Value>(&rendered) {
        crate::api::mastodon::feature_approval::hydrate(state, recipient_id, &mut payload).await;
        state.streaming.notification(recipient_id, payload).await;
    }
}

/// The accounts `FeedManager#with_active_accounts` yields that are streaming
/// their home timeline: who an announcement message goes to.
async fn active_home_subscribers(state: &AppState) -> anyhow::Result<Vec<i64>> {
    let active = sqlx::query_scalar!(
        r#"SELECT account_id FROM users
           WHERE current_sign_in_at >= now() - make_interval(days => $1)"#,
        ACTIVE_DAYS,
    )
    .fetch_all(&state.db)
    .await?;
    Ok(state.streaming.subscribed_ids("timeline:", active).await)
}

/// `PublishScheduledAnnouncementWorker`, `UnpublishAnnouncementWorker` and
/// `PublishAnnouncementReactionWorker`: one message, the same for everyone,
/// to each active account's `timeline:<id>` with a subscriber.
pub async fn to_active_accounts(state: &AppState, message: Value) {
    match active_home_subscribers(state).await {
        Ok(accounts) => {
            for account_id in accounts {
                state
                    .streaming
                    .publish(&format!("timeline:{account_id}"), message.clone())
                    .await;
            }
        }
        Err(error) => tracing::warn!(%error, "could not stream an announcement"),
    }
}
