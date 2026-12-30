Moderation
==========

Moderation follows Mastodon's admin API: the same endpoints, the same
permission checks, and the same rows written to the same tables. A database
moderated from Eunha reads the same in Mastodon's admin interface, and the
other way round. Eunha's web client has a moderation section under `/admin`
built on that API. What Mastodon offers only in its own server-rendered admin
pages, Eunha serves over REST endpoints of its own, at the paths Mastodon's
admin API would use; see [the moderation tools](#the-moderation-tools) below.

In the web client, a profile has a shield button beside its handle that opens
the account's moderation page, for a role with `manage_users`. A suspended
account's profile, which shows nothing else, has the button too. The Accounts
page's username filter takes the start of a username, or a whole handle such as
`@alice@community.example`, which finds that account alone.

The same role finds **Limit or suspend…** in a profile's **⋯** menu, which opens
the form of [account actions](#account-actions) over the profile, and **Undo
limit** on a limited one. A role with `manage_reports` finds **Delete as
moderator** in the **⋯** menu of anyone else's post, and **Mark as sensitive for
everyone** if the post has media or a link preview. Each asks first, and is
[acting on a report](#acting-on-what-a-report-cites) that is made for that post
alone and resolved with it, so it leaves the same strike and audit log entries.
The author is told only if **Notify the user by email** is ticked. If the action
is refused, as it is when the author's role is not below the moderator's, the
post stays as it was and the report is closed.

**Mute @name for everyone** in the **⋯** menu of anyone else's post, in the
timeline of other servers' posts and everywhere else, is for a role with
`manage_users`. It *limits* the account, as an
[account action](#account-actions) does: only those who follow it still see its
posts, a strike is recorded, and the open reports against it are closed. No
email is sent. It asks first, and the message that follows undoes it, as **Undo
limit** in the profile's menu does later.

**Suspend @name…**, in the same menu and for the same role, is there when the
author is a member of this instance. The member can no longer use the account,
and their profile and posts are hidden from everyone. It asks first, and the
member is emailed only if **Notify the user by email** is ticked. The message
that follows undoes it, as lifting the suspension from the account's moderation
page does within thirty days, before the data is erased. An account of another
server is suspended with **Limit or suspend…** in its profile's menu.

In these menus, what only a moderator may do comes under a **Moderation**
heading, apart from what anyone may do for themselves, such as muting or
blocking the account.

An account can be recommended to everyone, or kept out of everyone's follow
recommendations, from its profile's menu, and kept out from the list that
recommends it; see
[follow recommendations](./administration#follow-recommendations).


Who may do what
---------------

Each endpoint asks for the permission its Mastodon policy asks for, judged by
the role's `computed_permissions` (see [invites](./invites) for how the
everyone role and `administrator` feed into that). A disabled user has no
permissions at all. Some examples:

| Permission           | Bit       | What it opens                                  |
| -------------------- | --------- | ---------------------------------------------- |
| `view_audit_log`     | `1 << 2`  | the audit log                                  |
| `manage_reports`     | `1 << 4`  | reports, notes, and acting from reports        |
| `manage_federation`  | `1 << 5`  | domain blocks and allows                       |
| `manage_settings`    | `1 << 6`  | warning presets                                |
| `manage_blocks`      | `1 << 7`  | IP, email, canonical email and username blocks |
| `manage_taxonomies`  | `1 << 8`  | hashtags and trends review                     |
| `manage_appeals`     | `1 << 9`  | appeals against strikes                        |
| `manage_users`       | `1 << 10` | accounts: approving, enabling, lifting limits  |
| `manage_roles`       | `1 << 17` | changing a user's role                         |
| `manage_user_access` | `1 << 18` | passwords, 2FA, email addresses                |
| `delete_user_data`   | `1 << 19` | erasing a suspended account's data now         |

A role position decides nothing by itself. What a role may do comes from its
permission bits alone. Acting against an account (warning it, limiting it,
suspending it, freezing its login) also needs the actor's role to be
positioned above the target's role. So a moderator cannot act on an admin, or
on itself. A token needs the `admin:read` or `admin:write` scope as well, or
the narrower `admin:read:accounts` and similar scopes.


Account actions
---------------

`POST /api/v1/admin/accounts/:id/action` does what Mastodon's
`Admin::AccountAction` does. It takes a `type`: `none` (a warning),
`disable`, `sensitive`, `silence` or `suspend`. Optional fields are a
`report_id`, a `warning_preset_id`, a `text`, and `send_email_notification`,
and, as Mastodon's admin form has them but not its API, `include_statuses` and
`include_rule_violations`, both true unless given. Each action:

 -  records a strike in `account_warnings`, citing the report's posts unless
    `include_statuses` is false;
 -  writes an `admin_action_logs` entry for the action, and one for each
    report it resolves;
 -  resolves the report it came from, if it is a warning, and otherwise every
    open report about the account;
 -  for a local account, sends a `moderation_warning` notification, and an
    email unless `send_email_notification` is false.

The web client's form leaves **Notify the user by email** unchecked, so it
sends `send_email_notification: false` unless the moderator ticks it; the API
still mails by default (`moderation-email-opt-in` in the divergences).

The email gives the strike's text, and, when the strike came from a report
that is not `other`, its category as the reason, with the rules it cites if
it is a `violation`. With `include_rule_violations` false the reason and the
rules are left out; the strike keeps the choice
(`account_warnings.include_rule_violations`). Neither the strike's REST
entity nor the account's strike page shows it, as in Mastodon.

The web client's action dialog is Mastodon 5.0's one moderation action form.
Opened from a report it also offers deleting the reported posts or marking
them sensitive (below), and, for a local account, whether the strike cites
the reported posts and, for a report of broken rules, whether the email names
them. Turning the email off hides the preset and text and leaves the posts
out of the strike, as Mastodon's form does. A checkbox the dialog does not
show is sent as true, where Mastodon's form leaves it unset and so false
(`account-action-form-options`).

Every action, a plain warning and `disable` included, needs a role that may
manage users or reports and is positioned above the account's, because the
strike does (`AccountPolicy#warn?`, which Mastodon 4.7.3 began asking). An
action refused for it leaves nothing done.

`disable` freezes the login (`users.disabled`) and leaves the account
visible; `POST …/enable` undoes it. `suspend` hides the account and records
a deletion request. Thirty days later the data is erased, unless
`POST …/unsuspend` came first; `DELETE /api/v1/admin/accounts/:id` erases it
at once, for a role with `delete_user_data`, and is logged as having
“deleted account data”. Either way the account stays suspended, with the
suspension now its own, rather than being marked as deleted by its owner. The
posts of open reports about it are kept for the moderators but taken down.
Only a suspension made on this instance can be lifted here. Suspending an
account also does the following:

 -  for a local account, sends the new state of the actor to every server
    that knows the account;
 -  for a remote account, makes it stop following local accounts. This cannot
    be undone.

A remote server marking one of its own actors `suspended` suspends it here
too, with a remote origin, and lifting it there lifts it here.

Eunha used to serve `/silence`, `/suspend` and `/sensitive` routes of its
own. They are gone: Mastodon has no such routes, and clients use the action
endpoint.

A deleted local account can still be inspected in the admin account page.
When its user record is gone, the API returns `null` for its IP history and
sign-in state. The page omits the IP history and sign-in controls, and does
not treat the account as a pending sign-up. The account list dims unavailable
accounts as Mastodon does. Account status badges show `Deleted` for an
unavailable account that is not suspended, including a local account with no
user record; suspension takes precedence.


What a held-back login can still do
-----------------------------------

A token keeps working whatever happens to its user, as in Mastodon; what
changes is what it may be used for.

 -  A suspended or deleting account's token is refused on every API
    endpoint with 403 `Your login is currently disabled`, even one that
    needs no token. Lifting the suspension restores it without a new
    sign-in.
 -  Where Mastodon's controllers run `require_user!`, which is most
    endpoints that act or read on the user's behalf (posting, following,
    the home timeline, notifications, settings), a user who is not fully
    functional gets a 403 that says why:
     -  `Your login is missing a confirmed e-mail address`;
     -  `Your login is currently pending approval`;
     -  `Your login is currently disabled`, for a disabled login, a
        memorial, a moved account, or a role requiring two-factor
        authentication the user has not set up.
 -  Reading public posts, profiles and threads needs no such check, so a
    disabled user's token still reads them.
 -  An application's own token, with no user, gets 422
    `This method requires an authenticated user` where a user is needed.
 -  The streaming API refuses a disabled user's token outright.

A moved account may still undo its redirect and manage its aliases; see
[account moves](./account-moves).


Who may read the public feeds
-----------------------------

The `local_live_feed_access` and `remote_live_feed_access` settings govern
the public timeline, and `local_topic_feed_access` and
`remote_topic_feed_access` the hashtag and link timelines. Each is
`public`, `authenticated` (functional users only) or `disabled` (users whose
role may `view_feeds` only). A feed that is not `public` asks for a
functional user as above; one the viewer may not see is left out, so asking
for both local and remote posts returns only the half the viewer may read.
All four default to `public` as in Mastodon, except
`remote_live_feed_access`, which defaults to `authenticated`: the federated
timeline is for the signed in until an administrator opens it.
`/api/v2/instance` reports the settings under `timelines_access`.

The link timeline answers only for a link that is trending and allowed,
and shows only posts by discoverable accounts.


Domain blocks
-------------

An admin domain block covers the domain and its subdomains. When it is
created or changed, it applies to the accounts already known from them, as
Mastodon's `BlockDomainService` does:

 -  *silence* limits each account, as an account action would;
 -  *suspend* suspends each account not already suspended or awaiting
    deletion, and purges its data. It records the follows this cuts, and
    tells each local account that followed anyone there with a
    `severed_relationships` notification. One that lost only followers is not
    told, unlike in Mastodon, and neither is a member who blocks a domain
    themself and followed nobody there. A block that purges no account
    records no severance;
 -  *noop* changes nothing about the accounts, but can still carry
    `reject_media` and `reject_reports`.

An account first seen from a blocked domain starts out limited or suspended.
Changing a block's severity lifts what the old severity did, and removing the
block lifts all of it. A suspend block also stops traffic both ways.
`reject_media` forgets the domain's cached media and custom emoji, and
`reject_reports` drops reports from the domain.

Creating a block for a domain that already has one, or one that is weaker
than a block on a parent domain, fails with a 422. The response carries the
existing block.

The **Domain blocks** page says where each block came from: the moderation
subscription, or the moderator who made it, by the audit log. A block from
a subscription whose severity a moderator changed still names the subscription.
A block the audit log does not know, such as one written straight to the
database, has an unknown source. The page asks for this with
`with_origins=true`, which adds `moderation_subscription` and `created_by` to
`GET /api/v1/admin/domain_blocks`; without it the response is Mastodon's.

`/api/v1/instance/domain_blocks` follows the `show_domain_blocks` and
`show_domain_blocks_rationale` site settings, which live in Mastodon's
`settings` table. Both default to `disabled`, so the list is a 404 until an
administrator sets them. Setting them to `users` shows the list to signed-in
users, and `all` shows it to everyone. Both are on the about page of the
[server settings](./administration#server-settings).

Blocks created before this behaviour existed were never applied to accounts
already known. Once their severity is right (see
[migrations](./migrations#domain-blocks-written-before-migration-015)),
saving each one again with a `PATCH` applies it.

A suspended domain is one this instance does not federate with, which is what
Mastodon's `domain_not_allowed?` asks: its deliveries are dropped and its
signatures refused before any key is fetched from it, its accounts and
statuses are not fetched or resolved, and its accounts cannot be followed. In
limited federation mode (see
[instances](./instances#signed-fetches-and-limited-federation)) the question
is the allow list instead: only a domain on it, matched exactly and not by a
parent domain, federates at all, and removing one suspends and then deletes its
accounts. Outside that mode the allow list is kept but does nothing.
Eunha has no `authorized_fetch`, the site setting behind Mastodon's secure
mode; a saved one is ignored.

A delivery is dropped when the block covers its inbox's server, the way a
block covers an account's domain: the inbox's host, with its port when that is
not the scheme's own. A block on `example.com` covers
`https://a.example.com/inbox` but not `https://example.com:8443/inbox`, and a
block on `example.com:8443` covers only that server. Mastodon checks nothing
at delivery, and never has these inboxes to deliver to once the block has
suspended their accounts; Eunha checks them as well, for the inboxes no
account stands for (a [recorded
divergence](../mastodon/divergences)).


Sign-ups and addresses
----------------------

A sign-up passes the same checks it would on Mastodon:

 -  An IP block with `sign_up_block` refuses the sign-up with a 403.
 -  An email domain block covers the domain and its parents. The domain's
    mail exchangers count too, and a domain that resolves to nothing is
    refused, as Mastodon's MX check refuses it.
 -  A canonical email block refuses an address that differs only in case, dots
    in the local part, or a `+tag`, or in how its domain is written: a trailing
    dot, percent-encoding, or a domain in Unicode against its Punycode, as
    Mastodon 5.0.3 normalizes it with Addressable.
 -  A username block refuses a username that matches it, either exactly or
    by containing it, depending on the block. Before comparing, both are
    lowercased and digits are read as the letters they stand in for, so
    `4dm1n` matches `admin`.

Blocks of these kinds marked as needing approval (`sign_up_requires_approval`
IP blocks, `allow_with_approval` email domain and username blocks) let the
sign-up through into the approval queue instead. A sign-up through a valid
invite skips the email provider checks. The reason given for joining
becomes the account's invite request, which the admin API shows.

A sign-up is a user awaiting confirmation from the moment it is sent, so the
admin API lists it (`confirmed: false`) and its account before its link is
followed, and staff hear of a sign-up awaiting approval once it is confirmed,
as on Mastodon. On an instance with open registrations, a user awaiting
approval who confirms is approved then, unless a block asks for approval
(`grant_approval_on_confirmation?`).

Eunha records the address each account signed up from (`users.sign_up_ip`)
and each password sign-in to the web (`login_activities`), which the admin
API reports and filters by. A `no_access` IP block answers every request
from its range with a 403.

The address is the client's as Rails reads it: the nearest address in
`X-Forwarded-For` that is not a trusted proxy. Loopback and private
addresses are trusted. A proxy anywhere else, such as a CDN, is trusted
once its ranges are listed in the `TRUSTED_PROXY_IP` environment variable,
comma-separated, as on Mastodon.


Reports
-------

`POST /api/v1/reports` stores the category as Mastodon's integer, accepts
`rule_ids` only if they name rules, and attaches only posts the reporter can
see. With `forward`, it sends a `Flag` from the instance actor to the
reported account's server, and to the servers of anyone the reported posts
reply to, as far as `forward_to_domains` allows.

A remote server's `Flag` becomes one report per account it names. The posts
it names are grouped under the account they belong to. A domain blocked with
`reject_reports` is ignored.

Staff whose role carries `manage_reports` get an `admin.report` notification
and an email, the email unless they turned report emails off; the email may
come in a [staff alert digest](#staff-alert-digests). They hear nothing about
a second report while an earlier one about the same account is still open.

In the web client, Notifications has a **Moderation** tab beside **All** and
**Mentions** for a role that carries `manage_reports` or `manage_users`. It
holds only the `admin.report` and `admin.sign_up` notifications, which stay in
**All** too. Opening it does not mark notifications read; opening **All** does.

Server rules come from the `rules` table. `/api/v1/instance/rules` serves
them, and so do both versions of `/api/v1/instance`. They are edited as
[server rules](./administration#server-rules).


Staff alert digests
-------------------

Mastodon mails each staff member once per report, appeal and sign-up awaiting
approval, and once per round of [trends awaiting review](#trends) and of
[moderation suggestions](#moderation-subscriptions). Eunha mails the first
report, appeal or sign-up of a quiet hour at once, then holds what comes in for
that staff member over the next hour and sends it as one summary, *New for
review on …*, when the hour ends. The summary lists each report, appeal and
account with its link, in the order they came in, then the trends to review as
one list and the moderation suggestions as one link. It starts another hour,
so a busy stretch makes one mail an hour; an hour with nothing held ends
quietly, and the next report, appeal or sign-up is again mailed at once. A
[report of an ad](./ads#reports) counts as a report here, with the same opt-out.

Trends and moderation suggestions are never urgent, so they are never mailed
at once. One that comes in during a quiet hour is held without starting an
hour, and goes out in a summary an hour later, or sooner in the summary of an
hour a report, appeal or sign-up starts in the meantime. A summary with only
trends and suggestions in it starts no hour either, so a report never waits
behind them.

The hour is an hour unless the instance's configuration says otherwise, in
minutes:

~~~~ toml
[instance]
staff_alert_digest_minutes = 180
~~~~

The summary says how often it can come, *at most one email like this every 3
hours*. A longer window means fewer mails. The first report, appeal or
sign-up after a quiet spell still comes at once; what follows it, and any
trends and suggestions, wait up to the window.

Each staff member has a window of their own, and the opt-outs (`report`,
`appeal`, `pending_account`, `trends`, `moderation_suggestions`) still decide
what reaches them at all. Unlike Mastodon, `trends` is off until a staff
member turns it on, so trends to review reach only those who asked for them.
The in-app `admin.report` and `admin.sign_up` notifications and web push are
not held. The window is the coordination Redis key
`admin_digest:<account_id>:window`, and the held alerts the set
`admin_digest:<account_id>:held`; if Redis cannot be reached, the alert is
mailed at once. The summary is sent by `Eunha::AdminDigestWorker` on the
`mailers` queue.


Webhooks
--------

Rows in Mastodon's `webhooks` table are called as Mastodon calls them, when
the webhook is enabled and subscribed to the event:

| Event              | When                                               |
| ------------------ | -------------------------------------------------- |
| `account.created`  | a sign-up or `eunha accounts create` makes a user  |
| `account.approved` | an account is approved                             |
| `account.updated`  | a local account is saved                           |
| `report.created`   | a report is filed, locally or by another server    |
| `report.updated`   | a report is resolved, reopened, assigned or edited |
| `status.created`   | a local post is published                          |
| `status.updated`   | a local post is saved                              |

As in Mastodon, the two `updated` events follow the model's
`after_update_commit`: an account is saved when its profile is edited or its
avatar or header removed, when a moderator suspends, silences or sensitizes
it or undoes that, when it asks to be deleted or is purged, when it moves,
redirects or gains or loses an alias, when its profile links are verified,
and when one of its posts asks for trend review. A post is saved when it is
edited, when its quote policy changes, when a moderator marks it sensitive or
an appeal undoes that, and when it is discarded; the last finds no post to
send, as Mastodon's worker finds none, and goes nowhere.

The request is a POST of `{"event", "created_at", "object"}`. The object is
the admin account, the admin report, or the status entity. Each request is
signed with the webhook's secret in `X-Hub-Signature: sha256=…`, and a
`template` with <code v-pre>{{object.id}}</code>-style placeholders replaces
the body. A failed delivery is retried on Sidekiq's schedule, sixteen times,
but only while the process keeps running. Webhooks are managed as described in
[administration](./administration#webhooks).


Trends
------

Trends show only what may trend, as Mastodon's `allowed` trends do:

 -  a hashtag that is approved, and usable;
 -  a post that is approved itself, or whose account is approved;
 -  a link that is approved itself, or whose publisher is approved.

Nothing is approved until a moderator says so, unless the
`trendable_by_default` site setting is on. Posts trend only from
discoverable accounts that are neither limited nor marked sensitive. A
post that is a reply, marked sensitive, or behind a content warning does
not trend either. With the `trends` setting off, the public trends are
empty.

Moderators with `manage_taxonomies` see everything that would trend,
whether approved or not, each marked with `requires_review`, at
`/api/v1/admin/trends/{tags,statuses,links}`. The `approve` and `reject`
endpoints there decide. Link publishers are reviewed at
`/api/v1/admin/trends/links/publishers`.

In the web client they can review hashtags without opening the administration.
On a window wide enough for the right sidebar, **Trending now** has a **…** menu
beside each hashtag, which can keep it from trending, and under **Pending
review** the first three awaiting it, with a button to allow each and one to
disallow it. **View all** leads to the administration's page. The message that
follows a decision offers the other one. The moderator's sidebar follows at
once, everyone else's after the next rescoring. With the `trends` setting off,
it offers none of this.

They can also make any hashtag trend, however few people use it: **Make it
trend** on the hashtag's own page puts it in the trends at once, ahead of the
others, and **Stop trending** there leaves it to its own score again. It stays
until then, and approves the hashtag too, which it still is afterwards. A
hashtag that may not be used here cannot be promoted, and keeping one from
trending, here or in the administration, ends its promotion. Promoted hashtags
are kept in `eunha.promoted_tags`; `/api/eunha/v1/admin/promoted_tags/:name`
says whether one is promoted, and `PUT` and `DELETE` there change it. Mastodon
can only allow a hashtag to trend (`promoted-hashtags`).

Trends are scored as Mastodon scores them. Each use is counted as it
happens: the distinct people using a hashtag or link each day go into
its history in Redis, and every hashtag, link and post used today is
noted. Every five minutes, starting four minutes after the instance
starts, Eunha rescores what trended before and what was used today, and keeps
the result in `tag_trends`, `preview_card_trends` and `status_trends`:

 -  a hashtag or link scores once five people use it in a day and more
    use it than the day before. The peak score is kept for two days and
    halves every four hours for a hashtag, every eight for a link;
 -  a post scores once its boosts and favourites reach five, and the
    score halves every hour since it was posted;
 -  each trend's `allowed` is whether it may trend at that moment, so
    an approval or rejection shows at the next rescoring.

The public sees the allowed trends, one post per account. What members here
took part in comes first, unlike on Mastodon: a post one of them wrote,
boosted or favourited, and a hashtag one of them posted publicly with in the
last two days. Limited accounts do not count, promoted hashtags still come
before the rest, and links are not ranked this way. Then come those in the
viewer's chosen languages, or else the request's language, and then the
highest scores. A local post or hashtag needs the same score to trend as any
other (`local-trends-first`).
A link trends only from a preview card with a language that Mastodon
recognizes, an article with a title, a description, an image and a
publisher name.

Every six hours (and soon after a restart, once six hours have passed since
the last time), unless `trendable_by_default` is on or trends are off, Eunha
looks for trends awaiting review that score above the allowed trend
ranked third in their language. It marks each one as asked about and
mails every moderator with `manage_taxonomies` who has trend emails on,
through their [staff alert digest](#staff-alert-digests).

### Generic hashtags

Everyday words, such as `#art`, `#photo` or `#일상`, do not trend, unlike on
Mastodon. People tag posts with them whatever is going on, most of them on
other servers, so on a small instance they would crowd out the rest. Trends
with nothing in them are preferred to that.

A hashtag is held back only when the whole of it is a word in
*src/generic\_hashtags.txt*, which covers English, Korean, Japanese, Chinese,
German, French, Spanish, Portuguese, Italian and Dutch: `#sunday` is,
`#SilentSunday` is not. Words whose trending would mean that something
happened, such as `#election`, are left out of the list. It makes no
difference which server the posts come from.

One held back does not wait for review either. A moderator can still let it
trend, by turning on **Trendable** for it in the administration's hashtags or
with **Make it trend** on its page, and what a moderator has already decided
about a hashtag stands. To let them all trend, turn off **Keep generic hashtags
out of trends** under Discovery in the server settings
(`skip_generic_hashtags`), which takes effect at the next rescoring.


The moderation tools
--------------------

Mastodon has these as pages of its own web admin, with no API behind them.
Eunha serves each over REST, asking for the permission Mastodon's policy asks
for and writing the audit log entries Mastodon's controllers write. The web
client's moderation section is built on them. They are Eunha's own surface,
recorded as `moderation-tools-rest-api` in *divergences.toml*; no Mastodon
client calls them.

### Notes

Moderators leave each other notes on a report
(`/api/v1/admin/report_notes`) and on an account
(`/api/v1/admin/account_moderation_notes`). Writing one needs
`manage_reports`, and a note holds at most 2,000 characters. A report note can
resolve or reopen its report as it is added (`create_and_resolve`,
`create_and_unresolve`), which is logged as resolving or reopening it. A note
may be deleted by its author, or by a role that may handle reports and
outranks the author's. Notes themselves are not logged.

### Acting on what a report cites

`POST /api/v1/admin/reports/:id/actions` is Mastodon's moderation action form
given a report (before 5.0, the report's action buttons), for a role with
`manage_reports`. Its `moderation_action` is one of:

 -  `delete`, which removes the reported posts and collections, logging each,
    and keeps a remote server from sending them again; a local account's
    posts are kept, discarded, for thirty days (see
    [deleted posts](./administration#deleted-posts)), a remote one's
    destroyed at once; a collection is destroyed without telling anyone,
    so no `Remove` of it is sent, as Mastodon does;
 -  `mark_as_sensitive`, which marks those carrying media or a link preview
    sensitive, as an edit when the account is local, and the reported
    collections too, whose members are told and, for a local one not
    already sensitive, whose `Update` is sent; the edit is the instance
    actor's, and is the version the post's edit history shows last;
 -  `silence` or `suspend`, which is the account action of that type.

The first two resolve the report and strike the account citing the posts,
so they too need a role above the account's; refused, they change nothing,
where Mastodon keeps what `mark_as_sensitive` did before the strike was
refused. Each takes the account action's `warning_preset_id`, `text`,
`send_email_notification`, `include_statuses` and `include_rule_violations`:
a preset leads the strike's text, a blank line before the moderator's.
`send_email_notification` defaults to whether the report is not spam, as the
buttons did. Without `include_statuses` the strike cites no posts, but the
reported posts are still removed or marked, as in Mastodon 5.0.0-rc.3.

### The audit log

`/api/v1/admin/action_logs` lists `admin_action_logs` newest first, for a role
with `view_audit_log`. It filters by `account_id` (who acted), `action_type`
(one of Mastodon's filter keys, such as `silence_account`),
`target_account_id`, `target_domain` and `target_tag`, as Mastodon's filter
does. Each entry carries the sentence Mastodon's log shows, such as
`alice limited bob's account`, both as text and as a template with the target
for the client to link. `/api/v1/admin/action_logs/filters` lists the
accounts that have acted and the action types by label. A report's own history
(what was logged about it, its account, its posts and its strikes) is at
`/api/v1/admin/reports/:id/history`.

### Warning presets

`/api/v1/admin/warning_presets` holds canned warning texts, managed with
`manage_settings`. Anyone who may take an account action may list them, since
Mastodon's action form shows them to such a moderator too. A preset picked in
the action form leads the warning, followed by any text typed with it.

### Username blocks

`/api/v1/admin/username_blocks` is Mastodon 4.7's username rules, managed with
`manage_blocks`. A rule with `comparison` `equals` matches a username equal to
it, and one with `contains` matches any username containing it, after the
normalizing described under [sign-ups](#sign-ups-and-addresses). Creating,
changing and removing a rule are logged. Sign-ups read the same
`username_blocks` table.

### Strikes and appeals

Every account action records a strike. The account sees its strikes at
`/api/v1/disputes/strikes`, and the web client at `/disputes/strikes`, where
the `moderation_warning` notification links. A strike can be appealed once,
within 20 days, with at most 2,000 characters, even from a frozen login.
Staff with `manage_appeals` see any strike, are mailed about each new appeal
unless they turned appeal emails off (perhaps in a [staff alert
digest](#staff-alert-digests)), and decide it at
`/api/v1/admin/disputes/appeals`.

Approving an appeal undoes the strike as far as it can be undone: it unfreezes
the login, lifts a limit, a suspension or forced sensitivity, and marks cited
posts with media not sensitive again, as an edit by the instance actor.
Removed posts stay removed. The strike is marked
overruled. Rejecting changes nothing. Either way the account is mailed and the
decision logged.

Once decided, an appeal names who approved or rejected it (`handled_by`), as
Mastodon 5.0's strike page does, but only to staff with `manage_appeals`: the
account that appealed is not told which moderator decided.

### An account's posts and relationships

`/api/v1/admin/accounts/:id/statuses` lists an account's public and unlisted
posts, optionally only those with media, for a role with `manage_reports` or
`manage_users`. One post, with its edit history, is at `…/statuses/:id`, for a
post that is public, unlisted, reported, or one the moderator could read anyway.
`…/statuses/batch` adds posts to a report, a new one by the moderator when no
`report_id` is given, or takes them out of one. Only posts the moderator could
read are added. `/api/v1/admin/accounts/:id/relationships` lists whom an
account follows, who follows it, and whom it invited.

`/api/v1/admin/accounts/:id/details` gives the rows of Mastodon's admin account
page that the admin account API leaves out, for a role with `manage_users`: the
app the account signed up through, whether its posts may trend, and whether it
is kept out of follow recommendations. A role with `manage_taxonomies` changes
the last two there, as on that page: `POST` and `DELETE` on
`…/trends/approval` allow and disallow the account's posts in trends (marking
it reviewed), and on `…/follow_recommendations/suppression` suppress and
restore it in follow recommendations. Neither is logged, as upstream logs
neither.

### Managing a user

For a local account:

 -  `PUT …/role` changes the role, for a role with `manage_roles` that
    outranks the user's. The new role may not be positioned above the
    moderator's own. `/api/v1/admin/roles` lists the roles to choose from.
    The web client offers the change only for users with a lower role, and
    explains the restriction for equal or higher roles, including another
    owner. Demoting an equal-ranked owner requires
    `eunha accounts modify USERNAME --remove-role` on the server.
 -  `POST …/reset` signs the user out everywhere with a random password, and
    mails a link to choose a new one, along with the notice that the password
    changed.
 -  `DELETE …/two_factor_authentication` clears the user's two-factor
    authentication and security keys, and tells the user by mail, for a member
    locked out of their second factor (see [Account security](accounts.md)).
 -  `POST …/change_email` mails a confirmation link to a new address, which
    takes over once followed.
 -  `POST …/confirmation` confirms an unconfirmed user, and
    `POST …/confirmation/resend` mails the link again.
 -  `PUT …/translation_grant`, an Eunha addition, says whether the user may have
    posts translated anew where that is
    [restricted](./translation.md#keeping-it-for-some-members).
 -  `PUT …/profile_link`, an Eunha addition, puts a link among the user's
    profile fields; see
    [Single sign-on](single-sign-on.md#a-link-to-the-provider).
 -  `DELETE /api/v1/admin/accounts/:id` deletes a suspended account's data and,
    as Mastodon does, keeps its username and address reserved. With
    `release=true`, an Eunha addition, both are given up once that is done. It
    needs `delete_user_data`; see
    [Single sign-on](single-sign-on.md#when-a-member-leaves-the-provider).
 -  `PUT …/username`, an Eunha addition, renames the account (`username`),
    or with `dry_run` only checks that it could be renamed; see
    [Single sign-on](single-sign-on.md#renaming-from-the-admin-api).

All but the role change, the translation grant, the profile link, the rename and
the deletion need `manage_user_access`; the grant, the link and the rename need
`manage_users`. All but confirming and the translation grant need the moderator
to outrank the user. Each but the translation grant is logged.


Changes from earlier versions
-----------------------------

Up to and including migration 015, Eunha:

 -  turned a self-deletion into a suspension. It now records
    `requested_deletion_at`, as Mastodon 4.7 does;
 -  treated `/enable` as an unsuspension;
 -  let any role positioned at 100 or above use every admin endpoint.

Report categories and IP block severities Eunha stored in its own numbering
are converted by migration 015. Domain block severities cannot be converted
automatically; see
[migrations](./migrations#domain-blocks-written-before-migration-015).

Earlier versions also ranked trends by recent use rather than by score,
and counted hashtag histories from posts. Histories now come from Redis,
so after an upgrade they start empty, and trends build up again only
from the uses that follow.


Moderation subscriptions
------------------------

A moderation subscription is a list of domains, published by someone you trust,
that the instance reads every six hours. It is experimental, as it is in
Mastodon, and off unless the instance's configuration says

~~~~ toml
[instance]
experimental_features = ["moderation_subscriptions"]
~~~~

While it is off, its API answers 404 and nothing is fetched. Whoever can manage
federation manages subscriptions and suggestions in the admin pages, or through
`/api/v1/admin/moderation_subscriptions` and
`/api/v1/admin/moderation_suggestions`.

A list is one of:

 -  a CSV file of up to 20,000 rows: either domains alone, or a header row
    starting with `#domain`, of which `#severity` and `#public_comment` are
    read as well;
 -  a JSON array of blocks, as Mastodon's `/api/v1/instance/domain_blocks`
    answers with;
 -  a [FIRES dataset](#fires-datasets).

Adding a subscription starts with its URL alone, which Eunha looks at to tell
the format and count the domains, as Mastodon does after 5.0.4
(`POST /api/v1/admin/moderation_subscriptions/preflight`). If the URL cannot be
read as a list, the form says why and lets the format be chosen by hand.

A subscription created now is first read when the scheduler next runs. A list
that cannot be read, does not answer 200, or is a web page where CSV was
expected is left as it was. It is fetched through the client that refuses
private networks, and can be at most a mebibyte, or eight for a FIRES snapshot.

The comment and labels a list gives a domain are shown with its suggestion, and
kept in `eunha.moderation_advisory_reasons`.

 -  **Subscription type** decides what a row with no severity means: a mixed
    list and a block-list treat it as a block, an allow-list as an allow. A
    block-list ignores allows, and an allow-list ignores blocks.
 -  **Priority**: a lower number wins. A list's advisory that another with a
    lower number also gives is dropped, and one that a list with a lower or
    equal number contradicts is never applied automatically, only suggested.
 -  **Apply advisories automatically**: never, always, or only if it does not
    break relationships, which suggests a suspension of a domain with follows
    instead of applying it.
 -  **Retract advisories automatically**: whether a block or allow the list
    no longer has is lifted, and whether it may be downgraded. Otherwise a
    retraction is suggested.
 -  **Override manual blocks**: whether it may upgrade or take over a block
    nobody's subscription made. It is left alone otherwise, and suggested.

Outside limited federation mode only blocks and limits are acted on; in limited
federation mode, only allows. What is applied automatically is logged in the
audit log as automatic, with the subscription; logs of all of it have their own
tab. New suggestions are mailed to whoever can manage federation, unless they
turned off `notification_emails.moderation_suggestions`, through their [staff
alert digest](#staff-alert-digests).

Applying a suggestion asks for confirmation before suspending or downgrading,
and leaves other suggestions for the domain dismissed. Dismissing one dismisses
them all, and a dismissed suggestion stays so when the list is read again.

**Apply all** on the suggestions page applies them together, after one
confirmation that counts what it will suspend and limit
(`POST /api/v1/admin/moderation_suggestions/apply` with `ids`, which answers
how many it applied). It leaves waiting a retraction, a downgrade of an
existing block, a domain the lists disagree about, and, unless its box is
ticked (`break_follows`), a suspension of a domain with follows. Mastodon has
no such button.

Applying over an existing block resets its other settings and comments, as
Mastodon does. Deleting a subscription retracts what it applied, unless it does
not retract automatically; then those blocks stay, belonging to nobody.

Mastodon's 5.0.0-beta.1 cannot apply block suggestions, because of bugs recorded
as `moderation-lists-fixes-beta-bugs`.

### FIRES datasets

[FIRES] is a protocol for publishing moderation advice that keeps its reasons
and retractions. Subscribe to a dataset by its address, such as
`https://fires.example/datasets/shared-list`. Eunha reads the dataset's
document and then its `snapshot`, whole each time, and takes from it the
`Recommendation`s about domains:

| Recommended policy | Read as                          |
| ------------------ | -------------------------------- |
| `accept`           | allow                            |
| `filter`           | limit, whatever filters it names |
| `reject`, `drop`   | suspend                          |

An `Advisory` recommends nothing, so it is passed over, and so are entries about
single accounts. A `Retraction` counts as the domain leaving the list. A
snapshot with fewer items than it says it has is not read. The names of the
labels are fetched from the servers that define them, and kept for a month in
`eunha.fires_labels`.

The subscription is stored with Mastodon's `json` type. Mastodon does not read
FIRES, and leaves such a subscription as it was.

[FIRES]: https://fires.fedimod.org/

### Lists set in the configuration

The configuration can name lists too, as a hosting service does for the
instances it runs:

~~~~ toml
[instance]
experimental_features = ["moderation_subscriptions"]

[[instance.moderation_lists]]
url = "https://lists.example/blocks.csv"
name = "Example list"
type = "csv_list"
~~~~

`type` is `csv_list`, the default, or `json`, for a JSON array or a FIRES
dataset. Each time the instance starts, and so after a `SIGHUP` that changed its
configuration, a job subscribes to each list it is not subscribed to and reads
it at once. The subscription is a block-list of priority 100 that only suggests,
retractions included. An administrator can change that, but not its URL, and
cannot delete it. A URL an administrator already subscribed to is left alone.

A list the configuration stops naming is unsubscribed from, as if deleted, and
so is every such list once the feature is off. Blocks the staff made from it
stay, unless they set it to retract automatically.
