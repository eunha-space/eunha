//! The background tasks every instance runs besides serving requests: its
//! schedules, scheduled posts, account deletions and the instances view.
//!
//! Mastodon: config/sidekiq.yml
//! Mastodon: app/workers/scheduler/scheduled_statuses_scheduler.rb
//! Mastodon: app/workers/publish_scheduled_status_worker.rb
//! Mastodon: app/workers/scheduler/instance_refresh_scheduler.rb
//! Mastodon: app/workers/scheduler/suspended_user_cleanup_scheduler.rb
//! Mastodon: app/workers/admin/account_deletion_worker.rb

use std::future::Future;
use std::time::Duration;

use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::state::AppState;

/// How long a stopped instance's background task may take to finish the pass it
/// is in before it is dropped where it stands. Every loop notices a stop between
/// passes and while it sleeps, so this only bounds a pass that is slow — a large
/// delivery batch, an account deletion. Dropping one loses no work: a claimed
/// job's lock goes stale, and a worker takes it up again.
pub const STOP_GRACE: Duration = Duration::from_secs(20);

/// Spawns all of an instance's background tasks, each in the tenant's span so
/// that what they log names the instance, and returns them so that stopping the
/// instance can wait for them.
///
/// Given `turns`, they begin once the instance gets one, so that a process
/// starting many does not have all of them open their pools at once, or as soon
/// as it is in use ([`take_turn`]). Without, they begin at once.
pub fn spawn(
    state: AppState,
    turns: Option<std::sync::Arc<tokio::sync::Semaphore>>,
) -> Vec<JoinHandle<()>> {
    let _tenant = crate::tenants::span(&state.instance.local_domain).entered();
    match turns {
        Some(turns) => drop(crate::tenants::spawn(take_turn(state.clone(), turns))),
        None => state.queues.begin.cancel(),
    }
    // The schedules. A self-destructing instance runs its own alone, as
    // Mastodon replaces `Sidekiq.schedule` with `SelfDestructScheduler`.
    let mut tasks = if crate::self_destruct::enabled(&state.instance) {
        tracing::warn!("self-destruct mode: running no schedule but the self-destruct");
        vec![until_stopped(
            &state,
            "self-destruct",
            crate::scheduled_tasks::run(
                state.clone(),
                &crate::scheduled_tasks::SELF_DESTRUCT,
                |state| async move {
                    if let Err(error) = crate::self_destruct::perform(&state).await {
                        tracing::error!(%error, "self-destruct pass failed");
                    }
                },
            ),
        )]
    } else {
        schedules(&state)
    };
    // Listening from the start, so that no wake-up is lost while the loops it
    // is for wait to begin.
    tasks.push(until_stopped_at_once(
        &state,
        "wake-up relay",
        relay_wakes(state.clone()),
    ));
    if let Some(encryptor) = state.encryptor.clone() {
        let db = state.db.clone();
        tasks.push(until_stopped(&state, "encryption key check", async move {
            crate::encryption_keys::check_and_report(&db, &encryptor).await;
        }));
    }
    tasks.push(until_stopped(
        &state,
        "media queue",
        crate::api::mastodon::media::run_media_queue(state.clone()),
    ));
    tasks.push(until_stopped(
        &state,
        "archive queue",
        crate::portability::backup::run_queue(state.clone()),
    ));
    // The FASPs the configuration declares, set up in the background: a
    // configuration that changed restarts the instance, so this runs again.
    tasks.push(until_stopped(&state, "declared FASPs", {
        let state = state.clone();
        async move { crate::fasp::declared::reconcile_later(&state).await }
    }));
    tasks.push(until_stopped(&state, "declared moderation lists", {
        let state = state.clone();
        async move { crate::moderation::declared_lists::reconcile_later(&state).await }
    }));

    // Queue loops are sized from `[workers]` in config. Each loop claims work
    // with `FOR UPDATE SKIP LOCKED`, so adding loops within this process scales
    // the same way adding processes would.
    let workers = state.config.workers.sanitized();
    for _ in 0..workers.delivery_workers {
        let deliverer = state.deliverer.clone();
        let stop = state.stop.clone();
        tasks.push(until_stopped(&state, "delivery queue", async move {
            deliverer.run_until(stop.cancelled_owned()).await;
        }));
    }
    for index in 0..workers.job_workers {
        tasks.push(until_stopped(
            &state,
            "job queue",
            crate::jobs::run(state.clone(), index),
        ));
    }
    tracing::info!(
        job_workers = workers.job_workers,
        job_concurrency = workers.job_concurrency,
        delivery_workers = workers.delivery_workers,
        delivery_concurrency = workers.delivery_concurrency,
        "background queues started"
    );
    tasks
}

/// The timed tasks: what Mastodon's *config/sidekiq.yml* schedules, each run
/// on its schedule by [`crate::scheduled_tasks`].
fn schedules(state: &AppState) -> Vec<JoinHandle<()>> {
    use crate::scheduled_tasks::{self as tasks, run};
    let mut handles = vec![
        until_stopped_at_once(state, "scheduled statuses", {
            let state = state.clone();
            async move {
                begun_or_scheduled_status_due(&state).await;
                run_scheduled_statuses(state).await;
            }
        }),
        until_stopped(
            state,
            "suspended account cleanup",
            run_suspended_account_cleanup(state.clone()),
        ),
        until_stopped(
            state,
            "trends refresh",
            run(state.clone(), &tasks::TRENDS_REFRESH, |state| async move {
                if let Err(e) = crate::trends::refresh(&state).await {
                    tracing::error!(error = %e, "trends refresh failed");
                }
            }),
        ),
        until_stopped(
            state,
            "trends review",
            run(
                state.clone(),
                &tasks::TRENDS_REVIEW_NOTIFICATIONS,
                |state| async move {
                    if let Err(e) = crate::trends::request_review(&state).await {
                        tracing::error!(error = %e, "trends review request failed");
                    }
                },
            ),
        ),
        until_stopped(
            state,
            "instances refresh",
            run(
                state.clone(),
                &tasks::INSTANCE_REFRESH,
                |state| async move {
                    refresh_instances_and_index(&state).await;
                },
            ),
        ),
        until_stopped(
            state,
            "user cleanup",
            run(state.clone(), &tasks::USER_CLEANUP, |state| async move {
                crate::email_subscriptions::perform_user_cleanup(&state).await;
            }),
        ),
        until_stopped(
            state,
            "delivery cleanup",
            crate::federation::delivery::run_delivery_cleanup(state.clone()),
        ),
        until_stopped(
            state,
            "vacuum",
            run(state.clone(), &tasks::VACUUM, |state| async move {
                crate::vacuum::perform(&state).await;
            }),
        ),
        until_stopped(
            state,
            "IP cleanup",
            run(state.clone(), &tasks::IP_CLEANUP, |state| async move {
                if let Err(error) = crate::ip_cleanup::perform(&state).await {
                    tracing::error!(%error, "IP cleanup failed");
                }
            }),
        ),
        until_stopped(
            state,
            "account statuses cleanup",
            run_statuses_cleanup(state.clone()),
        ),
        until_stopped(
            state,
            "collection item cleanup",
            run(
                state.clone(),
                &tasks::COLLECTION_ITEM_CLEANUP,
                |state| async move {
                    if let Err(error) = crate::collection_item_cleanup::perform(&state.db).await {
                        tracing::error!(%error, "collection item cleanup failed");
                    }
                },
            ),
        ),
        until_stopped(
            state,
            "moderation list synchronization",
            run(
                state.clone(),
                &tasks::MODERATION_LIST_SYNCHRONIZATION,
                |state| async move {
                    if let Err(error) = crate::moderation::lists::run_scheduled(&state).await {
                        tracing::error!(%error, "moderation list synchronization failed");
                    }
                },
            ),
        ),
        until_stopped(
            state,
            "server checks",
            run(state.clone(), &tasks::SERVER_CHECKS, |state| async move {
                if let Err(error) = crate::server_checks::run_scheduled(&state).await {
                    tracing::error!(%error, "server checks failed");
                }
            }),
        ),
        until_stopped(
            state,
            "pending accounts notification",
            run(
                state.clone(),
                &tasks::PENDING_ACCOUNTS_NOTIFICATION,
                |state| async move {
                    if let Err(error) =
                        crate::accounts::notify_staff_about_postponed_accounts(&state).await
                    {
                        tracing::error!(%error, "pending accounts notification failed");
                    }
                },
            ),
        ),
        until_stopped(
            state,
            "announcement schedule",
            run_scheduled_announcements(state.clone()),
        ),
        until_stopped(
            state,
            "follow recommendations",
            run(
                state.clone(),
                &tasks::FOLLOW_RECOMMENDATIONS,
                |state| async move {
                    if let Err(error) = crate::suggestions::refresh(&state).await {
                        tracing::error!(%error, "follow recommendations refresh failed");
                    }
                },
            ),
        ),
        until_stopped(
            state,
            "auto-close registrations",
            run(
                state.clone(),
                &tasks::AUTO_CLOSE_REGISTRATIONS,
                |state| async move {
                    if let Err(error) = crate::auto_close_registrations::check(&state).await {
                        tracing::warn!(%error, "could not check for active moderators");
                    }
                },
            ),
        ),
        until_stopped(
            state,
            "FASP follow recommendation cleanup",
            run(
                state.clone(),
                &tasks::FASP_FOLLOW_RECOMMENDATION_CLEANUP,
                |state| async move {
                    crate::fasp::workers::clean_up_follow_recommendations(&state).await;
                },
            ),
        ),
    ];
    // `return unless Chewy.enabled?`: without Elasticsearch there is nothing
    // to drain, and no reason to wake every minute to find that out.
    if state.search.is_some() {
        handles.push(until_stopped(
            state,
            "search indexing",
            run(state.clone(), &tasks::INDEXING, |state| async move {
                if let Err(error) = crate::search::elasticsearch::indexing::drain(&state).await {
                    tracing::warn!(%error, "could not import queued search index updates; they stay queued");
                }
            }),
        ));
    }
    handles
}

