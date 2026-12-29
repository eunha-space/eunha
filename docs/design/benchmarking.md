Small-instance benchmark
========================

`scripts/benchmark_small_instance.sh` measures a ten-user Eunha instance with
fresh PostgreSQL data and a namespaced Redis keyspace. It runs a read-heavy mix
of home/public timelines, notifications and account reads, with 5% status
writes. Every pool-size case uses a separate temporary database, which is
removed on exit.

Run a representative burst:

~~~~ sh
mise exec -- env EUNHA_BENCH_SECONDS=30 \
  EUNHA_BENCH_CONCURRENCY=8 \
  EUNHA_BENCH_POOLS="1 2 3 5" \
  scripts/benchmark_small_instance.sh
~~~~

The script requires a local PostgreSQL server, Redis on database 14, Node.js,
and a current `target/release/eunha`. Results are written below
`benchmark-results/`, which is ignored by Git.


2026-09-09 baseline
-------------------

Measured on an Apple Silicon Mac17,2 with 10 CPU cores and 24 GiB RAM, using
PostgreSQL 18 (`shared_buffers=160 MiB`, `work_mem=4 MiB`) and eight concurrent
clients for 20 seconds:

| Pool |  Idle RSS |  Peak RSS | Avg CPU | Peak active DB | Requests/s |      p95 | Errors |
| ---: | --------: | --------: | ------: | -------------: | ---------: | -------: | -----: |
|    1 | 32.64 MiB | 61.81 MiB |  59.52% |              1 |   1,017.95 | 13.87 ms |      0 |
|    2 | 32.16 MiB | 65.23 MiB |  98.03% |              1 |   1,776.00 |  7.19 ms |      0 |
|    3 | 32.70 MiB | 66.09 MiB | 127.40% |              2 |   2,131.05 |  6.42 ms |      0 |
|    5 | 32.78 MiB | 67.45 MiB | 152.64% |              2 |   2,144.55 |  6.74 ms |      0 |

At two concurrent clients, one, two and three connections delivered 758.75,
783.35 and 774.30 requests/s respectively, all without errors. Peak Eunha RSS
was 43.88–45.16 MiB.

This is an intentionally hot local API benchmark, not a federation or media
benchmark. It establishes the per-process baseline and connection-pool knee; a
production sizing exercise must additionally replay real federation ingress,
media uploads, network latency and retained data.


Hosting recommendation
----------------------

For a small, roughly ten-person hosted instance, start with:

~~~~ toml
[database_pool]
max_connections = 2
min_connections = 0
acquire_timeout_seconds = 5
idle_timeout_seconds = 20

[workers]
queue_idle_poll_seconds = 300
~~~~

and `TOKIO_WORKER_THREADS=2` in the process environment.

Two connections were effectively identical to larger pools at ordinary
concurrency and retained most of the throughput at the deliberately excessive
eight-client load. Three is a reasonable promotion tier for a busy tenant;
five showed no material throughput benefit in this run. The idle timeout,
queue poll and worker threads come from the density measurements below, where
they cut an idle tenant's PostgreSQL memory by about five times and its threads
by three.

Budget PostgreSQL slots at the host level instead of multiplying its setting
until every tenant's theoretical pool maximum fits. Reserve slots for
operations and migrations, and enforce an admission budget such as:

~~~~ text
tenant slots = max_connections - superuser_reserved_connections
               - reserved_connections - operational headroom
~~~~

For example, `max_connections=200`, three superuser-reserved slots and 17
operational slots leave 180 tenant slots: 90 two-connection small instances,
before accounting for any dedicated large tenants. Do not plan to run at that
absolute edge; a 70–80% steady-state slot target leaves room for migrations,
failover and load movement.

Raising `max_connections` consumes PostgreSQL shared resources even while
connections are idle. `work_mem` is more dangerous: it applies per query
operation, and parallel workers can multiply it. On a 32 GiB host, 200 is a
conservative first ceiling with modest `work_mem`, measured under the actual
query mix; raising it further should follow load testing and memory telemetry,
not tenant count alone.

For substantially more small tenants, put PgBouncer in transaction pooling
mode between Eunha and PostgreSQL, cap pools per database/user, and verify its
prepared-statement configuration with SQLx. Keep mega instances on dedicated
PostgreSQL pools or hosts so they cannot consume the small-tenant connection
and memory budget.

Tenants per host
================

The small-instance benchmark measures one process. A hosting service needs the
other number: how many tenants one machine carries. That is mostly decided by
what tenants cost while nobody is using them, which one process under load
cannot show.

`scripts/benchmark_density.sh` answers it. It brings up a PostgreSQL cluster
and Redis server of its own, starts tenants in steps — one Eunha process and
one database each, configured as recommended above — and at each step records
the population's idle cost and then its latency under an open-loop request
load spread across every tenant. At the end it restarts a burst of tenants at
once, which is what waking dormant tenants looks like.

~~~~ sh
mise exec -- env EUNHA_DENSITY_COUNTS="10 100 300" \
  EUNHA_DENSITY_LOAD_RPS="200 800" \
  scripts/benchmark_density.sh
~~~~

Every knob is an `EUNHA_DENSITY_*` variable at the top of the script, which
also records the traps that make naive measurements wrong. Two matter when
reading any number here:

 -  **Memory is phys\_footprint, not RSS.** RSS counts the binary's text once
    per process although all of them share it. A tenant's real cost is less
    than half its RSS.
 -  **PostgreSQL connections are costed privately.** Every backend's footprint
    repeats the shared buffer pages it has touched; the script subtracts that
    mapping and adds `shared_buffers` once.


2026-09-11 baseline
-------------------

Measured on the same Mac17,2 (10 cores, 24 GiB), PostgreSQL 18 with
`shared_buffers=1GB`, tenants with a two-connection pool and a 60-second idle
timeout. The machine was also a developer's workstation with most of its
memory already in use, which matters at the top of the range.

What one idle tenant costs, constant from 10 to 300 tenants:

| Resource                             |                  Per idle tenant |
| ------------------------------------ | -------------------------------: |
| Eunha footprint, never served load   |                        14–18 MiB |
| Eunha footprint after serving load   |                        37–40 MiB |
| Threads                              |                               12 |
| PostgreSQL connections held          |                                2 |
| PostgreSQL private memory            | 9.6 MiB (4.8 MiB per connection) |
| Transactions while idle              |                            3.1/s |
| CPU while idle, Eunha and PostgreSQL |                0.09% of one core |
| Empty database on disk               |                         15.3 MiB |

Two of those are not what the tenancy plan assumed. A “zero minimum” pool
never reached zero: the queue loops polled every half-second, so no
connection ever sat idle long enough to close, and an unused tenant held two
PostgreSQL backends indefinitely. And the allocator keeps what a burst grew:
a tenant that has once served load stays at roughly 40 MiB, so capacity has to
be planned on that figure, not on a freshly started process.

Latency under load, spread evenly over every tenant:

