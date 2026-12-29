//! One process, any number of instances.
//!
//! Every eunha process serves a registry of tenants — an instance each, with
//! its own configuration, database pool, Redis namespace and background tasks
//! — and hands every request to one of them by its `Host` header before
//! anything else sees it. A single instance is a registry of one, read from
//! `config.toml` and the environment as it always was; `--tenants <dir>` reads
//! one configuration file per instance from a directory.
//!
//! What is per tenant is everything a request or a background task touches.
//! What is per process is what the listener, the SSRF-guarded resolver and the
//! shared budget of outbound deliveries impose: the address to listen on, the
//! private networks federation may reach, and how many deliveries may be in
//! flight. Tenants in one directory must agree on those, and the process
//! refuses to start when they do not.
//!
//! Sharing a process also means sharing its capacity. Among several tenants
//! each has a limit on requests in flight, past which its requests are shed
//! with 503 rather than queued, so one being flooded cannot slow the others.
//!
//! And a process takes on only what it can hold. It refuses to start with more
//! tenants than its ceiling, which is how many one crash may take down, or with
//! database pools that could open more connections than their PostgreSQL
//! server accepts — a budget that, overrun, fails whichever tenant happens to
//! ask last rather than failing the configuration at startup.
//!
//! Everything a tenant does runs in its [`span`], so every line logged names
//! the instance it was for. Tasks keep it through [`spawn`] and
//! [`spawn_blocking`]; `clippy.toml` refuses Tokio's own, which would start
//! them outside every span.
//!
//! The routes are the process's own rather than each tenant's, built once by
//! [`crate::build_app`]: the dispatcher puts the tenant's state on the request
//! instead, and handlers take it as a plain `AppState` extractor. A router of
//! 594 routes with their layers cost about 1.4 MiB for every tenant that had
//! one of its own.
//!
//! A running process can be handed a new set of tenants with
//! [`Tenants::reload`] — `eunha` does so on `SIGHUP` — which starts, restarts
//! and stops only the tenants that changed, while the rest serve on.
//!
//! A tenant that could not start waits, answering 503, and
//! [`Tenants::retry_unavailable`] keeps trying it, so that a database that was
//! down or behind when the process started needs no signal once it is back.
//!
//! Mastodon: none

pub mod capacity;
pub mod growth_limits;

use crate::{config, db::migrate, state::AppState, tenants::capacity::Capacity};
use anyhow::{Context as _, Result};
use axum::http::Extensions;
use axum::{
    extract::Request,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use futures::StreamExt as _;
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    Connection as _, Executor as _, PgConnection,
};
use std::{
    collections::{HashMap, HashSet},
    hash::{Hash as _, Hasher as _},
    path::Path,
    str::FromStr as _,
    sync::{Arc, Mutex, PoisonError, RwLock},
};
use tokio::sync::Semaphore;
use tower::ServiceExt as _;
use tracing::Instrument as _;

/// The span a tenant's work runs in, so that every line it logs names the
/// instance it was for: `tenant{domain=seoul.earth}`.
///
/// At ERROR, so that no filter keeping an event drops the tenant it belongs
/// to, and a root span, so that it never nests inside another tenant's.
pub fn span(domain: &str) -> tracing::Span {
    tracing::error_span!(parent: None, "tenant", domain = %domain)
}

/// `tokio::spawn`, keeping the span the task was spawned from. A task Tokio
/// starts directly begins outside every span, so nothing it logged would say
/// which tenant it was working for.
#[allow(clippy::disallowed_methods)]
pub fn spawn<F>(future: F) -> tokio::task::JoinHandle<F::Output>
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    tokio::spawn(future.in_current_span())
}

/// `tokio::task::spawn_blocking`, keeping the span the work was handed over
/// from — and the subscriber, which a thread of the blocking pool would not
/// otherwise know when it is only the calling thread's default, as in tests.
#[allow(clippy::disallowed_methods)]
pub fn spawn_blocking<F, R>(work: F) -> tokio::task::JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let span = tracing::Span::current();
    let dispatch = tracing::dispatcher::get_default(Clone::clone);
    tokio::task::spawn_blocking(move || {
        tracing::dispatcher::with_default(&dispatch, || span.in_scope(work))
    })
}

/// [`spawn_blocking`] for work that keeps a core busy for as long as it runs
/// — decoding and resizing an image, hashing a password — waiting first for
/// one of as many turns as the machine has cores.
///
/// Each instance's requests are limited, but not what they hand to the
/// blocking pool, which grows to hundreds of threads: one instance's burst
/// of uploads would otherwise take every core from the others, whose
/// requests then wait on a busy runtime. In turn, first come first served,
/// the burst queues behind its own work instead. A turn is let go of when
/// the work finishes, even if whoever was waiting for it has gone.
pub async fn spawn_cpu<F, R>(work: F) -> Result<R, tokio::task::JoinError>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    static TURNS: std::sync::LazyLock<Arc<Semaphore>> = std::sync::LazyLock::new(|| {
        Arc::new(Semaphore::new(
            std::thread::available_parallelism().map_or(4, std::num::NonZeroUsize::get),
        ))
    });
    let turn = Arc::clone(&TURNS)
        .acquire_owned()
        .await
        .expect("the CPU turns are never closed");
    spawn_blocking(move || {
        let _turn = turn;
        work()
    })
    .await
}

/// How many tenants are brought up at once.
const STARTUP_CONCURRENCY: usize = 8;

/// How many of a database server's tenants are tried when asking it how many
/// connections it accepts, and how long each attempt may take.
const SERVER_PROBE_ATTEMPTS: usize = 3;
const SERVER_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// How long a process waits between attempts at the tenants that could not
/// start.
const RETRY_UNAVAILABLE_EVERY: std::time::Duration = std::time::Duration::from_secs(15);

/// A tenant's configuration, and where it was read from for error messages.
#[derive(Clone)]
pub struct TenantConfig {
    pub source: String,
    pub config: config::Config,
}

/// Every `*.toml` in `dir`, one tenant each, in file-name order — none, when
/// the directory has none, which a process serves by answering 421 to every
/// host until a reload brings it tenants.
///
/// Each file is read on its own, without the environment: an environment
/// variable belongs to the whole process, and letting it override one tenant's
/// file would override every tenant's.
pub fn load_dir(dir: &Path) -> Result<Vec<TenantConfig>> {
    let mut paths = std::fs::read_dir(dir)
        .with_context(|| format!("reading the tenants directory {}", dir.display()))?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "toml"))
        .collect::<Vec<_>>();
    paths.sort();
    paths
        .into_iter()
        .map(|path| {
            let source = path.display().to_string();
            let config =
                config::Config::from_file(&source).with_context(|| format!("reading {source}"))?;
            Ok(TenantConfig { source, config })
        })
        .collect()
}

/// The tenant that answers to `host`, by its domain, its web domain or one
/// of its aliases.
pub fn find(configs: Vec<TenantConfig>, host: &str) -> Option<TenantConfig> {
    let host = normalize_host(host);
    configs
        .into_iter()
        .find(|tenant| instance_hosts(&tenant.config.instance).any(|known| known == host))
}

/// Open a pool whose connections resolve unqualified names against the eunha
/// schema first, then public. Every app query is schema-qualified, so this only
/// decides where sqlx keeps its own `_sqlx_migrations` ledger — out of `public`,
/// which stays a pure mirror of Mastodon's schema.
pub async fn connect(
    database_url: &str,
    budget: &config::DatabasePoolConfig,
) -> Result<sqlx::PgPool> {
    budget.validate()?;
    Ok(PgPoolOptions::new()
        .max_connections(budget.max_connections)
        .min_connections(budget.min_connections)
        .acquire_timeout(std::time::Duration::from_secs(
            budget.acquire_timeout_seconds,
        ))
        .idle_timeout(std::time::Duration::from_secs(budget.idle_timeout_seconds))
        .after_connect(|conn, _meta| {
            Box::pin(async move {
                conn.execute("SET search_path TO eunha, public").await?;
                Ok(())
            })
        })
        .connect(database_url)
        .await?)
}

/// A host as tenants are looked up by: trimmed, lower-case, without a trailing
/// dot.
fn normalize_host(host: &str) -> String {
    host.trim().trim_end_matches('.').to_ascii_lowercase()
}

fn instance_hosts(instance: &config::InstanceConfig) -> impl Iterator<Item = String> + '_ {
    instance.hosts().map(normalize_host)
}

fn aliases(configs: &[TenantConfig]) -> HashMap<String, String> {
    configs
        .iter()
        .flat_map(|tenant| {
            let canonical = normalize_host(&tenant.config.instance.local_domain);
            tenant
                .config
                .instance
                .other_hosts()
                .map(move |alias| (normalize_host(alias), canonical.clone()))
        })
        .collect()
}

/// What the tenants of one process agreed on.
struct ProcessSettings {
    bind_address: String,
    delivery_concurrency: usize,
    max_tenants: usize,
    database_connections: Option<u64>,
    awake_tenants: Option<usize>,
}

