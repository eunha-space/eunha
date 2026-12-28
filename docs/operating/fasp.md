Auxiliary service providers
===========================

A Fediverse Auxiliary Service Provider (FASP) is a service a server hands work
to that it cannot do well alone: finding accounts it has never heard of,
recommending whom to follow, noticing what is trending. Mastodon talks to
them as an experimental feature, and Eunha ports that implementation — its
tables, its endpoints, its wire formats and its signatures — so that a
provider written against Mastodon works against Eunha unchanged. The protocol
is specified in the [FASP specifications]; where the two disagree, Eunha
follows Mastodon's code.

[FASP specifications]: https://github.com/mastodon/fediverse_auxiliary_service_provider_specifications


Turning it on
-------------

Mastodon reads `EXPERIMENTAL_FEATURES=fasp` from its environment. Instances
sharing a process share an environment, so Eunha reads the list from each
instance's `[instance]` table, and a `SIGHUP` reload picks up a change:

~~~~ toml
[instance]
domain = "garden.eunha.space"
experimental_features = ["fasp"]
~~~~

While it is off, `/api/fasp/` and `/api/v1/admin/fasp/` answer 404, nothing
is announced, and no provider is asked anything.


Registering a provider
----------------------

A provider registers itself: it is given the instance's address, and posts its
name, base URL, its own identifier for the server and its Ed25519 public key to
`POST /api/fasp/registration`. Eunha records it unconfirmed with a new Ed25519
key pair of its own, and answers with the provider's id here, its public key,
and the page that finishes the registration,
`https://<domain>/admin/fasp/providers/<id>/registration/new`.

That page, under *FASP* in the web client's admin, shows the provider's name and
the SHA-256 fingerprint of the key it sent. An administrator who started the
registration compares both with what the provider shows, then confirms or
rejects it. Confirming asks the provider's `/provider_info` for its privacy
policy, capabilities, sign-in URL, contact address and fediverse account, and
records them; nothing is saved if the provider cannot be asked.

The provider's edit page then lists its capabilities. Saving them activates
each one ticked and deactivates each one not, with a `POST` or `DELETE` to the
provider's `/capabilities/<id>/<major version>/activation`, for those that
changed. A provider whose sign-in URL is known gets a link to it; one with the
`callback` capability enabled gets a debug call button, which asks it to call
back, and the callbacks it makes are listed under *Debug callbacks*.

The pages read `/api/v1/admin/fasp/providers` (`GET`, and `GET`, `PUT` and
`DELETE` on `providers/:id`), `providers/:id/registration` and
`providers/:id/debug_calls` (`POST`), and `debug/callbacks` with
`DELETE debug/callbacks/:id`. Every one needs `manage_federation`, which is what
Mastodon's FASP pages ask for, and none writes an audit log entry, as theirs do
not. Deleting a provider deletes its subscriptions, backfill requests and debug
callbacks with it.


Declaring a provider in the configuration
-----------------------------------------

A provider can also be named in the instance's configuration, so that no
administrator has to register it. A hosting service does this for a discovery
provider it runs for the instances it hosts:

~~~~ toml
[instance]
experimental_features = ["fasp"]

[[instance.fasp.providers]]
base_url = "https://discovery.example"
name = "Example discovery"
capabilities = ["account_search", "post_search", "post_responses", "follow_recommendation", "data_sharing"]
~~~~

`name` is what the admin pages show; without it, the host of `base_url` is
shown. `capabilities` names the ones to turn on; without it, every one the
provider offers is turned on.

Each time the instance starts with `fasp` on, and so after a `SIGHUP` that
changed its configuration, a job on the `fasp` queue brings the providers in
line with it:

 -  It registers with a declared provider it has not registered with yet, the
    way Mastodon does after 5.0.4 (`Fasp::EnableProviderService`). It makes an
    Ed25519 key pair and posts to the provider's `/registration` its API's base
    URL (`https://<domain>/api/fasp`), the id it will know the provider by
    (`faspId`) and its public key. The post is signed with the instance actor's
    key (RFC 9421, `keyid` `https://<domain>/actor#main-key`), so the provider
    can tell which instance is asking. A `201` carrying the provider's
    `serverId` and `publicKey` saves the provider. A `403` means the provider
    wants an administrator to register by hand, which is logged with the
    `manualRegistration` page it names, and nothing is saved.
 -  It confirms each declared provider by reading its `/provider_info` again,
    and turns on the capabilities the configuration names and off the others,
    telling the provider of each change.
 -  It deletes a provider it declared that the configuration no longer names,
    with its subscriptions and backfill requests.