| Tenants | 200 req/s p95 | 800 req/s p95 | 1,600 req/s p95 |
| ------: | ------------: | ------------: | --------------: |
|      10 |        6.8 ms |        7.3 ms |          150 ms |
|      50 |        8.0 ms |        7.4 ms |           91 ms |
|     100 |        9.7 ms |        6.5 ms |           35 ms |
|     200 |       10.1 ms |        9.0 ms |           75 ms |
|     300 |       10.0 ms |      4,608 ms |        2,540 ms |

A request costs about 1.95 ms of CPU across Eunha and PostgreSQL together, so
800 req/s occupies roughly one and a half of ten cores. The collapse at 300
tenants is therefore not a shortage of CPU: Eunha's CPU per request doubled
while most cores stayed idle, which points at scheduling 3,600 threads, or at
memory compression on a machine already short of memory, rather than at work.


Quiet queues
------------

The durable queues — deliveries, inbound activities, media — were polled every
half-second to two seconds whether or not anything could be waiting. Every job
is enqueued by a request the same process serves, so the loops now sleep until
that request wakes them, and otherwise back off to
`[workers] queue_idle_poll_seconds` (30 by default), which only bounds how late
a retry that has come due, or a job another process enqueued, is picked up.

With every other setting unchanged:

| Idle                              |          Before | After |
| --------------------------------- | --------------: | ----: |
| Transactions per tenant           |           3.1/s | 0.2/s |
| Eunha CPU, 300 tenants            | 12.1% of a core |  0.8% |
| PostgreSQL CPU, 300 tenants       | 13.6% of a core |  4.8% |
| PostgreSQL connections per tenant |               2 |     2 |

The connections stay because a 30-second poll never lets a 60-second idle
timeout expire. That matters more than the baseline suggested: a connection
costs 4.8 MiB privately when fresh, but **19–24 MiB once it has served the
query mix**, as PostgreSQL keeps catalog caches and prepared statements for
the life of the backend. Two warm connections cost a tenant as much memory as
its Eunha process does.

Load behaved as before, and 300 tenants at 800 req/s held a p95 of 8.2 ms. The
baseline's collapse at that point did not recur — nor did it when the baseline
binary was run again (p95 14.5 ms). It was the workstation, not Eunha, and the
400-tenant run below shows what the workstation was running out of.


Hosting profile
---------------

Quiet queues stop the polling, but a 60-second idle timeout still outlives the
periodic tasks that run every minute, and every process still starts one Tokio
worker per core. The profile changes configuration only:

~~~~ toml
[database_pool]
idle_timeout_seconds = 20

[workers]
queue_idle_poll_seconds = 300
~~~~

with `TOKIO_WORKER_THREADS=2` in the environment.

| Idle, per tenant                        | Quiet queues | Hosting profile |
| --------------------------------------- | -----------: | --------------: |
| Threads                                 |           12 |               4 |
| PostgreSQL connections held, on average |            2 |            1.35 |
| PostgreSQL private memory               |    38–47 MiB |     about 7 MiB |
| New connections                         |         none |      2 a minute |
| Transactions                            |        0.2/s |           0.2/s |

The memory is the point. Connections are closed before they accumulate caches,
so a sampled connection stays at 4–5 MiB instead of 19–24 MiB. They did not
reach zero: the scheduled-status and poll-expiry tasks both ran every minute,
on two connections at once, and sqlx closes idle connections on a 20-second
cycle, so each was open for 20–40 seconds of every minute — until those tasks
were changed, below.

p95 latency at 200 and 800 req/s:

| Tenants |  Quiet queues | Hosting profile |
| ------: | ------------: | --------------: |
|      10 | 7.1 / 15.6 ms |    7.0 / 5.4 ms |
|     100 | 12.2 / 8.6 ms |   10.0 / 5.7 ms |
|     300 | 14.8 / 8.2 ms |  21.8 / 10.6 ms |
|     400 |       not run | 36.9 / 3,934 ms |

Up to 300 tenants the two are indistinguishable within this machine's noise.
At 400 the host collapsed at 800 req/s while decompressing 207,000 pages a
second: the workstation, already using most of its 24 GiB for other work, had
no memory left to keep 400 tenants resident, and every request to one whose
pages had been compressed waited for them. Memory, not CPU or connections, was
the ceiling, and the baseline's earlier collapse at 300 tenants — before the
harness recorded decompression — fits the same explanation.


Timed tasks
-----------

What kept those connections open was three timed tasks — scheduled statuses,
poll expiry and suspended account cleanup — which ran every minute or two
whether or not anything was due. Each now sleeps until its next item falls due
and, when nothing is, for `queue_idle_poll_seconds`, and is woken early when a
schedule or a poll is created or moved.

With the hosting profile, 100 tenants were left idle for eleven minutes and then
sampled every two seconds for ten:

| Idle, per tenant                        |     Before |        After |
| --------------------------------------- | ---------: | -----------: |
| PostgreSQL connections held, on average |       1.35 |         0.33 |
| New connections                         | 2 a minute | 0.8 a minute |
| Transactions                            |      0.2/s |       0.13/s |

Two things nearly made this measurement wrong, and both apply to any idle figure
taken with a long poll. An idle tenant's cost is periodic: with a 300-second
poll, a one-minute window can fall between two rounds of wake-ups and report
nothing at all, which is what the first attempt did. And tenants started
together wake together: the peak was 200 connections, every tenant's whole
pool at once, which is also what a host restart does to real tenants.


Waking tenants
--------------

A tenant started alone answers its first request in 145 ms. Started together:

| Burst | All answering |      Median |
| ----: | ------------: | ----------: |
|    10 |   0.45–0.49 s | 0.44–0.49 s |
|    50 |     1.9–2.0 s |   1.8–1.9 s |
|   100 |     3.7–3.8 s |   3.6–3.7 s |

None failed. Scale-to-zero is practical, but a host waking tenants after an
outage or a deploy should admit a bounded number of starts at a time rather
than all of them.


What one Mac mini holds
-----------------------

Memory decides it. Per tenant, from the runs above, for a process per tenant:

| Tenant                                        |     Eunha | PostgreSQL |   Total |
| --------------------------------------------- | --------: | ---------: | ------: |
| Idle, never busy (hosting profile)            | 12–14 MiB |     ~2 MiB | ~16 MiB |
| Idle after serving load (hosting profile)[^1] |   ~40 MiB |     ~2 MiB | ~42 MiB |
| Warm, default settings                        |   ~40 MiB |  38–47 MiB | ~85 MiB |

PostgreSQL's share is a third of a connection on average at 4–5 MiB each, since
the timed tasks stopped waking every minute; it was 7 MiB before.

Planning on ~42 MiB — every tenant has at some point been busy — and setting
aside macOS and services (4 GiB), `shared_buffers`, and page cache and Redis:

| Host memory |     Set aside | For tenants | Tenants at 42 MiB | At 85 MiB |
| ----------: | ------------: | ----------: | ----------------: | --------: |
|      16 GiB | 4 + 2 + 2 GiB |       8 GiB |              ~190 |       ~95 |
|      32 GiB | 4 + 4 + 4 GiB |      20 GiB |              ~490 |      ~240 |
|      64 GiB | 4 + 8 + 8 GiB |      44 GiB |            ~1,070 |      ~530 |

Those are ceilings; plan steady state at 70–80% of them. One process for many
tenants would raise them several times over (see “One process for many
tenants”). At these counts the other resources do not bind first:

 -  **CPU.** A request costs 1.5–2 ms of CPU across Eunha and PostgreSQL. Ten
    cores at half utilisation serve roughly 2,500–3,000 req/s, which for 490
    tenants is 5 req/s each at peak — far more than a small instance's clients
    make.
 -  **Connections.** 490 idle tenants hold about 160 connections on average, but
    tenants that wake together — after a host restart — briefly open their whole
    pools, and 490 two-connection pools is 980. `max_connections = 1000` only
    just covers that; spread the wake-ups, or put PgBouncer in front, well
    before then.
 -  **Threads.** Four per tenant is about 2,000 at 490, against a macOS
    host-wide limit of 30,720.
 -  **Disk.** An empty tenant database is 15 MiB. Real ones grow with federated
    content, which this benchmark does not model.

[^1]: Measured on tenants that had served the whole baseline sequence, with a
      worker per core. One tenant profiled after a single 30-second burst kept
      15–31 MiB whatever its worker count (see “Where a tenant's memory goes”),
      so ~40 MiB is a conservative figure to plan on.


Where a tenant's memory goes
----------------------------

Profiled with macOS's own tools — `MallocStackLogging` set on the Eunha
process, then `heap`, `vmmap` and `malloc_history` — so without changing a
line of Eunha. One tenant in the hosting profile, fresh and after 30 seconds at
160 req/s, across 16 runs:

|                                  |   Fresh | After load |
| -------------------------------- | ------: | ---------: |
| Footprint                        |  14 MiB |  15–31 MiB |
| Live allocations                 | 3.4 MiB |    3.4 MiB |
| Fragmentation in the malloc zone |  ~6 MiB | 7.5–22 MiB |

The live 3.4 MiB is mostly startup state that every process repeats: 1.4 MiB
for the router — 594 routes, each with its middleware layers cloned — about
0.3 MiB of root certificates, and 0.2 MiB for the S3 client. What belongs to
the tenant itself, its pool, Redis connection and configuration, is about
0.3 MiB. A burst of load leaves 35 KiB of new live data behind.

Of those, the router is now built once for the whole process rather than once
per instance, and what that saves was measured the same way as everything else
here: one process serving the same tenants, under the binary before the change
and the binary after it. Its harness and results are in
`benchmark-results/router-20260912/`.

| One process, idle           | 10 tenants | 50 tenants | Per tenant |
| --------------------------- | ---------: | ---------: | ---------: |
| A router for every instance |   37.0 MiB |  144.0 MiB |   2.68 MiB |
| One router for the process  |   14.0 MiB |   27.0 MiB |   0.33 MiB |

The per-tenant column is the slope between the two sizes, not footprint divided
by tenants, which would bury it under the ~10.5 MiB a process pays once however
many tenants it serves — both builds pay that, and both run 12 threads. So a
tenant's own router cost about 2.35 MiB of footprint, rather more than the
1.4 MiB of live allocations above: footprint counts the pages those allocations
sit on, not the bytes. At 50 tenants that is 117 MiB the process no longer
needs, and it is what stops the routes from being the thing that limits how
many tenants a process can hold.

Read the absolute numbers only against each other. These tenants have no data
and serve no requests, with pools of two connections, measured 30 seconds after
every tenant answered — so they cost less per tenant than the 3 MiB the
prototype measured under load with seeded databases. Both builds served the
same tenants alternately, twice over at each size, and repeated to the tenth of
a MiB.

The certificates and the S3 client are still each instance's own.

Everything else is fragmentation: freed space scattered across pages that each
still hold something live, which the allocator cannot hand back. It is
bimodal — a process either settles near 15 MiB or keeps 20–31 MiB — and does
not follow the number of Tokio workers: with one worker a tenant kept 29 MiB
twice, and with ten it never settled below 24 MiB. `malloc_zone_pressure_relief`
released nothing on any call. Latency was the same whichever way a run went.

Two consequences. A process per tenant pays about 10 MiB that one shared
process would pay once — router, certificates, the binary's dirty data pages,
stacks and allocator metadata — before any fragmentation. And the
fragmentation, the larger and less predictable part, is the allocator's rather
than Eunha's.

### Allocators

For comparison, Eunha was built with jemalloc (`tikv-jemallocator`) and with
mimalloc as its global allocator. Neither is kept; the system allocator is what
Eunha uses. Same profile, at each allocator's default settings:

| Allocator               | Runs |  Fresh | After load | Two minutes later |        p95 |
| ----------------------- | ---: | -----: | ---------: | ----------------: | ---------: |
| System                  |    4 | 14 MiB |  25–35 MiB |         25–31 MiB |  7.7–13 ms |
| jemalloc 5.3.1          |    3 | 16 MiB |  29–35 MiB |         23–35 MiB | 7.5–7.9 ms |
| mimalloc (crate 0.1.52) |    3 | 16 MiB |  35–48 MiB |         20–36 MiB | 8.0–9.0 ms |

At their defaults neither does better than the system allocator once the load
has passed, and both start 2 MiB larger. Both return memory lazily — on later
allocations rather than on a clock of their own — so a process that goes quiet
keeps most of what it had; jemalloc gave memory back in one run of three,
mimalloc in all three but from a higher peak.


One process for many tenants
----------------------------

Whether sharing a process is worth building was measured rather than argued,
with a throwaway prototype: a binary that loads many tenants' configurations
into one process, each with its own database pool, Redis namespace,
application state, background tasks and listening port, on one Tokio runtime.
It is not a working multi-tenant server — it routes by port rather than by
`Host`, and the process-wide statics keep the first tenant's domain — but what
it costs to run is what a real one would cost. Its source, harness and results
are kept outside the repository, in `benchmark-results/modes-20260911/`.

The same tenants, configuration (the hosting profile) and load, each run from a
fresh start:

| Eunha, per tenant           | Separate ×100 |   Shared ×100 |  Separate ×300 |   Shared ×300 |    Shared ×600 |
| --------------------------- | ------------: | ------------: | -------------: | ------------: | -------------: |
| Memory, idle after 11 min   |      12.0 MiB |       3.0 MiB |       12.1 MiB |       3.2 MiB |        2.9 MiB |
| Memory, a minute after load |      13.0 MiB |       7.0 MiB |       15.7 MiB |       3.3 MiB |        3.4 MiB |
| Threads, whole population   |           400 |            12 |          1,200 |            12 |             12 |
| Until every tenant answers  |        13.8 s |         1.7 s |         43.7 s |         6.2 s |         15.1 s |
| p95 at 200 / 800 req/s      | 11.4 / 8.9 ms | 10.6 / 786 ms | 19.2 / 10.9 ms | 17.3 / 8.4 ms | 31.0 / 21.8 ms |
| Eunha CPU at 800 req/s      |          104% |           75% |            75% |           57% |            70% |

At 300 tenants Eunha needed 4.7 GiB as separate processes and under 1 GiB as
one, and 600 tenants in one process needed 2 GiB. The shared process also spent
about a quarter less CPU on the same load. Its one bad number, shared ×100 at
800 req/s, came with CPU far from saturated and did not recur at 300 or 600
tenants; it reads as the workstation, but it happened once and is not
explained.

A saturated tenant did not slow its neighbours in either mode. With one tenant
sent 1,200 req/s while the rest shared 100, its own requests queued for seconds
behind its two connections, and the others' p95 stayed at 9–22 ms — faster, in
fact, than when measured alone just before, because that run found their
connections closed and had to open them again.

What limits the shared process is PostgreSQL. From 300 to 600 tenants its CPU at
800 req/s went from 119% to 251% of a core, more than three times Eunha's, and
latency rose with it: 600 databases on one server, not 600 tenants in one
process.

With the timed-task change, then, an idle tenant in a shared process costs about
3 MiB of Eunha and a third of a connection, against about 42 MiB as its own
process after serving load. On memory alone a 32 GiB Mac mini would hold
several thousand; that is not a number to plan on until PostgreSQL has been
measured holding that many databases.


Ways to scale further
---------------------

In order of what the measurements say they are worth:

1.  **One process for many tenants.** Measured with a prototype: about 3 MiB of
    Eunha per tenant instead of 12–16, twelve threads for the whole process, a
    seventh of the startup time, and no slowdown from a saturated neighbour. It
    pays for fragmentation once, where a different allocator did not recover it
    (see “Allocators”). It needs the refactor and controls in phase 4 of
    [the multitenancy plan], and PostgreSQL becomes the
    limit.
2.  **Spread idle wake-ups.** Tenants started together wake together every
    `queue_idle_poll_seconds` and open their whole pools at once. A little
    random jitter on each sleep would turn that spike into a steady trickle.
3.  **Dormancy.** A dormant tenant costs its database on disk and nothing else,
    and wakes in 145 ms. It needs the gateway and shared workers described in
    [the multitenancy plan], and an admission limit on
    concurrent wakes.
4.  **PgBouncer** once connections approach `max_connections`, in transaction
    mode with prepared statements verified against SQLx.
5.  **PostgreSQL on its own machine.** On one Mac mini it competes with tenants
    for the same memory, and with tenants sharing a process it is where the CPU
    goes: at 600 tenants it used more than three times Eunha's. Separating them
    gives both room, at the cost of a network hop on every query, which should
    be measured.
6.  **More machines,** placing tenants by measured memory rather than by count.

The shared process as eunha.space runs it
=========================================

The prototype above answered whether to share a process. Once that existed,
the next question was what the real one, `eunha --tenants`, costs as
eunha.space configures it. `scripts/benchmark_shared.sh` starts its own
PostgreSQL (`max_connections=300`, `shared_buffers=1GB`), a PgBouncer in
transaction mode with eunha.space's settings (`default_pool_size=3`,
`max_db_connections=5`, `server_idle_timeout=30`), its own Redis, and one Eunha
process serving every tenant by `Host`. Each tenant has its own database and
role, the hosting profile's two-connection pool, and a health check every five
minutes, as the console sweeps it. It adds tenants in steps. At each step it
records the idle cost over a five-minute window, then sends an open-loop
request load spread over the tenants by a Zipf distribution. The load is a
mix of timelines, notifications, posting, instance and WebFinger lookups and
anonymous requests. Last, it sends a case where one tenant gets 1,500 req/s.