impl ProcessSettings {
    /// How many instances may be in use at once, when that is limited.
    fn capacity(&self) -> Option<crate::tenants::capacity::Limits> {
        Some(crate::tenants::capacity::Limits {
            awake: self.awake_tenants?,
            connections: self.database_connections?,
        })
    }
}

/// What belongs to the process rather than to any one tenant, which every
/// tenant therefore has to agree on — and no two tenants may serve one host.
/// No tenants agree on nothing: `None`.
fn process_settings(configs: &[TenantConfig]) -> Result<Option<ProcessSettings>> {
    let Some(first) = configs.first() else {
        return Ok(None);
    };
    let delivery_concurrency = first
        .config
        .workers
        .sanitized()
        .process_delivery_concurrency;
    let mut hosts: HashMap<String, &str> = HashMap::new();
    for tenant in configs {
        anyhow::ensure!(
            tenant.config.bind_address == first.config.bind_address,
            "{} listens on {} but {} on {}: one process has one listener, so every tenant \
             must name the same bind_address",
            first.source,
            first.config.bind_address,
            tenant.source,
            tenant.config.bind_address,
        );
        let theirs = tenant
            .config
            .workers
            .sanitized()
            .process_delivery_concurrency;
        anyhow::ensure!(
            theirs == delivery_concurrency,
            "{} allows {delivery_concurrency} deliveries in flight but {} allows {theirs}: the \
             budget is shared by the whole process, so every tenant must name the same \
             process_delivery_concurrency",
            first.source,
            tenant.source,
        );
        anyhow::ensure!(
            tenant.config.limits.max_tenants() == first.config.limits.max_tenants(),
            "{} allows {} tenants in its process but {} allows {}: every tenant must name the \
             same process_max_tenants",
            first.source,
            first.config.limits.max_tenants(),
            tenant.source,
            tenant.config.limits.max_tenants(),
        );
        anyhow::ensure!(
            tenant.config.limits.process_database_connections
                == first.config.limits.process_database_connections,
            "{} and {} give the process different database connection budgets: every tenant \
             must name the same process_database_connections",
            first.source,
            tenant.source,
        );
        anyhow::ensure!(
            tenant.config.limits.process_awake_tenants == first.config.limits.process_awake_tenants,
            "{} and {} let different numbers of the process's tenants be in use at once: every \
             tenant must name the same process_awake_tenants",
            first.source,
            tenant.source,
        );
        for host in instance_hosts(&tenant.config.instance) {
            anyhow::ensure!(
                !host.is_empty(),
                "{} contains an empty instance hostname",
                tenant.source
            );
            if let Some(other) = hosts.insert(host.clone(), &tenant.source) {
                anyhow::bail!("{other} and {} both serve {host}", tenant.source);
            }
        }
    }
    let limits = &first.config.limits;
    if let Some(awake) = limits.process_awake_tenants {
        anyhow::ensure!(
            awake > 0 && limits.process_database_connections.is_some(),
            "{}: process_awake_tenants must be at least 1, and needs \
             process_database_connections, the connections it divides",
            first.source,
        );
    }
    Ok(Some(ProcessSettings {
        bind_address: first.config.bind_address.clone(),
        delivery_concurrency,
        max_tenants: first.config.limits.max_tenants(),
        database_connections: limits.process_database_connections,
        awake_tenants: limits.process_awake_tenants,
    }))
}

/// Whether the process can take these tenants on at all: no more than its
/// ceiling, and pools that fit the connection budget it was given, if any.
fn admit(configs: &[TenantConfig], settings: &ProcessSettings) -> Result<()> {
    anyhow::ensure!(
        configs.len() <= settings.max_tenants,
        "{} tenants are configured but a process serves at most {}: every tenant in it goes \
         down with it, so serve the rest from another process or raise \
         process_max_tenants in [limits]",
        configs.len(),
        settings.max_tenants,
    );
    if let Some(budget) = settings.database_connections {
        let wanted = crate::tenants::capacity::reserved(
            configs
                .iter()
                .map(|tenant| tenant.config.database_pool.max_connections.into()),
            settings.awake_tenants,
        );
        let in_use = settings
            .awake_tenants
            .map(|awake| format!(" with {awake} of them in use"))
            .unwrap_or_default();
        anyhow::ensure!(
            wanted <= budget,
            "the tenants' database pools may open {wanted} connections between them{in_use} but \
             the process is given {budget}: lower their database_pool.max_connections, serve \
             fewer tenants here, or raise process_database_connections in [limits]",
        );
    }
    Ok(())
}

/// The connections the tenants' pools may open on one PostgreSQL server.
struct ServerDemand<'a> {
    server: String,
    connections: u64,
    sources: Vec<&'a str>,
    urls: Vec<&'a str>,
    /// Slots declared by a pooler in front of this server, smallest wins. When
    /// set, startup trusts it instead of asking the server itself.
    declared_slots: Option<u64>,
}

/// The tenants' pools grouped by the server they connect to. A tenant whose
/// database URL does not parse is left out: it cannot connect, so it will not
/// start, and saying why is `start_one`'s job.
fn demand_by_server(configs: &[TenantConfig]) -> Vec<ServerDemand<'_>> {
    let mut servers: Vec<ServerDemand<'_>> = Vec::new();
    for tenant in configs {
        // Group by where the pool connects, which is the pooler when there is
        // one: those are the connections that have to fit.
        let url = tenant
            .config
            .pooled_database_url
            .as_deref()
            .unwrap_or(&tenant.config.database_url);
        let Ok(options) = PgConnectOptions::from_str(url) else {
            continue;
        };
        let server = match options.get_socket() {
            Some(socket) => format!("{}:{}", socket.display(), options.get_port()),
            None => format!("{}:{}", options.get_host(), options.get_port()),
        };
        let index = match servers.iter().position(|s| s.server == server) {
            Some(index) => index,
            None => {
                servers.push(ServerDemand {
                    server,
                    connections: 0,
                    sources: Vec::new(),
                    urls: Vec::new(),
                    declared_slots: None,
                });
                servers.len() - 1
            }
        };
        let entry = &mut servers[index];
        entry.connections += u64::from(tenant.config.database_pool.max_connections);
        entry.sources.push(&tenant.source);
        entry.urls.push(url);
        if tenant.config.pooled_database_url.is_some() {
            if let Some(slots) = tenant.config.pooled_client_slots {
                entry.declared_slots =
                    Some(entry.declared_slots.map_or(slots, |held| held.min(slots)));
            }
        }
    }
    servers
}

/// Whether one server's slots hold what the tenants' pools may ask of it.
fn fits(demand: &ServerDemand<'_>, slots: u64) -> Result<()> {
    // Naming where the number came from matters: a pooler's limit and
    // PostgreSQL's are different settings in different files.
    let limit = if demand.declared_slots.is_some() {
        "pooled_client_slots, as the pooler is configured"
    } else {
        "max_connections less the reserved ones"
    };
    anyhow::ensure!(
        demand.connections <= slots,
        "{} may open {} database connections between them on {}, which accepts {slots} \
         ({limit}): lower their database_pool.max_connections \
         or serve fewer tenants from this server",
        demand.sources.join(", "),
        demand.connections,
        demand.server,
    );
    Ok(())
}

/// Ask every PostgreSQL server the tenants use how many connections it accepts,
/// and refuse pools that add up to more.
///
/// This sees only this process. Several sharing a server have to divide it
/// between them, which is what `process_database_connections` is for. A server
/// that none of its first few tenants can reach is not checked; those tenants
/// will not start either, and trying all of them would hold up the rest.
async fn check_database_servers(configs: &[TenantConfig]) -> Result<()> {
    for demand in demand_by_server(configs) {
        if let Some(declared) = demand.declared_slots {
            fits(&demand, declared)?;
            continue;
        }
        let mut slots = None;
        for url in demand.urls.iter().take(SERVER_PROBE_ATTEMPTS) {
            let asked = tokio::time::timeout(SERVER_PROBE_TIMEOUT, server_slots(url)).await;
            match asked.unwrap_or_else(|_| Err(anyhow::anyhow!("no answer in time"))) {
                Ok(n) => {
                    slots = Some(n);
                    break;
                }
                Err(e) => tracing::warn!(
                    server = %demand.server,
                    error = %format!("{e:#}"),
                    "could not ask a database server how many connections it accepts"
                ),
            }
        }
        if let Some(slots) = slots {
            fits(&demand, slots)?;
        }
    }
    Ok(())
}

/// Connections a server accepts from roles that are not superusers.
async fn server_slots(database_url: &str) -> Result<u64> {
    let mut conn = PgConnection::connect(database_url).await?;
    // `reserved_connections` arrived in PostgreSQL 16; `true` makes an older
    // server answer NULL rather than fail.
    let slots: i64 = sqlx::query_scalar(
        "SELECT current_setting('max_connections')::int8 \
              - current_setting('superuser_reserved_connections')::int8 \
              - COALESCE(current_setting('reserved_connections', true), '0')::int8",
    )
    .fetch_one(&mut conn)
    .await?;
    conn.close().await.ok();
    Ok(u64::try_from(slots).unwrap_or(0))
}