A provider that cannot be reached is tried again on Sidekiq's schedule, up to
twelve times. A provider an administrator registered is never changed this
way, even if the configuration declares its base URL; the instance keeps the
declared ones in `eunha.fasp_declared_providers`. The admin pages list declared
providers with the others, and a change made there lasts until the instance
next starts.


Signatures
----------

Each side signs what it sends the other with the Ed25519 keys exchanged at
registration, using HTTP Message Signatures ([RFC 9421]) as Mastodon makes
them with Linzer:

 -  A request covers `@method`, `@target-uri` and `content-digest`, and every
    request carries a `Content-Digest` (RFC 9530), an empty body's included.
    Eunha's requests are keyed by the identifier the provider gave; a
    provider's are keyed by its id here, must be no more than five minutes old,
    and must come from a confirmed provider.
 -  An answer covers `@status` and `content-digest`, without a `keyid`. Eunha
    signs each answer its provider API gives — refusals excepted, as Rails skips
    the signing for those — and refuses an answer from a provider whose
    `Content-Digest` is missing or not exactly its body's, or whose signature
    does not verify.

A request that fails to authenticate is answered with a bare 401. The answers
are served outside the compression layer, since a compressed body would no
longer match its digest.

Requests to providers go out through the SSRF-guarded client federation uses,
so a provider on a private address is reached only inside
`allowed_private_networks`, which names networks or single addresses as
Mastodon's `ALLOWED_PRIVATE_ADDRESSES` does. A request that cannot connect
counts against the provider's host at the resolution of minutes, as Mastodon's
`DeliveryFailureTracker` does for providers: failures in five different minutes
mark the host unavailable in `unavailable_domains`, which also stops federation
deliveries to it, and any answered request clears them. An unavailable provider
is skipped until an hour after its last failure.

[RFC 9421]: https://www.rfc-editor.org/rfc/rfc9421.html


Sharing data
------------

With the data sharing capability, a provider subscribes to events with
`POST /api/fasp/data_sharing/v0/event_subscriptions` — a `category` of
`account` or `content`, a `subscriptionType` of `lifecycle` or `trends`, a
`maxBatchSize`, and for trends a `threshold` whose `timeframe` (minutes),
`shares`, `likes` and `replies` default to 15, 3, 3 and 3 — and withdraws one
with `DELETE …/event_subscriptions/:id`. Eunha then posts announcements to the
provider's `/data_sharing/v0/announcements`:

 -  a status is announced as `new`, `update` and `delete` when it is public and
    its author is indexable, boosts included;
 -  an account is announced as `new`, `update` and `delete` while it is
    discoverable, and as `update` when a change turned discoverability off;
 -  a status is announced as `trending` when a favourite, boost or reply brings
    what it has had within the subscription's timeframe to its threshold, and
    it is public and its author indexable.

The hooks sit where Eunha creates, edits and deletes statuses — posting,
scheduled posts, boosts, and what arrives over federation — where it favourites
them, and where it creates accounts, updates a profile and deletes an account.
As in Mastodon, remote accounts and their posts qualify as local ones do: Eunha
keeps the `discoverable` and `indexable` flags a remote actor publishes, and
announces the remote accounts it stores or refreshes and the posts that arrive
from them, so a provider learns of what the instance hears from the rest of the
fediverse.

A provider asks for what already exists with
`POST /api/fasp/data_sharing/v0/backfill_requests`, naming a category and a
`maxCount` (100 when not given). Eunha announces the newest batch at once —
discoverable accounts other than the instance actor, or public statuses that are
not boosts by indexable accounts — saying whether more are left, and announces
each next one when the provider posts to
`…/backfill_requests/:id/continuation`. The last batch marks the request
fulfilled.

A provider with `post_responses` enabled is told of those accounts' public
boosts as well, among the statuses, since it says who boosted a post. Mastodon
leaves boosts out for every provider, and so does Eunha for the others. A
declared provider has `data_sharing` enabled after its other capabilities, so
that its first backfill has the boosts in it.