~~~~ sh
mise run bench:shared        # the full run, about an hour and a half
mise run bench:shared:quick  # a minute or two, to check the harness
~~~~

Every knob is an `EUNHA_SHARED_*` variable at the top of the script. Rate
limits are off so the load measures the server, not the throttles. Anonymous
requests carry a random `X-Forwarded-For`.

[the multitenancy plan]: https://github.com/eunha-space/space/blob/main/docs/multitenancy.md


2026-11-16 baseline
-------------------

Measured on the same Mac17,2 (10 cores, 24 GiB), on `main` at de4e555b and
then with the timed-task fix described below (77a983cb).

Idle, per tenant:

| Resource                            | 10 tenants | 40 tenants | 100 tenants | 200 tenants |
| ----------------------------------- | ---------: | ---------: | ----------: | ----------: |
| Eunha footprint                     |    3.7 MiB |    2.0 MiB |     1.5 MiB |     1.5 MiB |
| PostgreSQL backends, before the fix |       1.37 |       1.39 |        1.39 |        1.31 |
| PostgreSQL backends, after          |       0.97 |       0.93 |        0.92 |        1.03 |
| Sessions opened a minute, before    |        1.6 |        1.7 |         1.8 |         1.6 |
| Sessions opened a minute, after     |        1.1 |        1.0 |         1.0 |         1.1 |
| Transactions a second, before       |       0.63 |       0.62 |        0.62 |        0.60 |
| Transactions a second, after        |       0.31 |       0.30 |        0.30 |        0.34 |
| Redis commands a second, before     |       0.11 |       0.11 |        0.11 |        0.10 |
| Redis commands a second, after      |       0.01 |       0.01 |        0.01 |        0.01 |
| Startup, until every tenant answers |     215 ms |     232 ms |      520 ms |      80.9 s |

The whole process ran on twelve threads at every step. An empty database is
16 MiB on disk.

**Idle tenants held their pools.** On `main` an idle tenant held 1.4 of its
two connections on average, and every tenant's pool reached its maximum within
the window. The cause was the two timed tasks that b8e07cf1 had moved onto
Mastodon's every-minute schedule: post deletion
(`AccountsStatusesCleanupScheduler`) and scheduled announcements
(`ScheduledStatusesScheduler`). Each woke every tenant every minute. They held
a lease and ran a query whether or not any account had a policy or any
announcement was scheduled. 77a983cb puts both to sleep while they have nothing
to do (see *jobs.md*). That halved idle transactions and cut idle Redis traffic
by 90%.

An idle tenant still opens about one PostgreSQL session a minute and keeps it
for PgBouncer's 30-second `server_idle_timeout`. That is about one backend per
tenant. The next section traces what still wakes it.

**Startup at 200 tenants took 81 seconds.** At 10 to 100 tenants every tenant
answered within 0.6 seconds. At 200, the startup migration checks and first
queries wanted more connections than PostgreSQL's 300 allowed. Tenants that
could not get one retried, and the median tenant took 31 seconds. It took as
long before the fix.

Under load, p95 for the tenants outside the busiest tenth, after the fix
(on `main` within a millisecond of these; `main` did not reach the load at
200 tenants):

