The job queue
=============

Mastodon hands its background work to Sidekiq: a mail to send in two
minutes, a remote account to refresh, a provider to tell about a new post.
Eunha keeps the same work in a table of its own, `eunha.jobs`, so that a job
queued by one process is run by whichever process gets to it first, and a
restart loses none of it.


What a job is
-------------

A job is a Mastodon worker class and its arguments, stored under the
class's name: `EmailDistributionWorker`, `FetchReplyWorker`,
`ActionMailer::MailDeliveryJob`. Each worker keeps its `sidekiq_options`:

 -  the queue it waits in: `default`, `push`, `ingress`, `mailers`, `pull`,
    `scheduler` or `fasp`;
 -  how many times it is retried, and whether it is kept in the dead set
    once it has run out of retries;
 -  its sidekiq-unique-jobs lock, if it has one.

A job queued for later (`perform_in`, `perform_at`) waits until it is due.


How jobs are run
----------------

Every instance runs `[workers] job_workers` job loops, one by default, and
each runs up to `job_concurrency` jobs at once, five by default, as
Sidekiq's `concurrency` does:

~~~~ toml
[workers]
job_workers = 1
job_concurrency = 5
~~~~

A loop claims due jobs with `FOR UPDATE SKIP LOCKED`, so loops in one
process and loops in other processes sharing the database never take the
same job. Each claim looks at the queues in Sidekiq's weighted order, the
weights of Mastodon's `config/sidekiq.yml` (`default` 8, `push` 6,
`ingress` 4, `mailers` 2, the rest 1): a busy queue goes first more often,
but never starves the others.

A job queued by the process that runs it wakes its loop at once. One queued
by another process — `eunha accounts`, say, or the other process of a
blue-green deploy — wakes it over Redis: each process publishes its wake-ups
on the instance's `eunha:wake` channel, and passes on to its own loops what
the others publish. A loop with nothing to claim sleeps until the next job
falls due — a retry, a job queued for later, or the end of the lease of one
whose process died — and otherwise until it is woken.
`[workers] queue_idle_poll_seconds`, a day by default, is only a backstop for
a wake-up lost while Redis was unreachable; a process that reconnects to Redis
wakes every loop anyway. The delivery, media and archive queues sleep the
same way.

A claimed job is held by a lease of five minutes, which its loop renews
every minute while the job runs. A job whose process died is taken up again
once its lease lapses. A stopping instance gives its running jobs fifteen
seconds to finish, as Sidekiq's shutdown timeout does, and then hands the
rest back to the queue.


Retries and the dead set
------------------------

A job that fails is retried as Sidekiq retries it: after its `n`th retry
(counting from nought) it waits `n⁴ + 15` seconds, or what its worker's
`sidekiq_retry_in` says, plus up to `9 × (n + 1)` seconds of jitter. Sidekiq
retries a job 25 times unless its worker says otherwise.

A job that has failed as many times as its worker allows is dead. It is kept,
with `dead_at` and its last error, unless its worker says `dead: false`, in
which case it is deleted; a worker with `retry: false` is deleted after its
first failure. Like Sidekiq's dead set, dead jobs are kept for six months, and
no more than the newest ten thousand.

~~~~ sql
SELECT kind, attempts, last_error, dead_at FROM eunha.jobs
WHERE dead_at IS NOT NULL ORDER BY dead_at DESC;
~~~~


Unique jobs
-----------

A worker with a sidekiq-unique-jobs lock is queued at most once for the same
arguments. `until_executed` holds the lock from queueing until the job has run,
or failed for good; `until_executing` until it starts. Each lock has its
worker's `lock_ttl`, counted from when the job is due, or Mastodon's default
of fifty days; once it has passed, a new job takes the lock over.


Mail
----

Mail Mastodon sends with `deliver_later` is queued as
`ActionMailer::MailDeliveryJob` on the `mailers` queue, rendered when it is
queued. A notification email is queued two minutes ahead and rendered when
it is sent, so that nothing is mailed about a notification or post that has
gone in the meantime, or to a member who can no longer sign in. The welcome
mail a new user is sent goes an hour after the account is ready, and is
rendered then, so that its checklist shows what the user has done since.


Inbound activities
------------------