/// How long an instance waits at most for its connections to close, before its
/// turn to begin its background tasks and before it gives that up.
const TURN: Duration = Duration::from_secs(60);

/// Let the instance's background tasks begin once the connection it was started
/// with has closed and it gets one of `turns`, and keep the turn until the
/// connections they opened have closed too. An instance that is in use needs
/// no turn, and gives back the one it has.
async fn take_turn(state: AppState, turns: std::sync::Arc<tokio::sync::Semaphore>) {
    until_unconnected(&state).await;
    let turn = if state.queues.asleep() {
        tokio::select! {
            turn = turns.acquire() => turn.ok(),
            () = state.queues.until_in_use(&state.stop, Duration::MAX) => None,
        }
    } else {
        None
    };
    state.queues.begin.cancel();
    if turn.is_some() {
        // Give them the time to connect first.
        state
            .queues
            .until_in_use(&state.stop, Duration::from_secs(5))
            .await;
        until_unconnected(&state).await;
    }
}

/// Wait until the instance has no database connection open, for a minute at
/// most, or is in use or stopped.
async fn until_unconnected(state: &AppState) {
    let until = tokio::time::Instant::now() + TURN;
    while state.db.size() > 0
        && state.queues.asleep()
        && !state.stop.is_cancelled()
        && tokio::time::Instant::now() < until
    {
        state
            .queues
            .until_in_use(&state.stop, Duration::from_secs(1))
            .await;
    }
}

/// Wait until the instance's background tasks may begin, or a scheduled post
/// falls due: a member chose its time, so it does not wait for a turn.
async fn begun_or_scheduled_status_due(state: &AppState) {
    while !state.queues.begin.is_cancelled() {
        let due = match next_scheduled_status_due(state).await {
            Ok(Some(due)) => Duration::try_from_secs_f64(due.max(0.0)).unwrap_or(Duration::MAX),
            Ok(None) => Duration::MAX,
            // The loop says what is wrong.
            Err(_) => return,
        };
        tokio::select! {
            () = state.stop.cancelled() => return,
            () = state.queues.begin.cancelled() => return,
            () = tokio::time::sleep(due) => return,
            // One may have been scheduled, but this is also raised when the
            // relay connects: look again, once the connection is back in the
            // pool to look with.
            () = state.queues.scheduled_statuses.notified() => {
                rest(&state.stop, Duration::from_millis(250)).await;
            }
        }
    }
}

/// [`until_stopped_at_once`], once the instance's background tasks may begin
/// ([`take_turn`]).
fn until_stopped(
    state: &AppState,
    task: &'static str,
    work: impl Future<Output = ()> + Send + 'static,
) -> JoinHandle<()> {
    let queues = state.queues.clone();
    let stop = state.stop.clone();
    // On the heap before it is wrapped any further: these are large, and an
    // unoptimised build copies each onto the stack at every layer.
    let work = Box::pin(work);
    until_stopped_at_once(state, task, async move {
        tokio::select! {
            () = stop.cancelled() => return,
            () = queues.begin.cancelled() => {}
        }
        work.await;
    })
}

/// Spawn `work`, one of the loops above, which returns by itself once the
/// instance is stopped and it has finished the pass it was in — or is dropped,
/// if that takes longer than [`STOP_GRACE`].
fn until_stopped_at_once(
    state: &AppState,
    task: &'static str,
    work: impl Future<Output = ()> + Send + 'static,
) -> JoinHandle<()> {
    let work = Box::pin(work);
    let stop = state.stop.clone();
    crate::tenants::spawn(async move {
        tokio::select! {
            () = work => {}
            () = async {
                stop.cancelled().await;
                tokio::time::sleep(STOP_GRACE).await;
            } => {
                tracing::warn!(task, "background task still busy after the grace period; dropped");
            }
        }
    })
}

/// Sleep for `nap`, or until the instance is stopped.
pub async fn rest(stop: &CancellationToken, nap: Duration) {
    tokio::select! {
        () = stop.cancelled() => {}
        () = tokio::time::sleep(nap) => {}
    }
}

// ── Queue wake-ups ────────────────────────────────────────────────────────