Searches and recommendations
----------------------------

With `account_search` enabled, every search through `/api/v2/search` answers
with a `Mastodon-Async-Refresh` header the client can poll at
`/api/v1_alpha/async_refreshes/:id`, keyed by the query as sent, as upstream's
`handle_fasp_requests` does. A follow-up request carrying
`Mastodon-Async-Refresh-Id`, or a search already running for the same query,
gets none. When the search goes on to search accounts (it has no `type` or
`type=accounts`, and is not resolving a URL), each such provider's
`/account_search/v0/search` is also asked for up to ten matches, with the query
trimmed and stripped of a leading `@`. The accounts it names that the instance
does not know are fetched in the background, for the next search to find, and
counted in the refresh keyed by that stripped query, which is finished at the
end. As upstream, a search for posts or hashtags, or for `@name`, leaves the
refresh its header names running until it expires a day later, unless a
provider searches posts, as below.

The web client's search page sends its people, hashtag and post searches side
by side. Only the people search may start the refresh: the others carry
`Mastodon-Async-Refresh-Id`, so that whichever arrives first, it is the account
search that asks the providers. While signed in, the page then shows
*Searching other servers too* and asks after the refresh as often as its
header says, for up to 30 seconds. When it finishes having fetched accounts, the
page searches for people again, naming the refresh so the providers are not
asked twice, and adds the accounts it finds. A search for `@name` is not
followed up, as its refresh never finishes.

With `post_search` enabled, which is a capability of Eunha's own and not in the
specifications, a signed-in member's search for posts asks each such provider's
`/post_search/v0/search` for up to twenty posts that say the query. Those it
names that the instance neither has nor had and deleted are fetched from their
own servers in the background, five at a time, and kept as any fetched post is.
The search itself still finds only what the instance has, with the member's
blocks and mutes applied, so the next one finds them. A post whose author is
not `indexable` is never found this way.

A first page of `type=statuses`, without `account_id`, `min_id` or `max_id`,
answers with a `Mastodon-Async-Refresh` header for the post search, which counts
the posts as they arrive. A search without a `type` asks too, but its one header
is the account search's. The web client sends its post search with
`Mastodon-Async-Refresh-Id: posts`, which may start the post search's refresh
and never the account search's. The page then shows *Searching for posts on
other servers* and adds the posts as they come. With Elasticsearch, a fetched
post is found only once it is indexed, which takes a minute or so.

With `post_responses` enabled, which is another capability of Eunha's own, the
walk that starts when a signed-in member
[opens a remote thread](./remote-replies.md#when-a-thread-is-opened) also asks
each such provider what other servers have heard of:
`/post_responses/v0/replies` for the replies to the post and the replies to
those, up to 500, and `/post_responses/v0/reposts` for up to 80 boosts of it.
The provider so learns the URI of a public or unlisted post that somebody on
the instance opened, but not who did.

 -  A reply the instance neither has nor had and deleted is fetched from its own
    server like those the walk finds.
 -  A boost is fetched from the booster's server too, and is believed only if
    that server shows a public `Announce` of the post by one of its own
    accounts. The booster then appears in the post's **Reposts** list and
    nowhere else, as
    [those the post's server lists](./remote-replies.md#who-liked-and-boosted-a-post)
    do. One listed already is not fetched again. A boost no provider names any
    more goes from the list when all of them have answered.

Only replies and boosts by authors who are `indexable` are known this way, and
never likes or reactions, which no server announces.

With `follow_recommendation` enabled, `GET /api/v2/suggestions` asks each such
provider's `/follow_recommendation/v0/accounts` whom the account might follow,
in the same way. Each account it names that the instance did not know is
fetched and kept as a recommendation in `fasp_follow_recommendations`, and is
suggested with the source `fasp` from then on, unless a moderator suppressed
it, or it is remote and the `local_suggestions_only` setting is on (see
[follow recommendations](./administration#follow-recommendations)).
Recommendations are forgotten after a day.


Background work
---------------

Each of these is a job on the `fasp` queue of the
[job queue](./jobs.md), as in Mastodon, retried on Sidekiq's schedule as often
as Mastodon's worker allows: five times for announcements and backfills, never
for searches, recommendations and posts' responses. A provider is only called
while it is confirmed and available, and a request that cannot reach it is
retried only while it stays available.