| Tenants | 100 req/s | 400 req/s | 1,600 req/s | 1,600 req/s, errors |
| ------: | --------: | --------: | ----------: | ------------------: |
|      10 |   12.9 ms |    7.1 ms |      320 ms |              18,981 |
|      40 |   14.9 ms |    7.6 ms |       41 ms |              15,253 |
|     100 |   17.5 ms |    8.9 ms |       48 ms |              15,723 |
|     200 | 10,004 ms | 10,002 ms |   10,002 ms |              22,538 |

At 400 req/s Eunha used 36% of one core, PostgreSQL 25–51% and PgBouncer
about 26%. At 1,600 req/s the errors are 503s from the busiest tenants. Zipf
sends the busiest one several hundred requests a second, more than its two
connections serve, so it sheds and its neighbours do not slow down. Across
100 tenants the other 90 kept a p95 of 48 ms.

**A noisy neighbour stays its own problem.** With one tenant sent 1,500 req/s
on top of 200 req/s spread over the rest, it shed about 60,000 of its 90,000
requests. The other tenants' p95 stayed at 8–11 ms at 10, 40 and 100 tenants.

**200 tenants hit the connection wall.** 200 two-connection pools are 400
connections against PostgreSQL's 300. PgBouncer does not cap the sum, because
`max_db_connections` applies to each database and every tenant has its own.
Idle, the fix kept the backends at 205 on average, under the limit, against
263 on `main`, which peaked at 358, over the limit. Under any load, though,
PostgreSQL stayed at 297 backends. Tenants waited out their five-second
acquire timeout, some more than once, and p95 for everyone went to ten seconds.
Eunha was not the limit: its CPU stayed below one core.

What this means for eunha.space:

 -  **Keep `process_database_connections` under what PostgreSQL can give.**
    eunha.space's default of 80 admits 40 two-connection tenants per runtime.
    That is safe, and the measurements say a runtime could carry more as long
    as the sum of every runtime's pools stays below `max_connections`, less
    the reserved and operational slots.
 -  **PgBouncer will not stop it.** Its `max_db_connections` of five applies
    to each tenant's database, and it has no cap on the sum, so five times the
    tenant count can exceed `max_connections`. The limit has to come from
    `process_database_connections` across runtimes.
 -  **Idle cost is now memory, not connections.** 1.5 MiB of Eunha and about
    one PostgreSQL backend per idle tenant, and that backend comes from
    whatever still wakes the tenant once a minute.

The first run of this benchmark was on a busy workstation and is not used:
one step's p95 jumped to 11 seconds while the machine was decompressing
memory. Results are kept in `benchmark-results/shared-*`, outside the
repository.


2026-11-17: an idle tenant at zero
----------------------------------

One tenant, in `eunha --tenants` with the hosting profile's pool, no health
sweep and no requests, traced for 25 minutes with PostgreSQL logging every
connection and statement. After 77a983cb it still woke for:

 -  the job, media and backup queues and ojak's delivery lanes, each polling
    every `queue_idle_poll_seconds` (eunha.space sets 300);
 -  scheduled statuses, suspended account cleanup, scheduled announcements and
    the post deletion check, each at that same ceiling;
 -  trends every five minutes, server checks every fifteen, and the hourly
    cron entries.

Each wake held a connection for about 50 seconds: sqlx's 20-second idle
timeout, then PgBouncer's 30.

The change that followed (described in *jobs.md*) has every queue sleep until
its next job falls due, or a lease runs out, instead of polling. A process that
queues work wakes the others through the instance's `eunha:wake` channel in
Redis, and ojak's `Deliverer::wake` lets the delivery lanes be woken the same
way. `queue_idle_poll_seconds` now defaults to a day, as a backstop. An
instance that has served no request but health checks for an hour is *asleep*:
its sub-daily timed tasks and hourly cron entries run once a day, and catch up
within a minute of the next request.

With it, the tenant opened connections twice: at startup, and two minutes
later for the first run of its daily and periodic tasks, which a new database
has never had. Both had closed 2 minutes 40 seconds after start, and for the
remaining 22 minutes it opened none.

In production the health sweep still costs one `SELECT 1` every five minutes
per tenant, which does not count as use. A federated instance is rarely asleep:
inbound activities keep it in use. This is for instances nobody follows yet,
trials, and the abandoned. (Since 2026-12-27 a request read without signing in,
a `Delete` and another process's wake-up no longer count as use either; see
*jobs.md*.)


2026-12-28: what a start opens
------------------------------

Twenty instances with pools of two, in one process behind PgBouncer with
eunha.space's settings, asked only for their health. Each build started them on
new databases, ran for sixteen minutes, and was then restarted on the same ones,
which is what a release does. PostgreSQL backends, sampled every two seconds:

|                                      | Before | After |
| ------------------------------------ | -----: | ----: |
| Restart, most                        |     40 |    21 |
| Restart, most after the first minute |     20 |    17 |
| First start on new databases, most   |     40 |    36 |
| Asleep, ten minutes after either     |      2 |     2 |

Every instance filled its pool before its background tasks had begun, so
taking turns at those changed nothing by itself. sqlx tests a connection before
it goes back to its pool, so a query right after another finds the pool empty
and opens a second connection. The migration check, the first look at scheduled
posts and the encryption key check were such queries, and so was a health check,
which looked up IP blocks first. The migration check now holds one connection,
the key check waits its turn, and a health check is one query. After that the
instances take turns, as *instances.md* describes.

A new database has never run any of its timed tasks, so all of them run in the
first ten minutes, and taking turns does not cover those.

**Asleep, twenty instances hold two backends**, which is what the health sweep
costs. Until this date `benchmark_shared.sh` set `queue_idle_poll_seconds` to
300, which eunha.space stopped doing in November. Three timed tasks sleep no
longer than that, so they woke every idle instance about every four minutes, and
the script's idle figures were of that: 1.2 to 1.4 backends an instance on
2026-12-28. It now sets a day, as eunha.space does,
and settles for fifteen minutes rather than five and a half, by when new
databases have run their first tasks.

`mise run bench:shared:awake` tests `process_awake_tenants`: 200 instances, 25
of them in use, and `process_database_connections` at the 225 they then reserve.
Only those 25 are posted to and loaded. The others get the health sweep and
one signed-out request a second between them, and in a last case 25 of them are
asked for as members would, which wakes them past the limit.

The whole benchmark ran that day too, on a workstation busy with builds, so its
request timings are not used. Two hundred instances were all answering after
0.9 seconds, against 80.9 on 2026-11-16.


2026-12-29: 25 of 200 in use
----------------------------

`mise run bench:shared:awake` on `main` at 8b27110e, on the same Mac17,2. The
first run's heavier cases shared the workstation with browser tests, so these
are from a second, started when it was quiet, that settled for eleven minutes.
The load average was 2 to 3 in the first two cases and rose to 6 at 1,600 req/s
and 10 in the last.

