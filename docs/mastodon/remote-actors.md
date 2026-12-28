Remote actors
=============

A remote account's row is written the way Mastodon's
`ActivityPub::ProcessAccountService` writes it, so that a database Eunha has
federated on looks to Mastodon as if Mastodon had. Every path that learns about
a remote actor ends in *src/federation/process\_account.rs*:

 -  the actor document ojak fetches to verify a first activity's signature,
    which creates the account (`key_fetched`);
 -  a key that no longer verifies, fetched again: only the keys are refreshed,
    or the whole account when it was last refreshed a day ago
    (`keypair_refresh_key!`);
 -  an `Update` of the actor, from the actor itself;
 -  a search, a mention, a boost or anything else that names an unknown actor
    (`FetchRemoteActorService`);
 -  a `Move`, which fetches the target again (`FetchRemoteAccountService`);
 -  an `Accept` of the first follow of the account from here, which fetches
    it again on the `pull` queue (`RemoteAccountRefreshWorker`), retried only
    when its server cannot be reached.


Identity
--------

The account is identified by its `id`, its `uri`. Its handle is taken from the
actor's [FEP-2c59] `webfinger` property, or from `preferredUsername` and the
host of its `id`, and is believed only once WebFinger agrees that the handle
names this actor, following one redirect. A document WebFinger disowns is not
stored; neither is an `Update` whose handle changed and cannot be confirmed.
When the handle is confirmed and differs, the account is renamed, and any other
account holding the handle is left with an invalid one (`! {id}`) and fetched
again. Other accounts with the same `uri` are merged into this one
(`AccountMergingWorker`).

The domain is normalised as `TagManager#normalize_domain` does it: lower case,
an international domain in its ASCII form. New accounts are limited per domain
and per request as upstream limits them: no more than ten new subdomains of one
registrable domain a minute, counted in Redis under
`unique_subdomains_for:{domain}`, and no more than 400 new accounts for one
request, under `discovery_per_request:{id}`.

A portable actor ([FEP-ef61]) has no host to ask WebFinger: its proof by the
key its id names vouches for it, and it is reached at its first gateway.

[FEP-2c59]: https://codeberg.org/fediverse/fep/src/branch/main/fep/2c59/fep-2c59.md
[FEP-ef61]: https://codeberg.org/fediverse/fep/src/branch/main/fep/ef61/fep-ef61.md


Columns
-------

| Column                                                      | From                                                                                                                              |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `inbox_url`, `outbox_url`, `followers_url`, `following_url` | the property, the first of several, an embedded object's `id`; `''` unless an `http(s)` URL                                       |
| `shared_inbox_url`                                          | `endpoints.sharedInbox`, or `sharedInbox`                                                                                         |
| `url`                                                       | `url`, preferring a link whose `mimeType` is `text/html`, only on the actor's own host; the `id` otherwise                        |
| `actor_type`                                                | `type`, the first supported one of several                                                                                        |
| `created_at`                                                | `published`, when given                                                                                                           |
| `feature_approval_policy`                                   | `interactionPolicy.canFeature`, as `InteractionPolicyParser` reads it                                                             |
| `display_name`, `note`                                      | `name` and `summary`, cut at 2,048 and 20,480 characters                                                                          |
| `locked`, `discoverable`, `indexable`, `memorial`           | `manuallyApprovesFollowers`, `discoverable`, `indexable`, `memorial`; `false` when absent                                         |
| `show_featured`, `show_media`, `show_media_replies`         | `showFeatured`, `showMedia`, `showRepliesInMedia`, only when present                                                              |
| `fields`                                                    | the `PropertyValue`s of `attachment`, at most 50, with their `name` and `value` as sent; `{}` when there is no `attachment` array |
| `also_known_as`                                             | `alsoKnownAs`, at most 256 ids                                                                                                    |
| `attribution_domains`                                       | the strings among the first 256 of `attributionDomains`                                                                           |
| `featured_collection_url`, `collections_url`                | `featured`, `featuredCollections`                                                                                                 |
| `avatar_remote_url`, `avatar_description`                   | `icon`: an `Image`'s `url`, and its `summary` or `name`, cut at 10,000 characters                                                 |
| `header_remote_url`, `header_description`                   | `image`, likewise                                                                                                                 |
| `account_stats` counts                                      | the `totalItems` of `outbox`, `following` and `followers`                                                                         |
| `hide_collections`                                          | whether `following` or `followers` has no `first` page                                                                            |
| `moved_to_account_id`                                       | `movedTo`, fetched if unknown; its own `id` marks it as moved to itself                                                           |
| `last_webfingered_at`                                       | now, unless only the keys were refreshed                                                                                          |
| `protocol`                                                  | `activitypub`                                                                                                                     |
| `public_key`                                                | `''`: keys live in `keypairs`                                                                                                     |

