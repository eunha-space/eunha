//! The process and instance configuration, read from TOML and the
//! environment, Mastodon's own environment variables included.
//!
//! Mastodon: config/initializers/chewy.rb
//! Mastodon: config/initializers/active_record_encryption.rb
//! Mastodon: config/translation.yml

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    pub database_url: String,
    /// Where this instance's pool connects, when a connection pooler sits in
    /// front of `database_url` rather than this being PostgreSQL itself.
    ///
    /// Only the request and queue pool moves. `eunha migrate` keeps using
    /// `database_url`, because sqlx takes a session-scoped advisory lock around
    /// a migration run and a transaction pooler would hand the unlock to a
    /// different server connection than the lock.
    #[serde(default)]
    pub pooled_database_url: Option<String>,
    /// Client connections the pooler accepts in total, as its own configuration
    /// sets them. Startup checks the tenants' pools against this instead of
    /// asking PostgreSQL for `max_connections`: through a pooler that answer
    /// describes the wrong limit, and is far smaller than what the pooler holds.
    #[serde(default)]
    pub pooled_client_slots: Option<u64>,
    #[serde(default)]
    pub database_pool: DatabasePoolConfig,
    pub redis_url: String,
    /// Optional non-evicting Redis endpoint for locks, tombstones,
    /// idempotency and notification grouping. When absent, these use
    /// `redis_url`, preserving the single-Redis standalone deployment.
    #[serde(default)]
    pub redis_coordination_url: Option<String>,
    /// Prefix applied to every Redis key owned by this eunha instance.
    ///
    /// Leave empty for a dedicated Redis deployment. Pooled deployments set a
    /// unique value and restrict the Redis user to `<prefix>:*` with ACLs.
    #[serde(default)]
    pub redis_key_prefix: String,
    /// Whether tenant-facing admin endpoints may report process-wide Redis
    /// memory. This is safe for a dedicated Redis process, but leaks aggregate
    /// pool usage when Redis is shared by several instances.
    #[serde(default = "default_redis_process_metrics")]
    pub redis_process_metrics: bool,
    pub bind_address: String,
    pub media_storage: MediaStorageConfig,
    pub smtp: Option<SmtpConfig>,
    pub instance: InstanceConfig,
    /// Mastodon's ActiveRecord encryption keys, needed to read or write the
    /// encrypted `keypairs.private_key` column, the only place signing keys
    /// live since Mastodon 5.0.
    #[serde(default)]
    pub active_record_encryption: Option<ActiveRecordEncryptionConfig>,
    /// Where to ask about newer Mastodon releases and the end of support of the
    /// one eunha implements. Unset — the default — asks nobody anything.
    ///
    /// The answer is shown on the admin software updates page, recorded for a
    /// Mastodon that may later boot on the database, and mailed to this instance's own
    /// administrators. A hosted instance's administrators cannot act on it,
    /// since only whoever runs the binary can take a release up, so the
    /// request is made when an operator asks for it rather than by default.
    /// Mastodon's own server is `https://api.joinmastodon.org/update-check`.
    #[serde(default)]
    pub software_update_url: Option<String>,

    /// Private networks this instance may nonetheless reach, as CIDR blocks or
    /// single addresses.
    ///
    /// Federation refuses private addresses by default — those Mastodon's
    /// `PrivateAddressCheck` refuses, NAT64 and 6to4 included — because a peer
    /// that can name an address can otherwise make this server probe its own
    /// network. An instance that legitimately federates inside one —
    /// split-horizon DNS, a proxy on a LAN, a mesh network, NAT64 — names those
    /// ranges here and no others. Mastodon's `ALLOWED_PRIVATE_ADDRESSES` is the
    /// same setting. Each instance in a process has its own.
    #[serde(default)]
    pub allowed_private_networks: Vec<String>,
    /// Attach FEP-8b32 integrity proofs to outgoing activities, so that a
    /// relayed or forwarded copy can still be attributed.
    ///
    /// Off by default: Mastodon verifies these but does not produce them, and
    /// what eunha sends should look like what Mastodon sends unless an
    /// administrator decides otherwise. Turning it on is additive — the HTTP
    /// Signature is unchanged, and a peer that ignores the proof is unaffected.
    #[serde(default = "default_sign_integrity_proofs")]
    pub sign_integrity_proofs: bool,
    #[serde(default)]
    pub workers: WorkersConfig,
    #[serde(default)]
    pub limits: LimitsConfig,
}

/// Mastodon's `ACTIVE_RECORD_ENCRYPTION_*` secrets. Both are required together;
/// the deterministic key is not used, because the only encrypted column in
/// Mastodon's schema (`keypairs.private_key`) is not deterministic.
#[derive(Debug, Clone, Deserialize)]
pub struct ActiveRecordEncryptionConfig {
    pub primary_key: String,
    pub key_derivation_salt: String,
}

/// Per-process connection budget. Idle instances need not retain connections.
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct DatabasePoolConfig {
    pub max_connections: u32,
    pub min_connections: u32,
    pub acquire_timeout_seconds: u64,
    pub idle_timeout_seconds: u64,
}

impl Default for DatabasePoolConfig {
    fn default() -> Self {
        Self {
            max_connections: 20,
            min_connections: 0,
            acquire_timeout_seconds: 30,
            idle_timeout_seconds: 600,
        }
    }
}

impl DatabasePoolConfig {
    pub fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.max_connections > 0,
            "database_pool.max_connections must be positive"
        );
        anyhow::ensure!(
            self.min_connections <= self.max_connections,
            "database_pool.min_connections must not exceed max_connections"
        );
        anyhow::ensure!(
            self.acquire_timeout_seconds > 0,
            "database_pool.acquire_timeout_seconds must be positive"
        );
        anyhow::ensure!(
            self.idle_timeout_seconds > 0,
            "database_pool.idle_timeout_seconds must be positive"
        );
        Ok(())
    }
}

#[cfg(test)]
mod pool_tests {
    use super::DatabasePoolConfig;

    #[test]
    fn partial_pool_config_preserves_defaults() {
        let pool: DatabasePoolConfig = toml::from_str("max_connections = 5").unwrap();
        pool.validate().unwrap();
        assert_eq!(pool.max_connections, 5);
        assert_eq!(pool.min_connections, 0);
        assert_eq!(pool.acquire_timeout_seconds, 30);
        assert_eq!(pool.idle_timeout_seconds, 600);
        let legacy: DatabasePoolConfig = toml::from_str("").unwrap();
        assert_eq!(legacy.max_connections, 20);
    }

    #[test]
    fn invalid_pool_budgets_are_rejected() {
        for input in [
            "max_connections = 0",
            "max_connections = 2\nmin_connections = 3",
            "acquire_timeout_seconds = 0",
            "idle_timeout_seconds = 0",
        ] {
            let pool: DatabasePoolConfig = toml::from_str(input).unwrap();
            assert!(pool.validate().is_err(), "accepted {input}");
        }
    }
}

