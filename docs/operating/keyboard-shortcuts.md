Keyboard shortcuts
==================

The web client's keyboard shortcuts are X's, not those of Mastodon's web client
(see [the divergence](#why-x-s-keys)). Press **?** to list them.

A shortcut is a single key, or **G** followed by a second key within a second
and a half. Shortcuts do nothing while the caret is in a text field, while a
dialog, a menu or the composer is open, or with Command, Control or Alt held,
so the browser's own shortcuts keep their keys and typing is never taken for a
command.


Actions
-------

| Key         | Does                                         |
| ----------- | -------------------------------------------- |
| **N**       | Opens the composer for a new post            |
| **⌘ Enter** | Sends the post (**Ctrl Enter** off Apple's)  |
| **M**       | Opens the composer for a new message         |
| **/**       | Goes to search: the sidebar's box, or Search |
| **.**       | Loads new posts: reloads the page in place   |
| **?**       | Lists the shortcuts                          |

**N**, **M**, **/** and **I** need a signed-in member. The composer takes the
caret as it opens, except on a touch screen.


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


The selected post
-----------------

| Key   | Does                                          |
| ----- | --------------------------------------------- |
| **L** | Favourites it, or takes the favourite back    |
| **R** | Replies, as the post's Reply button does      |
| **T** | Opens its Boost or quote menu                 |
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
| **G T** | Scheduled posts                             |
| **G S** | Settings                                    |
| **G D** | Appearance settings                         |
| **G U** | A profile: asks for a handle, then opens it |

X's **G R** (mentions), **G L** (likes), **G F** (drafts) and **G G** have no
page in eunha's web client to go to, so they do nothing.


Why X's keys
------------

Mastodon's web client has keyboard shortcuts of its own, and several of its
keys mean something else there: **F** favourites, **B** boosts, **Q** quotes,
**M** mentions the author, **O** opens a post, **E** opens its media, **X**
shows a content warning's text, **T** translates, and **G** with a letter goes
to Mastodon's own pages. Most people who come to the fediverse already have X's
keys in their fingers, so eunha uses those. The decision is recorded as
`web-keyboard-shortcuts` in *divergences.toml*.