| Case                                         | p95, busiest tenth | p95, the rest | Refused, of the 25 | Backends, most |
| -------------------------------------------- | -----------------: | ------------: | -----------------: | -------------: |
| 100 req/s                                    |             9.9 ms |       11.1 ms |                  0 |            120 |
| 400 req/s                                    |             6.5 ms |        6.3 ms |                  0 |            126 |
| 1,600 req/s                                  |             296 ms |       23.5 ms |              4,187 |            137 |
| 200 req/s, and 1,500 to one instance         |             215 ms |       15.4 ms |              2,034 |            135 |
| 200 req/s, and 20 to 25 instances not in use |            18.6 ms |       18.2 ms |                  0 |            188 |

**It stays inside its budget.** PostgreSQL never held more than 188 backends of
the 225 reserved, or of the 300 it allows. Idle it held 28 on average.

**What is slow is the busiest instances' own pools.** At 1,600 req/s, 4,182 of
the 4,187 refusals were theirs: with 25 instances a Zipf law sends the first
over 400 requests a second, more than two connections serve. All 2,034 in the
flooded case were too, which counts the flooded instance's share of the 200 but
not the 65,619 the flood itself was refused.

**Going past the limit refused nobody.** In the last case 50 instances were in
use. An instance past the limit wakes if its pool fits beside the connections
that are open, and there was room. Signed-out visitors to sleeping instances
were not refused in any case either. So this did not try refusals at this size;
with a dozen instances and no connections to spare, every request that would
have woken one past the limit was answered 503.

**All 200 in use still hit the connection wall.** The whole benchmark, without
the limit, ran the same day. Its step at 200 filled PostgreSQL at 297 backends,
as in November: 6% of requests failed at 100 req/s, and p95 outside the busiest
tenth was ten seconds. The workstation was busy during most of the smaller
steps, whose timings are not used. Idle, 200 instances took 0.94 MiB and 0.42
backends each, and answered 1.1 seconds after a start.

In that step 3% of requests were answered 401: a token that could not be looked
up was read as none, and the web client forgets a token refused with 401. It is
a 503 now (see *accounts.md*).

Spikes
======

The benchmarks above hold a steady load. A spike is the other thing an instance
meets: a sudden, bounded burst that it has to absorb and then recover from.
`scripts/spike.sh` runs two:

 -  `viral`: a local post goes viral, and thousands of remote actors the
    instance has never seen like, boost and reply to it within a few minutes.
    Everything arrives.
 -  `fanout`: a local account followed from thousands of servers posts, and
    each server has to be sent each post. Everything leaves (see “Fan-out”).

~~~~ sh
cargo build --release --bin eunha --bin eunha-fedisim
cargo install --locked inferno rustfilt
scripts/spike.sh viral
scripts/spike.sh fanout
~~~~

The remote side is `eunha-fedisim`, one process that plays every remote
server: `s<n>.fedisim.test`, each with its own actors. It serves their actor
documents and notes when Eunha fetches them, signs the activities they send
with real RSA keys through ojak, and sends them along a curve that rises to
`EUNHA_SPIKE_PEAK_RPS` at `EUNHA_SPIKE_RISE_SECONDS` and then decays. Each
actor likes, boosts and replies at most once. The load is open-loop: when Eunha
falls behind, activities beyond the in-flight limit are counted as shed rather
than delayed, so the offered load stays what the curve says.

Around the spike the script records, once a second, the inbox queue, database
connections and lock waits, Eunha's CPU and phys\_footprint, Redis's memory,
and the latency a local user sees on their home timeline, the post's thread and
their notifications.

Memory is also taken whole at four moments: before the spike, when it ends,
when the queue has drained, and after `EUNHA_SPIKE_COOLDOWN_SECONDS` idle. At
each one it records Eunha's footprint and, of its malloc zones, what is live and
what is dirty but free. It also records the private memory of this database's
PostgreSQL backends, Redis, and the database's size on disk. That last moment
answers whether a spike's memory is ever given back. `vmmap` suspends the
process it reads, so a latency probe that overlaps a snapshot is marked
`(paused)` in *timeseries.csv* and left out of the summary.

It takes a flamegraph at baseline, at the peak and during recovery, with
macOS's `sample` — only stacks that were on CPU, demangled — and keeps the
unfiltered stacks beside them. It then waits for the queue to drain and writes
`summary.md` below `benchmark-results/`. Every knob is an `EUNHA_SPIKE_*`
variable at the top of the script. `EUNHA_SPIKE_EUNHA` measures another build
than *target/release/eunha*, such as one saved from before a change.

A spike is only comparable with another if the load was delivered as offered,
and on a shared machine it may not be: another build or test run starves the
simulator as well as Eunha, and the result looks like Eunha stalling. The
summary records the host's load average, and the simulator counts every time
its scheduler woke more than 50 ms late. A run with more than a handful is
flagged as contended and should not be compared. Two of four runs on
2026-09-28 were, with load averages near six: their p95 was 0.5–1.1 s against
8 ms for the same build uncontended, and the simulator's own send rate showed
it.

### Nothing leaves the machine

A spike is only safe to run against a copy of a real instance if nothing it
provokes reaches the real fediverse, a push service or a mail provider. Three
things make sure of that, and each run reports on all three:

 -  **Eunha's only proxy is the simulator.** Every HTTP client Eunha has
    honours `HTTP_PROXY` and `HTTPS_PROXY`, and the simulator answers only for
    its own hosts. Any other request — every `https://` `CONNECT` included — is
    refused and counted by host. Media storage points at the simulator too,
    which accepts uploads and discards them.
 -  **Eunha and the simulator are sandboxed.** Both run under `sandbox-exec`
    with outbound networking denied except loopback and PostgreSQL's socket.
    Name resolution is denied too, as nothing needs it. Before starting, the
    script checks that the sandbox really does refuse a request to the internet.
 -  **Every socket is audited.** Once a second the script lists Eunha's
    sockets. A peer that is not loopback fails the run, and so does an audit
    that never ran.

The status that goes viral links to `https://example.com/`, as a canary: Eunha
fetches a preview for it, so the proxy's refusal count must show exactly that
host. A canary that is not seen means the count cannot be trusted. Set
`EUNHA_SPIKE_OFFLINE=0` to run without the sandbox.

### Fan-out

The fan-out scenario seeds `EUNHA_SPIKE_FOLLOWERS` remote followers of the
posting account over up to `EUNHA_SPIKE_FOLLOWER_SERVERS` servers, a server's
share falling off as a power (`EUNHA_SPIKE_SKEW`) of its rank: a few servers
hold most followers and most hold one or two, as on the real network. A post is
sent once to each server's shared inbox, so what the scenario loads is the
number of servers, not of followers. The account then posts
`EUNHA_SPIKE_POSTS` times.