/// Sizing for the durable background queues. Every field has a default, so an
/// existing `config.toml` needs no `[workers]` section; tune these when one
/// process can no longer keep up with the queue depth.
#[derive(Debug, Clone, Deserialize)]
pub struct WorkersConfig {
    /// Number of concurrent ActivityPub delivery queue loops. Each claims its
    /// own batch via `FOR UPDATE SKIP LOCKED`, so raising this is safe both
    /// within a process and across processes.
    #[serde(default = "default_delivery_workers")]
    pub delivery_workers: usize,
    /// The most jobs one claim takes. A delivery loop claims as its slots
    /// free up, a quarter of them at a time, up to this many.
    #[serde(default = "default_delivery_batch")]
    pub delivery_batch: i64,
    /// In-flight inbox POSTs per delivery loop. Total delivery concurrency is
    /// `delivery_workers * delivery_concurrency`, and the process's
    /// `process_delivery_concurrency` caps it across instances.
    ///
    /// A delivery mostly waits on the network, and remote servers are slow or
    /// silent often enough to decide the rate: with one in ten taking seconds
    /// and one in a hundred never answering, a slot averages over half a
    /// second a delivery. Sixteen slots took seven minutes to send one post to
    /// 9,258 servers; 128 took 48 seconds, at under a third of a core, with
    /// the instance's own requests unaffected (docs/design/benchmarking.md,
    /// “Fan-out”).
    #[serde(default = "default_delivery_concurrency")]
    pub delivery_concurrency: usize,
    /// The longest an idle queue loop waits before looking for work again, in
    /// seconds. Whatever is enqueued wakes the loops at once — in this
    /// process directly, and in the instance's other processes over Redis
    /// pub/sub — and a loop with a retry or a scheduled item waiting wakes when
    /// it falls due. So this is only a backstop, for a wake-up lost while Redis
    /// was unreachable: a day by default. Lower it for processes that share an
    /// instance's database but not its Redis.
    ///
    /// The timed tasks — scheduled statuses and suspended account cleanup —
    /// sleep until their next item is due and, when nothing is, for
    /// this long or a minute, whichever is longer.
    #[serde(default = "default_queue_idle_poll_seconds")]
    pub queue_idle_poll_seconds: u64,
    /// Inbox POSTs in flight across every instance this process serves. Each
    /// delivery loop still claims up to `delivery_concurrency` jobs, but only
    /// this many of all of them are sending at once, first come first served,
    /// so an instance with a large fan-out waits its turn rather than opening
    /// thousands of connections. An eighth of them are kept for sends to a few
    /// inboxes — a direct message, a reply, a follow — so that one instance's
    /// fan-out does not hold up another's conversation. Instances sharing a
    /// process must all name the same value.
    #[serde(default = "default_process_delivery_concurrency")]
    pub process_delivery_concurrency: usize,
    /// Number of job queue loops (docs/operating/jobs.md). Each claims its
    /// own jobs with `FOR UPDATE SKIP LOCKED`, so raising this is safe both
    /// within a process and across processes.
    #[serde(default = "default_job_workers")]
    pub job_workers: usize,
    /// Jobs each job queue loop runs at once: Sidekiq's `concurrency`.
    #[serde(default = "default_job_concurrency")]
    pub job_concurrency: usize,
}

/// Whether integrity proofs are signed when a config says nothing about it.
///
/// Public so a test can assert the default rather than restate it.
pub fn default_sign_integrity_proofs() -> bool {
    false
}

fn default_relays() -> bool {
    true
}

fn default_staff_alert_digest_minutes() -> u64 {
    60
}

/// Public so a test can assert the default rather than restate it.
pub fn default_backfill_posts() -> usize {
    20
}

fn default_redis_process_metrics() -> bool {
    true
}

#[cfg(test)]
mod redis_tests {
    #[derive(serde::Deserialize)]
    struct RedisDefaults {
        #[serde(default)]
        redis_key_prefix: String,
        #[serde(default = "super::default_redis_process_metrics")]
        redis_process_metrics: bool,
        #[serde(default)]
        redis_coordination_url: Option<String>,
    }

    #[test]
    fn dedicated_redis_defaults_preserve_existing_behavior() {
        let config: RedisDefaults = toml::from_str("").unwrap();
        assert_eq!(config.redis_key_prefix, "");
        assert!(config.redis_process_metrics);
        assert!(config.redis_coordination_url.is_none());
    }
}

fn default_delivery_workers() -> usize {
    1
}

fn default_delivery_batch() -> i64 {
    50
}

fn default_delivery_concurrency() -> usize {
    128
}

fn default_queue_idle_poll_seconds() -> u64 {
    24 * 60 * 60
}

fn default_process_delivery_concurrency() -> usize {
    256
}

fn default_job_workers() -> usize {
    1
}

/// Sidekiq's default `concurrency`, which Mastodon's `sidekiq.yml` keeps
/// unless `SIDEKIQ_CONCURRENCY` says otherwise.
fn default_job_concurrency() -> usize {
    5
}

impl Default for WorkersConfig {
    fn default() -> Self {
        Self {
            delivery_workers: default_delivery_workers(),
            delivery_batch: default_delivery_batch(),
            delivery_concurrency: default_delivery_concurrency(),
            queue_idle_poll_seconds: default_queue_idle_poll_seconds(),
            process_delivery_concurrency: default_process_delivery_concurrency(),
            job_workers: default_job_workers(),
            job_concurrency: default_job_concurrency(),
        }
    }
}

impl WorkersConfig {
    /// Clamp every field to at least 1 so a zero in config can't silently stop
    /// a queue from draining.
    pub fn sanitized(&self) -> Self {
        Self {
            delivery_workers: self.delivery_workers.max(1),
            delivery_batch: self.delivery_batch.max(1),
            delivery_concurrency: self.delivery_concurrency.max(1),
            queue_idle_poll_seconds: self.queue_idle_poll_seconds.max(1),
            process_delivery_concurrency: self.process_delivery_concurrency.max(1),
            job_workers: self.job_workers.max(1),
            job_concurrency: self.job_concurrency.max(1),
        }
    }

    /// The longest an idle queue loop sleeps between looks at its table.
    pub fn queue_idle_poll(&self) -> std::time::Duration {
        std::time::Duration::from_secs(self.queue_idle_poll_seconds)
    }

    /// The longest a timed task sleeps when nothing is due. Never shorter than
    /// the minute those tasks used to run on, so that a short queue poll does
    /// not make them busier than they were.
    pub fn timed_task_idle_poll(&self) -> std::time::Duration {
        self.queue_idle_poll()
            .max(std::time::Duration::from_secs(60))
    }
}

/// How many requests an instance sharing a process with others may have in
/// flight when its configuration does not say.
pub const DEFAULT_SHARED_MAX_CONCURRENT_REQUESTS: usize = 64;

/// How many instances one process serves when its configuration does not say.
pub const DEFAULT_PROCESS_MAX_TENANTS: usize = 50;

