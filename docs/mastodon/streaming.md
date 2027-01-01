Streaming
=========

Mastodon's streaming API is a separate Node server, *streaming/index.js*, that
the Rails app talks to through Redis: Rails publishes `{event, payload}`
messages on `timeline:*` channels, and the streaming server passes them to the
connections that subscribed. Eunha serves both halves, through Redis as
Mastodon does, with the same channels and the same messages:

 -  *src/streaming.rs* is the bus: `PUBLISH` on the `timeline:*` channels,
    and one subscribing connection per instance in each process that serves
    streams, subscribed to a channel while a stream listens on it. Channels
    and keys go under the instance's Redis key prefix, as Mastodon's go under
    `REDIS_NAMESPACE`, so instances sharing a Redis never hear each other,
    and a separate process, such as `eunha accounts`, reaches the same
    streams. A stream sets `subscribed:<channel>` for eighteen minutes when
    it subscribes and every six minutes while it lasts, as the streaming
    server's heartbeat does, and that key is what the publishing side asks
    (`StreamBus::is_subscribed`).
 -  *src/streaming/fan\_out.rs* publishes what `FanOutOnWriteService`,
    `FeedManager`, `PushUpdateWorker`, `RemoveStatusService` and the
    notification, conversation and announcement workers publish.
 -  *src/api/mastodon/streaming.rs* is the streaming server.


Endpoints
---------

 -  `/api/v1/streaming/health` answers `OK`, as `text/plain`.
 -  A WebSocket upgrade anywhere under `/api/v1/streaming` is the WebSocket;
    the path is not read, only `stream` and the messages.
 -  Any other request under `/api/v1/streaming` is an event stream, for the
    stream its path names, or 400, `Unknown channel requested`.

The event stream paths are `user`, `user/notification`, `public`,
`public/local`, `public/remote` (each of the three with `only_media` for its
`:media` stream), `hashtag` and `hashtag/local` with `tag`, `list` with
`list`, and `direct`. An event stream starts with `:)`, sends `:thump` every 15
seconds, and each event as `event:` and `data:` lines.

A WebSocket takes `{"type": "subscribe", "stream": …}` and
`{"type": "unsubscribe", "stream": …}`, with `tag` or `list` beside `stream`
where the stream needs one; `stream` in the URL subscribes to one stream from
the start. Each event names the stream it came from as the client asked for
it — `["public:local"]`, `["hashtag", "Rust"]`, `["list", "12"]` — and comes as
`{"stream", "event", "payload"}`, the payload a string of JSON. Subscribing to
a stream twice changes nothing. A subscription that fails is answered with
`{"error", "status"}`, an unsubscription with
`{"error": "Error unsubscribing from channel"}`. The server pings every 30
seconds and drops a socket that did not answer the last ping; a binary message
closes it with 1003.


Authentication
--------------

Every connection needs an access token: the `Authorization` header, else the
`access_token` parameter, else the `Sec-WebSocket-Protocol` header, whose first
protocol the WebSocket then echoes back. The token must be unrevoked, and its
user neither disabled nor suspended; the streaming server does not look at a
token's expiry, and neither does Eunha (Eunha issues none that expire). A
WebSocket that fails this is answered before the upgrade, with 401 and the
reason in `X-Error-Message`; an event stream with 401 and `{"error": …}`.

Each stream needs `read` or `read:statuses`, and `user:notification`
`read:notifications` instead of the latter. `user` carries notifications only
for a token with `read` or `read:notifications`. A list streams only to its
owner. Every connection also listens on `timeline:access_token:<id>` and
`timeline:system:<account>`, where `kill` ends it: revoking the token,
disabling or suspending the account, deleting it, or resetting its password.


Channels and what reaches them
------------------------------

| Stream                      | Channel                                        |
| --------------------------- | ---------------------------------------------- |
| `user`                      | `timeline:<id>`, `timeline:<id>:notifications` |
| `user:notification`         | `timeline:<id>:notifications`                  |
| `public`, `public:local`, … | `timeline:public`, `timeline:public:local`, …  |
| `hashtag`, `hashtag:local`  | `timeline:hashtag:<tag>`, `…:local`            |
| `list`                      | `timeline:list:<id>`                           |
| `direct`                    | `timeline:direct:<id>`                         |

