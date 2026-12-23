Shared Redis
============

eunha uses unprefixed Redis keys by default, which is appropriate when an
instance has a dedicated Redis process. A pooled deployment must give every
instance a unique prefix and a Redis user restricted to that prefix:

~~~~ toml
redis_url = "redis://tenant-example:password@redis-pool:6379/0"
redis_key_prefix = "tenant-example"
~~~~

The prefix may contain ASCII letters, digits, hyphens and underscores. eunha
adds the separating colon, so the ACL key pattern for the example is
`~tenant-example:*`. Every Redis key eunha owns — feeds (`feed:home:<id>`,
`feed:list:<id>`) and the boosts each feed tracks (`feed:home:<id>:reblogs` and
`feed:home:<id>:reblogs:<status>`, likewise for lists), ActivityPub and
preview card locks and the lock an unfollow takes on the two accounts
(`lock:relationship:<id>:<id>`; every lock Mastodon takes with
`with_redis_lock` is `lock:` and its name, as `Lockable` keys it, such as
`lock:distribute:<status>` while a post is removed), tombstones, the oEmbed
endpoints remembered for each domain, posting idempotency, notification
group state, async refreshes and the job batches that finish them
(`worker_batch:<id>`), the days each server failed deliveries on, the
activity counts behind trends and email domain blocks' `history`, the sets of
what was used today that trends are rescored from, the posts waiting to be
emailed to an account's subscribers, the daily activity counts
(`activity:logins:<day>`, `activity:accounts:local:<day>`,
`activity:statuses:local:<day>`, `activity:interactions:<day>`) and what is
rendered from them (`cache:api/v1/instances/activity/show`,
`active_user_count/<weeks>`), the [rate limits](./rate-limits)‘ counts
(`cache:rack::attack:*` for the throttles, `rate_limit:<id>:<family>:*` for
what an account creates), the donation campaign last fetched for each seed
and locale (`cache:donation_campaign_request:*`, `cache:donation_campaign:*`),
sign-ins waiting on a second factor
with their attempt counts, translated statuses with the language list of
the translation service, the JSON-LD contexts fetched to check Linked Data
signatures (`jsonld:context:<url>`), what ojak remembers for the inbox (the
activities already processed, `ojak:inbox:<origin>:<id>:<digest>`, for a day;
the remote keys
eunha does not store, `ojak:key:<key id>` and, for the keys integrity proofs
name, `ojak:assertion:<actor>`, for an hour, and for a few minutes that a key
was not found; and that a key or an actor's keys were just fetched again,
`ojak:refreshed:<key id or actor>`, for a minute), the
search index queues
(`chewy:queue:<Index>`, see [search](./search)), the counts that limit how many
new remote
accounts one domain or one request may bring (`unique_subdomains_for:*`,
`discovery_per_request:*`) and how many posts one chain of fetches may
(`status_discovery_per_request:*`), whether a domain's accounts have feature
approval policies (`feature_approval_policy_availability:*`), the cached
digests of each account's followers on each server
(`followers_hash:<id>:<prefix>/`, `followers_hash:<id>:local`), how far each
account's automated post deletion has got (`account_cleanup:<id>`) and where
its scheduler stopped (`account_statuses_cleanup_scheduler:*`), the circuit
breakers on deliveries
(`stoplight:<inbox>:*`) and on the donation campaign API
(`stoplight:donation_campaigns:*`), and the streaming channels (`timeline:*`)
with the `subscribed:<channel>` keys that say a stream listens on one — uses
that namespace.

Streaming is Redis pub/sub, as in Mastodon: whatever publishes a status,
notification or deletion `PUBLISH`es it on the instance's channels, and every
process serving streams for the instance subscribes to the channels its
connections listen on. Pub/sub channels have ACL patterns of their own, so the
tenant user needs `&tenant-example:*` as well as `~tenant-example:*`.