/// Limits an instance is held to so that it cannot take more than its share
/// of a process it shares with other instances, and limits on what the process
/// takes on at all. Every field has a default, so an existing `config.toml`
/// needs no `[limits]` section.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LimitsConfig {
    /// Control-plane growth decisions. Defaults allow growth; the optional
    /// Unix-second lease makes restrictions expire when observations go stale.
    #[serde(default)]
    pub registrations: Option<bool>,
    #[serde(default)]
    pub media_uploads: Option<bool>,
    #[serde(default)]
    pub valid_until: Option<i64>,
    /// Requests this instance may have in flight at once. Past it, a request
    /// is answered at once with 503 and `Retry-After` rather than queued, so an
    /// instance being flooded cannot slow the others down. Unset, a lone
    /// instance has no limit and one among several has
    /// [`DEFAULT_SHARED_MAX_CONCURRENT_REQUESTS`].
    #[serde(default)]
    pub max_concurrent_requests: Option<usize>,
    /// Instances one process may serve. A panic, a leak or a saturated runtime
    /// takes down every instance in the process, so this is how many one
    /// failure may reach. A directory with more refuses to start. Unset, it is
    /// [`DEFAULT_PROCESS_MAX_TENANTS`]. Instances sharing a process must all
    /// name the same value.
    #[serde(default)]
    pub process_max_tenants: Option<usize>,
    /// Database connections every instance's pool in this process may open
    /// between them, for when several processes share one PostgreSQL server
    /// and each is given a part of it. A directory whose
    /// `database_pool.max_connections` add up to more refuses to start. Unset,
    /// the only budget is what the server itself accepts. Instances sharing a
    /// process must all name the same value.
    #[serde(default)]
    pub process_database_connections: Option<u64>,
    /// Instances that may be in use at once in this process, which lets each
    /// reserve one connection of `process_database_connections` rather than
    /// its whole pool ([`crate::tenants::capacity`]). Past it, what would wake another
    /// waits for room. Needs `process_database_connections`. Unset, every
    /// instance reserves its whole pool. Instances sharing a process must all
    /// name the same value.
    #[serde(default)]
    pub process_awake_tenants: Option<usize>,
    /// Whether Mastodon's rate limits apply to this instance: the
    /// `Rack::Attack` throttles and the `RateLimiter` families. Unset, they
    /// do, as they always do in Mastodon.
    #[serde(default)]
    pub rate_limits: Option<bool>,
}

impl LimitsConfig {
    /// Whether the rate limits apply.
    pub fn rate_limits(&self) -> bool {
        self.rate_limits.unwrap_or(true)
    }

    /// The in-flight request limit, given whether this instance shares its
    /// process with others.
    pub fn request_limit(&self, shared: bool) -> Option<usize> {
        self.max_concurrent_requests
            .or(shared.then_some(DEFAULT_SHARED_MAX_CONCURRENT_REQUESTS))
            .map(|limit| limit.max(1))
    }

    /// How many instances the process may serve.
    pub fn max_tenants(&self) -> usize {
        self.process_max_tenants
            .unwrap_or(DEFAULT_PROCESS_MAX_TENANTS)
            .max(1)
    }
}

/// Single-tenant instance settings (formerly stored in the `instances` DB table).
#[derive(Debug, Clone, Deserialize)]
pub struct InstanceConfig {
    /// Mastodon's `LOCAL_DOMAIN`: the domain in local accounts' handles,
    /// `alice@{local_domain}`, and the instance's name for itself. The
    /// configuration calls it `domain`.
    #[serde(rename = "domain")]
    pub local_domain: String,
    /// Mastodon's `WEB_DOMAIN`: where the instance is served, which every URL
    /// and ActivityPub id it gives out is on. Unset, it is the local domain;
    /// read it through [`InstanceConfig::web_domain`].
    #[serde(default)]
    pub web_domain: Option<String>,
    /// Additional HTTP hostnames that serve this instance without changing
    /// its canonical ActivityPub identity or emitted URLs: Mastodon's
    /// `ALTERNATE_DOMAINS`, whose handles WebFinger answers for too.
    #[serde(default)]
    pub aliases: Vec<String>,
    /// Domains this instance's accounts had before `domain`, whose actors
    /// they were. Each actor lists its id under each of them in
    /// `alsoKnownAs`, which is what a follower's server checks before it
    /// honours `eunha accounts move` and follows the account to `domain`.
    /// Nothing is served on them.
    #[serde(default)]
    pub previous_domains: Vec<String>,
    /// The site's identity and registrations, as eunha kept them before it
    /// read Mastodon's settings: `site_title`, `site_short_description` (or
    /// `site_extended_description`, when `short_description` is blank),
    /// `site_extended_description`, `site_contact_email` and
    /// `registrations_mode`. Nothing reads them but
    /// `eunha settings import-config`, which copies them into the settings
    /// once (docs/operating/instances.md); a server that finds them set warns.
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub short_description: String,
    pub contact_email: Option<String>,
    #[serde(default = "default_true")]
    pub registrations_open: bool,
    #[serde(default)]
    pub approval_required: bool,
    pub vapid_private_key: String,
    pub vapid_public_key: String,
    /// The icon eunha showed for an instance before it served the uploaded
    /// app icon and thumbnail, or the web frontend's; not read any more.
    pub icon_url: Option<String>,
    /// The privacy policy eunha served before it read `site_terms`, which
    /// `eunha settings import-config` copies there; not read otherwise.
    #[serde(default)]
    pub privacy_policy: String,
    /// The terms of service eunha served before it read
    /// `terms_of_services`, which `eunha settings import-config` publishes as
    /// a version effective on 2025-01-01; not read otherwise.
    #[serde(default)]
    pub terms_of_service: String,
    /// Whether this instance offers email subscriptions at all. Mastodon's
    /// `DISABLE_EMAIL_SUBSCRIPTIONS=true` is this set to `false`; with it on,
    /// as by default, an administrator still has to enable the feature.
    #[serde(default = "default_true")]
    pub email_subscriptions: bool,
    /// Mastodon's `AUTHORIZED_FETCH`, which eunha does not have (the
    /// `no-authorized-fetch` divergence): not read, except to warn that it is
    /// set.
    #[serde(default)]
    pub authorized_fetch: Option<serde_json::Value>,
    /// Mastodon's `DEFAULT_LOCALE`: the locale the instance speaks when nobody
    /// has said which they want (`I18n.default_locale`). One of Mastodon's
    /// available locales, or else `en`.
    #[serde(default)]
    pub default_locale: Option<String>,
    /// Mastodon's `FORCE_DEFAULT_LOCALE`: speak the default locale to anyone
    /// who has not chosen one, whatever their browser asks for in
    /// `Accept-Language`.
    #[serde(default)]
    pub force_default_locale: bool,
    /// Mastodon's `LIMITED_FEDERATION_MODE`: federate only with the domains on
    /// the allow list, refuse the API to anyone not signed in, and hide the
    /// peers and activity APIs.
    #[serde(default)]
    pub limited_federation_mode: bool,
    /// Mastodon's `DISALLOW_UNAUTHENTICATED_API_ACCESS`: refuse the API to
    /// anyone not signed in, as limited federation mode does, without
    /// limiting federation.
    #[serde(default)]
    pub disallow_unauthenticated_api_access: bool,
    /// Mastodon's `DISABLE_AUTOMATIC_SWITCHING_TO_APPROVED_REGISTRATIONS`:
    /// keep open registrations open when no moderator has been active for a
    /// week, rather than switching them to approval
    /// (`Scheduler::AutoCloseRegistrationsScheduler`).
    #[serde(default)]
    pub disable_automatic_switching_to_approved_registrations: bool,
    /// Mastodon's `DISABLE_FOLLOWERS_SYNCHRONIZATION=true`: send no
    /// `Collection-Synchronization` header with a followers-only post, and
    /// act on none that arrives (docs/mastodon/serving.md).
    #[serde(default)]
    pub disable_followers_synchronization: bool,
    /// eunha's: the instance is run by a hosting service (Eunha Space),
    /// which keeps its software, machines and lifetime. Its administrators
    /// are then shown nothing about those, which they cannot act on: no
    /// update check or update and end-of-support notices, no Server health
    /// page or dashboard warnings about the server, no software versions or
    /// space usage on the dashboard; and `self_destruct` is ignored, as
    /// closing the instance is the hosting service's to do
    /// (docs/operating/hosted.md).
    #[serde(default)]
    pub hosted: bool,
    /// eunha's: whether administrators may add and enable relays. Off, they
    /// may still disable and delete the ones there are, which go on working
    /// until then (docs/operating/administration.md). On unless set.
    #[serde(default = "default_relays")]
    pub relays: bool,
    /// eunha's: how long, in minutes, a staff member's alert digest window
    /// stays open. The first staff alert of a quiet window is mailed at once,
    /// and what follows within it goes out as one summary when it closes
    /// (docs/operating/moderation.md). An hour unless set; less than a minute
    /// counts as a minute.
    #[serde(default = "default_staff_alert_digest_minutes")]
    pub staff_alert_digest_minutes: u64,
    /// eunha's: how many of a remote account's latest posts are read from
    /// its outbox when someone here follows it and no one here did before, or
    /// a member opens its profile (docs/mastodon/remote-actors.md). Twenty unless set; `0` turns it
    /// off, as Mastodon has it.
    #[serde(default = "default_backfill_posts")]
    pub backfill_posts: usize,
    /// eunha's: who hosts the instance, credited on its About page as
    /// "Hosted by …" (`[instance.hosting_provider]`). Unset, no credit.
    #[serde(default)]
    pub hosting_provider: Option<HostingProvider>,
    /// Mastodon's `SECRET_KEY_BASE`. With it, async refresh ids, the signed
    /// GlobalIDs in unsubscribe links and password reset digests are made and
    /// read exactly as that Mastodon makes them, so what it handed out keeps
    /// working. Unset, eunha keeps schemes of its own (see
    /// [`crate::crypto::secret_key_base`]).
    #[serde(
        default,
        deserialize_with = "crate::crypto::secret_key_base::deserialize_optional"
    )]
    pub secret_key_base: Option<crate::crypto::secret_key_base::SecretKeyBase>,
    /// Mastodon's `SELF_DESTRUCT`: the value `eunha self-destruct` prints,
    /// which signs this instance's domain. While it verifies, the instance
    /// refuses nearly every request and tells every server it knows that its
    /// accounts are gone (docs/operating/self-destruct.md); any other value
    /// changes nothing.
    #[serde(default)]
    pub self_destruct: Option<String>,
    /// Mastodon's `DEEPL_*` and `LIBRE_TRANSLATE_*`: the machine translation
    /// service, if any (`[instance.translation]`).
    #[serde(default)]
    pub translation: TranslationConfig,
    /// Mastodon's `DISABLE_ANNOUNCEMENT_REACTIONS`: announcements take no
    /// emoji reactions.
    #[serde(default)]
    pub disable_announcement_reactions: bool,
    /// Mastodon's `EXPERIMENTAL_FEATURES`: the experimental features this
    /// instance turns on, by name. The one eunha knows is `fasp`, Fediverse
    /// Auxiliary Service Providers (docs/operating/fasp.md); a name it does
    /// not know is ignored, as Mastodon ignores one.
    #[serde(default)]
    pub experimental_features: Vec<String>,
    /// The FASPs this instance uses without an administrator registering
    /// them (`[[instance.fasp.providers]]`, docs/operating/fasp.md): it
    /// registers itself with each while `fasp` is among the
    /// `experimental_features`, and removes one the configuration stops
    /// naming.
    #[serde(default)]
    pub fasp: FaspConfig,
    /// The moderation lists this instance subscribes to without an
    /// administrator adding them (`[[instance.moderation_lists]]`,
    /// docs/operating/moderation.md), while `moderation_subscriptions` is
    /// among the `experimental_features`. They only suggest, and one the
    /// configuration stops naming is removed.
    #[serde(default)]
    pub moderation_lists: Vec<DeclaredModerationList>,
    /// Mastodon's `ES_*` settings: full-text search with Elasticsearch or
    /// OpenSearch (docs/operating/search.md). Off unless `enabled` is set.
    #[serde(default)]
    pub elasticsearch: ElasticsearchConfig,
    /// Mastodon's `DONATION_CAMPAIGNS_URL` and `DONATION_CAMPAIGNS_ENVIRONMENT`
    /// (`[instance.donation_campaigns]`): where `GET /api/v1/donation_campaigns`
    /// asks for the campaign to show. Unset, there is none.
    #[serde(default)]
    pub donation_campaigns: DonationCampaignsConfig,
    /// Signing in through an OpenID Connect provider (`[instance.oidc]`),
    /// Mastodon's `OIDC_*`, `OMNIAUTH_ONLY` and `ONE_CLICK_SSO_LOGIN`
    /// (docs/operating/single-sign-on.md). Off unless `enabled` is set.
    #[serde(default)]
    pub oidc: OidcConfig,
}