An account with `hide_collections` has empty follower and following lists here
too, but unlike on Mastodon its profile still names the followers the reader
knows, from the follows this instance holds.

The keys are the `Multikey`s under `assertionMethod` ([FEP-521a]) and the
`publicKey`s, at most ten of each, each fetched when it is not embedded under
the actor's own id. They are stored in `keypairs` by their id, with `type`
`rsa`, `ed25519` or `ml-dsa-44`, and those the actor no longer publishes are
deleted. A `Multikey`'s `expires` is kept in `expires_at` (one that cannot be
read as a time is none), and `revoked`, if present at all, sets `revoked`;
each processing writes both again, so a key the actor stops marking is usable
again. A `publicKey` has neither. An expired or revoked key verifies nothing.
Signatures are checked against a usable RSA key stored under the signature's
key id, then against the legacy `accounts.public_key` of its owner, which
accounts stored before Mastodon 4.7 still carry. When every key changes and the
document did not come signed with a key already held, or the `id` changed,
local followers follow the account again (`RefollowWorker`), and its tombstones
are cleared.

An account suspended by its own server (`suspended: true`) is suspended here,
and unsuspended when the flag goes; one a moderator here suspended keeps that
suspension, and keeps its keys. While suspended, only the protocol attributes
are taken. A domain blocked at the time an account is first seen starts it out
suspended or limited from the time of the block.

A remote account still `ostatus`, the column's default, as one stored before
Mastodon spoke ActivityPub may be, is sent nothing until it is processed
again, as upstream checks `activitypub?` before sending: no `Like`, `Follow`,
`Block`, `Accept`, `Reject` or their `Undo`s to it, no inbox of it among the
followers and others a post or profile reaches (`Account.inboxes`), and it
cannot be followed or mentioned until resolving it again makes it
`activitypub`.

The custom emojis in the profile's `tag` are stored by shortcode and domain,
unless the domain is blocked with `reject_media`. A profile or post shows the
emojis of its author's domain, as `CustomEmoji.from_text` looks them up.

[FEP-521a]: https://codeberg.org/fediverse/fep/src/branch/main/fep/521a/fep-521a.md


After storing
-------------

Every save queues the account for the search index (`update_index`), as the
model's callbacks do, and tells subscribed [FASP](../operating/fasp)s about a
new account, or about a changed one while it is discoverable or when it
stopped being.

Unless only the keys were refreshed or the account is suspended, the workers
upstream queues are queued in the [job queue](../operating/jobs.md), with
their own retries and unique locks:

 -  the posts of `featured` are fetched and become the account's pins, and, when
    the actor has no `featuredTags`, the hashtags there its featured hashtags;
 -  the hashtags of `featuredTags`, at most ten, become its featured hashtags;
 -  the collections of `featuredCollections`, at most 50, are stored;
 -  within ten minutes, the profile fields whose value is a bare link to itself
    are verified against the account's `url`, as a local account's are.