/// Whether a reload leaves alone what the process set up when it started: the
/// listener and its delivery budget. Changing any of those takes a restart.
fn check_reloadable(at_start: &ProcessSettings, next: &ProcessSettings) -> Result<()> {
    anyhow::ensure!(
        next.bind_address == at_start.bind_address,
        "the tenants now name bind_address {} but this process listens on {}: restart it to \
         move the listener",
        next.bind_address,
        at_start.bind_address,
    );
    anyhow::ensure!(
        next.delivery_concurrency == at_start.delivery_concurrency,
        "the tenants now allow {} deliveries in flight but this process started with {}: \
         restart it to change process_delivery_concurrency",
        next.delivery_concurrency,
        at_start.delivery_concurrency,
    );
    Ok(())
}

/// A fingerprint of a tenant's whole configuration, which a reload compares to
/// tell whether the tenant has to be restarted.
fn fingerprint(config: &config::Config) -> u64 {
    // Growth decisions reload in place, preserving pools, streaming and jobs.
    let mut config = config.clone();
    config.limits.registrations = None;
    config.limits.media_uploads = None;
    config.limits.valid_until = None;
    // The process's, applied by a reload without restarting anything.
    config.limits.process_awake_tenants = None;
    let mut hasher = std::hash::DefaultHasher::new();
    format!("{config:?}").hash(&mut hasher);
    hasher.finish()
}

/// What a reload has to do, by host.
#[derive(Debug, Default, PartialEq)]
struct Plan {
    /// Not running — new, or not started before: start.
    start: Vec<String>,
    /// Running with a configuration that has since changed: stop, then start.
    restart: Vec<String>,
    /// No longer configured: stop.
    stop: Vec<String>,
    /// Running as configured: leave alone.
    keep: Vec<String>,
}

/// Compare what the registry holds — each host with the fingerprint its tenant
/// is running with, or `None` when it is not running — with the configurations
/// a reload was given.
fn plan(current: &HashMap<String, Option<u64>>, next: &[TenantConfig]) -> Plan {
    let mut plan = Plan::default();
    let mut configured = HashSet::new();
    for tenant in next {
        let host = normalize_host(&tenant.config.instance.local_domain);
        configured.insert(host.clone());
        match current.get(&host) {
            Some(Some(running)) if *running == fingerprint(&tenant.config) => plan.keep.push(host),
            Some(Some(_)) => plan.restart.push(host),
            _ => plan.start.push(host),
        }
    }
    plan.stop = current
        .keys()
        .filter(|host| !configured.contains(*host))
        .cloned()
        .collect();
    for hosts in [
        &mut plan.start,
        &mut plan.restart,
        &mut plan.stop,
        &mut plan.keep,
    ] {
        hosts.sort();
    }
    plan
}

/// What a reload did, by host.
#[derive(Debug, Default)]
pub struct Reloaded {
    /// Started, not having been running: new, or not started before.
    pub started: Vec<String>,
    /// Stopped and started again, with a configuration that had changed.
    pub restarted: Vec<String>,
    /// Stopped, being no longer configured.
    pub stopped: Vec<String>,
    /// Could not be started; their hosts answer 503 until a retry starts them.
    pub unavailable: Vec<String>,
    /// Left running as they were.
    pub kept: Vec<String>,
}

/// A tenant that is serving, as a request sees it: what it puts on every
/// request handed to it, and the limit on requests it may have in flight, when
/// it has one.
///
/// The routes are the process's, built once; what makes a request this
/// tenant's is its [`AppState`], which the dispatcher puts on the request
/// before the shared router sees it.
#[derive(Clone)]
struct Tenant {
    extensions: Extensions,
    in_flight: Option<Arc<Semaphore>>,
}

impl Tenant {
    fn new(state: &AppState, shared: bool) -> Self {
        let mut extensions = Extensions::new();
        extensions.insert(state.clone());
        Self {
            extensions,
            in_flight: state
                .config
                .limits
                .request_limit(shared)
                .map(|limit| Arc::new(Semaphore::new(limit))),
        }
    }
}

/// One tenant's place in the registry.
#[derive(Clone)]
enum Slot {
    Serving(Tenant),
    /// It did not start — its database is behind this binary, or it failed —
    /// or it is being restarted.
    Unavailable,
}

/// What requests are dispatched by: every tenant's slot, by host. A reload puts
/// a new one in place whole, so a request sees one registry or the next and
/// never half of each.
struct Registry {
    by_host: HashMap<String, Slot>,
    aliases: HashMap<String, String>,
    /// The process's single instance, which answers every host. Never one of a
    /// tenants directory's, however few it holds.
    only: Option<Tenant>,
}

/// Which hosts a process answers for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hosts {
    /// Every one, with its single instance: `config.toml`'s, whose health
    /// checks and local clients do not send its domain.
    Any,
    /// Its tenants' own, and 421 for the rest: a tenants directory's. One left
    /// with a single tenant must not answer for those that have moved away,
    /// whose requests still arrive until their routes have followed them.
    Tenants,
}

impl Registry {
    /// A registry of these slots. With [`Hosts::Any`], a lone serving tenant
    /// answers every host.
    fn with_aliases(
        hosts: Hosts,
        by_host: HashMap<String, Slot>,
        aliases: HashMap<String, String>,
    ) -> Self {
        let only = match (hosts, by_host.len(), by_host.values().next()) {
            (Hosts::Any, 1, Some(Slot::Serving(tenant))) => Some(tenant.clone()),
            _ => None,
        };
        Self {
            by_host,
            aliases,
            only,
        }
    }

    fn lookup(&self, host: &str) -> Lookup<'_> {
        if let Some(tenant) = &self.only {
            return Lookup::Serving(tenant);
        }
        let host = normalize_host(host);
        let slot = |host: &str| {
            let canonical = self.aliases.get(host).map(String::as_str).unwrap_or(host);
            self.by_host.get(canonical)
        };
        let slot = slot(&host).or_else(|| {
            // `Host` carries a port when the client connected to a
            // non-default one; a tenant's domain usually does not.
            let (name, port) = host.rsplit_once(':')?;
            port.bytes()
                .all(|b| b.is_ascii_digit())
                .then(|| slot(name))
                .flatten()
        });
        match slot {
            Some(Slot::Serving(tenant)) => Lookup::Serving(tenant),
            Some(Slot::Unavailable) => Lookup::Unavailable,
            None => Lookup::Unknown,
        }
    }
}