/// One wake-up per durable queue, raised by whoever enqueues a job.
///
/// Jobs are mostly enqueued by requests this process serves, so the loop
/// draining a queue can be told about them rather than finding them by
/// polling. Polling every half-second cost an idle instance three
/// transactions a second and kept a database connection open for good, which
/// on a host of mostly idle tenants is most of what those tenants cost.
///
/// What another process serving the instance enqueues — `eunha accounts`, the
/// other process of a blue-green deploy — reaches this one over Redis
/// ([`QueueWakes::raise`] publishes each wake-up on [`WAKE_CHANNEL`], and
/// [`relay_wakes`] passes on what other processes publish). A retry whose
/// `run_at` comes due is woken for at that time. So a loop with nothing due
/// sleeps for `[workers] queue_idle_poll_seconds`, a day unless configured,
/// which only matters if a wake-up was lost.
///
/// The timed tasks have wake-ups too, for when the next thing they are waiting
/// for moves earlier than the time they went to sleep until.
#[derive(Default)]
pub struct QueueWakes {
    pub delivery: tokio::sync::Notify,
    pub media: tokio::sync::Notify,
    /// A job was queued (crate::jobs).
    pub jobs: tokio::sync::Notify,
    /// An archive takeout was requested.
    pub backups: tokio::sync::Notify,
    /// A scheduled status was created or moved.
    pub scheduled_statuses: tokio::sync::Notify,
    /// An announcement was created, changed or published, so one may now fall
    /// due, or end, sooner.
    pub announcements: tokio::sync::Notify,
    /// An account's automated post deletion policy was saved.
    pub statuses_cleanup: tokio::sync::Notify,
    /// An account was queued for deletion.
    pub account_deletions: tokio::sync::Notify,
    /// When the instance was last in use; see [`QueueWakes::asleep`].
    in_use: InUse,
    /// Cancelled once the instance's background tasks may begin
    /// ([`take_turn`]).
    begin: CancellationToken,
    /// The process that counts whether the instance is in use, when one does.
    capacity: std::sync::OnceLock<std::sync::Weak<crate::capacity::Capacity>>,
    /// Tells these wake-ups from those of the instance's other processes on
    /// [`WAKE_CHANNEL`], picked at random when first needed.
    sender: std::sync::OnceLock<u64>,
    /// Where wake-ups are published for the instance's other processes; set
    /// once the instance's streaming bus exists.
    relay: std::sync::OnceLock<crate::streaming::StreamBus>,
    /// Wake-ups being published, by [`Wake`]: one in flight already tells
    /// the other processes to look, so another is not sent until it lands.
    publishing: [std::sync::atomic::AtomicBool; Wake::ALL.len()],
}

/// How long after it was last used ([`mark_in_use`]) an instance counts as in use. Past it,
/// the timed tasks that run more often than daily keep to once a day
/// ([`QueueWakes::asleep`]).
pub const IN_USE_FOR: Duration = Duration::from_secs(60 * 60);

/// When the instance was last in use, as seconds on this process's monotonic
/// clock since it started, and a wake-up for whoever waits for it to be.
#[derive(Default)]
struct InUse {
    /// Zero while it has not been in use since this process started.
    at: std::sync::atomic::AtomicU64,
    woken: tokio::sync::Notify,
}

fn process_clock() -> Duration {
    static STARTED: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    STARTED.get_or_init(std::time::Instant::now).elapsed()
}

/// The Redis channel, under the instance's key prefix, that a process
/// publishes its wake-ups on for the instance's other processes.
pub const WAKE_CHANNEL: &str = "eunha:wake";

/// What a wake-up is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Wake {
    Delivery,
    Media,
    Jobs,
    Backups,
    ScheduledStatuses,
    Announcements,
    StatusesCleanup,
    AccountDeletions,
}

impl Wake {
    pub const ALL: [Wake; 8] = [
        Wake::Delivery,
        Wake::Media,
        Wake::Jobs,
        Wake::Backups,
        Wake::ScheduledStatuses,
        Wake::Announcements,
        Wake::StatusesCleanup,
        Wake::AccountDeletions,
    ];

    fn index(self) -> usize {
        Self::ALL
            .iter()
            .position(|wake| *wake == self)
            .expect("every wake is in ALL")
    }
}

/// Wake-ups this process is publishing, of every instance it serves.
static PUBLISHING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static PUBLISHED: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// Wait, at most `limit`, for every wake-up this process raised to be
/// published: what a command that queued work does before it exits.
pub async fn wakes_published(limit: Duration) {
    let _ = tokio::time::timeout(limit, async {
        loop {
            let published = PUBLISHED.notified();
            if PUBLISHING.load(std::sync::atomic::Ordering::Acquire) == 0 {
                return;
            }
            published.await;
        }
    })
    .await;
}

impl QueueWakes {
    /// Have `capacity` say when the instance's timed tasks may run.
    pub(crate) fn count_in(&self, capacity: &std::sync::Arc<crate::capacity::Capacity>) {
        let _ = self.capacity.set(std::sync::Arc::downgrade(capacity));
    }

    pub(crate) fn capacity(&self) -> Option<std::sync::Arc<crate::capacity::Capacity>> {
        self.capacity.get()?.upgrade()
    }

    pub(crate) fn sender(&self) -> u64 {
        *self.sender.get_or_init(rand::random)
    }

    /// Publish wake-ups on `bus` from now on.
    pub fn relay_through(&self, bus: crate::streaming::StreamBus) {
        let _ = self.relay.set(bus);
    }

    fn notify(&self, wake: Wake) -> &tokio::sync::Notify {
        match wake {
            Wake::Delivery => &self.delivery,
            Wake::Media => &self.media,
            Wake::Jobs => &self.jobs,
            Wake::Backups => &self.backups,
            Wake::ScheduledStatuses => &self.scheduled_statuses,
            Wake::Announcements => &self.announcements,
            Wake::StatusesCleanup => &self.statuses_cleanup,
            Wake::AccountDeletions => &self.account_deletions,
        }
    }

    /// Wake the loop for `wake` here, and in every other process serving the
    /// instance.
    pub fn raise(self: &std::sync::Arc<Self>, wake: Wake) {
        self.notify(wake).notify_one();
        let Some(bus) = self.relay.get().cloned() else {
            return;
        };
        let publishing = &self.publishing[wake.index()];
        if publishing.swap(true, std::sync::atomic::Ordering::AcqRel) {
            return;
        }
        let wakes = self.clone();
        PUBLISHING.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        crate::tenants::spawn(async move {
            bus.publish(
                WAKE_CHANNEL,
                serde_json::json!({"wake": wake, "from": wakes.sender()}),
            )
            .await;
            wakes.publishing[wake.index()].store(false, std::sync::atomic::Ordering::Release);
            if PUBLISHING.fetch_sub(1, std::sync::atomic::Ordering::AcqRel) == 1 {
                PUBLISHED.notify_waiters();
            }
        });
    }

    /// Note that the instance is in use: a member's request, a change
    /// somebody made, or an activity from another server ([`mark_in_use`]).
    pub fn mark_in_use(&self) {
        // At least one second, so that zero still means never.
        let now = process_clock().as_secs().max(1);
        let before = self
            .in_use
            .at
            .swap(now, std::sync::atomic::Ordering::Relaxed);
        if before == 0 || now.saturating_sub(before) >= IN_USE_FOR.as_secs() {
            self.in_use.woken.notify_waiters();
        }
    }

    /// Whether nothing has used the instance for [`IN_USE_FOR`], or at all
    /// since this process started. The timed tasks that Mastodon runs more
    /// often than daily keep to once a day while it is, so that an instance
    /// nobody uses touches its database only for its daily maintenance.
    pub fn asleep(&self) -> bool {
        let at = self.in_use.at.load(std::sync::atomic::Ordering::Relaxed);
        at == 0 || process_clock().as_secs().saturating_sub(at) >= IN_USE_FOR.as_secs()
    }

    /// Sleep until the instance is in use again, `nap` has passed, or it is
    /// stopped.
    pub async fn until_in_use(&self, stop: &CancellationToken, nap: Duration) {
        let woken = self.in_use.woken.notified();
        if !self.asleep() {
            return;
        }
        tokio::select! {
            () = stop.cancelled() => {}
            () = woken => {}
            () = tokio::time::sleep(nap) => {}
        }
    }

