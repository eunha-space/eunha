Keyboard shortcuts
==================

The web client's keyboard shortcuts are X's, not those of Mastodon's web client
(see [the divergence](#why-x-s-keys)). Press **?** to list them.

A shortcut is a single key, or **G** followed by a second key within a second
and a half. Shortcuts do nothing while the caret is in a text field, while a
dialog, a menu or the composer is open, or with Command, Control or Alt held,
so the browser's own shortcuts keep their keys and typing is never taken for a
command.

Keys work under any input source, not only English. With 두벌식 Hangul,
Cyrillic, kana or another layout whose keys are not Latin letters, a shortcut
is the key at the same place on a US keyboard: **ㅓ** is **J** and **ㅎ ㅜ** is
**G N**. A Latin layout such as Dvorak or AZERTY keeps its own letters.


Actions
-------

| Key         | Does                                         |
| ----------- | -------------------------------------------- |
| **N**       | Opens the composer for a new post            |
| **⌘ Enter** | Sends the post (**Ctrl Enter** off Apple's)  |
| **M**       | Opens the window a new message starts from   |
| **⌘ K**     | Opens the search and go-to palette (below)   |
| **/**       | Goes to search: the sidebar's box, or Search |
| **.**       | Loads new posts: reloads the page in place   |
| **?**       | Lists the shortcuts                          |

**N**, **M**, **/** and **I** need a signed-in member. **N** starts a new post
on every page, also where a phone's button to write starts a message or a
mention. The composer window takes the caret as it opens, on a touch screen
too, where it fills the screen and the keyboard comes up with it; the composer
on the share page does not take it there.

**⌘ K** is **Ctrl K** off Apple's systems, and unlike the other keys it works
with the caret in a text field too.


The search and go-to palette
----------------------------

**⌘ K** opens a box that goes to a page or, for a signed-in member, searches.
It lists the pages of the sidebar and its account menu, with Search, Lists,
Hashtags, Scheduled posts, Settings and Appearance settings; typing narrows
them by name. A member's words are also searched for people, hashtags and
posts on this server, five of each, as they type. The first row, **Search for
“…”**, opens the Search page with the same words, which also looks up a handle
or a link on another server.

**↑** and **↓** move, **Enter** opens, and **Escape** or **⌘ K** again closes
it. As results come in, the first row stays selected, so **Enter** searches
for the words, until the arrows pick another. A phone, with no key to press,
has the drawer's Search row instead. Signed out, it only goes to pages, as
search is a member's (`no-search-for-visitors`). The palette is the
`web-command-palette` addition in *divergences.toml*.


Moving through posts
--------------------

| Key       | Does                                     |
| --------- | ---------------------------------------- |
| **J**     | Selects the next post                    |
| **K**     | Selects the previous post                |
| **Space** | Scrolls down a page, as the browser does |
| **Enter** | Opens the selected post                  |
| **O**     | Opens the selected post's first image    |
| **I**     | Opens Messages                           |

With no post selected, **J** and **K** select the first post on screen. A
selected post is outlined and holds keyboard focus; clicking into a post
selects it too. With several columns, **J** goes down one column and on into
the next.

The page glides to the post in a quarter of a second, no further than it takes
to show it whole. Pressed again on the way, or held down, **J** and **K** go on
from there and faster, so the page keeps up with the selection. Any other key
finds the page already there, and a wheel, touch or click stops it where it is.
A reader who asked for less motion is taken straight to the post.


The selected post
-----------------

| Key   | Does                                          |
| ----- | --------------------------------------------- |
| **L** | Likes it, or takes the like back              |
| **R** | Replies, as the post's Reply button does      |
| **T** | Opens its Repost or quote menu                |
| **S** | Copies the link to the post on its own server |
| **B** | Bookmarks it, or takes the bookmark back      |
| **U** | Mutes its author                              |
| **X** | Blocks its author, after asking               |

Each key does what the post's own button or menu row does, so a visitor's
**L**, **R** and **T** ask for their own server, as those buttons do.


Going to a page
---------------

| Keys    | Goes to                                     |
| ------- | ------------------------------------------- |
| **G H** | Home                                        |
| **G E** | Explore                                     |
| **G N** | Notifications                               |
| **G P** | Your profile                                |
| **G I** | Lists                                       |
| **G M** | Messages                                    |
| **G B** | Bookmarks                                   |
| **G L** | The posts you liked                         |
| **G F** | Drafts                                      |
| **G T** | Scheduled posts                             |
| **G S** | Settings                                    |
| **G D** | Appearance settings                         |
| **G U** | A profile: asks for a handle, then opens it |

X's **G R** (mentions) and **G G** have no page in Eunha's web client to go to,
so they do nothing.


Why X's keys
------------

Mastodon's web client has keyboard shortcuts of its own, and several of its
keys mean something else there: **F** favourites, **B** boosts, **Q** quotes,
**M** mentions the author, **O** opens a post, **E** opens its media, **X**
shows a content warning's text, **T** translates, and **G** with a letter goes
to Mastodon's own pages. Most people who come to the fediverse already have X's
keys in their fingers, so Eunha uses those. The decision is recorded as
`web-keyboard-shortcuts` in *divergences.toml*.