/// Mastodon's `OIDC_*` settings (`config/initializers/3_omniauth.rb`), under
/// `[instance.oidc]`; the variables themselves are read too.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct OidcConfig {
    /// `OIDC_ENABLED=true`.
    pub enabled: bool,
    /// `OIDC_DISPLAY_NAME`: the provider's name on the sign-in button.
    pub display_name: Option<String>,
    /// `OIDC_ISSUER`: the provider, whose discovery document
    /// (`/.well-known/openid-configuration`) says the rest.
    pub issuer: String,
    /// `OIDC_CLIENT_ID`.
    pub client_id: String,
    /// `OIDC_CLIENT_SECRET`, sent with HTTP Basic authentication.
    pub client_secret: String,
    /// `OIDC_REDIRECT_URI`. Unset, it is
    /// `https://{web_domain}/auth/auth/openid_connect/callback`.
    pub redirect_uri: Option<String>,
    /// `OIDC_SCOPE`: the scopes asked for, split on commas, as Mastodon
    /// splits them, or spaces. Unset, `openid,profile,email`.
    pub scope: Option<String>,
    /// `OIDC_PROMPT`, passed on to the provider when set.
    pub prompt: Option<String>,
    /// `OIDC_UID_FIELD`: the claim an account is linked by, its
    /// `identities.uid`. Unset, `sub`.
    pub uid_field: Option<String>,
    /// The claim the username is taken from, exactly, and kept in step with
    /// at every sign-in: an eunha addition. Unset, the username is made from
    /// the uid, as Mastodon makes it (`oidc-username-claim` in
    /// divergences.toml).
    pub username_claim: Option<String>,
    /// `OIDC_SECURITY_ASSUME_EMAIL_IS_VERIFIED=true`: take the provider's
    /// address as confirmed even without `email_verified`.
    pub assume_email_is_verified: bool,
    /// `OMNIAUTH_ONLY=true`: the providers are the only way in. The sign-in
    /// pages show their buttons alone, and no one signs up here.
    pub only: bool,
    /// `ONE_CLICK_SSO_LOGIN=true`, with `only` and no other provider: signing
    /// in goes straight to the provider, without the page with its button.
    pub one_click: bool,
    /// More providers (`[instance.oidc.providers.<id>]`), beside the one above
    /// or without it: an Eunha addition (`oidc-several-providers` in
    /// divergences.toml). `google` and `apple` need only their credentials.
    pub providers: std::collections::BTreeMap<String, OidcProviderConfig>,
}

