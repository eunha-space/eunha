Contributing
============

All Mastodon tables should go in the `public` schema, while tables needed for
Eunha goes in the `eunha` schema.

Use mise for all tasks. See `mise.toml`.

Use [shadcn/ui] CLI when adding components. Don't hand-roll components.

[shadcn/ui]: https://ui.shadcn.com


Building the web frontend
-------------------------

For a server run directly from the checkout, build its web frontend too:

~~~~ sh
mise run frontend
~~~~

This installs the frontend dependencies and writes `frontend/dist`. Run the
server from the repository root so it can find that directory. See
[Building the CLI](../operating/trying.md#building-the-cli) for the Rust binary.
`eunha try` uses the frontend in its container image instead.


Releasing
---------

Eunha Space releases Eunha to crates.io, the downloads and the container image
once a week; `mise run release` releases a commit by hand.
[Releasing](./releasing.md) says how a release is made, when, and how the
crates.io package is built.


Federation
----------

For all federation related tasks, we use [ojak], and extend it when necessary.

The extension Eunha designs for the places ActivityPub scales badly is recorded
in [the protocol extension](../design/protocol.md): the dereference storm a
boost sets off, the absence of backfill, and identity that cannot outlive a
hostname. It is a design record rather than a description of what Eunha does
today, and it says which is which.

[ojak]: https://github.com/eunha-space/ojak


Where code goes
---------------

*src/api/* holds request handlers: they read a request, call what does the work
and answer. The work itself lives outside it, by subject, because jobs, other
servers' activities, moderators and `tootctl` do the same things:

 -  *src/entities/*: what the API answers with, and how rows become it.
 -  *src/statuses/*, *src/accounts/*, *src/collections.rs*, *src/push/*: what
    happens to posts, accounts, collections and notifications.
 -  *src/federation/*: what is sent to other servers and what arrives from them.
 -  *src/http/*: what a request passes before its handler, and how its
    parameters are read.
 -  *src/redis/*: the key prefix, and locks.
 -  *src/db/lookup.rs*: reading an account or a post by its id.
 -  *src/jobs/*: the queue, its workers and the timed tasks.
 -  *src/ruby.rs*: what Ruby's own methods, such as `String#to_i`, make of a
    value.

Nothing outside *src/api/* and *src/web/* may name `api::mastodon`, which
`cargo test` checks. What two callers need moves out of the handler.

A helper lives with its subject. There is no module for utilities, so look for
an existing one where it would belong before writing another.


Request parameters
------------------

A Mastodon endpoint reads its parameters as Rails' `params` does: the body,
whether JSON, form-encoded or multipart, merged with the query string, whose
top-level keys win (`request_parameters.merge(query_parameters)`). Bracketed
form names nest as Rack nests them, so `poll[options][]` is an array under
`poll` and `keywords_attributes[0][keyword]` a hash by index.

Take a handler's parameters with `Params<T>` (or `NestedParams` for the raw
hash, or `Parts` for a body that may carry files) from
*src/http/extractors.rs*, never with axum's `Json` or `Form`, which
refuse the other encodings. All three merge the query string the same way. A
form gives every value as a string, so a field that is not one reads through
the `rails` casts there: `opt_bool` casts as `ActiveModel::Type::Boolean` does
(`"1"`, `"t"` and `"on"` are true, blank is nil), `opt_int` as `to_i`, and
`strings` takes an array, a lone value, or a form's hash by index. Query
structs use the same casts, as `truthy_param?` reads the query string.


Web client navigation
---------------------

Back and forward navigation restore the window's scroll position for each
history entry. New navigation starts at the top. Restoration waits for
asynchronously loaded content and stops when the reader interacts with the page.

Timeline, hashtag, profile post and notification feeds retain their loaded
pages and pagination state when opening a post, so returning can restore a
position beyond the first page without fetching those pages again. These
snapshots are scoped to the history entry, account token and feed parameters,
live only in memory, and retain at most thirty feeds. A fresh visit, such as
choosing Notifications in the sidebar again, shows the newest forty items the
feed held last while it loads current ones; reloading the browser clears the
snapshots. Profile details and pinned posts still refresh on return.


Pages that hold still while they load
-------------------------------------

What is on a page stays where it is as the rest of it comes in. The pieces for
that are in *frontend/src/components/skeletons.tsx*:

 -  A list or a page not known yet is a skeleton of what it usually holds, at
    the height that will have, such as `FeedSkeleton` or `ProfileSkeleton`.
 -  A section whose words are known before its values, such as one in the
    settings, is drawn whole in a `Pending`: its controls, and the values
    marked `data-value`, are the placeholders. `useSectionData` keeps what it
    was last about, for the next visit to start from.
 -  An image has its shape before it loads, from the size the server gives or a
    fixed one (*frontend/src/lib/media-shape.ts*).
 -  What only some have, and is known late, goes last on the page or in among
    posts below the window (*frontend/src/lib/late-row.ts*).
 -  What only some have, but belongs over the posts, has no placeholder, which
    would promise it to everyone: the posts wait until it is known, as with the
    followers one knows on a profile.
 -  What the frame around every page needs, such as whether the server takes
    sign-ups, the server writes into the page
    (*frontend/src/lib/server-meta.ts*).

What this browser has seen already is drawn at once, without a skeleton.


Pages that move one way at a time
---------------------------------

On a phone a page scrolls up and down, or something on it goes sideways with
the finger, and never both:

 -  Nothing reaches past the side of the screen, which would let the page be
    dragged there. What people write and call themselves has words of any
    length. A line of its own breaks one (*frontend/src/styles.css*), and so do
    `DisplayName`, `Handle` and `koreanBreaks` in a row beside something else;
    any other such words in a row take `wrap-anywhere`, or `min-w-0 truncate`.
 -  Whatever follows a finger sideways does so with `useSwipe`
    (*frontend/src/hooks/use-swipe.ts*), which holds the page still meanwhile.
 -  A page whose tabs are swiped between is a `TimelinePager`, which draws the
    tabs beside the open one out of sight before a finger brings them in
    (`useBeside`). What a tab draws reads `PeekContext`: until the tab is the
    page it marks nothing as read and opens no stream, and while the context is
    `still` it fetches nothing it already has something for, and plays nothing.
    The tabs' names are `TabName`s, which light up with the finger as the bar
    under them moves (`drawBar`), rather than once the page is the other tab's.
    A finger drags the pager, but on iPhone and iPad, and for a computer's
    trackpad, the browser scrolls a row of the tabs itself (`TimelineScroller`).
    What a tab holds is in a `.timeline-slide`, which on iPhone and iPad is drawn
    ahead of its place in the row as a swipe lands
    (*frontend/src/lib/landing.ts*).
    The pager stays as the page goes from one tab to another, and is not given
    a key: a finger may have it again before the next page is drawn.

*frontend/e2e/every-page.spec.ts* opens every page the app has with long words
and drags it aslant. A new page goes in `PAGES` of *every-page.ts*, with the
answers it asks the server for.


Buttons with an X
-----------------

Every X that closes a window, takes something off or empties a field is an
`XButton` (*frontend/src/components/ui/x-button.tsx*), whose `size` says where
it is: a circle, dark over a picture, and beside other buttons (`row`) as tall
as a small one, with its rounded corners. On a touch screen it takes a tap some
way around it too, 44 pixels across where there is room, and never over a button
beside it or the text of a field. A box to search or filter with is a
`SearchInput` (*frontend/src/components/search-input.tsx*), which has the X
that empties it.


Search boxes
------------

Every box to search or filter with goes in a `SearchForm`
(*frontend/src/components/search-input.tsx*), so that Enter puts a phone's
keyboard away, off what was found. A page of results does not focus its box as
it opens on a phone, which would raise the keyboard again. A box where Enter
picks from a list or adds to one, and typing goes on, is not in one.


As a phone's keyboard goes
--------------------------

An iPhone lays the page out for the whole screen in one step, while the keyboard
is on its way, and until then cuts off whatever is fixed over the page where the
window ended. What is made for this is shared, and nothing does it by itself:

 -  A window that fills a phone's screen, or a sheet, takes `useSeen`
    (*frontend/src/hooks/use-still-page.ts*), which `SheetGrip` has already. It
    has the window's foot glide down after the keyboard, and covers the page
    below it with a part of the page itself (`page-foot`), in the window's
    colour.
 -  What is stuck to the foot of the page, as the box to write in under a chat,
    has the attribute `data-at-foot`, and glides down too
    (*frontend/src/lib/keyboard-glide.ts*).
 -  How much is seen above the keyboard is `seenHeight`
    (*frontend/src/lib/keyboard.ts*), not `visualViewport.height`, which in
    Chrome on Android counts the system's bar behind the keyboard as seen.

As the keyboard comes up, an iPhone holds the page's frames back, and puts what
is fixed over the page out of sight until the page is laid out anew. So a tap on
a field in a sheet has the sheet go to where the keyboard is about to end, by
the height it had last (`eunha:keyboard` in the browser's storage), and only
then gives the field the focus. While the keyboard is up, the sheet is a part of
the page (`data-in-page`). If no keyboard comes, as with one of keys connected,
the sheet goes back down, and stays there for the next tap.

A sheet sets off once it has been drawn, not as it is made (`SheetGrip`): the
time it takes to make would be taken from what is seen of it coming up.


Web client translations
-----------------------

The web client's text goes through [react-intl], as Mastodon's does. Each
message has an id and its English in the code. Components use
`FormattedMessage` or `defineMessages`; code outside React, such as a toast
or a helper, calls `t` from *frontend/src/i18n.tsx*:

~~~~ tsx
const messages = defineMessages({
  bookmarks: { id: 'column.bookmarks', defaultMessage: 'Bookmarks' },
  feeds: { id: 'eunha.navigation.feeds', defaultMessage: 'Feeds' },
})

toast.success(t({ id: 'eunha.common.saved', defaultMessage: 'Saved.' }))
~~~~

A sentence is one message with placeholders, never pieces joined in JSX, so
that a translation can reorder it. Counts take an ICU plural, and markup in a
sentence is a rich-text tag (`<strong>…</strong>`) or a value. Text made when
a module loads would not follow a change of language, so a list of labels
beside a component holds descriptors or getters and calls `t` when it renders.
A descriptor not written inside a `t` call is wrapped in `defineMessage`, or
`i18n:extract` does not find it.
Dates and numbers are formatted in `currentLocale()`.

Where a message means what one of Mastodon's means, it takes Mastodon's id, so
Mastodon's translations of it can be used; its English stays Eunha's own
wording. There are two places to look in the tracked release:

 -  the web client's *app/javascript/mastodon/locales/en.json*, whose ids are
    used as they are;
 -  the Rails locales in *config/locales/*, whose keys are used under
    `mastodon.`, such as `mastodon.admin.roles.privileges.invite_users`.
    `%{name}` becomes `{name}`, a key with plural forms becomes an ICU plural,
    and an `_html` key can be used when its markup is tags without attributes.

A message Mastodon has no counterpart for gets an id under `eunha.`.

The catalogs are in *frontend/src/locales/*:

 -  *en.json* lists every message, as `pnpm run i18n:extract` finds them.
 -  *mastodon/ko.json* is Mastodon's Korean for the ids Eunha reuses, written
    by `pnpm run i18n:import-mastodon` from the release *mastodon.toml*
    tracks. It needs a Mastodon checkout at `$MASTODON_REPO` or
    *~/Git/mastodon*. Don't edit it by hand.
 -  *ko.json* is Eunha's Korean: every `eunha.` message, any of Mastodon's
    that Mastodon has not translated, and any of Mastodon's Eunha words
    differently. It wins over *mastodon/ko.json*.

After changing messages:

~~~~ bash
cd frontend
pnpm run i18n:extract
pnpm run i18n:import-mastodon
pnpm run i18n:check
~~~~

CI runs `i18n:check`, which fails when *en.json* is stale, when a message is
in neither Korean catalog, when a translation takes other placeholders or tags
than its English, and when *scripts/i18n-scan.mjs* finds text in the code that
does not go through react-intl. A string that is not interface text (a CSS
value, a key, a log line) is marked with an `i18n-ignore` comment on its line
or the line before. A message missing from a catalog shows in English.

The interface language is the account's `users.locale`, chosen in the account
menu, then the language chosen in the browser, then the browser's own, then
English (*frontend/src/i18n.tsx*). The client is offered in English and Korean
only; see `web-interface-languages` in
[divergences](../mastodon/divergences.md). The browser tests run in English.

[react-intl]: https://formatjs.github.io/docs/react-intl/


Web client tests
----------------

The web client's browser tests live in *frontend/e2e/*. They build the web
client for production and run against `vite preview`, and each test answers
the API calls it needs itself, so no backend is involved. CI runs them on
every push along with the typecheck:

~~~~ bash
cd frontend
pnpm run build
pnpm exec playwright test
~~~~

A built page is a few bundled files, where the dev server sends hundreds of
modules for every test's first page, so the whole run takes less than half as
long. `E2E_DEV=1` runs them against the dev server instead, which needs no
build and reuses one already running, for going over a few tests while
changing the code.

The server they start listens on a port derived from the checkout's path, not
Vite's 5173, so a `pnpm run dev` left running in another checkout is never
mistaken for this one's. Set `E2E_PORT` to choose the port yourself.

A fake API response should have every field the real one always has. The
client reads them without checking, as it may.

What the server streams comes from `streaming` in
*frontend/e2e/streaming.ts*. Each part of a page that listens has a connection
of its own, so a test waits for its `ready` before it sends anything.

The address changes before the page at it is drawn. A test that goes on to
press, drag or measure something waits for `isStill`, in
*frontend/e2e/still-page.ts*, after it has looked at the address.
