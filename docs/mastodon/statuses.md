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

Eunha recorded histories another way until migration 033; see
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


Editing a post with a poll
--------------------------

An edit says what the post now is, whole, so on Mastodon one that sends no
`poll` deletes the poll the post had, and its votes. `keep_poll`, a parameter of
Eunha's on `PUT /api/v1/statuses/:id`, leaves the poll as it is: its votes stay,
it ends when it was going to, and nobody is notified of it again. A `poll` sent
as well wins. The web client's editor changes a post's text and content warning
alone, so it sends `keep_poll`, and the post's `sensitive` as it was. See
[divergences](./divergences.md).


Mentions
--------

An edit mentions whoever its text now names, as `ProcessMentionsService`
does. Whoever it no longer names stays mentioned, silently: they keep seeing a
direct post, but the post no longer shows them as mentioned, is not
addressed to them, and does not tag them. Naming them again makes the mention
active again. An account the author blocks, or one on a domain the author
blocks, is never mentioned, and a mention of it made before is removed.

Each of a post's `mentions` also has the person's `display_name`,
`avatar_static` and `emojis`, which Mastodon's do not. The web client draws a
mention in a post's text with them, as a chip of the picture, `@user` and the
name, with the whole handle as its tooltip. The picture loads from wherever the
person's avatar does, which for someone on another server can be that server.

A direct message goes to whoever it mentions, so on Mastodon naming someone in a
chat sends them the message. `only_mention[]`, a parameter of Eunha's on
`POST /api/v1/statuses` and `PUT /api/v1/statuses/:id`, lists the ids of the
accounts a post may mention: the handle of anyone else in its text stays plain
text, and they are neither notified nor sent it. Without the parameter, as from
other apps, everyone named is mentioned. See [divergences](./divergences.md).

A new message in the web client starts from a window of its own, which asks
only whom it is to, and which fills the screen on a phone. People are found by
name or handle, and those the member has chats with or follows are listed before
anything is typed. A whole handle that no account here has is looked up on its
own server. Choosing somebody opens the chat with them at once, at
`/messages/@bob`: the one they already have, or an empty one that the first
message starts. Several people are chosen only under **Create group**, in the
same window, which takes two or more and, if the member likes, a name.
**Create** opens the chat with them all, at `/messages/@bob,@carol`.

The message box in a chat sends it with whom the chat is with, when writing
and when editing. The box starts each message with their handles, which other
servers and apps expect, and the client leaves those out of what it shows.

A chat is every direct message between the same people. Mastodon starts a
conversation with every message that answers nothing, so two people have many,
and `GET /api/v1/conversations` lists each, as other apps expect. The web client
uses Eunha's own endpoints, which gather them by whom they are with
(`account_conversations.participant_account_ids`):

 -  `GET /api/eunha/v1/chats` lists the chats, newest first, each a
    `Conversation` with the `id` of its newest one, unread if any of them is,
    and with `account_ids`, whom it is with. `account_ids[]` asks for the chat
    with exactly those people.
 -  `GET /api/eunha/v1/chats/messages` is the messages of the chat with exactly
    `account_ids[]`, newest first.
 -  `POST /api/eunha/v1/chats/messages` sends `text` to exactly `account_ids[]`,
    with `in_reply_to_id`, `media_ids[]`, `language`, `chat_name` and the
    `Idempotency-Key` header as `POST /api/v1/statuses` has them, and answers
    with the post. Anyone named in `text` is not sent it. When it would not
    reach one of them, because the account is gone or suspended or the member
    blocks it or its server, it is refused with a 422 and sent to nobody, as it
    would otherwise start another chat with the others.
 -  `POST /api/eunha/v1/chats/read` and `DELETE /api/eunha/v1/chats` read, or
    take off the list, every conversation of the chat with exactly
    `account_ids[]`, and answer 404 when there is none.

Deleting the last message of a chat in the web client goes back to the list of
chats, which leaves the chat out at once, though the server may go on listing it
until the message's removal has run.

Whom a chat is with is what names it, as its `id` is another once a new thread
starts. `account_ids` is everyone in it but the member, or the member alone for
their notes to themself. An account since removed is still in it, while
`accounts` leaves it out, so a client goes by `account_ids`. Asking for
messages or a name, sending, reading or removing without any `account_ids[]` is
refused with a 422, rather than taken to be the notes, and so is any id that
cannot be read, rather than left out. The `conversation` event of the
[streaming API](./streaming.md) has `account_ids` too, and
`GET /api/v1/conversations` does not.

Different people make a different chat, always. Nobody can be added to one: the
button in a chat's header opens **Create group** with its people chosen, for the
writer to add others. Sent to them all, it answers nothing, so it starts a
conversation in other apps too, and has none of the messages from before.

The two lists take `limit` and `max_id`, and page by the `Link` header. A reply
that takes a thread of messages to other people is in the chat with those
people. Posts in the thread that are not direct messages are shown above the
chat. See [divergences](./divergences.md).

A group, a chat with two or more other people, can have a name of up to 50
characters, which Mastodon has nowhere for. The one it is started with is
everyone's: what the author of its first message called it when they sent it.
It is kept in `eunha.chat_names` by who is in the chat. The same people have one
group, so choosing them again under **Create group** with another name renames
it for the member alone.

