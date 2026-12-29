What other servers fetch
========================

Eunha serves what Mastodon's ActivityPub controllers serve, at the same
paths, through [ojak]'s federation (*src/api/ap/serving.rs*). A request that
asks for a page rather than ActivityPub goes on to Eunha's own routes. Each
route below is served under both of Mastodon's URI schemes,
`/users/{username}` and `/ap/users/{id}`, unless it says otherwise, and names
what it serves by the scheme the account uses.

[ojak]: https://github.com/eunha-space/ojak


Who may fetch what
------------------

Eunha has no authorized fetch mode (the `no-authorized-fetch` divergence):
every route below serves what is public to an unsigned request. Limited
federation mode stands where Mastodon's authorized fetch mode does: there every
route needs a signed request (`require_account_signature!`), except the
instance actor, `/actor`, whose key a peer has to fetch before it can sign.
In any mode, a request signed by a domain this instance does not federate with
is refused, 403. Whoever signed a request is the reader Mastodon's policies
ask about, in either mode. A post, its activity,
and its replies, likes and shares are served as `StatusPolicy#show?` allows
that reader, by an account that is still there: a public or unlisted one to
anyone its author does not block, by account or by domain; a followers-only
one to a follower; a direct one to an account it
mentions. A quote's stamp is served as its quoted post is. A boost's
activity is its `Announce`, and the boost itself is a `302` to the post it
boosted (`redirect_to_original`). An account's collections
are not there for a signer the account blocks; its featured posts and
hashtags are shown empty to one, as `ActivityPub::CollectionsController` shows
them in authorized fetch mode, and Eunha in any mode.


Account deletion reach
----------------------

