Emoji reactions
===============

A member can react to a post with an emoji, as on Misskey: a Unicode emoji or
one of the instance's own custom emoji. A post shows its reactions under its
buttons, each with how many reacted with it, most first, except red hearts,
which its like count stands for. Choosing a reaction there reacts with the same
emoji, and choosing your own takes it back; the smiley button beside
**Favourite** opens the emoji picker to react with any other.

Mastodon has reactions only for announcements, so this is Eunha's own
(`emoji-reactions` in the divergences).


One reaction is a favourite
---------------------------

A reaction is a favourite with an emoji. Each member has one per post, as on
Misskey: reacting again with another emoji moves the reaction, and reacting
to a post already favourited adds the emoji to that favourite. Taking a
reaction back unfavourites the post, and unfavouriting it takes the reaction
back. The favourite count counts every reaction.

So a server that knows nothing of reactions still sees something sensible: a
Mastodon server receives a reaction as a favourite, and its members' favourites
of an Eunha post count among its favourites here, without an emoji.

The emoji is kept in `eunha.favourite_reactions`, beside the favourite in
Mastodon's `favourites` table, and is removed with it.


Red hearts that look alike
--------------------------

The red heart (❤️) and the heart suit (♥️) are shown and counted as one red
heart, each with or without the variation selector that Misskey leaves off the
emoji it sends. Otherwise the same heart would be two reactions.

Only what is shown is merged. The emoji each account chose is what is kept and
sent, so other servers see it as before. Taking the red heart back takes back
whichever of them the member had chosen. Every other heart is its own reaction,
whatever its colour.


Federation
----------

A member's reaction to a remote post is a `Like` to the author's inbox, as a
favourite is, with the emoji as its `content` and as Misskey's
`_misskey_reaction`, and a custom emoji's `Emoji` tag, which is how Misskey
writes its own reactions. Moving a reaction to another emoji sends an `Undo`
of the old `Like`, then a new one. Should the two arrive the other way round,
the `Undo` leaves the new reaction, as it names the old one's `Like`.

A reaction to a direct message goes to more servers than the author's
([below](#in-direct-messages)).

The reactions to a public or unlisted post are also listed in its
`emojiReactions` collection ([FEP-c0e0]), and those
to a remote post are read from its server's when a member opens its thread (see
[remote replies](./remote-replies.md#who-liked-and-boosted-a-post)).

Of what arrives, as for favourites, only reactions to local posts are kept,
and those to direct messages by the people they are between:

 -  A `Like` with an emoji in `_misskey_reaction` or `content` (Misskey and
    its forks) is a favourite with that emoji. One without is a plain
    favourite. Its `Undo` takes both away.
 -  An `EmojiReact` (Pleroma and Akkoma) is a reaction too. If the account
    had not favourited the post already, its `Undo` also takes away the
    favourite it made; an earlier `Like` stays.
 -  A custom emoji is read from the activity's `Emoji` tag and kept as the
    reacting server's, as a post's emoji are kept as its author's server's.
    A `:shortcode:` that no tag draws, or text that is not an emoji, is no
    reaction.

A member can react only with a Unicode emoji or one of this instance's
enabled custom emoji; another server's custom emoji are shown and counted but
cannot be chosen, as on Misskey.

What a [protected account](./accounts.md#protected-accounts) likes or reacts
to is shown only to its followers, and sent to the author's server only if the
author is one.

[FEP-c0e0]: https://w3id.org/fep/c0e0


In the web client
-----------------

A post draws each reaction as a small chip with its count: a Unicode emoji as
text, a custom emoji as its image. The chips sit under the post's buttons, not
above them, so the buttons stay where they are when a post gets its first
reaction. A post's **Likes** list shows, beside each person who reacted,
the emoji they reacted with. The like count opens it, as the repost count opens
who reposted, and so does holding a finger on the like or repost button, whether
or not the count is shown. Holding a finger on a chip opens the list with only
those who reacted with that emoji, another server's custom emoji included,
though a member cannot choose those.

On a touch screen, holding a finger on a post selects text only in what its
author wrote: the post's text and its content warning. The names, times and
buttons around it are not selected. A mouse can select all of it.

Red hearts have no chip. A heart is how the web client draws a like, so a
chip with fewer hearts than the post has likes looked like a wrong count. They
are in the like count, with the plain favourites and every other reaction, and
the API still lists them.

With the member's `show_remote_reactions` off (`web.show_remote_reactions`; on
unless turned off through `PATCH /api/eunha/v1/preferences`, as the settings
page has no switch for it), other servers' custom emoji are not drawn. Those
reactions then have no chip either and are only in the like count, as Mastodon
shows every reaction as a favourite, and the **Likes** list shows a heart for
them. Unicode emoji and this instance's custom emoji are still shown.


In direct messages
------------------

A chat says who reacted to each message, not only how many: under a message
are the emoji it got, each with the faces of up to three who chose it.
Pressing them, with a mouse or a finger, lists everyone by name with their
emoji. A plain favourite, which is what the heart beside a message makes,
counts with the red hearts there, since the two look the same. An open chat
shows a reaction as it is made or taken back
([streaming](../mastodon/streaming.md#channels-and-what-reaches-them)).

Holding a finger on a message offers ❤️ 👍 😂 😮 😢 🙏, and the emoji picker for
any other, and under them Reply, Copy and what else can be done to the message;
with a mouse or the keyboard, the smiley button beside the message offers the
emoji. Choosing the emoji you reacted with takes it back. Since a held finger
reacts, it does not select the message's text: **Copy** copies it.

A reaction to a direct message, and its `Undo`, are sent to the server of
everyone the message is between, whoever wrote it, not only to its author's
(`direct-message-reactions-reach-the-chat` in the divergences). Somebody who
blocked the member, or whom the member blocked, is sent no reaction. Of those
that arrive, a direct message keeps only the ones by the people it is between.

So everyone in a group on Eunha servers sees the reactions of everyone else on
one. What other software does with a group's reactions is its own:

 -  Mastodon sends a favourite only to the message's author, and ignores one
    of a message its own members did not write. Its members see no others'
    reactions, and theirs reach only the author's server.
 -  Misskey sends a reaction to everyone a note is for, as Eunha does, and
    shows those it is sent. It takes one back only from the author's server.


API
---

The API is Pleroma's, which clients that show reactions already use:

 -  A status entity carries its reactions as `pleroma.emoji_reactions`, each
    with `name` (the emoji, or a custom emoji's shortcode, followed by
    `@domain` for another server's), `count`, `me`, and a custom emoji's
    `url` and `static_url`. A post with no reactions has no `pleroma` key, so
    the entity is Mastodon's.
 -  A direct message that somebody favourited or reacted to also has
    `reacted_by`, first to last: each with the `account`, and the emoji's
    `name`, `url` and `static_url` as above, with a `name` of null for a plain
    favourite. It leaves out the same accounts as the list below. Other posts
    do not have it, as there may be any number.
 -  `GET /api/v1/pleroma/statuses/:id/reactions` lists the reactions with
    the `accounts` that made each, leaving out those suspended, blocked either
    way, or muted, as `favourited_by` does. `…/reactions/:emoji` lists one.
 -  `PUT /api/v1/pleroma/statuses/:id/reactions/:emoji` reacts, and
    `DELETE` takes the reaction back; both need `write:favourites` and return
    the status. An emoji that is neither Unicode nor one of this instance's is
    refused with 422.

A reaction notifies the post's author as a favourite, as it is one, unless the
post is a direct message: a like or a reaction to one is no notification
(`direct-message-reactions-not-notified` in the divergences).