/// One of `[instance.oidc.providers]`. What it shares with [`OidcConfig`]
/// means the same there.
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct OidcProviderConfig {
    /// On unless it says otherwise: the table is there to be used.
    pub enabled: bool,
    pub display_name: Option<String>,
    /// Known for `google` and `apple`.
    pub issuer: Option<String>,
    pub client_id: String,
    /// Not for `apple`, which has the three settings below instead.
    pub client_secret: String,
    /// Unset, `https://{web_domain}/auth/auth/{id}/callback`.
    pub redirect_uri: Option<String>,
    pub scope: Option<String>,
    pub prompt: Option<String>,
    pub uid_field: Option<String>,
    pub username_claim: Option<String>,
    pub assume_email_is_verified: bool,
    /// Whether someone with no account here signs up by the instance's own
    /// form and rules, as at a provider where anyone can have an account.
    /// Unset, so for `google` and `apple` and not for others.
    pub follow_registrations: Option<bool>,
    /// Apple's team, the key made for Sign in with Apple, and its `.p8` file's
    /// contents: what its client secrets are signed with.
    pub team_id: String,
    pub key_id: String,
    pub private_key: String,
}

impl Default for OidcProviderConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            display_name: None,
            issuer: None,
            client_id: String::new(),
            client_secret: String::new(),
            redirect_uri: None,
            scope: None,
            prompt: None,
            uid_field: None,
            username_claim: None,
            assume_email_is_verified: false,
            follow_registrations: None,
            team_id: String::new(),
            key_id: String::new(),
            private_key: String::new(),
        }
    }
}

/// OmniAuth's name for Mastodon's one provider: `identities.provider`,
/// `login_activities.provider` and a segment of its paths.
pub const OPENID_CONNECT: &str = "openid_connect";

/// How a provider knows Eunha at its token endpoint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OidcSecret {
    /// Sent with HTTP Basic authentication.
    Shared(String),
    /// A token signed with the key, made for each request.
    Apple {
        team_id: String,
        key_id: String,
        private_key: String,
    },
}

/// A provider set up to sign people in, its defaults filled in.
#[derive(Debug, Clone)]
pub struct OidcProvider {
    /// `identities.provider`, and a segment of its paths.
    pub id: String,
    pub name: String,
    pub issuer: String,
    pub client_id: String,
    pub secret: OidcSecret,
    pub redirect_uri: Option<String>,
    /// The scopes asked for, `openid` first.
    pub scopes: Vec<String>,
    pub prompt: Option<String>,
    pub uid_field: String,
    pub username_claim: Option<String>,
    pub assume_email_is_verified: bool,
    pub follow_registrations: bool,
}

fn given(value: &Option<String>) -> Option<String> {
    value.clone().filter(|value| !value.is_empty())
}

/// Scopes split on commas, as Mastodon splits them, or spaces, with `openid`
/// first when it is not among them.
fn oidc_scopes(scope: &str) -> Vec<String> {
    let mut scopes: Vec<String> = scope
        .split([',', ' '])
        .map(str::trim)
        .filter(|scope| !scope.is_empty())
        .map(str::to_owned)
        .collect();
    if !scopes.iter().any(|scope| scope == "openid") {
        scopes.insert(0, "openid".to_owned());
    }
    scopes
}

/// Whether a provider can have the id: a path segment and a name in
/// `identities`, and none that Mastodon's other strategies write there, whose
/// rows are not this provider's.
fn oidc_provider_id(id: &str) -> bool {
    id.len() <= 32
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
        && !matches!(id, OPENID_CONNECT | "saml" | "cas" | "ldap" | "pam")
}

impl OidcProviderConfig {
    /// The provider, when it is on and has all it needs.
    fn resolve(&self, id: &str) -> Option<OidcProvider> {
        let (name, issuer, scope) = match id {
            "google" => ("Google", "https://accounts.google.com", "openid,email"),
            "apple" => ("Apple", "https://appleid.apple.com", "openid,email"),
            _ => (id, "", "openid,profile,email"),
        };
        let secret = if id == "apple" {
            OidcSecret::Apple {
                team_id: self.team_id.clone(),
                key_id: self.key_id.clone(),
                // An environment variable may hold its newlines escaped.
                private_key: self.private_key.replace("\\n", "\n"),
            }
        } else {
            OidcSecret::Shared(self.client_secret.clone())
        };
        let has_secret = match &secret {
            OidcSecret::Shared(secret) => !secret.is_empty(),
            OidcSecret::Apple {
                team_id,
                key_id,
                private_key,
            } => !team_id.is_empty() && !key_id.is_empty() && !private_key.is_empty(),
        };
        let issuer = given(&self.issuer).unwrap_or_else(|| issuer.to_owned());
        if !self.enabled
            || !oidc_provider_id(id)
            || issuer.is_empty()
            || self.client_id.is_empty()
            || !has_secret
        {
            return None;
        }
        let follow_registrations = self
            .follow_registrations
            .unwrap_or(matches!(id, "google" | "apple"));
        Some(OidcProvider {
            id: id.to_owned(),
            name: given(&self.display_name).unwrap_or_else(|| name.to_owned()),
            issuer,
            client_id: self.client_id.clone(),
            secret,
            redirect_uri: given(&self.redirect_uri),
            scopes: oidc_scopes(given(&self.scope).as_deref().unwrap_or(scope)),
            prompt: given(&self.prompt),
            uid_field: given(&self.uid_field).unwrap_or_else(|| "sub".to_owned()),
            // The sign-up form asks for the username.
            username_claim: given(&self.username_claim).filter(|_| !follow_registrations),
            assume_email_is_verified: self.assume_email_is_verified,
            follow_registrations,
        })
    }
}

impl OidcConfig {
    /// Mastodon's one provider, when it is set up to sign people in.
    fn mastodon(&self) -> Option<OidcProvider> {
        let active = self.enabled
            && !self.issuer.is_empty()
            && !self.client_id.is_empty()
            && !self.client_secret.is_empty();
        active.then(|| OidcProvider {
            id: OPENID_CONNECT.to_owned(),
            name: given(&self.display_name).unwrap_or_else(|| "OpenID Connect".to_owned()),
            issuer: self.issuer.clone(),
            client_id: self.client_id.clone(),
            secret: OidcSecret::Shared(self.client_secret.clone()),
            redirect_uri: given(&self.redirect_uri),
            scopes: oidc_scopes(self.scope.as_deref().unwrap_or("openid,profile,email")),
            prompt: given(&self.prompt),
            uid_field: given(&self.uid_field).unwrap_or_else(|| "sub".to_owned()),
            username_claim: given(&self.username_claim),
            assume_email_is_verified: self.assume_email_is_verified,
            follow_registrations: false,
        })
    }

    /// Every provider set up to sign people in, in the order of their buttons.
    pub fn active_providers(&self) -> Vec<OidcProvider> {
        self.mastodon()
            .into_iter()
            .chain(
                self.providers
                    .iter()
                    .filter_map(|(id, provider)| provider.resolve(id)),
            )
            .collect()
    }

    /// The provider `id`, when it is set up to sign people in.
    pub fn provider(&self, id: &str) -> Option<OidcProvider> {
        if id == OPENID_CONNECT {
            self.mastodon()
        } else {
            self.providers.get(id)?.resolve(id)
        }
    }

    /// `OMNIAUTH_ONLY`, for an instance with a provider that is on.
    pub fn only(&self) -> bool {
        self.only && !self.active_providers().is_empty()
    }

    /// The provider signing in goes straight to: `ONE_CLICK_SSO_LOGIN`, which
    /// Mastodon honours only with `only` and a single provider.
    pub fn one_click(&self) -> Option<OidcProvider> {
        if !(self.only && self.one_click) {
            return None;
        }
        let mut providers = self.active_providers();
        (providers.len() == 1).then(|| providers.remove(0))
    }
}

/// One of `[[instance.moderation_lists]]`.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct DeclaredModerationList {
    pub url: String,
    /// The name shown for it; its URL when not given.
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, rename = "type")]
    pub format: ModerationListFormat,
}