Mastodon 5.0 (#40283) sends an account's `Delete` to the servers that know the
account rather than to every server it knows. Followers and enabled relays
always receive it; among the other known inboxes, only the hosts that fetched
the actor do. Each local account made while signed actor fetches are required
gets a row in `account_reach_filters`, and every signed fetch of its actor adds
the signer's preferred inbox host to it before the actor is served.

Eunha reads and writes that row as Mastodon does, so a database moved between
the two keeps every account's history either way. The hosts are kept in Bloom
filters laid out and hashed as the `bloom_fit` gem's: each host is salted with
the row's four-character `salt` (`<salt>:<host>`), the first filter is sized
for 50 hosts at a false-positive rate of 0.01%, and a larger one (100, 350,
1,000, 1,500, then 5,000 hosts) follows each time the last fills. Past the
largest the row is marked `saturated` and its filters dropped, and the
account's `Delete` goes everywhere. `bloom_filter` holds the filters as a
MessagePack array of `[size, hashes, bitmap]`. Mastodon queues a fetcher's
host in Redis (`account_reach:<id>:to_add`) and folds it in later; Eunha adds
it as the actor is served, and folds in whatever a Mastodon process left
queued when the filter is next used (`account-reach-recorded-as-served`).

Only a fetch that had to be signed counts, as upstream's
`AccountReachFilter.record_reach_for` does: while signatures are not required
a fetch deletes the account's filter instead. A server can then learn of the
account from an unsigned fetch that names nobody, so the hosts of the signed
fetches are not all the hosts that know it, and narrowing to them would leave
some of those servers without the `Delete`. Upstream requires signed actor
fetches by default (`authorized_fetch` is `actors`); Eunha serves actors
unsigned (`no-authorized-fetch`), so it requires them, makes filters for new
accounts, and narrows, in limited federation mode alone. On any other instance
an actor fetch deletes the account's filter, and deletion is delivered broadly.

An account with no filter, or one that cannot be read, is deleted broadly; one
whose filter holds nothing is deleted to its followers and relays alone, as
upstream's is, since no other server ever fetched it. Deletion takes the filter
under its lock and deletes it before queueing the `Delete`; a fetch that comes
for the filter as it goes is answered `410 Gone`, so a server the `Delete`
misses is not shown the account. Self-destruct mode narrows each account's
`Delete` by its filter too, as `SelfDestructScheduler` does.

Eunha used to keep its own exact sets of hosts instead, in
`eunha.account_reach`. `eunha migrate` makes each that would still have
narrowed a deletion into the account's filter, in limited federation mode, and
migration 047 drops the table.


How long a cache may keep them
------------------------------

Each response says what it varies by and how long it may be cached, as the
controller that serves it in Mastodon says (`vary_by`, `expires_in`):

 -  A response that asks nothing of caches is `private, no-store`, as
    `ApplicationController#set_cache_control_defaults` makes it, and so is
    any that varies by `Signature` and was fetched with one
    (`CacheConcern#enforce_cache_control!`).
 -  The actor, a post, its activity, followers, following, collections and
    their items vary by `Accept, Accept-Language, Cookie`, and by `Signature`
    in authorized fetch mode. Replies, likes, shares, featured posts and
    hashtags, threads and stamps vary by `Signature` in authorized fetch mode
    alone, and an outbox page whenever it is a page. The instance actor varies
    by nothing.
 -  An actor is kept three minutes, publicly unless it was fetched signed in
    authorized fetch mode; a public or unlisted post three minutes (five
    seconds while its quote is pending), and its activity three minutes,
    publicly only then and in public fetch mode; replies, likes and shares
    not at all; featured posts and hashtags (publicly only unsigned, since a
    signer an account blocks is shown them empty), threads, an outbox and a
    collection item three minutes; an outbox page a minute, publicly only
    unsigned; a paged collection's pages not at all; a collection thirty
    seconds after a change and five minutes otherwise; a stamp thirty seconds;
    the instance actor ten minutes. “Publicly” is in public fetch mode, unless
    it says otherwise.


The actor
---------

An actor document is `ActivityPub::ActorSerializer`'s: besides the profile,
it says `webfinger` (`username@domain`), `featuredTags`, `memorial`,
`showFeatured`, `showMedia` and `showRepliesInMedia`, an `interactionPolicy`
saying who may feature the account in a collection without asking (the
account alone when it is not discoverable, its followers when it is locked,
anyone otherwise), `featuredCollections` at
`/ap/users/{id}/featured_collections` whichever scheme it uses, and
`attributionDomains` when it has any. `published` is the day it was created,
at midnight. Its `tag` has the custom emoji of the profile and the hashtags of
its bio, which `update_credentials` keeps in `accounts_tags` as
`UpdateAccountService#process_hashtags` does. `movedTo` and `alsoKnownAs` are
there only when they say something. Its `@context` is folded as
`ActivityPub::Adapter` folds it: `Emoji`, `Hashtag` and `focalPoint` only
when the document has an emoji, a hashtag or an image (an emoji's icon is
one), and the Multikey
context only when the actor publishes an `assertionMethod`
([integrity proofs](./divergences.md)).

The instance actor, `/actor`, is the same serializer limited to what
`InstanceActorsController` keeps. Its inbox is `/actor/inbox` and its outbox
`/actor/outbox`.

A local custom emoji's `Emoji` tag, in a post or a profile, has the emoji's
own URI, `/emojis/{id}`, and that is served too, as `EmojisController` serves
it: the `Emoji` with its `icon` (the original image, its `mediaType` and
URL), to anyone, signed or not, kept three minutes publicly whatever the
fetch mode.


A post's collections
--------------------

A Note names its `replies`, `likes` and `shares`, its `context`, `conversation`
and `atomUri`, as `ActivityPub::NoteSerializer` does, and each is served:

 -  `…/statuses/{id}/replies`: the author's own public and unlisted replies
    first, sixty to a page from `min_id`, then everyone else's
    (`only_other_accounts`) by accounts that are not suspended. A local reply
    is embedded as its Note, a remote one named. The collection embeds its
    first page, and a page is asked for with `page=true`, as
    `ActivityPub::RepliesController` pages it. Its `partOf` is the username
    route whichever scheme the account uses, as Mastodon's is.
 -  `…/statuses/{id}/likes` and `…/statuses/{id}/shares`: how many liked or
    boosted the post. Mastodon says nothing else. For a public or unlisted
    post Eunha also links to a `first` page (`?page=true`, then
    `&max_id=…`) of the `Like`s and `Announce`s themselves, newest first,
    forty to a page, so that other servers can name who made them. The same
    people are in `favourited_by` and `reblogged_by`, which anyone may ask
    for, so where the API is only for those signed in
    (`disallow_unauthenticated_api_access`, or limited federation mode) the
    collections say only how many. A followers-only boost is not listed. A
    `Like` from another server has no `id`, as its own is not kept.
 -  `…/statuses/{id}/reactions`: the likes that carry an emoji, as FEP-c0e0's
    `emojiReactions`, which the Note names under the same conditions.
 -  `/contexts/{account}-{status}` and its `items`: a thread started here,
    named by the post that started it, which a post that answers nothing
    becomes (`Status#update_conversation`), with its public and unlisted
    posts sixty to a page, each by its URI. A context of two numbers with no
    conversation behind it is a 500, as Mastodon fails on it.


An account's collections
------------------------

 -  `…/followers` and `…/following`: newest follow first, twelve to a page
    at `?page=N`, each page saying how many there are, as
    `FollowerAccountsController` and `FollowingAccountsController` page
    them. An account that hides them shows only the count, and refuses a
    page with a 403.
 -  `…/outbox`: its posts and boosts, newest first, twenty to a page, each as
    the `Create` or `Announce` that posted it, as `AccountStatusesFilter`
    picks them for the signer (its followers-only posts to a follower, and
    any other that mentions the signer). Pages are `?page=true`,
    `?max_id=…&page=true` and `?min_id=…&page=true`, as `OutboxesController`
    writes them, the last being the one up from `min_id=0`.
 -  `…/collections/featured`: its pinned posts, newest pin first, a public or
    unlisted one embedded and any other named.
 -  `…/collections/tags`: the hashtags it features, each linking to its posts
    with the tag, named as it was featured.
 -  `/ap/users/{id}/featured_collections`: its collections, five to a page
    (`?page=`), each page embedding them as FeaturedCollections. A collection
    is at `/ap/users/{id}/collections/{c}` and at `/collections/{c}`, an item
    at `/ap/users/{id}/collection_items/{i}`, and the stamp by which a local
    account consented to being in one at
    `/ap/users/{id}/feature_authorizations/{i}`.

A collection and its items are not served while their owner is suspended
or has asked to be deleted, nor to a signer the owner blocks
(`CollectionPolicy#show?`). The REST API follows the same policy:
`GET /api/v1/collections/:id` is a 403 then, and
`GET /api/v1/accounts/:id/collections` a 404 for a suspended account
(`Account.without_suspended`). Collections are served under `/api/v1` only:
5.0.0-rc.2 dropped the `/api/v1_alpha` routes. The v2 instance states the
local limits under `configuration.collections`: 25 items, a name of 40
characters and a description of 100.

Eunha issues stamps at the `/ap/users/{id}` address, as Mastodon does, and
still answers at `/users/{username}/collections` and
`/users/{username}/feature_authorizations/{i}`, where it named these before;
*divergences.toml* records why.


Featuring accounts
------------------

An account may be featured in a collection only as `AccountPolicy#feature?`
allows: a local one when it is discoverable and either unlocked, followed by
the collection's owner, or the owner itself; a remote one when its
`feature_approval_policy` answers `automatic` or `manual` for the owner (an
account that has said nothing answers `missing`, and is not featured); and
never when either blocks the other. Adding one that may not be featured, or
creating a collection with one, is a 403. Suspension is not among the
conditions, so a suspended account may be added; adding an account that has
asked to be deleted is a 404, as is naming an account that does not exist,
and both are answered before whether the collection is the caller's.

A local collection's activities go to its reach, as
`CollectionRawDistributionWorker` sends them (`CollectionReachFinder`):
everyone its owner reaches (`AccountReachFinder`: followers, the accounts
that reported the owner, those it mentioned, followed or asked to follow in
the last two days, and the enabled relays) and the remote accounts the
collection features or has asked to. That is where a collection's own `Add`
goes when it is created, and its `Update` when it is edited, or marked
sensitive by a moderator, so that its name, description, language,
sensitivity, discoverability or hashtag changed; an edit that changes none
of them sends nothing.

Adding a local account sends the item's `Add` (a `FeaturedItem`) to the
collection's reach. Adding a remote account asks it with a `FeatureRequest`
at its own inbox; when it accepts with an authorization on its own host,
the item is accepted under that authorization and its `Add` sent to the
collection's reach, and when it rejects, the item is rejected. Taking an
item out, or the featured account deleting its authorization, sends the
item's `Remove` to the same reach.

Deleting a collection sends its `Remove` to everyone the owner reaches
(`AccountRawDistributionWorker`), and not, through the collection that is
gone, to the accounts it featured. Mastodon also queues a delivery per
featured account, signed as that account and addressed to the owner's inbox
URL, which a local owner does not have, so none of them is delivered; Eunha
does not queue them. A collection a moderator deletes sends nothing: like
Mastodon, it is destroyed without `DeleteCollectionService`.

A remote collection asking to feature a local account is answered the same
way: when the request comes from the sender's own host, for one of the
sender's own collections, the account is featured if the policy allows it,
told so, and an `Accept` naming its stamp goes to the sender's inbox; if
not, a `Reject`. The item keeps no authorization of its own; the stamp is
named by the item.


Featured hashtags
-----------------

Featuring a hashtag sends an `Add` of it, and no longer featuring it a
`Remove`, to everyone the account reaches (`AccountReachFinder`), with a
Linked Data signature outside limited federation mode, as
`CreateFeaturedTagService` and `RemoveFeaturedTagService` send them. Their
target is the account's featured posts, as Mastodon's is. Featuring one
already featured sends nothing. A featured tag is counted when it is
created: the account's public and unlisted posts with the tag, and when the
latest was posted.


Collections a post links to
---------------------------

A status's `tagged_collections` in the REST API are the collections its
`tagged_objects` name, as `REST::CollectionSerializer` writes them for the
reader: the collection's owner sees its pending items too. Mastodon 4.7.1
never makes one for a local post (`ProcessLinksService` is never called). A
remote post's are the collections its `FeaturedCollection` tags name, ours
or a known account's, fetched when unknown
(`FetchRemoteFeaturedCollectionService`), as its `Create` is processed and
again when it is edited (`update_tagged_objects!`), which drops those it no
longer names. One whose server could not be reached is tried again half a
minute to ten minutes later (`TaggedCollectionResolveWorker`); one whose
server answered with an error is not.

A post's `Note` ends its `tag` with its tagged collections, each written as
`ActivityPub::FeaturedCollectionSerializer` writes it, as
`ActivityPub::NoteSerializer#virtual_tags` does, and its `@context` then
names the terms that serializer brings. Since Mastodon makes none for a
local post, only a local collection is looked for.


Followers synchronization
-------------------------

A followers-only post of an account with fewer than 25,000 followers is
delivered with a `Collection-Synchronization` header (FEP-8fcf), as
`ActivityPub::DistributionWorker` asks `DeliveryWorker` to send it: the
author's followers collection, the digest of its followers on the receiving
server (`Account#remote_followers_hash`: the XOR of each follower URI's
SHA-256), and `/users/{username}/followers_synchronization`, where that
server, and only it, signed, may list them.

A delivery that carries the header the other way, from a remote account
whose followers collection it names, is compared with the digest of the
account's local followers (`local_followers_hash`). When they differ, its
list is fetched (`FollowersSynchronizationWorker`, ten pages at most): a
local account it lists that does not follow it here has its follow request
accepted, or sends the `Undo` of a follow Eunha never knew of; and once the
whole list is read and adds up to the digest, a local account it does not
list stops following it. The header and the digest are ojak's
(`ojak::synchronization`).

Both digests are cached for ten minutes, as Mastodon keeps them in
`Rails.cache`, and each is forgotten as soon as a follow of the account from
that server is made or undone (`Follow#invalidate_hash_cache`), and all of an
account's when another account is merged into it. They are kept in the
instance's Redis under its key prefix, at Mastodon's names,
`followers_hash:<account id>:<scheme>://<host>/` and
`followers_hash:<account id>:local`; Mastodon's own entries are Marshal
dumps under its `cache:` namespace, which Eunha does not write, so the two do
not share them.

Mastodon's `DISABLE_FOLLOWERS_SYNCHRONIZATION=true` is
`disable_followers_synchronization = true` in an instance's `[instance]`
table, since instances sharing a process share its environment: no delivery
carries the header, and one that arrives is not acted on. Like the other
deployment modes ([instances](../operating/instances)), the environment
variable itself is not read.


Pages, feeds and embeds
-----------------------

These are for people and crawlers rather than other servers. They live in
*src/web.rs* and *src/web/*.

 -  **`/@user`, `/@user/:id`, and `/tags/:name`** are the web app, with the
    title, OpenGraph tags, `rel="alternate"` links and `Link` header Mastodon's
    pages carry, and schema.org JSON-LD unless the account asked not to be
    indexed: a `ProfilePage` on a profile, and a `SocialMediaPosting` on a
    post. Its author is the full `Person`, with the posts written and accounts
    followed as `agentInteractionStatistic`; a reply names the post it
    answers as `parentItem`, and a quote the quoted post as `sharedContent`,
    in place of its link card. Images carry their width and height, and a
    video or audio file its description as `name`. A reply whose parent is
    gone leaves `parentItem` out, where Mastodon fails to draw the page.
    The server cannot see the web app's token, so each answers as to a visitor:
    `404`, `403` or `410` where a visitor would get that, with the app still
    loading for a member who may see more. A boost's page redirects to the
    original.
 -  **A remote account's, post's or collection's page**, such as
    `/@user@domain` or `/@user@domain/:id`, is for members. A visitor goes to
    `/redirect/accounts/:id`, `/redirect/statuses/:id` or
    `/redirect/collections/:id`, which says that they are leaving and links the
    original. Mastodon redirects the request itself; here, where the server
    cannot tell a visitor from a member, the page's head names that address in
    `visitors-go-to`, and the web app goes there before it draws anything when
    nobody is signed in. A browser that runs no script is sent by a `refresh`.
    The head also has `noindex` and a `rel="canonical"` link to the original.
    As in Mastodon, this is for an address that is opened: a visitor who
    follows a link within the web app is shown the page, and the API answers
    as before.
 -  **Every page's head** names the PNG icons Mastodon's layout does: a
    `rel="icon"` at 16, 32 and 48 pixels and a `rel="apple-touch-icon"` at
    each Apple size, the uploaded favicon and app icon or else the frontend's
    own `/icons/favicon-<size>x<size>.png` and
    `/icons/apple-touch-icon-<size>x<size>.png`. Unlike Mastodon's, the
    defaults are absolute URLs, and they come first: link preview crawlers
    such as Discord's take the first icon as written and cannot draw SVG. The
    web app's light and dark SVG symbols follow for browsers, and are left
    out once a favicon is uploaded.
 -  **Feeds** are at `/@user.rss`, `/@user/with_replies.rss`,
    `/@user/media.rss`, `/@user/tagged/:tag.rss` and `/tags/:name.rss`
    (`?local=true`). `?limit=` goes up to 200. An account's carries public and
    unlisted posts, without boosts, and a tag's only public ones, unless the
    feed settings keep that tag's posts from visitors. In an account's feed
    every attachment has a `media:thumbnail`, its own thumbnail or else its
    small version; a tag's names only a thumbnail of its own, as Mastodon's
    still does.
 -  **`/@user/:id/embed`** draws a public or unlisted post without the web app,
    for any site to frame. `/api/oembed` names it, with `/embed.js`, which sets
    the frame's height.
 -  **`/media/:id`** sends a local attachment's file, and
    **`/media/:id/player`** plays a video, an animation or an audio file alone,
    for any site to frame. A post's page names the player in `twitter:player`,
    with a `player` card, and in its schema.org `embedUrl`. Both answer only
    for a post a visitor may read.
 -  **`/authorize_interaction?uri=`** is where WebFinger's `subscribe` template
    sends someone following from another server: the web app asks them to sign
    in, looks up what was named, and shows it. **`/share?text=`** opens the
    composer. **`/intent?uri=web+mastodon://…`** sends either link to them, and
    `/authorize_follow` and `/.well-known/proxy` redirect to the first.
 -  **`/remote_interaction_helper`** is the other direction. A visitor who
    is not signed in and follows, boosts, favourites, replies to or votes on
    something here is asked for their own server. The web app frames this
    page, hidden, to look the server up by WebFinger; the page's
    Content-Security-Policy is the only one that lets a page here connect to
    any HTTPS server, and only this origin may frame it. The visitor is sent
    to the template the server names for that intent (FEP-3b86), else its
    `subscribe` template, else its `/authorize_interaction`. Naming this
    server signs them in here instead.
 -  **`/health`** answers `OK` once the process is serving, and asks nothing of
    the database. **`/manifest`** and **`/manifest.json`** describe the
    installable app. **`/robots.txt`** is the crawler rules (see
    [administration](../operating/administration.md#server-settings)).

In limited federation mode the pages say nothing about what they name, and the
feeds and embeds answer `404`. See
[the divergences](./divergences.md) for where these differ from Mastodon's.