Each simulated server answers deliveries as its class says, fixed by its name
for the run: by default 85% quickly, 10% in one to four seconds, 3% with a 503,
1% never (the client gives up after 30 seconds), and 1% with 410 Gone
(`EUNHA_SPIKE_INBOXES`). Every delivery's HTTP signature is checked against the
key Eunha publishes, as Mastodon checks it, and one that fails is answered 401.
After the last post the account also sends a direct message to one follower
on a fast server (`EUNHA_SPIKE_DIRECT=0` sends none), to see how long a
delivery to one inbox waits behind a fan-out. The summary reports, for each
post and each class of server, how many were reached and how long after the
post the median, the 99th percentile and the last of them received it; how many
deliveries failed to verify; how many were sent again to a server that had
already accepted them; and what the queue still held at the end.

### Against a copy of a real instance

Left alone, the script creates a database holding the other benchmarks' ten
users. A copy of a real instance gives realistic table sizes and indexes. Make
the copy with `eunha rehearse-migration` on the database host, and name it in
`EUNHA_SPIKE_DATABASE`. The script refuses a name without `spike`, `clone` or
`rehearsal` in it, because it deletes the copy's push subscriptions and adds an
access token:

~~~~ sh
EUNHA_SPIKE_DATABASE=seoul_earth_spike EUNHA_SPIKE_DOMAIN=seoul.earth \
  EUNHA_SPIKE_ACCOUNT=someone \
  EUNHA_SPIKE_CONFIG_APPEND=encryption.toml \
  scripts/spike.sh viral
~~~~

`encryption.toml` holds only the instance's `[active_record_encryption]`
table, which the copy needs to read its own signing keys.

Spiking a copy on the production host still shares that host's CPU and its
PostgreSQL server with the real instance. Run it somewhere else, or accept that
the real instance will feel the spike too.

### Driving it by hand

The simulator can also be run on its own and spiked on demand, for watching an
instance under load rather than measuring it. Start Eunha with `HTTP_PROXY`
and `HTTPS_PROXY` pointing at the simulator, as the script does, or it cannot
reach the simulated servers:

~~~~ sh
eunha-fedisim --eunha http://127.0.0.1:3000 --domain example.test
curl -X POST 127.0.0.1:18990/__spikes -d '{
  "status_uri": "https://example.test/users/alice/statuses/1",
  "author_uri": "https://example.test/users/alice",
  "peak_rps": 200, "rise_seconds": 20, "duration_seconds": 120 }'
curl 127.0.0.1:18990/__stats
~~~~


2026-09-27 viral post
---------------------

Measured on the same Mac17,2, against a fresh database holding the ten
benchmark users, with a five-connection pool. 50,000 actors on 200 simulated
servers liked, boosted and replied to one post, peaking at 1,000 activities a
second 20 seconds in, for two minutes: about 46,000 activities, every one from
an actor the instance had never seen. Every run caught the canary, refused no
other host, and found no socket that was not loopback.

At a tenth of that — 10,000 actors, peaking at 100 a second — the queue never
held more than 16 jobs and Eunha used a third of a core. The instance barely
noticed. At 1,000 a second it did. Ranges are over two runs before the changes
below and three after:

|                                   |        Before |         After |
| --------------------------------- | ------------: | ------------: |
| Activities accepted               |          100% |          100% |
| Actor documents fetched per actor |           2.0 |           1.0 |
| Inbox queue at its peak           | 18,631–20,888 | 11,002–13,356 |
| Eunha CPU p95 during the spike    |      152–156% |      132–149% |
| Jobs failed                       |             0 |             0 |

The queue drained as the curve decayed, before the last activity arrived. A
local user's home timeline and notifications stayed under 75 ms at p95; their
view of the post's thread did not, at 90–230 ms, because by then it held
thousands of replies and a signed-in viewer is sent up to 4,096 of them, as
Mastodon does.

The peak flamegraph found where the CPU went, and it was not verifying the
activities' signatures (5%). It was Eunha signing its own requests: every
actor seen for the first time is fetched with a signed GET, and that was a fifth
of all on-CPU time. Two things made it worse than it had to be, and both are
fixed:

 -  **Every new actor was fetched twice**: once by signature verification for
    its key, whose document was then thrown away, and again by the inbox worker
    to create the account. The first fetch now creates the account, as
    Mastodon's `FetchRemoteKeyService` does. A viral post is exactly when this
    matters, as it doubled the requests to the very servers sending the flood.
 -  **The instance actor's key was reloaded and reparsed for every GET**: read
    from the database, decrypted, and parsed from PEM with its CRT values
    precomputed, which together cost more than the signature. It is now parsed
    once per instance, through ojak's `PrivateKey`.

Writing a test for the first also turned up an actor with no shared inbox
failing every activity with a 500, as its account could not be stored. It is
stored with an empty shared inbox now, as Mastodon does.

### Memory after a spike

|                           |  Before | Spike ended | Queue drained | Idle 120 s |
| ------------------------- | ------: | ----------: | ------------: | ---------: |
| Eunha footprint           |  12 MiB |     325 MiB |       388 MiB |    151 MiB |
| of which malloc allocated | 2.6 MiB |      15 MiB |        15 MiB |     10 MiB |
| Database on disk          |  15 MiB |     116 MiB |       116 MiB |    116 MiB |

What malloc had handed out never exceeded 15 MiB. Nearly all of the rest is
*Malloc Large (empty)* in vmmap: large blocks already freed, which macOS's
allocator keeps for reuse and returns on its own schedule — 331 MiB of it when
the queue drained, 107 MiB two minutes later. The largest allocations are
responses, and the thread is the largest response: while the harness still
asked for it once a second during cooldown, each request added about 7 MiB.

Two traps for anyone reading these numbers. RSS fell to 29 MiB while the
footprint stayed above 150 MiB, because macOS compresses an idle process's
dirty pages, which RSS does not count and footprint does; the process had not
given them back. And vmmap suspends the process it reads, which is why the
harness marks and discards the latency samples that overlap a snapshot, and
takes no snapshot during the spike itself.

Peak footprint and tail latency varied between runs as much as they did between
builds, so neither is claimed to have changed.

### 2026-09-28: JSON-LD

Moving Eunha's federation onto ojak brought JSON-LD normalisation with it:
ojak's inbox expanded and compacted every activity against its own context
before any listener saw it. The same spike, three builds, two uncontended runs
each, interleaved:

|                            |   Normalised | Cached contexts |   As written |
| -------------------------- | -----------: | --------------: | -----------: |
| Inbox p95                  | 15.9–21.6 ms |      7.8–9.0 ms |   7.5–7.8 ms |
| Inbox p99                  | 24.9–38.1 ms |     8.9–12.4 ms |   8.5–9.5 ms |
| Inbox queue at its peak    |  11.0k–11.4k |       7.8k–9.5k |    7.8k–7.9k |
| Eunha CPU p95              |     166–176% |        128–140% |     128–135% |
| On-CPU samples at the peak |        4,215 |    2,283 (−46%) | 2,035 (−52%) |
| … of them in JSON-LD       |        55.6% |            9.8% |           0% |