The hashtag in a subscription is normalized as the streaming server's
`normalizeHashtag` does; a post goes to its tags' names lower-cased, as
`FanOutOnWriteService` sends it, so a tag whose name folds differently, such as
`Café`, never meets its subscribers, upstream as here.

 -  `update` and `status.update` on the public and hashtag streams: a public
    post that is not a boost, by an account not silenced, rendered for nobody;
    a reply to someone else, or a post that opens with someone else's
    mention ([statuses](./statuses.md#mentions)), reaches the hashtag streams
    but not the public ones. A remote post only within six hours of being
    written.
 -  The same on `timeline:<id>` for the author, the followers and the
    followers of its hashtags whose home it would enter by
    `FeedManager#filter_from_home` and `#filter_from_tags?`, and on
    `timeline:list:<id>` for the lists `#filter_from_list?` lets it into,
    rendered for the timeline's owner: `favourited`, `reblogged`, `muted`,
    `bookmarked`, `pinned` and `filtered` are theirs, and so is each
    account's `feature_approval.current_user` (`StatusCacheHydrator`). Only
    users who signed in within a week get these, and only where
    `FeedManager#add_to_feed` took the post: the fan-out reports what each feed
    answered, so a boost aggregated away streams nothing. An edit is pushed to
    the feeds again, as upstream's update distribution pushes it. A follower
    who also follows one of its hashtags gets it twice, as upstream pushes it
    twice. An edit also reaches the mentioned accounts'
    `timeline:<id>:notifications`.
 -  `status.update` on `timeline:<id>` for each member a direct message is
    between, when a favourite of it or a reaction to it is made or taken back,
    rendered for them with its `reacted_by`
    ([reactions](../operating/reactions.md#in-direct-messages)). Upstream
    sends nothing but the author's notification.
 -  `delete` wherever `FeedManager#remove_from_feed` takes the post out (a
    feed that holds it), to the accounts
    it mentions, and for each boost removed with it.
 -  `notification`, rendered for its recipient, `feature_approval.current_user`
    included, unless it was filtered;
    `notifications_merged` once the last `UnfilterNotificationsWorker`
    queued by accepting notification requests has let their notifications
    through.
 -  `conversation` on `direct` when a direct message arrives or an accepted
    notification request brings one in, a deleted post leaves one with others
    in it, or the conversation is marked read or unread. Eunha adds
    `account_ids`, whom the [chat](./statuses.md) is with.
 -  `announcement`, `announcement.reaction` and `announcement.delete` to the
    `user` stream of every user who signed in within a week.
 -  `filters_changed` is published on `timeline:<id>` with no payload, so it
    never reaches a client; on the system channel it drops the connection's
    cached filters.

What each receiver is to a post (whom they follow, block and mute, and the
rest of `FeedManager#build_crutches`) is read in one query for all of them,
and those for whom nothing in the post is their own share one render of it,
with only `feature_approval` put in for each. A receiver gets a render of
their own when they wrote the post, have favourited, boosted, bookmarked or
muted it, voted in its poll, are named as its link's author without having
allowed the site, or have any keyword filter. So does everyone, for a direct
post, a quote or a post with collections in it. A field added to the API that
says something of the viewer has to be added to `sharing` in
*src/streaming/fan\_out.rs* too.


Filtering for the viewer
------------------------

What reaches `user`, `list` and `direct` was filtered and rendered for its
owner before it was published. On the public and hashtag streams the streaming
server filters `update` and `status.update` for each connection, in this order:

1.  A feed whose access setting is `disabled` (`local_live_feed_access` and
    the rest; `local_topic_feed_access` for hashtags) is dropped, unless the
    user's role may `view_feeds`. A post is local when its account's
    `username` equals its `acct`.
2.  With `chosen_languages` set, a post in another language, or with none, is
    dropped. The languages are read when the connection opens.
3.  A post by or mentioning someone the viewer blocks or mutes — expired
    mutes included — by someone who blocks the viewer, or from a domain the
    viewer blocks, is dropped.
4.  With `exclude_following=true` in the connection's URL, a parameter of
    Eunha's that the web client sends, a post by someone the viewer follows, or
    by the viewer, is dropped from the public streams, though not from the
    hashtag ones. It is for the whole connection, whatever it subscribes to.
5.  `filtered` is set from the viewer's keyword filters, of any context, with
    the filter reduced to `id`, `title`, `context`, `expires_at` and
    `filter_action`, `keyword_matches` the text that matched and
    `status_matches` null. A filter that blurs has no `filter_action`, as
    upstream leaves it undefined. Filters on posts rather than keywords do not
    apply. The text matched is the spoiler, content, poll options and media
    descriptions as the browser would read them.


Web client notification count
-----------------------------

The web client's navigation badge reads the notifications marker's unread
count on navigation and once a minute. It retains the last successful count
for the signed-in account while refreshing, including failed refreshes, so
navigation does not briefly remove the badge. Opening Notifications marks the
loaded timeline read; its delayed refresh then updates the badge. The other
accounts signed in in the browser are only asked after once a minute, not
streamed: see *docs/operating/accounts.md*.


Web client messages
-------------------

The web client follows `direct` for the whole visit. When a `conversation`
arrives, the chat it is in, if open, fetches its newest page of messages, the
Messages list its newest chats, and the badge its count. The open chat scrolls
down with a new message when it was at the newest one, and otherwise stays where
the reader is. It marks the chat read once its window is in front and at the
newest message. After a lost connection everything is fetched anew.

A chat opened from the Messages list, or from a message that arrived during the
visit, is drawn with its header and message box at once, as the list's row says
whom it is with, and its messages appear together, already at the newest. They
are asked for as the row is pressed. The last twenty chats are kept until the
page is reloaded (*frontend/src/lib/open-chats.ts*): one opened again shows what
it had, and what changed since is put in as it arrives.

An open chat also follows `user`, for the `delete` and `status.update` of its
messages, which is how reactions to them show as they are made. As upstream, an
edit of a direct message is sent only to those who follow its author; to others
it shows when the chat is next fetched.


Web client timelines
--------------------

The web client's home, local, federated and hashtag timelines follow their
streams. A post that arrives goes in above what is on screen, which stays where
it is, so the reader scrolls up into it as into any other post. That goes for
the top of the timeline as well as further down: the page is then no longer at
its top. A **Show N new posts** button over the timeline, with the faces of up
to three authors, counts the posts the reader has not scrolled up to yet, fewer
with each they pass. A timeline with no posts yet draws the first to arrive at
once.

Posts go in only while the page is at rest, with no finger on it and nothing
scrolling, and no menu or dialog open over it, six at a time from the oldest,
once their pictures have loaded or taken too long. At most about forty are there
that the reader has not got to; the rest go in as they get nearer. On an iPhone
or iPad the page comes to reach up to them in steps lower than the tab bar, as
Safari would otherwise leave the foot of the screen empty for a moment. The rows
already there stay as they are: a post in a conversation that is on screen gets
a row of its own further up, until the timeline is loaded again.

Where a post cannot go in without something on screen moving, it is held back:
with a page's title or the announcements in view over the timeline, or a
timeline too short to fill the window. Pressing the button, scrolling up to the
top or turning the wheel up there then shows it.

Pressing the button puts in those still held back and glides the timeline to the
top in a quarter of a second, as X's does: they are there before the page
reaches them, and nothing changes once it has. They go in once what the first of
them are drawn with has loaded (see [media](../operating/media.md)); until then
the page waits where it is, and the button turns a spinner if that takes a
moment. A reader who has scrolled further down meanwhile is left there, with the
posts still behind the button. Posts that arrive after the press go in once the
page is there.

Going to the top any other way glides too: clicking the navigation's row for the
page already open, or pressing `.`, both of which load it anew, and clicking a
column's title. Home is the row for all three of its timelines, so on the
server's own or Elsewhere it goes to the top of that one rather than back to
Following. From further down than a screen and a half it starts that far from
the top, so it is as quick from a long way down. A reader who asked for less
motion is taken straight there, and a wheel, touch, click or key on the way
stops it.

On a touch screen, tapping the tab for the page already open goes over the whole
way instead, however far, as iOS's own scroll to the top does. It sets off as
fast as that one, but is there in three tenths of a second, where iOS's slows
down for the better part of one. Tapping the tab again on the way does not
interrupt it.

A page flicked goes on moving by itself, also while an app's own button for the
page is tapped, as that is not a press on the page. The glide sets off from
where the page has got to, not from where it was at the tap, which it would
first be seen to go back to.

What the reader posts themselves does not wait for the stream, which has it only
once the post has gone to every follower: it is drawn on the home timeline as
soon as the server has taken it; the local one leaves it out. It goes in its
place whether or not they are at the top, without moving the page, or under the
posts they have yet to scroll up to, where they see it. For five minutes it is
also put back on a timeline loaded without it, unless it was deleted. An
account that leaves its own posts out of its home timeline
(`display_own_posts`) does not get them this way either.

Events sent while the connection was down are not sent again. Each time the
connection is made again, and when a timeline is brought back by Back or
Forward, the client fetches the timeline's newest pages, one to three seconds
later, until a page reaches a post it already had. If five pages do not get
that far, or a page cannot be fetched, the button gives no count, and pressing
it loads the timeline anew.


Differences
-----------

 -  `conversation` is not sent when a deleted post was the last of its
    conversation, which goes with it.
 -  A stream that falls 256 messages behind on one channel loses the oldest,
    where the streaming server would let Redis's output buffer grow.
 -  When an instance is stopped or reloaded, its WebSockets get a close frame,
    so clients reconnect to whatever serves the host now; its event streams
    end.
