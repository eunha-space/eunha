Eunha
=====

Mastodon-compatible fediverse server written in Rust, with features and
behaviour of its own. Eunha aims for 100% Mastodon database
schema compatibility, so that it can be a drop-in replacement on top of an
existing Mastodon database. It tracks the latest Mastodon release; behavioural
differences are allowed, but each one is either a bug or a recorded decision.

The documentation is in *docs/*, a VitePress site published at
<https://eunha.social/docs/>. Read the page for the area you are working in
before changing it, and update it in the same commit when behaviour changes.


Rules
-----

 -  All Mastodon tables go in the `public` schema; tables only Eunha needs go
    in the `eunha` schema.
 -  Use mise for all tasks. See *mise.toml*.
 -  Use the [shadcn/ui] CLI when adding frontend components. Don't hand-roll
    components.
 -  For all federation work, use [ojak], and extend it when necessary.
 -  Start tasks with `tenants::spawn` and `tenants::spawn_blocking`, never
    `tokio::spawn` or `spawn_blocking` directly, so the task keeps its
    `tenant{domain=…}` span. *clippy.toml* enforces this.
 -  Every Redis key Eunha owns goes through the configured key prefix. A new
    Redis command must be added to the ACL list in
    *docs/operating/redis.md*, because tenant users are granted only those.
 -  *src/api/* holds request handlers only. Code outside it and *src/web/* never
    names `api::mastodon`, which `cargo test` checks; see *Where code goes* in
    *docs/contributing/index.md*.
 -  The name is Eunha in prose and in what people see, and `eunha` where it is
    an identifier: the command, the crate, the schema, API paths and domains.
 -  Migrations are applied by `eunha migrate`, never by starting the server.
 -  A deliberate difference from Mastodon gets an entry in *divergences.toml*,
    which `cargo test` checks, where the same API request, the same activity
    from another server or the same imported database comes out differently.
    The web client's look and words and how the server is run need none, and
    what the API only has more of is a line under `additions` there.
 -  Every file under *src/* names the Mastodon files it implements in a
    `//! Mastodon:` line, or says `//! Mastodon: none`; `cargo test` checks
    the paths against the tracked release.
 -  Run `mise run fmt:check` before committing. It covers Rust and every
    Markdown file, *docs/* included.
 -  Browser tests (*frontend/e2e/*) never check exact pixels: where a thing
    sits, how large it is, how far it is from another, or that two line up.
    They break on changes nobody would notice. Test what breaks for a reader:
    something missing, hidden, covered, off screen or out of order, or a
    scroll position lost.
 -  Run `mise run docs:build` after editing *docs/*; it fails on dead links.
 -  Native clients mirror the “Protect your posts” setting
    (*frontend/src/components/protected-settings.tsx*): its wording in every
    language, the differences that are ticked before it is turned on or off,
    and what it does. Change any of these and the native clients have to
    change with it, so say so in the commit message.

[shadcn/ui]: https://ui.shadcn.com
[ojak]: https://github.com/eunha-space/ojak


Where things are documented
---------------------------

Running an instance:

 -  *docs/operating/first-account.md*: `eunha accounts create`.
 -  *docs/operating/migrations.md*: `eunha migrate`, the startup check, and
    `eunha rehearse-migration`.
 -  *docs/operating/importing.md*: `eunha import-mastodon` and
    `eunha import-media`, and what each of them refuses.
 -  *docs/operating/redis.md*: key prefixes, ACLs, the coordination pool.
 -  *docs/operating/instances.md*: several instances in one process, the
    tenants directory, admission limits, `SIGHUP` reload, handles on another
    domain (`web_domain`), host aliases, and shared media buckets.
 -  *docs/operating/jobs.md*: the job queue, its workers, retries, unique
    locks and the dead set.
 -  *docs/operating/invites.md*: the everyone role and handing out invites.
 -  *docs/operating/moderation.md*: permissions, account actions and strikes,
    the audit log, reports, and moderation subscriptions.
 -  *docs/operating/rate-limits.md*: the `Rack::Attack` throttles and the
    `RateLimiter` families, their Redis keys and headers, and turning them
    off.
 -  *docs/operating/search.md*: search with and without Elasticsearch, the
    `[instance.elasticsearch]` settings, indexing, and `eunha search deploy`.
 -  *docs/operating/administration.md*: the server settings and what they
    drive, content retention, server health, and the rest of the server
    administration.
 -  *docs/operating/maintenance.md*: `eunha feeds`, `cache`, `statuses remove`,
    `media` and `preview_cards remove`, `tootctl`'s clean-ups.
 -  *docs/operating/maintenance-commands.md*: the rest of `tootctl` —
    `eunha accounts` beyond create and modify, `eunha domains`, `eunha emoji`
    and `eunha maintenance fix-duplicates`.
 -  *docs/operating/email-subscriptions.md*: email subscriptions, their
    switches, distribution, and the admin API.
 -  *docs/operating/account-moves.md*: aliases, moving an account, redirects,
    and inbound `Move`s.
 -  *docs/operating/import-export.md*: a member's CSV exports, data imports
    and their queue, and the archive takeout (not `eunha import-mastodon`).
 -  *docs/operating/preview-cards.md*: link preview cards, how they are
    fetched, their images and authors.
 -  *docs/operating/media.md*: avatars and headers, and media uploads: what
    they take, how they are processed, and where their files are kept.
 -  *docs/operating/reactions.md*: emoji reactions to posts, which are
    favourites with an emoji, how they federate, and Pleroma's API for them.
 -  *docs/operating/ads.md*: timeline ads and sidebar ads in the web client,
    what is counted, and the ads API.
 -  *docs/operating/long-posts.md*: how much of a post's text the web client
    draws before **Read more**, everywhere a post appears.
 -  *docs/operating/drafts.md*: posts saved to finish later, and their API.
 -  *docs/operating/keyboard-shortcuts.md*: the web client's keyboard
    shortcuts, X's rather than Mastodon's.
 -  *docs/operating/app-web-views.md*: what an app that shows the web client
    in a web view can say to it.
 -  *docs/operating/remote-replies.md*: fetching remote threads' replies,
    and async refreshes (`Mastodon-Async-Refresh`).
 -  *docs/operating/terms-of-service.md*: terms of service versions, their
    admin API and notification, and the privacy policy.
 -  *docs/operating/accounts.md*: two-factor authentication and security
    keys, the sign-in steps after the password, sessions, and the applications a
    member makes for bots (Settings → Development).
 -  *docs/operating/single-sign-on.md*: OpenID Connect sign-in
    (`[instance.oidc]`, Mastodon's `OIDC_*`), Google, Apple and other
    providers beside it, the accounts they make and link, and renames by
    `username_claim`.
 -  *docs/operating/translation.md*: DeepL, LibreTranslate and Claude, and what
    `POST /api/v1/statuses/:id/translate` translates.
 -  *docs/operating/update-notices.md*: the optional update check.
 -  *docs/operating/self-destruct.md*: `eunha self-destruct` and the
    `self_destruct` setting, Mastodon's `SELF_DESTRUCT` mode.
 -  *docs/operating/error-reporting.md*: `eunha_errors_total`, `--sentry-dsn`,
    and the encryption key check at start and in `eunha migrate`.
 -  *docs/operating/hosted.md*: `hosted = true`, what an instance a
    hosting service runs hides from its administrators, and the host's About
    page credit (`[instance.hosting_provider]`).
 -  *docs/operating/fasp.md*: Fediverse Auxiliary Service Providers, behind
    `experimental_features = ["fasp"]`.

Tracking Mastodon:

 -  *docs/mastodon/tracking.md*: `mastodon.toml`, `eunha-schema`, the schema
    check, the `//! Mastodon:` counterpart headers and `mastodon:changes`, and
    the steps for adopting a new Mastodon release.
 -  *docs/mastodon/signing-keys.md* and *docs/mastodon/http-signatures.md*.
 -  *docs/mastodon/streaming.md*: the streaming API, its channels, and what
    is filtered for each connection.
 -  *docs/mastodon/remote-actors.md*: how a remote actor's document becomes
    its account row (`ProcessAccountService`).
 -  *docs/mastodon/serving.md*: what other servers fetch: the actor, a
    post's replies, likes, shares and thread, an account's featured posts,
    hashtags and collections, featured hashtag federation, caching, followers
    synchronization (FEP-8fcf), and the public pages, RSS feeds and embeds.
 -  *docs/mastodon/quotes.md*: a quote's states, the consent handshake,
    verifying stamps, and revoking.
 -  *docs/mastodon/statuses.md*: posting and editing, a post's edit history
    and mentions, polls and votes, and a thread's context.
 -  *docs/mastodon/inbound-statuses.md*: an inbound status's audience,
    silent mentions and limited visibility, conversations, and what a
    `Delete` or `Undo` may take back.
 -  *docs/mastodon/entity-parity.md*, *docs/mastodon/differential-testing.md*
    and *docs/mastodon/federation-testing.md*: the harnesses that compare
    Eunha with upstream, and the environment traps that fake failures.
 -  *docs/mastodon/divergences.md*: how *divergences.toml* works.
 -  *docs/mastodon/5.0.4.md*: what the tracked release changed, and
    what is not in Eunha yet.

Design records and handoff notes:

 -  *docs/design/protocol.md*: the ActivityPub extension Eunha designs.
 -  The [hosted tenancy plan] is in Eunha Space.
 -  *docs/design/benchmarking.md*: measurements.
 -  *docs/contributing/next.md*: where to pick the work up.

[hosted tenancy plan]: https://github.com/eunha-space/space/blob/main/docs/multitenancy.md