Anyone in a group can rename it in its header, for everyone in it or, with
**Rename only for me**, for themself. Renaming it for everyone sends a message
that says so, so that everyone in the chat, whatever they read it with, sees who
did it. The newest name stands. What each person last renamed the group to is
kept (`eunha.chat_renames`), and somebody who blocks one of them has the newest
name of the others. The name stays when the message is deleted. A name of one's
own (`eunha.own_chat_names`) goes before everyone's until it is emptied, or its
owner renames the group for everyone.

 -  `GET /api/eunha/v1/chats/name` gives the `name` the member sees for the
    chat with exactly `account_ids[]`, or `null`, whether or not it has a
    message yet, and as `own` whether only they see it. A chat in
    `GET /api/eunha/v1/chats` has its `name` too.
 -  `PUT /api/eunha/v1/chats/name` sets the member's own, for `account_ids[]`
    and `name`; a blank `name` takes it off.
 -  `chat_name`, a parameter of Eunha's on `POST /api/v1/statuses`, renames the
    group a direct message is sent to for everyone. The post is refused when
    its text does not have the name in it, when it is not a direct message to
    two or more others, and when it is scheduled.

Each direct message in a group that has a name for everyone carries it in its
Note, as `chatName` (`https://eunha.social/ns#chatName`). Another Eunha server
takes it from the first message of the chat it has. The message that renames the
group has `chatNamedAt` beside it, the time it was renamed, and later ones are
taken only from such a message, for its author, and only when its text has the
name in it. Its author is in the chat, having signed a message to it, which is
all that renaming it takes. When two people rename it at once, every server ends
with the later of the two; a time still to come counts as the time it arrived. A
server that never gets the message keeps the older name. A member's own name is
never sent. Mastodon and other software leave both out, so people there see
ordinary direct messages with everyone's handles, the one about the name
included, and cannot rename the group. A message that mentions somebody this
server has yet to fetch does not name the chat.

A post that replies to nothing but opens with a mention of someone else, such
as `@alice hello`, is taken for a reply to that account in the timelines, as
Twitter and X take it; Mastodon does not do this. A follower's home feed and
lists take it only where they would take a reply to `@alice`, so a follower who
does not follow `@alice` does not see it, and the local and federated timelines
and their streams leave it out. On its author's profile the web client shows it
under **Replies** and not under **Posts**: it asks
`GET /api/v1/accounts/:id/statuses` with `exclude_leading_mentions=true`, a
parameter of Eunha's, beside `exclude_replies`; apps that do not send it get
Mastodon's list. Anything before the `@`, as in `.@alice hello`, makes it an
ordinary post. It stays an ordinary post in the API and in ActivityPub, so
other servers show it to everyone. Nothing about it is stored: the start of the
post's text is read when a timeline is, so older and imported posts are read
the same way. A post that opens by mentioning its own author is an ordinary
post. When a post from another server opens by mentioning an account this one
could not fetch, no follower's home feed or lists take it, since nobody here
follows that account; whom it also mentions still gets it. Where the post opens
with several mentions, the first one decides. See
[divergences](./divergences.md).


Replies to and quotes of a post that mentions you
-------------------------------------------------

A local account mentioned in a post is notified of each direct reply to it and
each quote of it (*src/mentioned\_posts.rs*,
`replies-and-quotes-notify-the-mentioned` in the
[divergences](./divergences.md)). Mastodon tells them only of a reply that
mentions them too, which is still a `mention` and nothing more. A reply further
down the thread counts only if the post it answers mentions them.

It is a `status` notification, the type of the bell on a profile, because every
client can show one; an app may word it as “just posted”. Eunha's web client
and the push title say what happened. A push goes to whoever has alerts for
mentions or for new posts.

Nobody is told of a direct message this way, or of a post more than six hours
old when it arrives. Unlike the bell's, these notifications may come from
strangers, so the notification policy filters them. Blocking or muting the
author of either post stops them, and so does muting the conversation.

Only a reply or quote this server receives can notify. Another server sends one
here when an account here follows its author or is mentioned in it, or when it
answers a post from here; otherwise it may never arrive.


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

A profile's *Posts* and *Replies* tabs gather the posts of a thread that they
have loaded into one row the same way, but add nothing above a reply: a post
the tab has not loaded is not shown.

The posts above come with the timeline, as X's do, so a row is drawn whole and
nothing is put in above a post already on screen. The web client asks for them
with `with_above=true` on `GET /api/v1/timelines/home`, and each reply then has
an `above`: `posts`, the conversation's first post and the one the reply
answers, and `skipped`, the ids of those between, all as far as the viewer may
see them. A reply that continues its author's own post in the same page has
none, since the two are one row. Without the parameter the response is
Mastodon's. Only what the server already has is read; no
[remote thread is walked](../operating/remote-replies.md#when-a-thread-is-opened).

A reply that arrives over the stream, or that the reader has just written, is
asked for by itself, from `GET /api/v1/statuses` with the same parameter, and
drawn once the answer is here. After five seconds without one it is drawn on
its own, and stays so until the timeline is next loaded.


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
(`UndoAnnounceSerializer`). Eunha left local boosts' `uri` empty until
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
policy with a flag Eunha does not know, or `denied`, which is also the answer
to nobody signed in. A local account allows everyone unless it is locked, when
only its followers and itself, or nobody when it is not discoverable.

Eunha renders accounts in many places that do not know who is asking, so, as
Mastodon's `StatusCacheHydrator#hydrate_account` sets the field on a payload
rendered once, Eunha sets it on each response for its viewer: every account
object in it, embedded in a post, a notification or a list, is answered with
one query for the follows in both directions.