/// `ModerationSubscription.types`.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ModerationListFormat {
    #[default]
    CsvList,
    /// An array of blocks, or a FIRES dataset.
    Json,
}

/// `[instance.fasp]`: the FASPs the configuration declares.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct FaspConfig {
    #[serde(default)]
    pub providers: Vec<DeclaredFaspProvider>,
}

/// One of `[[instance.fasp.providers]]`.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct DeclaredFaspProvider {
    /// Where the provider's API is, as its `/registration` and every other
    /// path is put after it.
    pub base_url: String,
    /// The name shown for it; the host of `base_url` when not given.
    #[serde(default)]
    pub name: Option<String>,
    /// The capabilities to turn on, by identifier (`account_search`,
    /// `follow_recommendation`, `data_sharing`, ...). Not given, every one the
    /// provider offers is turned on; one it does not offer is passed over.
    #[serde(default)]
    pub capabilities: Option<Vec<String>>,
}

impl DeclaredFaspProvider {
    /// `base_url` without a trailing slash, as it is matched and stored.
    pub fn normalized_base_url(&self) -> String {
        self.base_url.trim().trim_end_matches('/').to_owned()
    }
}

/// `Rails.configuration.x.donation_campaigns`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct DonationCampaignsConfig {
    /// `DONATION_CAMPAIGNS_URL`: the campaign API.
    #[serde(default)]
    pub api_url: Option<String>,
    /// `DONATION_CAMPAIGNS_ENVIRONMENT`: sent along as `environment`.
    #[serde(default)]
    pub environment: Option<String>,
}

/// A hosting provider's credit on the About page.
#[derive(Debug, Clone, Deserialize, serde::Serialize, PartialEq, Eq)]
pub struct HostingProvider {
    /// The name shown, as in "Hosted by Eunha Space".
    pub name: String,
    /// Where the name links, when it is an `https://` or `http://` address.
    #[serde(default)]
    pub url: Option<String>,
}

/// Mastodon's `config/translation.yml`, and Claude, which Mastodon does not
/// have. DeepL wins when several are set, as `TranslationService.configured`
/// picks it first, then LibreTranslate.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct TranslationConfig {
    /// `DEEPL_API_KEY`.
    #[serde(default)]
    pub deepl_api_key: Option<String>,
    /// `DEEPL_PLAN`: `free` (the default) asks `api-free.deepl.com`, anything
    /// else `api.deepl.com`.
    #[serde(default)]
    pub deepl_plan: Option<String>,
    /// Where DeepL's API is, in place of the host the plan picks: for a proxy
    /// in front of it. Mastodon has no such setting.
    #[serde(default)]
    pub deepl_endpoint: Option<String>,
    /// `LIBRE_TRANSLATE_ENDPOINT`.
    #[serde(default)]
    pub libre_translate_endpoint: Option<String>,
    /// `LIBRE_TRANSLATE_API_KEY`.
    #[serde(default)]
    pub libre_translate_api_key: Option<String>,
    /// A Claude API key. Mastodon has no such service.
    #[serde(default)]
    pub claude_api_key: Option<String>,
    /// The Claude model that translates, of the Claude 5 generation or newer;
    /// `claude-opus-5-6` unless set.
    #[serde(default)]
    pub claude_model: Option<String>,
    /// Where the Claude API is, in place of `https://api.anthropic.com`: for a
    /// proxy in front of it.
    #[serde(default)]
    pub claude_endpoint: Option<String>,
    /// Only members with a grant (`eunha.translation_grants`) may have
    /// something translated anew; the rest read what already is.
    #[serde(default)]
    pub restricted: bool,
    /// What a member without a grant is told, in place of a general notice.
    #[serde(default)]
    pub restricted_notice: Option<String>,
    /// Where that notice links: how to come by a grant.
    #[serde(default)]
    pub restricted_url: Option<String>,
}

/// Mastodon's `ES_ENABLED`, `ES_HOST`, `ES_PORT`, `ES_USER`, `ES_PASS`,
/// `ES_API_KEY`, `ES_PREFIX`, `ES_PRESET`, `ES_CA_FILE` and `ES_QUERY_TIMEOUT`, under
/// `[instance.elasticsearch]`. The `ES_*` environment variables themselves
/// are read too, for a single instance configured from the environment.
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct ElasticsearchConfig {
    /// `ES_ENABLED=true`.
    pub enabled: bool,
    /// `ES_HOST`: a host name, or a URL with its scheme (`https://...`).
    pub host: String,
    /// `ES_PORT`.
    pub port: u16,
    /// `ES_USER`.
    pub user: Option<String>,
    /// `ES_PASS`.
    pub pass: Option<String>,
    /// `ES_API_KEY`: an API key, as Elasticsearch encodes it (the base64 of
    /// its `id` and `api_key` joined by `:`). Sent in place of `user` and
    /// `pass` when given.
    pub api_key: Option<String>,
    /// `ES_PREFIX`: put before every index name, joined with `_`. Instances
    /// sharing one cluster each need their own.
    pub prefix: Option<String>,
    /// `ES_PRESET`: `single_node_cluster` (the default), `small_cluster` or
    /// `large_cluster`, which decide replicas and shards.
    pub preset: Option<String>,
    /// `ES_CA_FILE`: a PEM certificate to trust for the cluster's TLS.
    pub ca_file: Option<String>,
    /// `ES_QUERY_TIMEOUT`, as Elasticsearch reads a time unit (`10s`).
    pub query_timeout: String,
}

impl Default for ElasticsearchConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            host: "localhost".into(),
            port: 9200,
            user: None,
            pass: None,
            api_key: None,
            prefix: None,
            preset: None,
            ca_file: None,
            query_timeout: "10s".into(),
        }
    }
}

impl ElasticsearchConfig {
    /// `"#{host}:#{port}"`, with `http://` when the host names no scheme.
    pub fn base_url(&self) -> String {
        if self.host.contains("://") {
            format!("{}:{}", self.host.trim_end_matches('/'), self.port)
        } else {
            format!("http://{}:{}", self.host, self.port)
        }
    }
}

impl InstanceConfig {
    /// `Rails.configuration.x.web_domain`: `web_domain`, or the local domain
    /// when it is unset.
    pub fn web_domain(&self) -> &str {
        self.web_domain
            .as_deref()
            .filter(|domain| !domain.is_empty())
            .unwrap_or(&self.local_domain)
    }

    /// `TagManager#local_domain?`: whether `domain` is the local domain.
    pub fn is_local_domain(&self, domain: &str) -> bool {
        domain
            .trim_end_matches('/')
            .eq_ignore_ascii_case(&self.local_domain)
    }

    /// `TagManager#web_domain?`: whether `domain` is the web domain.
    pub fn is_web_domain(&self, domain: &str) -> bool {
        domain
            .trim_end_matches('/')
            .eq_ignore_ascii_case(self.web_domain())
    }

    /// The hosts besides the local domain this instance answers on: the web
    /// domain, when it differs, and the aliases. The tenant registry keys an
    /// instance by its local domain and sends these to it.
    pub fn other_hosts(&self) -> impl Iterator<Item = &str> {
        self.hosts()
            .filter(|host| !host.eq_ignore_ascii_case(&self.local_domain))
    }

    /// `ActivityPub::TagManager#local_uri?` for a URI's host: the local or
    /// the web domain, or an alias.
    pub fn is_our_host(&self, host: &str) -> bool {
        self.hosts().any(|ours| ours.eq_ignore_ascii_case(host))
    }

