Posting and editing
===================

What `POST /api/v1/statuses`, `PUT /api/v1/statuses/:id` and the endpoints
around a post do, as Mastodon's `PostStatusService` and `UpdateStatusService`
do it. The handlers are in *src/api/mastodon/statuses/*.


Posting
-------

Before anything else, the post replied to must be there and visible to the
poster (`set_thread`), or the answer is a 404, *The post you are trying to
reply to does not appear to exist.*; so must the post quoted, with its own
message.

A content warning with no text, on a post that quotes nothing, becomes the
text, and the post is still marked sensitive. Then the post must pass
`Status`'s validations, answered as a 422 *Validation failed: …* listing what
failed:

 -  it needs text unless it has media or quotes a post; text that is only
    whitespace is none, and a poll does not stand in for it (*Text can't be
    blank*);
 -  at most 500 characters, the content warning included;
 -  no hashtag a moderator made unusable (*Text contained a disallowed
    hashtag: …*);
 -  a poll whose options, once each is stripped and the blank ones dropped
    (`Poll#prepare_options`), are two to four, unique and at most fifty
    characters each, ending five minutes to a month from now (*Poll options
    must have more than one item*, *Poll expires at is too soon*, and so on).

`scheduled_at` is read as `String#to_datetime` reads it: ISO 8601 with or
without a zone (UTC when there is none), or RFC 2822; a blank one schedules
nothing, and one in the past posts now. One that does not parse, or a post to
schedule that would not pass the validations above, is a 422 with Mastodon's
bare *Record invalid*.


Editing
-------

`PUT /api/v1/statuses/:id` says what the post now is, whole: Mastodon's
controller gives `UpdateStatusService` the text, content warning,
sensitivity, attachments and poll every time, each none when the request
leaves it out. An edit that does not give the attachments takes them off the
post (they stay attached, for its history), one that does not give the poll
removes it with its votes, and one that does not say `sensitive` marks the
post not sensitive unless it has a content warning. Only the language, which
falls back to the post's, and the quote policy, kept unless one is given, are
kept when left out.

A blank text, on a post that quotes nothing, becomes the content warning
given; the post's content warning is then left as it was, and the warning
given does not mark it sensitive. `media_attributes` change the next
attachments' `description` and `focus` (`x,y`, each read as `to_f`). A poll
given is validated as on posting, its votes reset when its options or
multiplicity change, and it ends `expires_in` from now.

An edit that changes nothing is no edit: the post is answered as it was. A
quote policy asked of a post only some may see is a change, though the edit
then saves it as none (`downgrade_quote_policy` runs only on saving). One
that does is validated as a new post is (text required unless the post now
has media or quotes, its length, disallowed hashtags), and nothing of a
refused edit is kept.


Edit history
------------

A post's edit history is a `status_edits` row for each version, the current
one included, as `Status::SnapshotConcern` writes it
(*src/status\_snapshot.rs*). The first edit records the original, stamped with
the post's `created_at` and by its author; every edit then records the version
it made, stamped with the post's new `edited_at` and by whoever made it. An
edit that changes nothing records nothing and leaves `edited_at` alone.

`GET /api/v1/statuses/:id/history` serves exactly those rows, oldest first,
each with the account that made it. A post never edited has no rows, and its
history is the one version built on the spot, stamped with its `created_at`.
A version that quoted a post carries a `quote`, as `StatusEditSerializer` has
it: the post's quote, rendered for the reader as a post's is, when the
version names it, and a bare `pending` one when it names a quote the post has
since replaced. A local version naming the post's quote has the same “RE:”
fallback in its content as the post.
The web client's history page shows them newest first, each with its content
warning, its text, its poll's options as that version had them (without
counts, as Mastodon's history modal shows them), and its media.

A moderator marking a local post sensitive, and an approved appeal marking it
not sensitive again, edit it as the instance actor (`Account.representative`).
A remote post's history is recorded from its `Update`s; see
[inbound statuses](./inbound-statuses#attachments-and-polls).

eunha recorded histories another way until migration 033; see
[migrations](../operating/migrations#edit-histories-written-before-migration-033).


Followers-only posts
--------------------

A followers-only post reaches its author's followers and no one else, though it
mentions or quotes others. Mastodon shows it to whoever it mentions too; this is
the `followers-only-posts-followers-alone` divergence.

 -  Nothing shows it to an account that does not follow the author: not the
    post itself, a thread, a profile, search, a quote of it, or what
    ActivityPub serves. This holds for remote authors' posts as for local ones.
 -  An account that stops following loses it from the bookmarks, favourites,
    timelines and notifications that held it.
 -  No one else is notified of it, nor of an edit of it.
 -  It is delivered only to servers with a follower. There its `Note` neither
    addresses nor tags a mentioned account that does not follow, since a server
    shows a post to whoever it is addressed to; the text still links to them.
 -  Its `Delete` does go to the servers of those it mentions, or was once asked
    to quote, which may hold a copy from before.

To reach someone who does not follow you, mention them in a direct message or a
public post. What another server shows of a post it was sent is up to it, and
the files attached to a post can be opened by anyone given their address, as on
Mastodon.


Posts for followers on this server only
---------------------------------------

A followers-only post can be kept on this server, the composer's “Followers on
this server only” and the API's `local_only: true`. Mastodon has nothing like
it; this is the `server-only-posts` divergence. The author's followers here see
it as any other followers-only post. Another server is never sent it, never
given it, and never told that it exists, whoever follows the author there:

 -  Nothing about it is delivered: not the post, an edit, a boost, a pin, a
    poll's tally or its deletion, which would tell of it.
 -  A signed request from a follower's server for it, its activity, or its
    replies, likes, shares and thread is answered as for a post that is not
    there. The outbox, the featured collection and the account's post count and
    last posting date leave it out.
 -  A post that answers one and does leave says neither what it answers nor what
    thread it is in; a direct message that quotes one does not say so.
 -  Webhooks are not told of it, and a report leaves it out when it is
    forwarded or given to a webhook.

`local_only` goes with followers-only visibility: any other is refused with a
422, and without a visibility the post is followers-only. A followers-only reply
to such a post is one too unless it says `local_only: false`, and a
followers-only quote of one always is, as is its author's boost of it. It is
settled when the post is made, or scheduled, and an edit does not change it.

`source[local_only]` in `update_credentials`, “Who can see new posts” on the
posting defaults page, makes it the default for followers-only posts that do not
say. That holds for posts from any app, since `visibility` stays `private` and
an app need not know of `local_only`. The API gives `local_only: true` on such a
post and in `source`, and leaves it out otherwise.

What it does not do:

 -  Hide a post from whoever runs this server, or from a local follower who
    copies it.
 -  Reach anyone it mentions on another server; the composer says so.
 -  Keep a link in it to itself: its preview card is fetched from the linked
    site, as for any post. A mentioned account not known here is looked up on
    its server.
 -  Hide its id here: a public reply shows `in_reply_to_id` in the REST API,
    though what it names is not found.

The mark is a row of `eunha.server_only_statuses`. Mastodon, or an eunha from
before migration 049, reads such a post as an ordinary followers-only one, and
would give it to a follower's server that asked for it.


Mentions
--------

An edit mentions whoever its text now names, as `ProcessMentionsService`
does. Whoever it no longer names stays mentioned, silently: they keep seeing a
direct post, but the post no longer shows them as mentioned, is not
addressed to them, and does not tag them. Naming them again makes the mention
active again. An account the author blocks, or one on a domain the author
blocks, is never mentioned, and a mention of it made before is removed.

A post that replies to nothing but opens with a mention of someone else, such
as `@alice hello`, is taken for a reply to that account in the timelines, as
Twitter and X take it; Mastodon does not do this. A follower's home feed and
lists take it only where they would take a reply to `@alice`, so a follower who
does not follow `@alice` does not see it, and the local and federated timelines
and their streams leave it out. Anything before the `@`, as in `.@alice hello`,
makes it an ordinary post. It stays an ordinary post in the API and in
ActivityPub, so other servers show it to everyone. Nothing about it is
stored: the start of the post's text is read when a timeline is, so older
and imported posts are read the same way. A post that opens by mentioning its
own author is an ordinary post. See [divergences](./divergences.md).


Replies in the home feed
------------------------

A followee's reply reaches a follower's home feed and lists as Mastodon's
`FeedManager#filter_from_home` has it, a reply to an account the follower
follows or to the follower themself, with these differences taken from X's
Following timeline:

 -  A reply that mentions the follower reaches them, whomever it answers.
 -  A reply to its author's own post goes in only as the continuation of a
    thread that is wholly theirs: every post above it is the author's, all of
    them are known here, and the top one neither replies to anyone nor opens
    with a mention. Mastodon lets in every reply to oneself, so the author's
    answer to their own reply in somebody else's conversation, or in a
    group's, reached all of their followers.
 -  Even in a thread of their own, a reply stays out when the thread
    addresses someone the follower does not follow, as an X reply is
    addressed to whoever it is “replying to”: an account a reply mentions
    that the top post does not, or a group any of the thread's posts
    mention, such as the one a post on a Misskey-family server was sent to.
    The top post's own mentions do not count, because Mastodon's composer
    fills every reply under it with them.

A thread is read 64 posts up; one of the author's own longer than that is
taken for one. The author always sees their own posts. See
[divergences](./divergences.md).

The web client gathers the posts of such a thread that its home timeline has
loaded into one row where the newest of them was, oldest first. A row that
starts with a reply, to its author or to someone else, also gets what is above
it: the conversation's first post and the post the reply answers. As on X, a row
shows three posts at most: the first, the one the newest answers, and the
newest, with a link to the posts left out between the first two.

A row whose posts are all in a conversation further up, shown or behind its
link, is left out, so a post and the replies to it are not listed again below
the newest reply. X also drops a reply when the post it answers is shown in a
newer conversation; here that reply stays, with the post above it repeated,
because nothing else on the timeline would show it. A boost of a post that a
conversation further up has above its newest reply is left out too, unless the
reader turned off *Group boosts in timelines*.

The posts above come from `GET /api/v1/statuses`, twenty at a time, two levels
up. Only a conversation that goes further up asks for the reply's context,
because that has the server
[walk a remote thread](../operating/remote-replies.md#when-a-thread-is-opened).


Context
-------

`GET /api/v1/statuses/:id/context` answers with the post's ancestors and
descendants, as `Status::ThreadingConcern` finds them. The ancestors are the
chain from the post replied to up to the thread's root, the nearest kept when
there are more than the limit, root first; the descendants are the reply tree
under the post, depth first. Both walks go through posts since deleted, which
are not shown. A signed-in viewer gets up to 4,096 of each; anyone else 40
ancestors and 60 descendants at most twenty replies deep.

Each post then goes through `StatusFilter`, as
`permitted_statuses_from_ids` has it: a post of the viewer's own is always
shown; any other is left out when the viewer may not see it, blocks or mutes
its author or blocks its author's domain, or when its author is silenced and
not followed by the viewer, which, signed out, no one is. The author's own
replies to themself come first among the descendants, in their order.


Votes
-----

`POST /api/v1/polls/:id/votes` makes a vote for each choice in one
transaction, as `VoteService` does, each checked as `VoteValidator` checks
it: the poll has not ended, the choice exists, the voter is not the poll's
author, and the voter has not voted already — on a poll with one choice, at
all; on one with several, for that choice, a choice given twice included.
One vote that fails keeps none of them, and the answer is a 422 listing what
failed (*Validation failed: You have already voted on this poll*, *The chosen
vote option does not exist*, *You cannot vote in your own polls*, *The poll has
already ended*). Votes are counted once they are all made.


Boosts and favourites
---------------------

A boost is a post of the booster's whose `uri` is the id of its `Announce`,
as `Status#store_uri` stores it: `/statuses/{id}/activity` under the
booster's actor, `/ap/users/{id}` or `/users/{username}` as the account's id
scheme has it (`TagManager#activity_uri_for`). The `Announce` is the one the
outbox serves (`AnnounceNoteSerializer`): addressed to the public and cc'ing
the booster's followers when public, to the followers and cc'ing the public
when unlisted, to the followers alone when followers-only, and cc'ing the
boosted post's author first in every case. It names the boosted post by its
URI, except that an account boosting its own followers-only post sends the
post along, which its followers could not fetch otherwise. Undoing the boost
sends an `Undo` with the id `{actor}#announces/{id}/undo`, addressed to the
public, carrying that `Announce` with the boosted post named by its URI
(`UndoAnnounceSerializer`). eunha left local boosts' `uri` empty until
migration 036; see
[migrations](../operating/migrations#local-boosts-before-migration-036).

A new favourite of a remote post is a `Like` with the id
`{actor}#likes/{favourite id}` (`LikeSerializer`), sent to its author's own
inbox rather than their server's shared one, as `FavouriteService` sends it;
favouriting the post again sends nothing. Undoing it sends the `Undo` with
`/undo` added to that id (`UndoLikeSerializer`), to the same inbox.


What a post is federated as
---------------------------

The `Note` a post is federated as is `NoteSerializer`'s. Its custom emoji are
those its content warning, text and poll options name, each once, in the
order first named; a shortcode stuck to a letter or a colon is not one, as
`CustomEmoji::SCAN_RE` reads them. Its `inReplyTo` is nothing once the post
replied to is deleted, that post's `url` when its URI is not HTTP, and
otherwise its URI, a local post's named by its account's scheme. Its
mentions are tagged in the order they were made. An edit's `Update` is
`published` at the edit, in whole seconds; a poll's `Update` is addressed
`to` alone, as `UpdatePollSerializer` writes it; and pinning or unpinning
sends an `Add` or `Remove` without an `id`, as `AddNoteSerializer` and
`RemoveNoteSerializer` do.


Who may feature an account
--------------------------

Every account the API renders carries `feature_approval`, and its
`current_user` says where the signed-in viewer stands, as
`Account#feature_policy_for_account` decides: `automatic`, `manual`,
`missing` for a remote account that federated no policy, `unknown` for a
policy with a flag eunha does not know, or `denied`, which is also the answer
to nobody signed in. A local account allows everyone unless it is locked, when
only its followers and itself, or nobody when it is not discoverable.

eunha renders accounts in many places that do not know who is asking, so, as
Mastodon's `StatusCacheHydrator#hydrate_account` sets the field on a payload
rendered once, eunha sets it on each response for its viewer: every account
object in it, embedded in a post, a notification or a list, is answered with
one query for the follows in both directions.