    /// Wake every loop here, as a wake-up from another process would.
    fn notify_all(&self) {
        for wake in Wake::ALL {
            self.notify(wake).notify_one();
        }
    }
}

/// Whether a request puts the instance in use ([`QueueWakes::asleep`]): one a
/// member signed, or one that changed something, such as a sign-up or a
/// sign-in. Reading without signing in does not, since crawlers, scanners and
/// a control plane's checks reach every instance, used or not. Nor does a
/// delivery to an inbox, which counts by what it brings
/// ([`activity_is_use`]), nor a provider arranging what it is sent
/// ([`crate::fasp`]). A streaming connection, which signs in for itself, is
/// marked where it does.
fn request_is_use(
    method: &axum::http::Method,
    path: &str,
    member: bool,
    status: axum::http::StatusCode,
) -> bool {
    member
        || (!method.is_safe()
            && (status.is_success() || status.is_redirection())
            && !path.ends_with("/inbox")
            && !path.starts_with("/api/fasp/"))
}

/// Whether an activity that arrived puts the instance in use. A `Delete` does
/// not: a server that deletes an account tells every server it knows of,
/// whether or not anyone there had heard of it.
pub fn activity_is_use(activity_type: &str) -> bool {
    activity_type != "Delete"
}

/// Mark the instance in use for the requests that say it is
/// ([`request_is_use`]). A member's is marked before it is answered.
pub async fn mark_in_use(
    state: AppState,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let member = req
        .extensions()
        .get::<crate::middleware::AuthenticatedUser>()
        .is_some();
    if member {
        state.queues.mark_in_use();
        return next.run(req).await;
    }
    let method = req.method().clone();
    let path = req.uri().path().to_owned();
    let response = next.run(req).await;
    if request_is_use(&method, &path, member, response.status()) {
        state.queues.mark_in_use();
    }
    response
}

/// Pass on to this process's loops the wake-ups the instance's other
/// processes publish, and wake every loop each time the connection to Redis
/// is made again, since what was published meanwhile is lost.
pub async fn relay_wakes(state: AppState) {
    let mut connections = state.streaming.connections();
    let mut wakes = state.streaming.listen(WAKE_CHANNEL).await;
    loop {
        tokio::select! {
            () = state.stop.cancelled() => return,
            changed = connections.changed() => {
                if changed.is_err() {
                    return;
                }
                state.queues.notify_all();
                state.deliverer.wake();
                state.caches.forget_settings();
            }
            message = wakes.recv() => {
                let Some(message) = message else {
                    return;
                };
                if message.get("from").and_then(serde_json::Value::as_u64) == Some(state.queues.sender()) {
                    continue;
                }
                // A save of the site settings in another process
                // (crate::settings::changed).
                if message.get("settings").is_some() {
                    state.caches.forget_settings();
                    continue;
                }
                let Some(wake) = message
                    .get("wake")
                    .and_then(|wake| serde_json::from_value::<Wake>(wake.clone()).ok())
                else {
                    continue;
                };
                // Woken, but not in use: a process that starts queues work of
                // its own, and the one it replaces is still running. What
                // uses the instance is counted by the process it reaches.
                state.queues.notify(wake).notify_one();
                if wake == Wake::Delivery {
                    state.deliverer.wake();
                }
            }
        }
    }
}

/// Sleep after a queue loop found nothing to claim: until `due`, when the
/// next item can be claimed, or until `wake` is raised, or the instance is
/// stopped — and never longer than `ceiling`, the `[workers]
/// queue_idle_poll_seconds` backstop.
///
/// `Notify` keeps a permit raised while nobody was waiting, so a job enqueued
/// between an empty claim and this call ends the sleep at once instead of
/// waiting out the interval. Only a sleep with nothing due is jittered: what
/// falls due is woken for on time.
pub async fn idle_until(
    wake: &tokio::sync::Notify,
    stop: &CancellationToken,
    due: Option<Duration>,
    ceiling: Duration,
) {
    let nap = match due {
        Some(due) if due < ceiling => due,
        _ => jittered(ceiling, rand::random()),
    };
    sleep_or_wake(wake, stop, nap).await;
}

/// The most an idle sleep is shortened by, at random.
const IDLE_JITTER: f64 = 0.25;

/// `nap`, shortened by up to `IDLE_JITTER` of itself; `unit`, in `[0, 1)`, says
/// how far.
///
/// Tenants started together — every tenant on a host that has just restarted —
/// would otherwise wake together on every idle poll and open their whole pools
/// at once: a hundred started as one reached 200 connections. Jittering each
/// sleep independently lets them drift apart within a few rounds. It only ever
/// shortens a sleep, so a configured ceiling is still the longest anything
/// waits.
fn jittered(nap: Duration, unit: f64) -> Duration {
    nap.mul_f64(1.0 - unit.clamp(0.0, 1.0) * IDLE_JITTER)
}

// ── Timed tasks ───────────────────────────────────────────────────────────

/// How long a timed task sleeps before its next pass: until its next item is
/// due, but no less than `floor` and no more than `ceiling`.
///
/// Scheduled statuses and suspended account cleanup used to run
/// every minute or two whether or not anything was due, and every pass opened a
/// database connection, so an idle tenant was never without one for long. Most
/// tenants have nothing scheduled, and for them this is the
/// ceiling. The floor keeps an item that stays due — one whose work keeps
/// failing — from turning the loop into a busy one.
///
/// Only an idle nap, with nothing due before the ceiling, is `jittered` by
/// `jitter`; an item that falls due is woken for on time.
fn timed_task_nap(
    seconds_until_due: Option<f64>,
    floor: Duration,
    ceiling: Duration,
    jitter: f64,
) -> Duration {
    let ceiling = ceiling.max(floor);
    match seconds_until_due {
        Some(s) if s.is_finite() && s < ceiling.as_secs_f64() => {
            Duration::from_secs_f64(s.max(0.0)).max(floor)
        }
        _ => jittered(ceiling, jitter).max(floor),
    }
}

/// Sleep for `nap`, until `wake` says the next item may now be due sooner, or
/// until the instance is stopped.
async fn sleep_or_wake(wake: &tokio::sync::Notify, stop: &CancellationToken, nap: Duration) {
    tokio::select! {
        () = stop.cancelled() => {}
        _ = wake.notified() => {}
        _ = tokio::time::sleep(nap) => {}
    }
}

/// Shortest pause between passes when an item is due. Scheduled statuses and
/// polls fall due at a known instant, so a second is precise enough.
const TIMED_TASK_FLOOR: Duration = Duration::from_secs(1);

/// Shortest pause after a pass fails, which is the minute these tasks ran on:
/// a database that is down should not be asked again every second.
const TIMED_TASK_FAILURE_FLOOR: Duration = Duration::from_secs(60);

// ── Scheduled status publisher ────────────────────────────────────────────