/// What a started tenant runs, which stopping it winds down.
struct Running {
    state: AppState,
    /// Of the configuration it was started with.
    fingerprint: u64,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Running {
    /// Raise the instance's stop and wait for its background tasks, each of
    /// which gives up on itself after [`crate::jobs::background::STOP_GRACE`].
    /// Requests already in flight finish on their own, and the instance's pool
    /// closes once nothing holds it any more.
    async fn stop(self) {
        self.state.stop.cancel();
        futures::future::join_all(self.tasks).await;
    }
}

/// A tenant that could not start, which [`Tenants::retry_unavailable`] tries
/// again.
struct Waiting {
    /// As of the last start or reload: a retry serves what the process was
    /// told to serve, never a file it has not been signalled about, which may
    /// be waiting on a migration of its own.
    tenant: TenantConfig,
    /// Why the last attempt failed, so that an attempt failing the same way
    /// is not logged again.
    error: String,
}

/// Every tenant a process serves, by host.
pub struct Tenants {
    /// Every route the process serves, built once and shared by every tenant.
    router: Router,
    hosts: Hosts,
    registry: RwLock<Arc<Registry>>,
    /// What the process was set up with when it started — or, when it started
    /// with no tenants, by the first reload that brought some, as if they had
    /// been there from the start. The listener and the delivery budget are
    /// fixed from then on, so a reload may not change them.
    settings: Mutex<Option<ProcessSettings>>,
    /// What each started tenant runs, by host. A reload holds it throughout,
    /// so that reloads happen one at a time.
    running: tokio::sync::Mutex<HashMap<String, Running>>,
    /// The tenants that could not start, by host. Written only with `running`
    /// held, and readable without it, so that an attempt that has to wait for
    /// a database does not hold up whatever needs `running` meanwhile.
    waiting: Mutex<HashMap<String, Waiting>>,
    /// Which tenants are in use, and how many may be at once.
    capacity: Arc<Capacity>,
}

enum Lookup<'a> {
    Serving(&'a Tenant),
    Unavailable,
    Unknown,
}

/// Bring every tenant up: its pool, the migration check, its state, the move of
/// its signing keys, its background tasks and its router.
///
/// Nothing starts unless the process can hold all of them — see [`admit`] and
/// [`check_database_servers`]. None at all is no error: the process answers
/// 421 to every host until a reload brings it tenants. Past that, a lone tenant whose database is
/// behind this binary, or that cannot start, stops the process, as a single
/// instance always has. Among several it is left out — its host answers 503
/// until [`Tenants::retry_unavailable`] starts it — and the others serve: one
/// tenant's pending migration should not take its neighbours down with it.
pub async fn start(hosts: Hosts, configs: Vec<TenantConfig>) -> Result<Tenants> {
    let alias_map = aliases(&configs);
    let settings = process_settings(&configs)?;
    if let Some(settings) = &settings {
        admit(&configs, settings)?;
        check_database_servers(&configs).await?;
        crate::federation::delivery::set_process_delivery_concurrency(
            settings.delivery_concurrency,
        );
    }
    let capacity = Arc::<Capacity>::default();
    capacity.set_limits(settings.as_ref().and_then(ProcessSettings::capacity));
    let lone = configs.len() == 1;
    let mut by_host = HashMap::new();
    let mut running = HashMap::new();
    let mut waiting = HashMap::new();

    for (host, tenant, result) in start_all(configs, &capacity).await {
        match result {
            Ok(started) => {
                by_host.insert(
                    host.clone(),
                    Slot::Serving(Tenant::new(&started.state, !lone)),
                );
                running.insert(host, started);
            }
            Err(e) if lone => return Err(e),
            Err(e) => {
                not_started(&host, &tenant.source, &e);
                by_host.insert(host.clone(), Slot::Unavailable);
                waiting.insert(host, Waiting::new(tenant, &e));
            }
        }
    }

    Ok(Tenants {
        router: crate::build_app(),
        hosts,
        registry: RwLock::new(Arc::new(Registry::with_aliases(hosts, by_host, alias_map))),
        settings: Mutex::new(settings),
        running: tokio::sync::Mutex::new(running),
        waiting: Mutex::new(waiting),
        capacity,
    })
}

/// Start these tenants, a few at a time, each with its host, its configuration,
/// and what came of it. A quarter of them at a time begin their background
/// tasks, each quarter as the connections of the one before close.
async fn start_all(
    configs: Vec<TenantConfig>,
    capacity: &Arc<Capacity>,
) -> Vec<(String, TenantConfig, Result<Running>)> {
    let turns = background_turns(configs.len());
    futures::stream::iter(configs)
        .map(|tenant| {
            let turns = turns.clone();
            async move {
                let host = normalize_host(&tenant.config.instance.local_domain);
                let result = start_one(&tenant, capacity, turns).await;
                (host, tenant, result)
            }
        })
        .buffered(STARTUP_CONCURRENCY)
        .collect()
        .await
}

/// How many of `tenants` starting together may begin their background tasks at
/// once: a quarter, but two at least, and `None` when that is all of them.
fn background_turns(tenants: usize) -> Option<Arc<Semaphore>> {
    let turns = tenants.div_ceil(4).max(2);
    (turns < tenants).then(|| Arc::new(Semaphore::new(turns)))
}

fn not_started(host: &str, source: &str, error: &anyhow::Error) {
    tracing::error!(
        kind = "tenant_not_started",
        tenant = %host,
        source = %source,
        error = %format!("{error:#}"),
        "tenant not started; its host will answer 503"
    );
}

async fn start_one(
    tenant: &TenantConfig,
    capacity: &Arc<Capacity>,
    turns: Option<Arc<Semaphore>>,
) -> Result<Running> {
    start_on(tenant, reach(tenant).await?, capacity, turns).await
}

/// A pool on a tenant's database, once it answers and has the schema this
/// binary expects.
async fn reach(tenant: &TenantConfig) -> Result<sqlx::PgPool> {
    let TenantConfig { source, config } = tenant;
    let db = connect(
        config
            .pooled_database_url
            .as_deref()
            .unwrap_or(&config.database_url),
        &config.database_pool,
    )
    .await
    .with_context(|| format!("{source}: connecting to its database"))?;

    // Serving refuses a schema this binary does not know, rather than running
    // queries against a shape that has moved underneath them. `eunha migrate`
    // is the fix, and the message says so.
    if let Some(pending) = migrate::pending(&db).await? {
        anyhow::bail!("{pending}. Run `eunha migrate` before starting the server.");
    }
    Ok(db)
}

/// Bring a tenant up on a database [`reach`] has found ready.
async fn start_on(
    tenant: &TenantConfig,
    db: sqlx::PgPool,
    capacity: &Arc<Capacity>,
    turns: Option<Arc<Semaphore>>,
) -> Result<Running> {
    let TenantConfig { source, config } = tenant;
    // Every signing key is encrypted since Mastodon 5.0: an instance without
    // the secrets could sign nothing it sends, and make no new account.
    if config.active_record_encryption.is_none() {
        anyhow::bail!("{source}: no [active_record_encryption] keys configured");
    }
    let state = AppState::new(db, config.clone())
        .await
        .with_context(|| format!("{source}: starting"))?;

    capacity.insert(&normalize_host(&state.instance.local_domain), &state);
    let tasks = crate::jobs::background::spawn(state.clone(), turns);
    Ok(Running {
        state,
        fingerprint: fingerprint(config),
        tasks,
    })
}

impl Waiting {
    fn new(tenant: TenantConfig, error: &anyhow::Error) -> Self {
        Self {
            tenant,
            error: format!("{error:#}"),
        }
    }
}

impl Tenants {
    /// A registry of tenants whose states are already built, served on
    /// `bind_address` — for embedding eunha and for tests, which bring their own
    /// databases up. Nothing is connected, checked or spawned here.
    pub fn from_states(hosts: Hosts, bind_address: &str, states: Vec<AppState>) -> Result<Self> {
        let settings = states.first().map(|first| ProcessSettings {
            bind_address: bind_address.to_string(),
            delivery_concurrency: first
                .config
                .workers
                .sanitized()
                .process_delivery_concurrency,
            max_tenants: first.config.limits.max_tenants(),
            database_connections: first.config.limits.process_database_connections,
            awake_tenants: first.config.limits.process_awake_tenants,
        });
        let capacity = Arc::<Capacity>::default();
        capacity.set_limits(settings.as_ref().and_then(ProcessSettings::capacity));
        let shared = states.len() > 1;
        let mut by_host = HashMap::new();
        let mut alias_map = HashMap::new();
        let mut running = HashMap::new();
        for state in states {
            let host = normalize_host(&state.instance.local_domain);
            anyhow::ensure!(
                !by_host.contains_key(&host) && !alias_map.contains_key(&host),
                "two tenants both serve {host}"
            );
            by_host.insert(host.clone(), Slot::Serving(Tenant::new(&state, shared)));
            for alias in state.instance.other_hosts() {
                let alias = normalize_host(alias);
                anyhow::ensure!(
                    !by_host.contains_key(&alias) && !alias_map.contains_key(&alias),
                    "two tenants both serve {alias}"
                );
                alias_map.insert(alias, host.clone());
            }
            capacity.insert(&host, &state);
            running.insert(
                host,
                Running {
                    fingerprint: fingerprint(&state.config),
                    state,
                    tasks: Vec::new(),
                },
            );
        }
        Ok(Self {
            router: crate::build_app(),
            hosts,
            registry: RwLock::new(Arc::new(Registry::with_aliases(hosts, by_host, alias_map))),
            settings: Mutex::new(settings),
            running: tokio::sync::Mutex::new(running),
            waiting: Mutex::new(HashMap::new()),
            capacity,
        })
    }

    /// The address every tenant agreed to be served on, or `None` while the
    /// process has never had a tenant to name one.
    pub fn bind_address(&self) -> Option<String> {
        self.settings()
            .as_ref()
            .map(|settings| settings.bind_address.clone())
    }

    /// How many tenants are in use.
    pub fn awake(&self) -> usize {
        self.capacity.awake()
    }

    /// Every tenant that is running, in no particular order.
    pub async fn states(&self) -> Vec<AppState> {
        self.running
            .lock()
            .await
            .values()
            .map(|tenant| tenant.state.clone())
            .collect()
    }