eunha's processes also wake each other through pub/sub. What one process
queues for an instance — a job, a delivery, a scheduled post — it announces
on the instance's `eunha:wake` channel, and every process serving the instance
listens there, so that its queues can sleep until there is work rather than
poll for it (see [jobs](./jobs)). A save of the server settings is announced
there too, so that every process forgets the settings it keeps in memory (see
[administration](./administration#settings-and-the-instance-configuration)).
That is one more subscribing connection per instance per process, and no
`subscribed:` key.

Do not treat a prefix as authorization. Give each instance a distinct Redis
user, the matching key pattern, and only the commands eunha uses:

~~~~
+get +set +setex +exists +fcall +zadd +zremrangebyrank +zrem +zcard
+zrange +zrangebyscore +zrevrangebyscore +zrevrank +zscore +mget +del
+sadd +scard +incrby +pfadd +pfcount +expire +smembers +srem +hset +hget
+hincrby
+scan +sscan
+publish +subscribe +unsubscribe
~~~~

`SCAN` is only ever given a `MATCH` pattern under the instance's own prefix: the
federation admin page uses it to find the servers deliveries are failing to, as
Mastodon lists its `exhausted_deliveries` keys, and `eunha feeds clear`,
`feeds vacuum` and `cache clear` use it where `tootctl` uses `KEYS` (see
[maintenance commands](./maintenance)). `SSCAN` reads the search index
queues, and is only used when Elasticsearch is enabled.

The hosting provisioner installs the fixed `eunha_compare_delete` function used
for lock release. Tenant users receive `FCALL`, but not `EVAL`, `EVALSHA`,
`SCRIPT` or `FUNCTION`, so a compromised credential cannot submit arbitrary Lua
to the shared event loop. Dedicated Redis remains zero-configuration: eunha
falls back to its existing inline script when the named function is absent.
`INFO` is optional; without it the admin API gives the Redis version as
null. Process-wide memory from `INFO memory` is never exposed when a key
prefix is configured. Set `redis_process_metrics = false` to suppress it for an
otherwise dedicated deployment as well.

ACLs do not isolate CPU, memory, eviction or persistence. A shared pool remains
one performance and failure boundary and needs monitoring, bounded feed
retention, admission controls, and a path for moving heavy tenants to dedicated
Redis.

Feeds, the remembered oEmbed endpoints, and ojak's JSON-LD contexts and inbox
records use `redis_url`; they are bounded cache state. The feeds are Mastodon's
keys and nothing else, so a Mastodon process given the same Redis and prefix
reads and writes the same feeds. eunha once also kept a marker beside each feed
it had built, `feed:home:<id>:populated` and `feed:list:<id>:populated`;
nothing reads those any more, and each is a few bytes, so they can be left, or
removed with
`redis-cli --scan --pattern '<prefix>:feed:*:populated' | xargs redis-cli del`.
Losing one of ojak's costs a refetch, or a redelivered activity processed
again, which processing an activity tolerates; Mastodon keeps no such record
at all. Kept in Redis rather than in each process's memory, a redelivery is
recognised whichever process it reaches. Set
`redis_coordination_url` to route locks, ActivityPub deletion tombstones,
the hosts a Mastodon process queued for an account's
[reach filter](../mastodon/serving.md#account-deletion-reach)
(`account_reach:<id>:to_add`, which eunha reads and empties but never adds
to),
posting idempotency, notification grouping, the count of notification
requests still being unfiltered, async refreshes and their job
batches (see
[Remote replies](./remote-replies.md)) and the batches of posts waiting for
[email subscribers](./email-subscriptions.md) to a separate non-evicting Redis
pool, along with the days each server failed deliveries on,
`exhausted_deliveries:<host>` as Mastodon names them, which mark a server
unavailable once there are seven. If it is absent, both classes use `redis_url`
as they did before this option existed. Both endpoints use the same
`redis_key_prefix` and tenant credentials may differ by embedding them in their
respective URLs. Process-wide memory is omitted from tenant-facing admin
responses whenever a prefix or separate coordination endpoint is configured.