async fn run_scheduled_statuses(state: AppState) {
    let ceiling = state.config.workers.sanitized().timed_task_idle_poll();
    while !state.stop.is_cancelled() {
        // One process at a time, or two would publish the same post twice.
        let mut published = Ok(());
        crate::scheduled_tasks::exclusive(
            &state,
            &crate::scheduled_tasks::SCHEDULED_STATUSES,
            async {
                published = publish_due_statuses(&state).await;
            },
        )
        .await;
        let floor = match published {
            Ok(()) => TIMED_TASK_FLOOR,
            Err(e) => {
                tracing::error!(error = %e, "scheduled status publish failed");
                TIMED_TASK_FAILURE_FLOOR
            }
        };
        let due = next_scheduled_status_due(&state).await.unwrap_or_else(|e| {
            tracing::error!(error = %e, "could not find when the next scheduled status is due");
            None
        });
        sleep_or_wake(
            &state.queues.scheduled_statuses,
            &state.stop,
            timed_task_nap(due, floor, ceiling, rand::random()),
        )
        .await;
    }
}

/// Seconds until the next schedule falls due — at its time, or at its retry
/// time after a failed attempt — or `None` when nothing is waiting. Measured
/// against the database's clock, which is the one `publish_due_statuses` uses.
pub async fn next_scheduled_status_due(state: &AppState) -> anyhow::Result<Option<f64>> {
    Ok(sqlx::query_scalar!(
        r#"SELECT EXTRACT(EPOCH FROM
                    min(GREATEST(s.scheduled_at::timestamptz, a.run_at)) - now())::float8
           FROM scheduled_statuses s
           LEFT JOIN eunha.scheduled_status_attempts a
             ON a.scheduled_status_id = s.id
           WHERE a.failed_at IS NULL"#,
    )
    .fetch_one(&state.db)
    .await?)
}

/// How many times a scheduled status that wrote nothing is retried before it is
/// parked. Combined with the backoff below this spans a couple of hours, so a
/// database blip or a restart doesn't cost anyone a post.
const SCHEDULED_STATUS_MAX_ATTEMPTS: i32 = 8;

/// Why a scheduled status could not be published, which decides whether it is
/// worth trying again.
enum PublishError {
    /// These params can never produce a status (the account is gone, the row
    /// carries no params). Retrying would fail identically every minute, so the
    /// schedule is dropped.
    Permanent(anyhow::Error),
    /// Nothing was written and the cause may not recur — a database error, a
    /// lock, a restart mid-publish. Safe to run again.
    Transient(anyhow::Error),
}

impl PublishError {
    fn error(&self) -> &anyhow::Error {
        match self {
            Self::Permanent(e) | Self::Transient(e) => e,
        }
    }
}

/// A failed `fetch_one` means the account no longer exists; anything else is
/// the database being unhappy, which may well pass.
fn classify_db(e: sqlx::Error, context: &str) -> PublishError {
    let msg = format!("{context}: {e}");
    match e {
        sqlx::Error::RowNotFound => PublishError::Permanent(anyhow::anyhow!(msg)),
        _ => PublishError::Transient(anyhow::anyhow!(msg)),
    }
}

pub async fn publish_due_statuses(state: &AppState) -> anyhow::Result<()> {
    // Skip schedules that are backing off from an earlier failure, and those
    // that have exhausted their attempts (kept, but no longer retried).
    let rows = sqlx::query!(
        r#"SELECT s.id, s.account_id, s.params
           FROM scheduled_statuses s
           LEFT JOIN eunha.scheduled_status_attempts a
             ON a.scheduled_status_id = s.id
           WHERE s.scheduled_at <= now()
             AND a.failed_at IS NULL
             AND (a.run_at IS NULL OR a.run_at <= now())
           ORDER BY s.scheduled_at ASC
           LIMIT 50"#,
    )
    .fetch_all(&state.db)
    .await?;

    for row in rows {
        match publish_one(state, row.id, row.account_id, &row.params).await {
            // The status exists now, so the schedule has been consumed even if
            // some follow-up step (fan-out, notifications) logged a failure.
            Ok(()) => forget_schedule(state, row.id).await?,
            Err(PublishError::Permanent(e)) => {
                tracing::warn!(id = row.id, error = %e, "scheduled status cannot be published; dropping");
                forget_schedule(state, row.id).await?;
            }
            Err(e @ PublishError::Transient(_)) => {
                record_publish_failure(state, row.id, e.error()).await?;
            }
        }
    }
    Ok(())
}