A `Create` or `Update` from an account not refreshed for a week schedules a
refresh some time in the next six hours (`schedule_refresh_if_stale!`). So
does one from an account with no `feature_approval_policy` when another
account on its server has one, which upstream answers from a cache kept for
half an hour (`feature_approval_policy_availability:<domain>`, under the
instance's Redis prefix here) and marks as temporary, to be removed some time
after 4.6. The refresh is `ResolveAccountService`'s: WebFinger is asked about
the account's handle, following one redirect to a handle that names itself, and
the actor its `self` link names is fetched and processed, so an account whose
handle now names another `id` moves to it. An account whose handle was taken
from it is fetched by its `id` instead. A `410 Gone` from WebFinger suspends
the account as its server's doing and queues its deletion, as a `410` to the
actor's own fetch does; any other failure is dropped, except a server that
cannot be reached, which retries the job. The first refresh of an account Eunha
stored before this was written fills in everything above.


Backfill on a first follow
--------------------------

Mastodon reads an outbox only for its `totalItems`, so a remote account that
nobody here followed before shows its pins and nothing else until it posts
again. Eunha reads the account's latest posts from its outbox instead
(*src/federation/backfill.rs*), when someone here follows it and nobody here
did before: when its server's `Accept` turns the first local follow request
into a follow, the moment Mastodon refreshes the account for its first local
follower. A follow that an import, a move or `eunha accounts follow` makes
counts the same.

The backfill is a job on the `pull` queue, queued once per account until it has
run, and retried three times. It reads the outbox and its pages from the
account's host, signed on behalf of a local follower, and stops at
`backfill_posts` items (20 unless set; see
[the instance settings](../operating/instances.md)) or three pages, the outbox
itself included, whichever comes first. A Mastodon outbox serves twenty posts a
page, so reading the latest twenty costs two requests, the outbox and its first
page, and forty three. A page that reaches the limit is the last one fetched.

Of what it reads, only a `Create` by the account itself of a post on the
account's origin is taken. A boost, someone else's post, a post on another
server and an activity named only by its IRI are passed over. A post embedded
in the page is taken as the page has it, with the page's `@context`; one named
by its IRI is fetched, six at a time, as a server that names all of them so
(Hackers' Pub) would otherwise take a round trip for each in turn. Each is
stored as a fetched post is, with these exceptions, so that one follow costs a
handful of requests rather than one for every account and thread its posts
touch:

 -  a mentioned account not known here is left out rather than fetched;
 -  the post it replies to, when not here, is not fetched
    (`ThreadResolveWorker`); and
 -  its replies are not fetched.

Its link's [preview card](../operating/preview-cards.md) is fetched, within a
minute, as for any remote post: a post already here is not stored again, so a
card left out then would be missing until a member opened the post.

Quotes are processed as they are for any fetched post. A post already here is
passed over, so a second backfill fetches the pages and nothing else. A post
older than six hours reaches no feed and notifies no one, as any post fetched
late; one newer reaches the new follower's home feed. Only a follow or a visit
sets a backfill off, never a post one stores, so one cannot lead to another.

A member opening a remote account's profile sets off the same job
(`backfill-on-visit`), whether or not anyone here follows the account. It is the
first page of `GET /api/v1/accounts/:id/statuses` that does, for a signed-in
member, but not for `pinned` or an older page, and not within an hour of the
account's last backfill. While the job runs, the answer carries a
`Mastodon-Async-Refresh` header with the number of posts stored so far, and the
web client adds the posts to the profile as they come.

Older posts are read when a member scrolls down to them. Redis remembers for a
week how far down an account's outbox was read: the ids between which all its
posts are here, and the page to read on from. A listing says the lower one in an
`Eunha-Posts-Complete-To` header, as long as there is more to read: the instance
may have posts from below it, but not all of them. A page with no post from
above it queues the job again, to read on by another `backfill_posts` items or
three pages, whole pages this time, and carries the `Mastodon-Async-Refresh`
header of that read. The web client shows posts from below that id only once
the ones between have been read, or could not be. One account's outbox is read
on at most thirty times an hour. A later visit that meets what was read before
keeps its place.

Measured with `cargo test --test backfill -- --ignored --nocapture measure`
against a fake server serving Mastodon-shaped outboxes of twenty posts a page,
on an Apple Silicon laptop with PostgreSQL 18 in Docker, in a release build,
over fifty accounts each:

| `backfill_posts` | Requests per account | Time per account (median, p95) | Database growth per account |
| ---------------: | -------------------: | -----------------------------: | --------------------------: |
|               20 |                    2 |                 150 ms, 180 ms |                      27 KiB |
|               40 |                    3 |                 245 ms, 285 ms |                      48 KiB |

That is about 1.3 KiB a post, of which the `statuses` row is under 600 bytes,
and about seven milliseconds a post, most of it database round trips.
The fake server answers at once, so a real one adds its latency to each
request. A post with attachments, mentions or tags writes rows for each, and
costs somewhat more.


Differences
-----------

 -  Avatars, headers and custom emojis are shown from where the remote server
    keeps them, never downloaded: the operator chose not to cache remote
    media. When an image's URL changes, the copy a
    Mastodon sharing the database made of the old one is forgotten, so that it
    downloads the new one.
 -  An RSA key published as a `Multikey` is not read.
 -  Hashtags are compared in lower case without the Unicode compatibility
    folding `HashtagNormalizer` applies.
 -  A remote account's latest posts are read from its outbox when someone here
    follows it first (`backfill-on-first-follow`) or a member opens its profile
    (`backfill-on-visit`); Mastodon reads none.