    /// Every host this instance answers HTTP requests on: the web domain, the
    /// local domain, which usually only redirects WebFinger to it, and the
    /// aliases (Mastodon's `config.hosts`).
    pub fn hosts(&self) -> impl Iterator<Item = &str> {
        let web = self.web_domain();
        std::iter::once(web)
            .chain(
                (!self.local_domain.eq_ignore_ascii_case(web))
                    .then_some(self.local_domain.as_str()),
            )
            .chain(self.aliases.iter().map(String::as_str))
    }

    /// The keys `eunha settings import-config` reads that this configuration
    /// sets, which nothing else reads any more.
    pub fn deprecated_site_keys(&self) -> Vec<&'static str> {
        let mut keys = Vec::new();
        let text = [
            ("title", &self.title),
            ("description", &self.description),
            ("short_description", &self.short_description),
            ("privacy_policy", &self.privacy_policy),
            ("terms_of_service", &self.terms_of_service),
        ];
        for (key, value) in text {
            if !value.trim().is_empty() {
                keys.push(key);
            }
        }
        if self
            .contact_email
            .as_deref()
            .is_some_and(|e| !e.trim().is_empty())
        {
            keys.push("contact_email");
        }
        if !self.registrations_open {
            keys.push("registrations_open");
        }
        if self.approval_required {
            keys.push("approval_required");
        }
        keys
    }

    /// `I18n.default_locale`: `default_locale` when it is one of
    /// `I18n.available_locales`, else `en`.
    pub fn default_locale(&self) -> &'static str {
        self.default_locale
            .as_deref()
            .and_then(crate::i18n::languages::available_locale)
            .unwrap_or("en")
    }

    /// `@resource.locale.presence || I18n.default_locale`: the language mail
    /// to a user whose `users.locale` is `locale` is written in.
    pub fn mail_locale<'a>(&self, locale: Option<&'a str>) -> &'a str {
        locale
            .filter(|l| !l.trim().is_empty())
            .unwrap_or_else(|| self.default_locale())
    }

    /// `Announcement#reactions_allowed`.
    pub fn announcement_reactions_allowed(&self) -> bool {
        !self.disable_announcement_reactions
    }

    /// `Mastodon::Feature.<name>_enabled?`.
    pub fn feature_enabled(&self, name: &str) -> bool {
        self.experimental_features.iter().any(|f| f.trim() == name)
    }

    /// `Mastodon::Feature.fasp_enabled?`.
    pub fn fasp_enabled(&self) -> bool {
        self.feature_enabled("fasp")
    }

    /// `Api::BaseController#disallow_unauthenticated_api_access?`.
    pub fn disallows_unauthenticated_api_access(&self) -> bool {
        self.disallow_unauthenticated_api_access || self.limited_federation_mode
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct MediaStorageConfig {
    pub bucket: String,
    /// Namespace prepended to every object key in shared buckets. Empty keeps
    /// the historical one-bucket-per-instance layout.
    #[serde(default)]
    pub key_prefix: String,
    pub region: String,
    pub endpoint: Option<String>,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub base_url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub from: String,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        dotenvy::dotenv().ok();
        adopt_mastodon_env();
        adopt_mastodon_elasticsearch_env();
        adopt_mastodon_oidc_env();
        let cfg = config::Config::builder()
            .add_source(config::File::with_name("config").required(false))
            .add_source(config::Environment::default().separator("__"))
            .build()?;
        Ok(cfg.try_deserialize()?)
    }

    /// Only the `[instance]` section of what [`Config::from_env`] reads, for a
    /// command that needs the instance's own settings and nothing else, such
    /// as `eunha migrate` importing the site settings.
    pub fn instance_from_env() -> anyhow::Result<InstanceConfig> {
        dotenvy::dotenv().ok();
        adopt_mastodon_env();
        adopt_mastodon_elasticsearch_env();
        adopt_mastodon_oidc_env();
        let cfg = config::Config::builder()
            .add_source(config::File::with_name("config").required(false))
            .add_source(config::Environment::default().separator("__"))
            .build()?;
        Ok(cfg.get("instance")?)
    }

    pub fn from_file(path: &str) -> anyhow::Result<Self> {
        let cfg = config::Config::builder()
            .add_source(config::File::from(std::path::Path::new(path)))
            .build()?;
        Ok(cfg.try_deserialize()?)
    }
}

/// Accept Mastodon's `OIDC_*`, `OMNIAUTH_ONLY` and `ONE_CLICK_SSO_LOGIN`
/// for `[instance.oidc]`, as [`adopt_mastodon_elasticsearch_env`] does for
/// search.
fn adopt_mastodon_oidc_env() {
    for (mastodon, field) in [
        ("OIDC_ENABLED", "ENABLED"),
        ("OIDC_DISPLAY_NAME", "DISPLAY_NAME"),
        ("OIDC_ISSUER", "ISSUER"),
        ("OIDC_CLIENT_ID", "CLIENT_ID"),
        ("OIDC_CLIENT_SECRET", "CLIENT_SECRET"),
        ("OIDC_REDIRECT_URI", "REDIRECT_URI"),
        ("OIDC_SCOPE", "SCOPE"),
        ("OIDC_PROMPT", "PROMPT"),
        ("OIDC_UID_FIELD", "UID_FIELD"),
        (
            "OIDC_SECURITY_ASSUME_EMAIL_IS_VERIFIED",
            "ASSUME_EMAIL_IS_VERIFIED",
        ),
        ("OMNIAUTH_ONLY", "ONLY"),
        ("ONE_CLICK_SSO_LOGIN", "ONE_CLICK"),
    ] {
        let eunha = format!("INSTANCE__OIDC__{field}");
        if std::env::var_os(&eunha).is_some() {
            continue;
        }
        let Ok(value) = std::env::var(mastodon) else {
            continue;
        };
        if value.trim().is_empty() {
            continue;
        }
        // `ENV[...] == 'true'`: anything else is off.
        let value = if matches!(
            field,
            "ENABLED" | "ASSUME_EMAIL_IS_VERIFIED" | "ONLY" | "ONE_CLICK"
        ) {
            (value == "true").to_string()
        } else {
            value
        };
        // Safety: called once, before any threads read the environment.
        unsafe { std::env::set_var(eunha, value) };
    }
}

/// Accept Mastodon's `ES_*` variables for `[instance.elasticsearch]`, so that
/// a Mastodon `.env.production` configures search as it did there. A value
/// eunha's own spelling already sets is left alone.
fn adopt_mastodon_elasticsearch_env() {
    for (mastodon, field) in [
        ("ES_ENABLED", "ENABLED"),
        ("ES_HOST", "HOST"),
        ("ES_PORT", "PORT"),
        ("ES_USER", "USER"),
        ("ES_PASS", "PASS"),
        ("ES_API_KEY", "API_KEY"),
        ("ES_PREFIX", "PREFIX"),
        ("ES_PRESET", "PRESET"),
        ("ES_CA_FILE", "CA_FILE"),
        ("ES_QUERY_TIMEOUT", "QUERY_TIMEOUT"),
    ] {
        let eunha = format!("INSTANCE__ELASTICSEARCH__{field}");
        if std::env::var_os(&eunha).is_some() {
            continue;
        }
        let Ok(value) = std::env::var(mastodon) else {
            continue;
        };
        // `ENV.fetch(...).presence`: a blank value is no value.
        if value.trim().is_empty() {
            continue;
        }
        // `ENV['ES_ENABLED'] == 'true'`: anything else is off.
        let value = if mastodon == "ES_ENABLED" {
            (value == "true").to_string()
        } else {
            value
        };
        // Safety: called once, before any threads read the environment.
        unsafe { std::env::set_var(eunha, value) };
    }
}