/// Drop a schedule and its retry bookkeeping.
async fn forget_schedule(state: &AppState, scheduled_id: i64) -> anyhow::Result<()> {
    sqlx::query!(
        "DELETE FROM eunha.scheduled_status_attempts WHERE scheduled_status_id = $1",
        scheduled_id,
    )
    .execute(&state.db)
    .await?;
    sqlx::query!("DELETE FROM scheduled_statuses WHERE id = $1", scheduled_id)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Count an attempt that wrote nothing and schedule the next one. Once the
/// attempts run out the schedule is parked rather than deleted, so the author
/// still sees the post they scheduled.
async fn record_publish_failure(
    state: &AppState,
    scheduled_id: i64,
    error: &anyhow::Error,
) -> anyhow::Result<()> {
    let err = crate::error::sanitize_error_text(&error.to_string());
    // Exponential backoff: 1m, 2m, 4m, … capped at an hour.
    let attempts = sqlx::query_scalar!(
        r#"INSERT INTO eunha.scheduled_status_attempts
             (scheduled_status_id, attempts, run_at, last_error, created_at, updated_at)
           VALUES ($1, 1, now() + interval '1 minute', $2, now(), now())
           ON CONFLICT (scheduled_status_id) DO UPDATE
             SET attempts = eunha.scheduled_status_attempts.attempts + 1,
                 run_at = now() + LEAST(
                     interval '1 hour',
                     interval '1 minute' * pow(2, eunha.scheduled_status_attempts.attempts)
                 ),
                 last_error = $2,
                 updated_at = now()
           RETURNING attempts"#,
        scheduled_id,
        err,
    )
    .fetch_one(&state.db)
    .await?;

    if attempts >= SCHEDULED_STATUS_MAX_ATTEMPTS {
        sqlx::query!(
            r#"UPDATE eunha.scheduled_status_attempts
               SET failed_at = now(), updated_at = now()
               WHERE scheduled_status_id = $1"#,
            scheduled_id,
        )
        .execute(&state.db)
        .await?;
        tracing::error!(
            id = scheduled_id,
            attempts,
            error = %err,
            "scheduled status still unpublished after every attempt; parked (schedule kept)"
        );
    } else {
        tracing::warn!(
            id = scheduled_id,
            attempts,
            error = %err,
            "scheduled status publish failed; will retry"
        );
    }
    Ok(())
}

/// Publish one scheduled status: `PublishScheduledStatusWorker`, which hands
/// the params to `PostStatusService` as the API does
/// ([`process_status`](crate::api::mastodon::statuses::process_status)), so a
/// scheduled post is written, distributed and federated as any other.
///
/// Retrying is safe because the status's id is chosen here: a failure before
/// the status was written leaves nothing behind and may be tried again, and
/// one after it was written still consumes the schedule, since running it
/// again would post a second time.
async fn publish_one(
    state: &AppState,
    scheduled_id: i64,
    account_id: i64,
    params: &Option<serde_json::Value>,
) -> Result<(), PublishError> {
    use crate::api::mastodon::statuses::{PollForm, PostStatusForm};
    let params = params
        .as_ref()
        .ok_or_else(|| PublishError::Permanent(anyhow::anyhow!("no params")))?;

    let account = sqlx::query_as!(
        crate::db::models::Account,
        "SELECT
         id, username, domain, public_key, created_at, updated_at, note, display_name, uri, url,
         avatar_file_name, avatar_content_type, avatar_file_size, avatar_updated_at,
         header_file_name, header_content_type, header_file_size, header_updated_at,
         avatar_remote_url, locked, header_remote_url, last_webfingered_at, inbox_url,
         outbox_url, shared_inbox_url, followers_url, protocol, memorial, moved_to_account_id,
         featured_collection_url, fields, actor_type, discoverable, also_known_as, silenced_at,
         suspended_at, hide_collections, avatar_storage_schema_version,
         header_storage_schema_version, suspension_origin, sensitized_at, trendable,
         reviewed_at, requested_review_at, indexable, attribution_domains, following_url,
         id_scheme, feature_approval_policy, avatar_description, header_description, show_media,
         show_media_replies, show_featured, collections_url, requested_deletion_at
         FROM accounts WHERE id = $1",
        account_id,
    )
    .fetch_one(&state.db)
    .await
    .map_err(|e| classify_db(e, "load scheduled status author"))?;
    // `return true if scheduled_status.account.user_disabled?`.
    let disabled = sqlx::query_scalar!(
        "SELECT disabled FROM users WHERE account_id = $1",
        account_id,
    )
    .fetch_optional(&state.db)
    .await
    .map_err(|e| classify_db(e, "load scheduled status author's user"))?
    .unwrap_or(false);
    if disabled {
        return Err(PublishError::Permanent(anyhow::anyhow!(
            "the account's user is disabled"
        )));
    }

    // The params as stored, by Mastodon (ids as numbers) or by eunha before
    // it stored them so (ids as strings).
    let string = |key: &str| params[key].as_str().map(str::to_owned);
    let id = |key: &str| match &params[key] {
        serde_json::Value::Number(n) => n.as_i64(),
        serde_json::Value::String(s) => s.parse::<i64>().ok(),
        _ => None,
    };
    let ids = |key: &str| {
        params[key].as_array().map(|ids| {
            ids.iter()
                .map(|id| match id {
                    serde_json::Value::String(s) => s.clone(),
                    other => other.to_string(),
                })
                .collect::<Vec<_>>()
        })
    };
    let poll = params["poll"].as_object().map(|poll| PollForm {
        options: poll
            .get("options")
            .and_then(|o| o.as_array())
            .map(|o| {
                o.iter()
                    .filter_map(|o| o.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
        expires_in: poll.get("expires_in").and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        }),
        multiple: poll.get("multiple").and_then(|v| v.as_bool()),
        hide_totals: poll.get("hide_totals").and_then(|v| v.as_bool()),
    });
    // A post scheduled before its author protected the account goes to
    // followers alone: refusing it here would lose it.
    let protected = crate::protected::is(&state.db, account_id)
        .await
        .map_err(|e| classify_app(e, "load whether the author is protected"))?;
    let visibility = string("visibility").map(|v| {
        if protected && crate::protected::is_wider(&v) {
            "private".to_owned()
        } else {
            v
        }
    });
    let form = PostStatusForm {
        status: string("text"),
        in_reply_to_id: id("in_reply_to_id").map(|id| id.to_string()),
        quoted_status_id: id("quoted_status_id").map(|id| id.to_string()),
        quote_approval_policy: None,
        spoiler_text: string("spoiler_text"),
        sensitive: params["sensitive"].as_bool(),
        language: string("language"),
        visibility,
        media_ids: ids("media_ids"),
        poll,
        scheduled_at: None,
        allowed_mentions: ids("allowed_mentions"),
        only_mention: ids("only_mention"),
    };

    // `PostStatusService#validate_media!` over the scheduled status's own
    // uploads, which `scheduled_status.destroy!` has handed back (`dependent:
    // :nullify`) before it runs. A refusal is raised past the worker's rescue
    // with the schedule already gone, so the post is never made.
    let media_ids = match crate::api::mastodon::statuses::validate_media(
        state,
        account.id,
        form.media_ids.as_deref(),
        None,
    )
    .await
    {
        Ok(ids) => ids,
        Err(e) => return Err(classify_app(e, "validate scheduled status media")),
    };
    // `options_hash[:quoted_status] = Status.find(quoted_status_id)`: a
    // quoted post that is gone is `RecordNotFound`, which the worker rescues
    // with the schedule already destroyed.
    let quoted = match form
        .quoted_status_id
        .as_deref()
        .and_then(|id| id.parse::<i64>().ok())
    {
        Some(quoted_id) => Some(
            sqlx::query_as!(
                crate::db::models::Status,
                "SELECT
                 id, uri, text, created_at, updated_at, in_reply_to_id, reblog_of_id, url,
                 sensitive, visibility, spoiler_text, reply, language, conversation_id, local,
                 account_id, application_id, in_reply_to_account_id, poll_id, deleted_at,
                 edited_at, trendable, ordered_media_attachment_ids, fetched_replies_at,
                 quote_approval_policy
                 FROM statuses WHERE id = $1 AND deleted_at IS NULL",
                quoted_id,
            )
            .fetch_optional(&state.db)
            .await
            .map_err(|e| classify_db(e, "load the quoted status"))?
            .ok_or_else(|| PublishError::Permanent(anyhow::anyhow!("the quoted status is gone")))?,
        ),
        None => None,
    };
    // `options[:quote_approval_policy]`, the bits the controller stored; none
    // in params written before it was kept, which the column's default is.
    let quote_policy = params["quote_approval_policy"]
        .as_i64()
        .and_then(|bits| i32::try_from(bits).ok())
        .unwrap_or(0);
    let application_id = id("application_id");

    let status_id = crate::snowflake::next_id();
    let posted = crate::api::mastodon::statuses::process_status(
        state,
        crate::api::mastodon::statuses::Posting {
            account: &account,
            application_id,
            form: &form,
            media_ids,
            quoted,
            quote_policy,
            status_id,
        },
    )
    .await;
    let error = match posted {
        Ok(_) => return Ok(()),
        Err(crate::api::mastodon::statuses::PostError::App(e)) => {
            classify_app(e, "publish scheduled status")
        }
        Err(crate::api::mastodon::statuses::PostError::UnexpectedMentions(_)) => {
            PublishError::Permanent(anyhow::anyhow!(
                "the post would mention accounts it was not allowed to"
            ))
        }
    };
    // Whatever failed after the status was written, it has been posted.
    let written = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM statuses WHERE id = $1) AS "e!""#,
        status_id,
    )
    .fetch_one(&state.db)
    .await
    .map_err(|e| classify_db(e, "look for the published status"))?;
    if written {
        tracing::error!(scheduled_id, status_id, error = %error.error(), "scheduled status published, but not all of what follows posting ran");
        return Ok(());
    }
    Err(error)
}

/// A database failure may pass; anything else the API would have refused
/// (`RecordInvalid`, `RecordNotFound`, `Mastodon::ValidationError`) will be
/// refused again.
fn classify_app(e: crate::error::AppError, context: &str) -> PublishError {
    match e {
        crate::error::AppError::Database(e) => classify_db(e, context),
        crate::error::AppError::Internal(e) => {
            PublishError::Transient(anyhow::anyhow!("{context}: {e}"))
        }
        e => PublishError::Permanent(anyhow::anyhow!("{context}: {e}")),
    }
}

/// `Scheduler::InstanceRefreshScheduler`, on the hour: `Instance.refresh`,
/// and `InstancesIndex.sync if Chewy.enabled?`.
async fn refresh_instances_and_index(state: &AppState) {
    if let Err(e) = refresh_instances(state).await {
        tracing::error!(error = %e, "instances refresh failed");
    }
    if state.search.is_some() {
        if let Err(error) = crate::search::elasticsearch::indexing::sync_instances(state).await {
            tracing::warn!(%error, "could not sync the instances index");
        }
    }
}