Every activity was accepted in every run, and the actor documents fetched
matched the accounts created one for one.

Caching processed contexts accounted for most of the latency improvement.
Eunha reads ordinary activities as sent, matching Mastodon and avoiding
normalization work its listener did not use. The
[protocol design](./protocol#json-ld-in-shape-never-in-processing) describes
the exception for Linked Data signatures.

The about 74 MiB of allocated memory that a burst of new actors leaves behind
is the same in all three, and is addressed below.

### 2026-09-28: What ojak remembers

The in-memory store retained expired entries and duplicated remote keys
already stored with accounts. After bounding the store and reusing those
keys, Eunha kept up to 100,000 deduplication entries, about 28 MiB per process.
These readings were taken 120 seconds after the same spike drained:

|                               |   Before | After (2 runs) |
| ----------------------------- | -------: | -------------: |
| Malloc allocated              | 73.1 MiB |       23.3 MiB |
| Inbox p95                     |   7.6 ms |         7.8 ms |
| Actor documents per new actor |      1.0 |            1.0 |

Across the eight runs before the change the live figure was 73–76 MiB. The 13
MiB above the 10 MiB Eunha held before it moved onto ojak is those activity
IDs, and it leaves when they expire or when newer ones displace them.

### 2026-09-28: Fan-out

One account, 50,000 followers on 9,258 servers, three posts two seconds apart:
27,774 deliveries, each signed and checked at the other end. The servers
answered as the defaults above have them. Every delivery that arrived verified,
none was sent twice to a server that had already accepted it, and every
server that answered 410 was given up on and skipped for later posts.

When the last fast server received each post, after it was posted:

| Build                               |                   Post 1 | Post 2 |  Post 3 |
| ----------------------------------- | -----------------------: | -----: | ------: |
| Before: a batch at a time, 16 slots | 4,067 of 7,901 in 21 min |   none |    none |
| Deliveries kept in flight, 16 slots |                    411 s |  821 s | 1,235 s |
| In flight, keys cached, 128 slots   |                     48 s |   98 s |   149 s |

Four things stood in the way, and each is fixed:

 -  **A batch at a time.** Ojak's delivery loop claimed fifty deliveries,
    sent them sixteen at a time, and claimed no more until all fifty were
    done, so one server that never answered held forty-nine others for the
    client's thirty-second timeout. Deliveries arrived fifty at a time, thirty
    seconds apart. Ojak now keeps every slot busy, claiming as slots free up.
 -  **Too few slots.** Sixteen in flight at once is no longer head-of-line
    blocked, but it is still sixteen: a slot averages over half a second a
    delivery when a tenth of servers take seconds and a hundredth never
    answer, and a post to 9,258 servers took seven minutes. The default is now
    128, and the process-wide limit of 256 still bounds a process of many
    instances.
 -  **The signing key, loaded for every delivery.** Each delivery read its
    key from the database twice over, decrypted it and parsed it, and with 128
    in flight that held the whole five-connection pool: the instance's own
    requests timed out with 401s and 500s. The key is kept, parsed, for five
    minutes.
 -  **A claim that starved what it waited for.** The first version of the
    new loop awaited its next claim without polling the deliveries in flight,
    which may hold the connections the claim is waiting for. With 128 in flight
    that stopped every delivery. The claim is now polled alongside them.

What the fast build costs: under a third of a core, and a local user's home
timeline at 7–25 ms p95 throughout. The HTTP client had kept every connection
open for reuse for ninety seconds, to every host, which held 370 MiB and
thousands of sockets; it now keeps two a host for ten seconds, and the same
run ended at 117 MiB. It still peaked at 5,080 sockets, so a service run under
launchd, whose default is 256 open files, needs its limit raised.

The queue is first in, first out, so a second post waits for the first to
reach everyone. So did everything else: a direct message to one follower, sent
just after the third post, arrived 148 seconds later, behind every delivery of
all three. Mastodon's deliveries share one queue in the same way. Sends to at
most eight inboxes — a direct message, a reply, a follow and its answer — now
wait in a queue of their own, which the delivery loop fills its free slots
from first (ojak's `DelivererConfig::priority`). The same message arrived in
0.3 seconds, and the three posts reached every fast server as quickly as
before.

What is left at the end is the servers that answered 503 or nothing, retried
with backoff, as it should be.


A database with posts in it
---------------------------

December 2026, 5.0.4, on the same Mac17,2: one instance with 577,000 posts,
nearly all from other servers, 240,000 mentions and ten members. Each row was
measured with the old and the new binary in turn, on the same data, and 121
answers over 31 endpoints were the same from both.

| What                                                 |            Before |  After |
| ---------------------------------------------------- | ----------------: | -----: |
| Unread notifications, the badge's count              | 21 ms of database | 0.2 ms |
| Unread chats, the badge's count                      |     27 statements |      2 |
| Search for a word no post has, without Elasticsearch |            201 ms | 1.2 ms |
| Search for a word 616 posts have                     |            2.8 ms | 5.4 ms |
| The main script, compressed                          |   25 ms of a core | 0.2 ms |
| A home page of 40 posts, translation on              |  3.2 ms of a core | 2.2 ms |
| A page of home                                       |     44 statements |     36 |
| A post, nine followers streaming                     |    310 statements |     92 |

 -  **A plan that reads a whole table.** The unread count tested each
    notification with a `NOT EXISTS` under an `OR`, which PostgreSQL answered
    from a hash of every post of a visibility. What a page of notifications is
    about was read with joins, and with some parameters PostgreSQL merged in
    all of `mentions` to answer for twenty (14 ms, or 0.1 ms with the other
    plan). Both now look each row up by its id in a scalar subquery, which
    leaves the planner no such choice.
 -  **A render for each reader.** A post was filtered and rendered for each
    follower who was streaming, 26 statements each. Those for whom it reads
    the same now share a render ([streaming](../mastodon/streaming.md)), and
    the count no longer grows with them.
 -  **Work done again for each request.** The script's compressed copies, by
    gzip and Brotli, and the language a text was found to be in are kept, for
    every instance of the process.
 -  **Tabs nobody looks at.** The web client's badges asked every minute in
    every open tab. They now ask only in one that is in view, and once when it
    comes back.

The trigram index that the first search uses is not free for the second:
PostgreSQL goes through the index where it used to walk the newest posts. A
word in most posts still does the latter.


Not yet measured
----------------

 -  **Federation.** Inbound activities (signature verification, fetching remote
    actors) and outbound delivery fan-out are likely the largest CPU cost of a
    well-connected instance. The two spikes cover each on its own; a real
    instance meets both at once.
 -  **Media.** Image decoding and blurhash are CPU-bound and bursty.
 -  **Streaming.** What each open WebSocket costs.
 -  **Real data.** Every database here was empty or filled by a script.
 -  **Dedicated hardware.** Every number was taken on a developer workstation
    already using most of its memory. Run the script on the machine that will
    serve tenants before sizing a fleet from it.