/// Accept Mastodon's own spelling of its domains, its secrets, the
/// translation service, the donation campaigns and self-destruct mode.
///
/// eunha's environment keys nest with `__`, so its name for the primary key is
/// `ACTIVE_RECORD_ENCRYPTION__PRIMARY_KEY` — but the values themselves come
/// from a Mastodon installation, whose `.env.production` spells them with a
/// single underscore, and calls `instance.secret_key_base` `SECRET_KEY_BASE`.
/// Copying that file across should be enough.
fn adopt_mastodon_env() {
    for (mastodon, eunha) in [
        (
            "ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY",
            "ACTIVE_RECORD_ENCRYPTION__PRIMARY_KEY",
        ),
        (
            "ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT",
            "ACTIVE_RECORD_ENCRYPTION__KEY_DERIVATION_SALT",
        ),
        ("DEEPL_API_KEY", "INSTANCE__TRANSLATION__DEEPL_API_KEY"),
        ("DEEPL_PLAN", "INSTANCE__TRANSLATION__DEEPL_PLAN"),
        (
            "LIBRE_TRANSLATE_ENDPOINT",
            "INSTANCE__TRANSLATION__LIBRE_TRANSLATE_ENDPOINT",
        ),
        (
            "LIBRE_TRANSLATE_API_KEY",
            "INSTANCE__TRANSLATION__LIBRE_TRANSLATE_API_KEY",
        ),
        ("LOCAL_DOMAIN", "INSTANCE__DOMAIN"),
        ("WEB_DOMAIN", "INSTANCE__WEB_DOMAIN"),
        ("SECRET_KEY_BASE", "INSTANCE__SECRET_KEY_BASE"),
        ("DEFAULT_LOCALE", "INSTANCE__DEFAULT_LOCALE"),
        ("SELF_DESTRUCT", "INSTANCE__SELF_DESTRUCT"),
        (
            "DONATION_CAMPAIGNS_URL",
            "INSTANCE__DONATION_CAMPAIGNS__API_URL",
        ),
        (
            "DONATION_CAMPAIGNS_ENVIRONMENT",
            "INSTANCE__DONATION_CAMPAIGNS__ENVIRONMENT",
        ),
    ] {
        if std::env::var_os(eunha).is_none() {
            if let Some(value) = std::env::var_os(mastodon) {
                // Safety: called once, before any threads read the environment.
                unsafe { std::env::set_var(eunha, value) };
            }
        }
    }
    if std::env::var_os("INSTANCE__FORCE_DEFAULT_LOCALE").is_none() {
        if let Some(value) = std::env::var_os("FORCE_DEFAULT_LOCALE") {
            // Safety: called once, before any threads read the environment.
            unsafe {
                std::env::set_var(
                    "INSTANCE__FORCE_DEFAULT_LOCALE",
                    force_default_locale_from_env(&value),
                )
            };
        }
    }
}

/// `ENV['FORCE_DEFAULT_LOCALE'] == 'true'`: that spelling alone forces it.
fn force_default_locale_from_env(value: &std::ffi::OsStr) -> &'static str {
    if value == "true" {
        "true"
    } else {
        "false"
    }
}

#[cfg(test)]
mod force_default_locale_tests {
    #[test]
    fn only_true_forces_it() {
        let forced = |v: &str| super::force_default_locale_from_env(std::ffi::OsStr::new(v));
        assert_eq!(forced("true"), "true");
        for value in ["TRUE", "1", "yes", "false", ""] {
            assert_eq!(forced(value), "false", "{value}");
        }
    }
}

#[cfg(test)]
mod domain_tests {
    use super::InstanceConfig;

    fn instance(toml: &str) -> InstanceConfig {
        toml::from_str(&format!(
            "{toml}\nvapid_private_key = \"\"\nvapid_public_key = \"\"\n"
        ))
        .unwrap()
    }

    #[test]
    fn the_web_domain_is_the_local_one_unless_set() {
        let one = instance(r#"domain = "example.com""#);
        assert_eq!(one.web_domain(), "example.com");
        assert_eq!(one.hosts().collect::<Vec<_>>(), ["example.com"]);
        assert_eq!(one.other_hosts().count(), 0);
        let blank = instance("domain = \"example.com\"\nweb_domain = \"\"");
        assert_eq!(blank.web_domain(), "example.com");
    }

    /// Mastodon's `LOCAL_DOMAIN=example.com` with
    /// `WEB_DOMAIN=social.example.com`: handles on the one, everything served
    /// from the other, and both answered on.
    #[test]
    fn a_web_domain_is_served_beside_the_local_one() {
        let split = instance(
            "domain = \"example.com\"\nweb_domain = \"social.example.com\"\n\
             aliases = [\"example.net\"]",
        );
        assert_eq!(split.local_domain, "example.com");
        assert_eq!(split.web_domain(), "social.example.com");
        assert_eq!(
            split.hosts().collect::<Vec<_>>(),
            ["social.example.com", "example.com", "example.net"]
        );
        assert_eq!(
            split.other_hosts().collect::<Vec<_>>(),
            ["social.example.com", "example.net"]
        );
        for host in ["social.example.com", "EXAMPLE.com", "example.net"] {
            assert!(split.is_our_host(host), "{host}");
        }
        assert!(!split.is_our_host("elsewhere.example"));
        assert!(split.is_local_domain("example.com/"));
        assert!(!split.is_local_domain("social.example.com"));
        assert!(split.is_web_domain("Social.Example.com"));
    }
}

#[cfg(test)]
mod oidc_tests {
    use super::OidcConfig;

    #[test]
    fn providers_stand_beside_mastodons_or_alone() {
        let config: OidcConfig = toml::from_str(
            r#"
            only = true
            one_click = true
            [providers.google]
            client_id = "g"
            client_secret = "s"
            [providers.apple]
            client_id = "a"
            team_id = "T"
            key_id = "K"
            "#,
        )
        .unwrap();
        // Apple lacks its key, which leaves Google alone.
        let google = config.one_click().unwrap();
        assert_eq!(google.id, "google");
        assert_eq!(google.issuer, "https://accounts.google.com");
        assert_eq!(google.scopes, ["openid", "email"]);
        assert!(google.follow_registrations && config.only());
        assert!(config.provider("apple").is_none());

        let config: OidcConfig = toml::from_str(
            r#"
            enabled = true
            issuer = "https://naru.pub/oidc"
            client_id = "n"
            client_secret = "s"
            only = true
            one_click = true
            [providers.work]
            issuer = "https://work.example"
            client_id = "w"
            client_secret = "s"
            [providers.saml]
            issuer = "https://work.example"
            client_id = "w"
            client_secret = "s"
            [providers.google]
            enabled = false
            client_id = "g"
            client_secret = "s"
            "#,
        )
        .unwrap();
        let ids: Vec<_> = config
            .active_providers()
            .into_iter()
            .map(|provider| (provider.id, provider.follow_registrations))
            .collect();
        assert_eq!(
            ids,
            [
                ("openid_connect".to_owned(), false),
                ("work".to_owned(), false)
            ]
        );
        assert!(config.one_click().is_none());
    }

    #[test]
    fn only_closes_nothing_without_a_provider() {
        let config: OidcConfig = toml::from_str("only = true").unwrap();
        assert!(!config.only());
    }
}