/// `Instance.refresh`, which refreshes the `instances` materialized view
/// concurrently. A view never populated (the schema creates it `WITH NO
/// DATA`) is filled plainly first, since PostgreSQL refuses `CONCURRENTLY` on
/// one.
pub async fn refresh_instances(state: &AppState) -> anyhow::Result<()> {
    let populated: bool = sqlx::query_scalar(
        "SELECT ispopulated FROM pg_matviews WHERE schemaname = 'public' AND matviewname = 'instances'",
    )
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(true);
    let sql = if populated {
        "REFRESH MATERIALIZED VIEW CONCURRENTLY public.instances"
    } else {
        "REFRESH MATERIALIZED VIEW public.instances"
    };
    sqlx::query(sql).execute(&state.db).await?;
    Ok(())
}

// ── Suspended account cleanup ─────────────────────────────────────────────

/// Mastodon's `Scheduler::SuspendedUserCleanupScheduler`: once a suspension has
/// stood for `DELAY_TO_DELETION`, the account's data is purged for good. Since
/// account deletion is expensive, only a few are processed per pass.
///
/// Between passes it sleeps until the oldest request comes due. It needs no
/// wake-up: a new request falls due `DELAY_TO_DELETION` after it is made, later
/// than anything already waiting and far later than the ceiling.
async fn run_suspended_account_cleanup(state: AppState) {
    let ceiling = state.config.workers.sanitized().timed_task_idle_poll();
    while !state.stop.is_cancelled() {
        crate::scheduled_tasks::exclusive(
            &state,
            &crate::scheduled_tasks::SUSPENDED_USER_CLEANUP,
            async {
                if let Err(e) = process_deletion_requests(&state).await {
                    tracing::error!(error = %e, "suspended account cleanup failed");
                }
            },
        )
        .await;
        let due = next_deletion_request_due(&state).await.unwrap_or_else(|e| {
            tracing::error!(error = %e, "could not find when the next deletion request is due");
            None
        });
        sleep_or_wake(
            &state.queues.account_deletions,
            &state.stop,
            timed_task_nap(due, DELETION_PASS_FLOOR, ceiling, rand::random()),
        )
        .await;
    }
}

/// `Scheduler::SuspendedUserCleanupScheduler`'s `interval: 1 minute`. A
/// request whose deletion keeps failing stays due, and is retried no faster.
const DELETION_PASS_FLOOR: Duration = Duration::from_secs(60);

/// Seconds until the oldest deletion request comes due, or `None` when there
/// are none. Uses this process's clock, as `process_deletion_requests` does.
async fn next_deletion_request_due(state: &AppState) -> anyhow::Result<Option<f64>> {
    let oldest = sqlx::query_scalar!("SELECT min(created_at) FROM account_deletion_requests")
        .fetch_one(&state.db)
        .await?;
    Ok(oldest.map(|created_at| {
        let due = created_at + crate::delete_account::DELAY_TO_DELETION;
        (due - chrono::Utc::now().naive_utc()).num_milliseconds() as f64 / 1000.0
    }))
}

// ── Automated post deletion ───────────────────────────────────────────────

/// `AccountsStatusesCleanupScheduler`'s `every: '1m'`, kept while there is
/// anything for it to do: some account has an enabled policy. Otherwise it
/// sleeps for the idle poll, or until a policy is saved here.
///
/// Mastodon's scheduler wakes every minute whatever the policies, and so did
/// eunha's until it was found holding an idle tenant's connections: with the
/// announcements, two tasks a minute that each took a connection kept one open
/// for 40 seconds of every minute, so a tenant nobody used held 1.6 of its
/// two. Most instances have no policy at all. A policy saved by another
/// process sharing the database, which this one is not told about, is taken
/// up at the next idle poll, minutes rather than the weeks a policy's minimum
/// age is measured in.
async fn run_statuses_cleanup(state: AppState) {
    use crate::scheduled_tasks::{self as tasks, Slot};
    const EVERY: Duration = Duration::from_secs(60);
    let ceiling = state.config.workers.sanitized().timed_task_idle_poll();
    while !state.stop.is_cancelled() {
        let needed = crate::statuses_cleanup::any_enabled(&state)
            .await
            .unwrap_or_else(|error| {
                tracing::error!(%error, "could not tell whether any account has a post deletion policy");
                true
            });
        if !needed {
            sleep_or_wake(
                &state.queues.statuses_cleanup,
                &state.stop,
                jittered(ceiling, rand::random()),
            )
            .await;
            continue;
        }
        let run = tasks::attempt(
            &state.db,
            tasks::ACCOUNTS_STATUSES_CLEANUP.name,
            Slot::Every(EVERY),
            async {
                if let Err(error) = crate::statuses_cleanup::perform(&state).await {
                    tracing::error!(%error, "account statuses cleanup failed");
                }
            },
        )
        .await;
        if let Err(error) = run {
            tracing::error!(task = tasks::ACCOUNTS_STATUSES_CLEANUP.name, %error, "could not take a scheduled task's lease");
        }
        rest(&state.stop, EVERY).await;
    }
}

// ── Scheduled announcements ───────────────────────────────────────────────

/// Publish announcements when their `scheduled_at` comes and unpublish them
/// when their `ends_at` passes, sleeping until the next of those rather than
/// looking every minute, which kept an idle tenant's connections open (see
/// [`run_statuses_cleanup`]). Woken when an announcement is created, changed
/// or published.
async fn run_scheduled_announcements(state: AppState) {
    let ceiling = state.config.workers.sanitized().timed_task_idle_poll();
    while !state.stop.is_cancelled() {
        let mut ran = Ok(());
        crate::scheduled_tasks::exclusive(
            &state,
            &crate::scheduled_tasks::SCHEDULED_ANNOUNCEMENTS,
            async {
                ran = crate::announcements::run_schedule_once(&state).await;
            },
        )
        .await;
        let floor = match ran {
            Ok(()) => TIMED_TASK_FLOOR,
            Err(error) => {
                tracing::error!(%error, "announcement schedule failed");
                TIMED_TASK_FAILURE_FLOOR
            }
        };
        let due = crate::announcements::next_due(&state)
            .await
            .unwrap_or_else(|error| {
                tracing::error!(%error, "could not find when the next announcement is due");
                None
            });
        sleep_or_wake(
            &state.queues.announcements,
            &state.stop,
            timed_task_nap(due, floor, ceiling, rand::random()),
        )
        .await;
    }
}

/// `MAX_DELETIONS_PER_JOB`
const MAX_DELETIONS_PER_PASS: i64 = 10;

pub async fn process_deletion_requests(state: &AppState) -> anyhow::Result<()> {
    let cutoff = chrono::Utc::now().naive_utc() - crate::delete_account::DELAY_TO_DELETION;
    // `Admin::AccountDeletionWorker` does nothing for an account no longer
    // unavailable: one unsuspended without its request being removed is left.
    let due: Vec<i64> = sqlx::query_scalar!(
        r#"SELECT r.account_id FROM account_deletion_requests r
           JOIN accounts a ON a.id = r.account_id
           WHERE r.created_at < $1
             AND (a.suspended_at IS NOT NULL OR a.requested_deletion_at IS NOT NULL)
           ORDER BY r.id ASC
           LIMIT $2"#,
        cutoff,
        MAX_DELETIONS_PER_PASS,
    )
    .fetch_all(&state.db)
    .await?;

    for account_id in due {
        // `Admin::AccountDeletionWorker`: both records are kept, only the data goes.
        if let Err(e) = crate::delete_account::admin_delete(state, account_id).await {
            tracing::error!(account_id, error = %e, "scheduled account deletion failed");
        }
    }
    Ok(())
}