An activity posted to an inbox is checked while its sender waits — its
signature or proof, its actor, the domain blocks — and answered `202`; what
it does is done by an `ActivityPub::ProcessingWorker` job on the `ingress`
queue, retried eight times, as Mastodon queues it. Before 029, Eunha kept
these in a queue of their own, `eunha.inbox_jobs`; migration 029 hands
whatever was waiting there to `eunha.jobs`, an activity that had failed for
good to the dead set, and drops it. Its `[workers] inbox_workers`,
`inbox_batch` and `inbox_concurrency` settings are gone with it, and are
ignored where a configuration still has them: the job loops run inbound
activities with everything else.


Deliveries
----------

ActivityPub deliveries have a queue of their own, `eunha.ojak_queue`, run by
the `[workers] delivery_workers` loops, with `ActivityPub::DeliveryWorker`'s
seventeen attempts and backoff (ojak's `DelivererConfig::mastodon`). What
`ActivityPub::Forwarder` passes on goes as
`ActivityPub::LowPriorityDeliveryWorker` sends it, nine attempts on a lane
taken only when nothing else is due, as Mastodon's `pull` queue is. The
`Follow` of a follower moving to a remote account goes as
`ActivityPub::MigratedFollowDeliveryWorker` sends it: once it has been
delivered, or refused for good, the old account is unfollowed by a job queued
here.

Each inbox's circuit breaker is Mastodon's Stoplight: ten failures in a row
open it, and its deliveries are held, each counted as a failed attempt and
retried, for a minute. Then one delivery at a time is let through as a probe,
the others held while it is under way; a probe that succeeds closes the
breaker, and one that fails opens it for another minute. A success that is not
a probe only starts the count of failures again. The breaker is kept in Redis
under the instance's prefix (`stoplight:<inbox>:failures`,
`stoplight:<inbox>:recovery_after` and the probe's lock,
`stoplight:<inbox>:probe`), so every process delivering for the instance counts
the same failures and lets one probe through between them, as Mastodon's
Stoplights are shared across Sidekiq processes. The store is ojak's
(*ojak-redis*'s `RedisBreakers`), given the instance's prefix, and the probe's
lock is released with `eunha_compare_delete` where the keyspace is shared, as
every other lock is.


Scheduled tasks
---------------

What Mastodon's *config/sidekiq.yml* schedules, each instance runs on the
same kind of schedule:

 -  An `every:` or `interval:` entry runs its period after the process starts,
    or after its `first_in`, and then every period, as sidekiq-scheduler runs
    it.
 -  A `cron:` entry runs at its time of day on the UTC clock. Where
    *sidekiq.yml* picks the minute and hour at random each time Sidekiq boots,
    Eunha picks them from the same ranges once for the instance, from a hash
    of its domain: every process serving the instance, and every restart,
    agrees on the time, and instances on one host spread out over the range.
    The time each one picked is logged at debug level when the instance
    starts.

Each task's last finished run is kept in `eunha.scheduled_tasks`, one row per
task, named by its *sidekiq.yml* key:

 -  A cron run that was missed because no process was running is made up two
    minutes after the next one starts; only the latest missed run is.
 -  An interval task whose last run finished more than a period ago, or that
    has never run, runs two minutes after start (or at its `first_in`, if that
    is sooner) instead of waiting out a period. A daily interval would
    otherwise never run on an instance that is redeployed more often than
    daily.
 -  Either wait is lengthened by up to five minutes, and never by more than the
    task's period, by an amount of the instance's own: the instances one
    process serves all start with it, and would run each task at the same
    moment from then on.
 -  A run holds a lease on its row, renewed every minute while it lasts, so no
    two processes run one task at once, as a scheduler's sidekiq-unique-jobs
    `until_executed` lock keeps them from it. A process that dies mid-run
    lets the task go five minutes later, and another process takes it up.
 -  A cron slot is run once by whichever process gets to it first, and an
    interval task at most once a period across all the instance's processes.

The tasks:

| *sidekiq.yml* entry                            | Mastodon's schedule                   | Eunha                                                           |
| ---------------------------------------------- | ------------------------------------- | --------------------------------------------------------------- |
| `scheduled_statuses_scheduler`                 | every 5 minutes                       | when the next scheduled post falls due; one process at a time   |
| `trends_refresh_scheduler`                     | every 5 minutes, first after 4        | the same, while in use                                          |
| `trends_review_notifications_scheduler`        | every 6 hours                         | the same while in use, or soon after start if 6 hours passed    |
| `indexing_scheduler`                           | every minute                          | the same, with Elasticsearch only                               |
| `vacuum_scheduler`                             | daily, at a random 03:00–05:59        | daily, at the instance's own time in 03:00–05:59 UTC            |
| `follow_recommendations_scheduler`             | daily, at a random 06:00–09:59        | daily, at the instance's own time in 06:00–09:59 UTC            |
| `user_cleanup_scheduler`                       | daily, at a random 04:00–06:59        | daily, at the instance's own time in 04:00–06:59 UTC            |
| `ip_cleanup_scheduler`                         | daily, at a random 03:00–05:59        | daily, at the instance's own time in 03:00–05:59 UTC            |
| `pghero_scheduler`                             | daily at 00:00                        | not run: Eunha has no PgHero                                    |
| `instance_refresh_scheduler`                   | on the hour                           | every hour, at the instance's own minute, while in use          |
| `accounts_statuses_cleanup_scheduler`          | every minute                          | every minute while any account has a policy                     |
| `suspended_user_cleanup_scheduler`             | every minute                          | when the next deletion request falls due; one process at a time |
| `software_update_check_scheduler`              | every 30 minutes                      | at start, then every 30 minutes, once for the whole process     |
| `auto_close_registrations_scheduler`           | every hour                            | the same, while in use                                          |
| `fasp_follow_recommendation_cleanup_scheduler` | every day                             | the same, or soon after start if a day has passed               |
| `collection_item_cleanup_scheduler`            | every hour                            | the same, while in use                                          |
| `moderation_list_synchronization_scheduler`    | every 6 hours, first after 30 minutes | the same, if the feature is on, while in use                    |
| `pending_accounts_notification_scheduler`      | every hour                            | the same, while in use                                          |
| `server_checks_scheduler`                      | every 15 minutes                      | the same, while in use                                          |

A self-destructing instance runs `self_destruct_scheduler`, every minute, and
nothing else, as Mastodon replaces its schedule with it. Announcements are
published when their `scheduled_at` comes and unpublished when their `ends_at`
passes (`eunha_scheduled_announcements`), which in Mastodon
`ScheduledStatusesScheduler` and the jobs it queues do. Failed deliveries a
week old are pruned every hour while in use, as Eunha's own task.

Several of those wake less often than Mastodon's do. Every pass takes a
database connection, which stays open for a while after it, so a task that
wakes every few minutes keeps an instance nobody uses holding one. On a host
of mostly idle tenants that is most of what a tenant costs:

 -  `accounts_statuses_cleanup_scheduler` runs every minute only while some
    account has an enabled automated post deletion policy. With none, it
    sleeps until a policy is saved, by this process or another.
 -  The announcements' schedule sleeps until the next `scheduled_at` or
    `ends_at`, and is woken when an announcement is created, changed or
    published.
 -  Scheduled posts and account deletions sleep until the next is due, and
    are woken when one is made.
 -  An instance is *in use* for an hour after a signed-in member's request, a
    request that changed something (a sign-up, a sign-in), or an activity from
    another server other than a `Delete`, which servers send to every server
    they know. Reading without signing in does not count: crawlers, scanners
    and health checks reach every instance. Nor does work another process
    queues, since each release starts a process that queues some. While it is
    not in use, the tasks marked “while in use” run once a day instead, and
    pick up their schedule again, within a minute, when it is next used. What
    a visitor sees of trends on such an instance can be a day old.

In a process of many instances, these begin a few instances at a time, and can
wait for database connections; see [Several instances](./instances.md).

An instance nobody uses therefore touches its database once a day for each of
its daily tasks and for these, and otherwise not at all.

When each task last ran, and whether one is running:

~~~~ sql
SELECT name, last_slot, last_finished_at, leased_until
FROM eunha.scheduled_tasks ORDER BY name;
~~~~

Deleting a row makes its task due again: a cron task runs at its next time
or the next start, whichever comes first, and an interval task at its next
beat.


Seeing whether the queue moves
------------------------------

`Eunha::ProbeWorker` does nothing but count its runs, under
`jobs:probe:<name>` in Redis, failing as many of its first runs as it is
asked to. The tests queue it to watch retries happen, and so can an operator
who wants to know whether an instance is running its jobs:

~~~~ sql
INSERT INTO eunha.jobs (queue, kind, args, max_retries, keep_dead)
VALUES ('default', 'Eunha::ProbeWorker', '{"name": "check"}', 2, true);
~~~~