    /// Serve `configs` from now on: start the tenants that are new or were not
    /// running, restart those whose configuration has changed, stop those no
    /// longer configured, and leave the rest serving as they were.
    ///
    /// Nothing changes unless the whole set could have been started — the same
    /// agreement, ceiling and database checks as [`start`] — and it leaves the
    /// listener and the delivery budget as the process started with. A process
    /// that started with no tenants takes those from the first reload that
    /// brings some, and holds to them from then on. A tenant that then fails
    /// to start does not fail the reload: its host answers 503 until
    /// [`Tenants::retry_unavailable`] or the next reload starts it. No tenants
    /// at all stops every one, and every host answers 421.
    pub async fn reload(&self, configs: Vec<TenantConfig>) -> Result<Reloaded> {
        let alias_map = aliases(&configs);
        let mut running = self.running.lock().await;
        let next = process_settings(&configs)?;
        let adopting = match (self.settings().as_ref(), &next) {
            (Some(at_start), Some(next)) => {
                check_reloadable(at_start, next)?;
                false
            }
            (None, Some(_)) => true,
            (_, None) => false,
        };
        if let Some(next) = &next {
            admit(&configs, next)?;
            check_database_servers(&configs).await?;
        }
        self.capacity
            .set_limits(next.as_ref().and_then(ProcessSettings::capacity));
        if let Some(next) = next.filter(|_| adopting) {
            crate::federation::delivery::set_process_delivery_concurrency(
                next.delivery_concurrency,
            );
            *self.settings() = Some(next);
        }

        let current = self.current();
        let fingerprints = current
            .by_host
            .keys()
            .map(|host| (host.clone(), running.get(host).map(|t| t.fingerprint)))
            .collect();
        let plan = plan(&fingerprints, &configs);
        for tenant in &configs {
            let host = normalize_host(&tenant.config.instance.local_domain);
            if let Some(active) = running.get(&host).filter(|_| plan.keep.contains(&host)) {
                active.state.growth_limits.replace(&tenant.config.limits);
            }
        }
        let was_shared = current.by_host.len() > 1;
        let shared = configs.len() > 1;

        // Out of service first: a removed tenant's host stops answering for
        // it, and a restarting one answers 503 until it is back.
        let mut by_host = current.by_host.clone();
        for host in &plan.stop {
            by_host.remove(host);
        }
        for host in &plan.restart {
            by_host.insert(host.clone(), Slot::Unavailable);
        }
        self.publish(Registry::with_aliases(
            self.hosts,
            by_host.clone(),
            alias_map.clone(),
        ));
        let stopping = plan
            .stop
            .iter()
            .chain(&plan.restart)
            .filter_map(|host| {
                self.capacity.remove(host);
                running.remove(host)
            })
            .collect::<Vec<_>>();
        futures::future::join_all(stopping.into_iter().map(Running::stop)).await;

        let mut waiting = HashMap::new();
        let mut reloaded = Reloaded {
            stopped: plan.stop.clone(),
            kept: plan.keep.clone(),
            ..Reloaded::default()
        };
        let starting = configs
            .into_iter()
            .filter(|tenant| {
                !plan
                    .keep
                    .contains(&normalize_host(&tenant.config.instance.local_domain))
            })
            .collect();
        for (host, tenant, result) in start_all(starting, &self.capacity).await {
            match result {
                Ok(started) => {
                    by_host.insert(
                        host.clone(),
                        Slot::Serving(Tenant::new(&started.state, shared)),
                    );
                    running.insert(host.clone(), started);
                    if plan.restart.contains(&host) {
                        reloaded.restarted.push(host);
                    } else {
                        reloaded.started.push(host);
                    }
                }
                Err(e) => {
                    not_started(&host, &tenant.source, &e);
                    by_host.insert(host.clone(), Slot::Unavailable);
                    waiting.insert(host.clone(), Waiting::new(tenant, &e));
                    reloaded.unavailable.push(host);
                }
            }
        }

        // Whether a tenant shares its process decides its request limit, so a
        // kept tenant takes the other one when that has changed.
        if shared != was_shared {
            for host in &plan.keep {
                if let Some(tenant) = running.get(host) {
                    by_host.insert(
                        host.clone(),
                        Slot::Serving(Tenant::new(&tenant.state, shared)),
                    );
                }
            }
        }
        self.publish(Registry::with_aliases(self.hosts, by_host, alias_map));
        *self.waiting() = waiting;
        Ok(reloaded)
    }

    /// Try again the tenants that could not start, as they were last configured,
    /// and return the hosts that have now started. The rest go on answering 503.
    ///
    /// A tenant's database is reached before anything else is held, however
    /// long that takes. A reload that has changed the tenant in the meantime
    /// wins, and this attempt is dropped.
    pub async fn retry_unavailable(&self) -> Vec<String> {
        let waiting = self
            .waiting()
            .iter()
            .map(|(host, waiting)| (host.clone(), waiting.tenant.clone()))
            .collect::<Vec<_>>();
        let attempts = futures::stream::iter(waiting)
            .map(|(host, tenant)| async move {
                let db = reach(&tenant).await;
                (host, tenant, db)
            })
            .buffered(STARTUP_CONCURRENCY)
            .collect::<Vec<_>>()
            .await;

        let turns = background_turns(attempts.len());
        let mut started = Vec::new();
        for (host, tenant, db) in attempts {
            let mut running = self.running.lock().await;
            let still_waiting = self.waiting().get(&host).is_some_and(|waiting| {
                fingerprint(&waiting.tenant.config) == fingerprint(&tenant.config)
            });
            if !still_waiting {
                continue;
            }
            let result = match db {
                Ok(db) => start_on(&tenant, db, &self.capacity, turns.clone()).await,
                Err(e) => Err(e),
            };
            match result {
                Ok(tenant) => {
                    let current = self.current();
                    let mut by_host = current.by_host.clone();
                    let shared = by_host.len() > 1;
                    by_host.insert(
                        host.clone(),
                        Slot::Serving(Tenant::new(&tenant.state, shared)),
                    );
                    self.publish(Registry::with_aliases(
                        self.hosts,
                        by_host,
                        current.aliases.clone(),
                    ));
                    running.insert(host.clone(), tenant);
                    self.waiting().remove(&host);
                    started.push(host);
                }
                Err(e) => {
                    let error = format!("{e:#}");
                    if let Some(waiting) = self.waiting().get_mut(&host) {
                        if waiting.error != error {
                            not_started(&host, &tenant.source, &e);
                            waiting.error = error;
                        }
                    }
                }
            }
        }
        started
    }

    /// [`Tenants::retry_unavailable`], for as long as the process runs.
    pub async fn keep_retrying_unavailable(self: Arc<Self>) {
        loop {
            tokio::time::sleep(RETRY_UNAVAILABLE_EVERY).await;
            let started = self.retry_unavailable().await;
            if !started.is_empty() {
                tracing::info!(?started, "tenants that could not start have now started");
            }
        }
    }

    fn settings(&self) -> std::sync::MutexGuard<'_, Option<ProcessSettings>> {
        self.settings.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn waiting(&self) -> std::sync::MutexGuard<'_, HashMap<String, Waiting>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn current(&self) -> Arc<Registry> {
        self.registry
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn publish(&self, registry: Registry) {
        *self
            .registry
            .write()
            .unwrap_or_else(PoisonError::into_inner) = Arc::new(registry);
    }

    /// A router that hands each request to its tenant's router, as the registry
    /// stands when the request arrives.
    pub fn router(self: &Arc<Self>) -> Router {
        let tenants = self.clone();
        Router::new().fallback(move |req: Request| {
            let tenants = tenants.clone();
            async move { tenants.dispatch(req).await }
        })
    }

    /// [`Tenants::router`], for a registry nothing else will hold on to.
    pub fn into_router(self) -> Router {
        Arc::new(self).router()
    }

    async fn dispatch(&self, mut req: Request) -> Response {
        // HTTP/1.1 names the host in `Host`; HTTP/2 in the request's authority.
        let host = req
            .headers()
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .or_else(|| req.uri().authority().map(|authority| authority.as_str()))
            .unwrap_or_default();
        let registry = self.current();
        match registry.lookup(host) {
            Lookup::Serving(tenant) => {
                // Held until the tenant's router has produced a response. A
                // streamed or upgraded response lets go of it as soon as it
                // starts, so a long-lived connection does not use up the limit.
                let _permit = match &tenant.in_flight {
                    Some(limit) => match limit.clone().try_acquire_owned() {
                        Ok(permit) => Some(permit),
                        Err(_) => {
                            if let Some(state) = tenant.extensions.get::<AppState>() {
                                crate::monitoring::telemetry::capacity_rejection(
                                    &state.instance.local_domain,
                                );
                            }
                            return busy();
                        }
                    },
                    None => None,
                };
                if let Some(state) = tenant.extensions.get::<AppState>() {
                    if !self.capacity.admit(state, req.uri().path()).await {
                        crate::monitoring::telemetry::capacity_rejection(
                            &state.instance.local_domain,
                        );
                        return full();
                    }
                }
                // What tells the shared router which instance this request is
                // for. Nothing else about a request says.
                req.extensions_mut().extend(tenant.extensions.clone());
                match self.router.clone().oneshot(req).await {
                    Ok(response) => response,
                    Err(never) => match never {},
                }
            }
            Lookup::Unavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "This instance is unavailable.",
            )
                .into_response(),
            Lookup::Unknown => (
                StatusCode::MISDIRECTED_REQUEST,
                "No instance is served at this host.",
            )
                .into_response(),
        }
    }
}

/// A tenant at its limit of requests in flight: shed, not queued, so that the
/// requests piling up against one tenant cannot hold on to the process.
fn busy() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        [(header::RETRY_AFTER, "1")],
        "This instance is busy; try again shortly.",
    )
        .into_response()
}