#[cfg(test)]
mod idle_tests {
    use super::idle_until;
    use std::time::Duration;
    use tokio::sync::Notify;
    use tokio_util::sync::CancellationToken;

    const HOUR: Duration = Duration::from_secs(3600);

    #[tokio::test]
    async fn a_stopped_instance_does_not_sleep_out_its_interval() {
        let wake = Notify::new();
        let stop = CancellationToken::new();
        stop.cancel();
        tokio::time::timeout(Duration::from_secs(5), idle_until(&wake, &stop, None, HOUR))
            .await
            .expect("a stop should end an idle sleep at once");
    }

    #[tokio::test]
    async fn a_job_enqueued_before_the_loop_sleeps_is_not_missed() {
        let wake = Notify::new();
        wake.notify_one();
        tokio::time::timeout(
            Duration::from_secs(5),
            idle_until(&wake, &CancellationToken::new(), None, HOUR),
        )
        .await
        .expect("a wake-up raised before the sleep should end it at once");
    }

    #[tokio::test]
    async fn an_instance_is_asleep_until_it_is_used() {
        let wakes = std::sync::Arc::new(super::QueueWakes::default());
        assert!(wakes.asleep(), "unused since the process started");
        let waiting = {
            let wakes = wakes.clone();
            crate::tenants::spawn(async move {
                wakes.until_in_use(&CancellationToken::new(), HOUR).await;
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        wakes.mark_in_use();
        assert!(!wakes.asleep());
        tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .expect("being used wakes what waits for it")
            .unwrap();
        tokio::time::timeout(
            Duration::from_secs(5),
            wakes.until_in_use(&CancellationToken::new(), HOUR),
        )
        .await
        .expect("an instance in use is not waited for");
    }

    #[test]
    fn only_members_and_changes_put_an_instance_in_use() {
        use super::{activity_is_use, request_is_use};
        use axum::http::{Method, StatusCode};

        let ok = StatusCode::OK;
        // A member's, whatever came of it.
        assert!(request_is_use(
            &Method::GET,
            "/api/v1/timelines/home",
            true,
            ok
        ));
        assert!(request_is_use(
            &Method::POST,
            "/api/v1/statuses",
            true,
            StatusCode::UNPROCESSABLE_ENTITY
        ));
        // Reading without signing in: visitors, crawlers, health checks.
        assert!(!request_is_use(&Method::GET, "/", false, ok));
        assert!(!request_is_use(&Method::GET, "/api/v2/instance", false, ok));
        assert!(!request_is_use(&Method::HEAD, "/@alice", false, ok));
        // Signing up or in, but not a scanner's attempts.
        assert!(request_is_use(&Method::POST, "/api/v1/accounts", false, ok));
        assert!(request_is_use(
            &Method::POST,
            "/auth/sign_in",
            false,
            StatusCode::FOUND
        ));
        assert!(!request_is_use(
            &Method::POST,
            "/wp-login.php",
            false,
            StatusCode::NOT_FOUND
        ));
        // Other machines' business.
        let accepted = StatusCode::ACCEPTED;
        assert!(!request_is_use(&Method::POST, "/inbox", false, accepted));
        assert!(!request_is_use(
            &Method::POST,
            "/users/alice/inbox",
            false,
            accepted
        ));
        assert!(!request_is_use(
            &Method::POST,
            "/api/fasp/data_sharing/v0/event_subscriptions",
            false,
            StatusCode::CREATED
        ));
        assert!(activity_is_use("Create"));
        assert!(activity_is_use("Follow"));
        assert!(!activity_is_use("Delete"));
    }

    #[tokio::test]
    async fn what_falls_due_is_woken_for() {
        tokio::time::timeout(
            Duration::from_secs(5),
            idle_until(
                &Notify::new(),
                &CancellationToken::new(),
                Some(Duration::from_millis(10)),
                HOUR,
            ),
        )
        .await
        .expect("the sleep should end when the next item is due");
    }
}

#[cfg(test)]
mod timed_task_tests {
    use super::{jittered, timed_task_nap};
    use std::time::Duration;

    const FLOOR: Duration = Duration::from_secs(1);
    const CEILING: Duration = Duration::from_secs(300);
    /// No jitter, so an idle nap comes out exact.
    const NONE: f64 = 0.0;
    /// As much jitter as `rand::random` can produce.
    const MOST: f64 = 0.999_999;

    #[test]
    fn nothing_due_sleeps_for_the_ceiling() {
        assert_eq!(timed_task_nap(None, FLOOR, CEILING, NONE), CEILING);
    }

    #[test]
    fn an_item_due_soon_is_slept_until() {
        assert_eq!(
            timed_task_nap(Some(42.5), FLOOR, CEILING, NONE),
            Duration::from_millis(42_500)
        );
    }

    #[test]
    fn a_distant_item_waits_no_longer_than_the_ceiling() {
        assert_eq!(
            timed_task_nap(Some(86_400.0), FLOOR, CEILING, NONE),
            CEILING
        );
        assert_eq!(
            timed_task_nap(Some(f64::MAX), FLOOR, CEILING, NONE),
            CEILING
        );
    }

    #[test]
    fn an_overdue_item_does_not_spin() {
        assert_eq!(timed_task_nap(Some(-30.0), FLOOR, CEILING, NONE), FLOOR);
        assert_eq!(timed_task_nap(Some(0.0), FLOOR, CEILING, NONE), FLOOR);
        assert_eq!(
            timed_task_nap(Some(f64::NAN), FLOOR, CEILING, NONE),
            CEILING
        );
    }

    #[test]
    fn a_floor_above_the_ceiling_wins() {
        let floor = Duration::from_secs(120);
        let ceiling = Duration::from_secs(60);
        assert_eq!(timed_task_nap(None, floor, ceiling, NONE), floor);
        assert_eq!(timed_task_nap(None, floor, ceiling, MOST), floor);
        assert_eq!(timed_task_nap(Some(5.0), floor, ceiling, MOST), floor);
    }

    #[test]
    fn only_an_idle_nap_is_jittered() {
        let idle = timed_task_nap(None, FLOOR, CEILING, MOST);
        assert!(idle < CEILING, "an idle nap is shortened, got {idle:?}");
        assert!(
            idle >= CEILING.mul_f64(0.75),
            "by no more than a quarter, got {idle:?}"
        );
        assert_eq!(
            timed_task_nap(Some(42.5), FLOOR, CEILING, MOST),
            Duration::from_millis(42_500),
            "an item that falls due is woken for on time",
        );
    }

    #[test]
    fn jitter_only_ever_shortens_by_up_to_a_quarter() {
        let nap = Duration::from_secs(300);
        assert_eq!(jittered(nap, 0.0), nap);
        assert_eq!(jittered(nap, 0.5), Duration::from_millis(262_500));
        assert!(jittered(nap, MOST) >= Duration::from_secs(225));
        assert_eq!(jittered(nap, 7.0), Duration::from_secs(225));
        assert_eq!(jittered(nap, -1.0), nap);
    }
}