/// A request that would wake a tenant when as many are in use as the process
/// has database connections for.
fn full() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        [(header::RETRY_AFTER, "5")],
        "This server is busy; try again shortly.",
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tenant(
        source: &str,
        domain: &str,
        bind: &str,
        allowed: &[&str],
        extra: &str,
    ) -> TenantConfig {
        let allowed = allowed
            .iter()
            .map(|net| format!("\"{net}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let config: config::Config = toml::from_str(&format!(
            r#"
database_url = "postgres:///unused"
redis_url = "redis://127.0.0.1/0"
bind_address = "{bind}"
allowed_private_networks = [{allowed}]

[media_storage]
bucket = "b"
region = "auto"
endpoint = "http://127.0.0.1:9"
access_key_id = "k"
secret_access_key = "s"
base_url = "http://127.0.0.1:9"

[instance]
domain = "{domain}"
title = "t"
contact_email = "admin@example.test"
vapid_private_key = ""
vapid_public_key = ""

{extra}
"#
        ))
        .expect("test configuration parses");
        TenantConfig {
            source: source.to_string(),
            config,
        }
    }

    /// A serving tenant with no instance behind it: these tests dispatch to a
    /// router of their own rather than to eunha's routes.
    fn serving(limit: Option<usize>) -> Tenant {
        Tenant {
            extensions: Extensions::new(),
            in_flight: limit.map(|limit| Arc::new(Semaphore::new(limit))),
        }
    }

    /// A registry of these hosts, without a lone tenant answering for all of
    /// them.
    fn registry(hosts: Vec<(&str, Option<Tenant>)>) -> Registry {
        Registry {
            by_host: hosts
                .into_iter()
                .map(|(host, tenant)| {
                    let slot = match tenant {
                        Some(tenant) => Slot::Serving(tenant),
                        None => Slot::Unavailable,
                    };
                    (host.to_string(), slot)
                })
                .collect(),
            aliases: HashMap::new(),
            only: None,
        }
    }

    fn tenants(hosts: Vec<(&str, Option<Tenant>)>, router: Router) -> Tenants {
        Tenants {
            router,
            hosts: Hosts::Tenants,
            registry: RwLock::new(Arc::new(registry(hosts))),
            settings: Mutex::new(
                process_settings(&[tenant("a.toml", "a.example", "127.0.0.1:3000", &[], "")])
                    .unwrap(),
            ),
            running: tokio::sync::Mutex::new(HashMap::new()),
            waiting: Mutex::new(HashMap::new()),
            capacity: Arc::default(),
        }
    }

    fn request(host: &str) -> Request {
        Request::builder()
            .uri("/")
            .header(header::HOST, host)
            .body(axum::body::Body::empty())
            .unwrap()
    }

    #[test]
    fn hosts_are_matched_without_case_a_trailing_dot_or_a_port() {
        let t = registry(vec![("seoul.earth", Some(serving(None)))]);
        for host in [
            "seoul.earth",
            "Seoul.Earth",
            "seoul.earth.",
            "seoul.earth:443",
        ] {
            assert!(matches!(t.lookup(host), Lookup::Serving(_)), "{host}");
        }
        assert!(matches!(t.lookup("example.social"), Lookup::Unknown));
        assert!(matches!(
            t.lookup("seoul.earth:not-a-port"),
            Lookup::Unknown
        ));
    }

    #[test]
    fn aliases_dispatch_to_the_canonical_tenant() {
        let t = Registry::with_aliases(
            Hosts::Tenants,
            HashMap::from([
                (
                    "seoul.eunha.space".to_string(),
                    Slot::Serving(serving(None)),
                ),
                (
                    "busan.eunha.space".to_string(),
                    Slot::Serving(serving(None)),
                ),
            ]),
            HashMap::from([("seoul.earth".to_string(), "seoul.eunha.space".to_string())]),
        );
        assert!(matches!(t.lookup("seoul.earth"), Lookup::Serving(_)));
        assert!(matches!(t.lookup("seoul.earth:3000"), Lookup::Serving(_)));
        assert!(matches!(t.lookup("unknown.example"), Lookup::Unknown));
    }

    #[test]
    fn a_command_finds_its_tenant_by_domain_or_alias() {
        let configs = || {
            vec![
                tenant(
                    "seoul-eunha-space.toml",
                    "seoul.eunha.space",
                    "127.0.0.1:3000",
                    &[],
                    "",
                ),
                tenant(
                    "busan-eunha-space.toml",
                    "busan.eunha.space",
                    "127.0.0.1:3000",
                    &[],
                    "",
                ),
            ]
        };
        let mut aliased = configs();
        aliased[0].config.instance.aliases = vec!["seoul.earth".to_string()];

        let found = |configs, host| find(configs, host).map(|tenant| tenant.source);
        assert_eq!(
            found(configs(), "busan.eunha.space").as_deref(),
            Some("busan-eunha-space.toml")
        );
        assert_eq!(
            found(aliased, "Seoul.Earth.").as_deref(),
            Some("seoul-eunha-space.toml")
        );
        assert_eq!(found(configs(), "daegu.eunha.space"), None);
    }

    #[test]
    fn a_tenant_that_did_not_start_is_unavailable_not_unknown() {
        let t = registry(vec![
            ("seoul.earth", Some(serving(None))),
            ("example.social", None),
        ]);
        assert!(matches!(t.lookup("example.social"), Lookup::Unavailable));
    }

    #[test]
    fn a_single_instance_answers_every_host() {
        let t = Registry::with_aliases(
            Hosts::Any,
            HashMap::from([("seoul.earth".to_string(), Slot::Serving(serving(None)))]),
            HashMap::new(),
        );
        assert!(matches!(t.lookup("localhost:3000"), Lookup::Serving(_)));
        assert!(matches!(t.lookup(""), Lookup::Serving(_)));

        let not_lone = Registry::with_aliases(
            Hosts::Any,
            HashMap::from([
                ("seoul.earth".to_string(), Slot::Serving(serving(None))),
                ("example.social".to_string(), Slot::Unavailable),
            ]),
            HashMap::new(),
        );
        assert!(matches!(not_lone.lookup("localhost:3000"), Lookup::Unknown));
    }

    #[test]
    fn a_directorys_last_tenant_answers_only_its_own_hosts() {
        let t = Registry::with_aliases(
            Hosts::Tenants,
            HashMap::from([("eunha.social".to_string(), Slot::Serving(serving(None)))]),
            HashMap::from([(
                "social.eunha.social".to_string(),
                "eunha.social".to_string(),
            )]),
        );
        assert!(matches!(t.lookup("eunha.social"), Lookup::Serving(_)));
        assert!(matches!(
            t.lookup("social.eunha.social"),
            Lookup::Serving(_)
        ));
        for other in ["seoul.earth", "localhost:3000", ""] {
            assert!(matches!(t.lookup(other), Lookup::Unknown), "{other}");
        }
    }

    #[test]
    fn growth_decisions_reload_without_restarting_a_tenant() {
        let before = tenant("a.toml", "a.example", "127.0.0.1:3000", &[], "");
        let mut after = tenant("a.toml", "a.example", "127.0.0.1:3000", &[], "");
        after.config.limits.registrations = Some(false);
        after.config.limits.media_uploads = Some(false);
        after.config.limits.valid_until = Some(2000000000);
        let current = HashMap::from([("a.example".to_owned(), Some(fingerprint(&before.config)))]);
        let result = plan(&current, &[after]);
        assert_eq!(result.keep, vec!["a.example"]);
        assert!(result.restart.is_empty());
    }

    #[test]
    fn a_reload_starts_restarts_and_stops_only_what_changed() {
        let a = tenant("a.toml", "a.example", "127.0.0.1:3000", &[], "");
        let b = tenant("b.toml", "b.example", "127.0.0.1:3000", &[], "");
        let current = HashMap::from([
            ("a.example".to_string(), Some(fingerprint(&a.config))),
            ("b.example".to_string(), Some(fingerprint(&b.config))),
            ("c.example".to_string(), None),
            ("d.example".to_string(), Some(fingerprint(&b.config))),
        ]);
        let next = [
            a,
            tenant(
                "b.toml",
                "b.example",
                "127.0.0.1:3000",
                &[],
                "[limits]\nmax_concurrent_requests = 8",
            ),
            tenant("c.toml", "c.example", "127.0.0.1:3000", &[], ""),
            tenant("e.toml", "E.Example.", "127.0.0.1:3000", &[], ""),
        ];
        assert_eq!(
            plan(&current, &next),
            Plan {
                start: vec!["c.example".into(), "e.example".into()],
                restart: vec!["b.example".into()],
                stop: vec!["d.example".into()],
                keep: vec!["a.example".into()],
            }
        );
    }

    #[test]
    fn a_reload_may_not_change_what_the_process_set_up_when_it_started() {
        let settings = |bind: &str, allowed: &[&str], extra: &str| {
            process_settings(&[tenant("a.toml", "a.example", bind, allowed, extra)])
                .unwrap()
                .unwrap()
        };
        let at_start = settings("127.0.0.1:3000", &[], "");
        check_reloadable(
            &at_start,
            &settings("127.0.0.1:3000", &[], "[limits]\nprocess_max_tenants = 5"),
        )
        .unwrap();

        for (next, setting) in [
            (settings("127.0.0.1:3001", &[], ""), "bind_address"),
            (
                settings(
                    "127.0.0.1:3000",
                    &[],
                    "[workers]\nprocess_delivery_concurrency = 32",
                ),
                "process_delivery_concurrency",
            ),
        ] {
            let error = check_reloadable(&at_start, &next)
                .err()
                .map(|e| format!("{e:#}"))
                .unwrap_or_default();
            assert!(
                error.contains(setting) && error.contains("restart"),
                "{error}"
            );
        }
    }

    #[test]
    fn tenants_must_agree_on_what_the_process_owns() {
        let agreeing = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], ""),
            tenant("b.toml", "b.example", "127.0.0.1:3000", &[], ""),
        ];
        let settings = process_settings(&agreeing).unwrap().unwrap();
        assert_eq!(settings.bind_address, "127.0.0.1:3000");
        assert_eq!(settings.delivery_concurrency, 256);

        let listeners = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], ""),
            tenant("b.toml", "b.example", "127.0.0.1:3001", &[], ""),
        ];
        assert!(process_settings(&listeners)
            .err()
            .is_some_and(|e| format!("{e:#}").contains("bind_address")));

        // Each instance's guarded client is its own, so each may reach the
        // private networks it names, and a reload may change them.
        let networks = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], ""),
            tenant("b.toml", "b.example", "127.0.0.1:3000", &["10.0.0.0/8"], ""),
        ];
        assert!(process_settings(&networks).is_ok());

        let deliveries = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], ""),
            tenant(
                "b.toml",
                "b.example",
                "127.0.0.1:3000",
                &[],
                "[workers]\nprocess_delivery_concurrency = 32",
            ),
        ];
        assert!(process_settings(&deliveries)
            .err()
            .is_some_and(|e| format!("{e:#}").contains("process_delivery_concurrency")));

        let ceilings = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], ""),
            tenant(
                "b.toml",
                "b.example",
                "127.0.0.1:3000",
                &[],
                "[limits]\nprocess_max_tenants = 10",
            ),
        ];
        assert!(process_settings(&ceilings)
            .err()
            .is_some_and(|e| format!("{e:#}").contains("process_max_tenants")));

        let budgets = [
            tenant(
                "a.toml",
                "a.example",
                "127.0.0.1:3000",
                &[],
                "[limits]\nprocess_database_connections = 100",
            ),
            tenant("b.toml", "b.example", "127.0.0.1:3000", &[], ""),
        ];
        assert!(process_settings(&budgets)
            .err()
            .is_some_and(|e| format!("{e:#}").contains("process_database_connections")));
    }

    #[test]
    fn a_process_refuses_more_tenants_than_its_ceiling() {
        let lone = [tenant("a.toml", "a.example", "127.0.0.1:3000", &[], "")];
        let settings = process_settings(&lone).unwrap().unwrap();
        assert_eq!(settings.max_tenants, config::DEFAULT_PROCESS_MAX_TENANTS);
        admit(&lone, &settings).unwrap();

        let ceiling = "[limits]\nprocess_max_tenants = 2";
        let three = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], ceiling),
            tenant("b.toml", "b.example", "127.0.0.1:3000", &[], ceiling),
            tenant("c.toml", "c.example", "127.0.0.1:3000", &[], ceiling),
        ];
        let settings = process_settings(&three).unwrap().unwrap();
        let error = admit(&three, &settings)
            .err()
            .map(|e| format!("{e:#}"))
            .unwrap_or_default();
        assert!(
            error.contains("3 tenants") && error.contains("process_max_tenants"),
            "{error}"
        );
        admit(&three[..2], &settings).unwrap();
    }

    #[test]
    fn a_process_refuses_pools_past_the_budget_it_was_given() {
        let limits = |budget: u64| {
            format!(
                "[limits]\nprocess_database_connections = {budget}\n\
                 [database_pool]\nmax_connections = 20"
            )
        };
        let pair = |budget| {
            [
                tenant(
                    "a.toml",
                    "a.example",
                    "127.0.0.1:3000",
                    &[],
                    &limits(budget),
                ),
                tenant(
                    "b.toml",
                    "b.example",
                    "127.0.0.1:3000",
                    &[],
                    &limits(budget),
                ),
            ]
        };

        let over = pair(30);
        let error = admit(&over, &process_settings(&over).unwrap().unwrap())
            .err()
            .map(|e| format!("{e:#}"))
            .unwrap_or_default();
        assert!(
            error.contains("40 connections") && error.contains("given 30"),
            "{error}"
        );

        let exact = pair(40);
        admit(&exact, &process_settings(&exact).unwrap().unwrap()).unwrap();
    }

    #[test]
    fn a_limit_on_tenants_in_use_admits_by_what_those_may_open() {
        let limits = |budget: u64, awake: usize| {
            format!(
                "[limits]\nprocess_database_connections = {budget}\n\
                 process_awake_tenants = {awake}\n[database_pool]\nmax_connections = 20"
            )
        };
        let pair = |a: &str, b: &str| {
            [
                tenant("a.toml", "a.example", "127.0.0.1:3000", &[], a),
                tenant("b.toml", "b.example", "127.0.0.1:3000", &[], b),
            ]
        };
        let error = |configs: &[TenantConfig]| {
            process_settings(configs)
                .and_then(|settings| admit(configs, &settings.unwrap()))
                .err()
                .map(|e| format!("{e:#}"))
                .unwrap_or_default()
        };

        // One each, and 19 more for the one in use.
        let fits = pair(&limits(21, 1), &limits(21, 1));
        assert_eq!(error(&fits), "");
        let over = error(&pair(&limits(20, 1), &limits(20, 1)));
        assert!(
            over.contains("21 connections") && over.contains("1 of them in use"),
            "{over}"
        );
        let disagree = error(&pair(&limits(40, 1), &limits(40, 2)));
        assert!(disagree.contains("process_awake_tenants"), "{disagree}");
        let alone = "[limits]\nprocess_awake_tenants = 1";
        let no_budget = error(&pair(alone, alone));
        assert!(
            no_budget.contains("process_database_connections"),
            "{no_budget}"
        );

        // A reload applies it without restarting the tenants.
        let changed = pair(&limits(21, 2), &limits(21, 2));
        assert_eq!(
            fingerprint(&fits[0].config),
            fingerprint(&changed[0].config)
        );
    }

    #[test]
    fn a_pooled_tenant_is_counted_against_the_pooler_it_dials() {
        let pool = "[database_pool]\nmax_connections = 20";
        let mut configs = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], pool),
            tenant("b.toml", "b.example", "127.0.0.1:3000", &[], pool),
        ];
        for config in &mut configs {
            config.config.database_url = "postgres://eunha@db1.internal:5432/x".into();
            config.config.pooled_database_url = Some("postgres://eunha@db1.internal:6432/x".into());
            config.config.pooled_client_slots = Some(100);
        }

        let servers = demand_by_server(&configs);
        assert_eq!(servers.len(), 1);
        assert_eq!(
            servers[0].server, "db1.internal:6432",
            "the pooler is where the connections land, not PostgreSQL behind it"
        );
        assert_eq!(servers[0].declared_slots, Some(100));
        // 40 pooled clients fit in 100; PostgreSQL's own max_connections, which
        // is what the unpooled check would have asked for, never comes into it.
        fits(&servers[0], servers[0].declared_slots.unwrap()).unwrap();

        let error = fits(&servers[0], 39)
            .err()
            .map(|e| format!("{e:#}"))
            .unwrap_or_default();
        assert!(error.contains("pooled_client_slots"), "{error}");
    }

    #[test]
    fn pools_are_counted_against_the_server_they_connect_to() {
        let pool = "[database_pool]\nmax_connections = 20";
        let mut configs = [
            tenant("a.toml", "a.example", "127.0.0.1:3000", &[], pool),
            tenant("b.toml", "b.example", "127.0.0.1:3000", &[], pool),
            tenant("c.toml", "c.example", "127.0.0.1:3000", &[], pool),
            tenant("d.toml", "d.example", "127.0.0.1:3000", &[], pool),
        ];
        configs[0].config.database_url = "postgres://eunha@db1.internal/a".into();
        configs[1].config.database_url = "postgres://eunha@db2.internal/b".into();
        configs[2].config.database_url = "postgres://other@db1.internal:5432/c".into();
        configs[3].config.database_url = "not a database url".into();

        let servers = demand_by_server(&configs);
        assert_eq!(servers.len(), 2, "d.toml cannot connect, so is not counted");
        let db1 = &servers[0];
        assert_eq!(db1.server, "db1.internal:5432");
        assert_eq!(db1.connections, 40, "a role does not make another server");
        assert_eq!(db1.sources, ["a.toml", "c.toml"]);
        assert_eq!(servers[1].connections, 20);

        let error = fits(db1, 39)
            .err()
            .map(|e| format!("{e:#}"))
            .unwrap_or_default();
        assert!(
            error.contains("a.toml, c.toml") && error.contains("db1.internal:5432"),
            "{error}"
        );
        fits(db1, 40).unwrap();
    }

    #[test]
    fn no_two_tenants_may_serve_one_host() {
        let clash = [
            tenant("a.toml", "seoul.earth", "127.0.0.1:3000", &[], ""),
            tenant("b.toml", "Seoul.Earth.", "127.0.0.1:3000", &[], ""),
        ];
        let error = process_settings(&clash)
            .err()
            .map(|e| format!("{e:#}"))
            .unwrap_or_default();
        assert!(
            error.contains("a.toml") && error.contains("b.toml"),
            "{error}"
        );
    }

    /// A tenant whose database cannot be reached, so that it is left
    /// unavailable rather than started, and nothing is connected to.
    fn unreachable(source: &str, domain: &str, bind: &str, extra: &str) -> TenantConfig {
        let mut tenant = tenant(source, domain, bind, &[], extra);
        tenant.config.database_url = "not a database url".into();
        tenant
    }

    async fn status(t: &Tenants, host: &str) -> StatusCode {
        t.dispatch(request(host)).await.status()
    }

    /// A runtime is started before its first instance is created, and every
    /// instance may leave it, so a directory with nothing in it is no error.
    #[test]
    fn an_empty_directory_is_no_tenants() {
        let dir = std::env::temp_dir().join(format!(
            "eunha-empty-tenants-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("README"), "not a tenant").unwrap();
        let loaded = load_dir(&dir);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(loaded.unwrap().is_empty());
        assert!(process_settings(&[]).unwrap().is_none());
    }

    #[tokio::test]
    async fn a_process_with_no_tenants_answers_421_to_every_host() {
        let t = start(Hosts::Tenants, Vec::new()).await.unwrap();
        assert_eq!(t.bind_address(), None, "--bind-address has to say");
        for host in ["seoul.earth", "localhost:3000", ""] {
            assert_eq!(
                status(&t, host).await,
                StatusCode::MISDIRECTED_REQUEST,
                "{host:?}"
            );
        }
    }

    #[tokio::test]
    async fn the_first_reload_adopts_what_the_process_owns() {
        let t = start(Hosts::Tenants, Vec::new()).await.unwrap();
        let bind = "127.0.0.1:3000";
        let deliveries = "[workers]\nprocess_delivery_concurrency = 32";
        let reloaded = t
            .reload(vec![
                unreachable("a.toml", "a.example", bind, deliveries),
                unreachable("b.toml", "b.example", bind, deliveries),
            ])
            .await
            .unwrap();
        assert_eq!(reloaded.unavailable, ["a.example", "b.example"]);
        assert_eq!(t.bind_address().as_deref(), Some(bind));
        assert_eq!(t.settings().as_ref().unwrap().delivery_concurrency, 32);
        assert_eq!(
            status(&t, "a.example").await,
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status(&t, "elsewhere.example").await,
            StatusCode::MISDIRECTED_REQUEST
        );

        // From then on, as if they had been there from the start.
        for (next, setting) in [
            (
                unreachable("a.toml", "a.example", "127.0.0.1:3001", deliveries),
                "bind_address",
            ),
            (
                unreachable("a.toml", "a.example", bind, ""),
                "process_delivery_concurrency",
            ),
        ] {
            let error = t
                .reload(vec![next])
                .await
                .err()
                .map(|e| format!("{e:#}"))
                .unwrap_or_default();
            assert!(
                error.contains(setting) && error.contains("restart"),
                "{error}"
            );
        }
    }

    #[tokio::test]
    async fn a_reload_to_no_tenants_stops_them_all_and_serves_on() {
        let bind = "127.0.0.1:3000";
        let t = start(Hosts::Tenants, Vec::new()).await.unwrap();
        t.reload(vec![
            unreachable("a.toml", "a.example", bind, ""),
            unreachable("b.toml", "b.example", bind, ""),
        ])
        .await
        .unwrap();

        let reloaded = t.reload(Vec::new()).await.unwrap();
        assert_eq!(reloaded.stopped, ["a.example", "b.example"]);
        assert!(t.waiting().is_empty(), "nothing left to retry");
        assert_eq!(
            status(&t, "a.example").await,
            StatusCode::MISDIRECTED_REQUEST
        );

        // What the process took on stays with it: the listener has not moved.
        assert_eq!(t.bind_address().as_deref(), Some(bind));
        let moved = t
            .reload(vec![unreachable(
                "a.toml",
                "a.example",
                "127.0.0.1:3001",
                "",
            )])
            .await;
        assert!(moved
            .err()
            .is_some_and(|e| format!("{e:#}").contains("bind_address")));
        let back = t
            .reload(vec![unreachable("a.toml", "a.example", bind, "")])
            .await
            .unwrap();
        assert_eq!(back.unavailable, ["a.example"]);
    }

    #[test]
    fn a_lone_instance_has_no_request_limit_unless_it_names_one() {
        let lone = tenant("a.toml", "a.example", "127.0.0.1:3000", &[], "");
        assert_eq!(lone.config.limits.request_limit(false), None);
        assert_eq!(
            lone.config.limits.request_limit(true),
            Some(config::DEFAULT_SHARED_MAX_CONCURRENT_REQUESTS)
        );
        let named = tenant(
            "b.toml",
            "b.example",
            "127.0.0.1:3000",
            &[],
            "[limits]\nmax_concurrent_requests = 8",
        );
        assert_eq!(named.config.limits.request_limit(false), Some(8));
        assert_eq!(named.config.limits.request_limit(true), Some(8));
    }

    /// A tenant with every request slot taken sheds the next request with 503
    /// and `Retry-After`, while a neighbour answers as usual — and the slot is
    /// free again once the held request finishes.
    #[tokio::test]
    async fn a_tenant_at_its_limit_sheds_load_and_its_neighbour_does_not() {
        // One router, as the process has: which tenant a request is for is
        // the only difference between these two.
        let gate = Arc::new(tokio::sync::Notify::new());
        let shared = {
            let gate = gate.clone();
            Router::new().route(
                "/",
                axum::routing::get(move |headers: axum::http::HeaderMap| {
                    let gate = gate.clone();
                    async move {
                        let busy = headers
                            .get(header::HOST)
                            .and_then(|host| host.to_str().ok())
                            .is_some_and(|host| host.starts_with("busy"));
                        if busy {
                            gate.notified().await;
                            "released"
                        } else {
                            "calm"
                        }
                    }
                }),
            )
        };
        let busy_tenant = serving(Some(1));
        let busy_limit = busy_tenant.in_flight.clone().unwrap();
        let t = Arc::new(tenants(
            vec![
                ("busy.example", Some(busy_tenant)),
                ("calm.example", Some(serving(Some(1)))),
            ],
            shared,
        ));

        let first = {
            let t = t.clone();
            spawn(async move { t.dispatch(request("busy.example")).await })
        };
        for _ in 0..200 {
            if busy_limit.available_permits() == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(
            busy_limit.available_permits(),
            0,
            "the first request holds the slot"
        );

        let shed = t.dispatch(request("busy.example")).await;
        assert_eq!(shed.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(shed.headers()[header::RETRY_AFTER], "1");

        let neighbour = t.dispatch(request("calm.example")).await;
        assert_eq!(
            neighbour.status(),
            StatusCode::OK,
            "the neighbour is not held up"
        );

        gate.notify_one();
        assert_eq!(first.await.unwrap().status(), StatusCode::OK);
        assert_eq!(busy_limit.available_permits(), 1, "the slot is released");

        gate.notify_one();
        let again = t.dispatch(request("busy.example")).await;
        assert_eq!(
            again.status(),
            StatusCode::OK,
            "and the tenant serves again"
        );
    }

    /// Log output kept in memory, to read back what was logged and in which
    /// span.
    #[derive(Clone, Default)]
    struct Captured(Arc<std::sync::Mutex<Vec<u8>>>);

    impl std::io::Write for Captured {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Captured {
        fn line_with(&self, needle: &str) -> String {
            String::from_utf8_lossy(&self.0.lock().unwrap())
                .lines()
                .find(|line| line.contains(needle))
                .unwrap_or_else(|| panic!("nothing logged {needle:?}"))
                .to_string()
        }
    }

    /// Work a tenant hands to a task or to the blocking pool still logs as that
    /// tenant, where a task Tokio starts directly logs as nobody — which is
    /// why `clippy.toml` refuses the direct form.
    #[tokio::test]
    async fn spawned_work_logs_as_the_tenant_that_spawned_it() {
        use tracing::Instrument as _;

        let logs = Captured::default();
        let subscriber = tracing_subscriber::fmt()
            .with_ansi(false)
            .with_max_level(tracing::Level::WARN)
            .with_writer({
                let logs = logs.clone();
                move || logs.clone()
            })
            .finish();
        let _default = tracing::subscriber::set_default(subscriber);

        async {
            spawn(async { tracing::warn!("from a task") })
                .await
                .unwrap();
            spawn_blocking(|| tracing::warn!("from the blocking pool"))
                .await
                .unwrap();
            #[allow(clippy::disallowed_methods)]
            let bare = tokio::spawn(async { tracing::warn!("from a bare task") });
            bare.await.unwrap();
        }
        .instrument(span("a.example"))
        .await;

        for message in ["from a task", "from the blocking pool"] {
            let line = logs.line_with(message);
            assert!(line.contains("tenant{domain=a.example}"), "{line}");
        }
        let bare = logs.line_with("from a bare task");
        assert!(!bare.contains("tenant{"), "{bare}");
    }
}
