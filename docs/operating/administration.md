Administration
==============

Mastodon's web admin has pages for running the server as well as moderating
it: the server settings, rules, roles, announcements, the servers it federates
with, relays, invites, webhooks, follow recommendations, software updates and
the dashboard. None of them has an API upstream. Eunha serves each over REST
endpoints of its own, at the paths Mastodon's admin API would use, asking for
the permission Mastodon's policy asks for and writing the audit log entries
Mastodon's controllers write. The web client's administration pages under
`/admin` are built on them. They have a window of their own rather than the
reading column: a bar across the top with the way back, every page the role
may open down the side, and the page across the rest. `/admin` is the
dashboard; a role without `view_dashboard` goes on to the first page it may
open. They are recorded as
`server-administration-rest-api` in *divergences.toml*; no Mastodon client
calls them. For the moderation half, see [moderation](./moderation).

The side lists each page as a row of its own, grouped by what it is for
rather than by Mastodon's menu:

 -  Dashboard, Branding, Visitors, Appearance and About, under no heading: what
    the server is to everyone who visits, and what a new one sets up first
 -  *Moderation*: Reports, Accounts, Appeals, Warning presets, Audit log
 -  *Blocks*: IP rules, email domains, email addresses, usernames
 -  *Members*: Registrations, Invites, Roles
 -  *Community*: Server rules, Terms of service, Announcements, Email
    newsletters, Custom emoji
 -  *Discovery*: Discovery, Follow recommendations, Trending links, Trending
    posts, Trending hashtags, Publishers, All hashtags
 -  *Federation*: Federation settings, Instances, Domain blocks, Domain
    allows, and moderation subscriptions while they are turned on
 -  *Advanced*: Content retention, Software updates, Server health, Crawler
    controls, Relays, Webhooks, and FASP while it is turned on: the technical
    pages most administrators never need to open

A group's heading folds it, and the browser remembers which are folded.
*Advanced* starts folded; the others start open. A folded group still shows
the page that is open, and its heading counts what waits in the pages it
hides. A filter at the top finds a page by its name or its group's, folded or
not, and the theme switch and the language sit at the foot. Reports, Accounts,
Trending hashtags, Appeals and Server health show what waits in them.

In [limited federation
mode](./instances#signed-fetches-and-limited-federation), the pages and
settings it changes say so. Relays are dimmed in the side, since a relay does
not work there (see [relays](#relays)). Instances, Domain blocks and Relays
open with a note on what the mode does to them: Instances lists the allowed
servers alone and takes none of its filters, and a domain block matters only
for a domain that is also allowed. On the settings pages, the publishing of
discovered servers and of activity statistics, which the mode turns off
whatever they say, are dimmed, with a note under each; the feed access
settings and Show domain blocks keep a note that a visitor who is not signed
in sees nothing, so *Everyone* reaches signed-in users at most. The web client
learns the mode from the instance API's `configuration.limited_federation`.


Server settings
---------------

`GET /api/v1/admin/settings` returns every key of Mastodon's
`Form::AdminSettings`, and `PATCH` saves the keys it is given and no others,
as each of Mastodon's settings pages posts only its own. Both need
`manage_settings`. The values are the ones in Mastodon's `settings` table,
YAML-encoded the same way, so a database edited here reads the same in
Mastodon. The web client splits them across Mastodon's seven pages, branding,
about, registrations, discovery, crawler controls, content retention and
appearance, and two pages of its own, visitors and federation. Visitors gathers
what someone who is not signed in finds: the landing page from Branding, and
access to the live and hashtag feeds, of local and remote posts, from
Discovery. Crawler controls holds `noindex` with the robots.txt settings, as
Mastodon 5.0's does. Federation, listed with the other federation pages,
gathers the settings about other servers from About and Discovery: who is shown
the domain blocks and why, and publishing the discovered servers.

A save is validated as Mastodon validates it, and refused whole with a 422 and
Mastodon's messages, such as
`Validation failed: Registrations mode is not included in the list`. A contact
username must name a local account, and the contact address and username must
both be present once either is given. Saving settings is not logged, since
Mastodon does not log it either.

The thumbnail, mascot, app icon and favicon are uploaded with the settings as
files in a multipart body. Each is a `site_uploads` row, stored where
Paperclip stores it and rendered in Mastodon's styles: the thumbnail at
1200×630 and 2400×1260 with a blurhash, the app icon at each Apple and Android
size, the favicon at 16, 32 and 48 pixels.
`DELETE /api/v1/admin/site_uploads/:id` removes one.

A settings page's body may be up to 99 MB, as Mastodon's nginx configuration
takes, so a camera's photo can be uploaded as it is. Each file is decoded
once, on a blocking thread, turned upright as its Exif orientation says, and
recorded under the type its bytes are rather than the one the browser sent.
A large picture is shrunk once to twice its largest style before the styles
are drawn from it, so an app icon's nineteen styles of a 48-megapixel photo
take under a second rather than several. HEIC, HEIF and AVIF (a phone's
`.heic`, a camera's `.hif`) are refused, as Mastodon refuses them, with a
reason in the log; export them as JPEG or PNG first.

Eunha adds a fifth, `background`, kept as it was given: its web client draws
it behind every page, as large as the window, as Misskey draws an instance's
background. The reading column, the advanced layout's
columns, the rail and the right sidebar stand on grounds of their own, so they
stay legible over any picture. The rail is two cards, its links and the
account at its foot, each as tall as what it holds, so the picture shows
between them rather than behind a panel the window's height. It is offered as
`background` by `/api/eunha/v1/instance`, not by Mastodon's instance API.

The Appearance page says how the background is drawn, with a preview in the
light and dark themes and in a wide and a tall window. Each is a setting of
its own, offered together as `background_options` by
`/api/eunha/v1/instance` while there is a background:

| Setting                  | Values                                               | Default  |
| ------------------------ | ---------------------------------------------------- | -------- |
| `background_fit`         | `cover`, `contain`, `tile`, `stretch` or `original`  | `cover`  |
| `background_focal_point` | `x,y`, percent from the picture's left and top edges | `50,50`  |
| `background_tile_width`  | a tile's width, 16 to 4000 pixels                    | its own  |
| `background_fill`        | `#rrggbb` behind the picture                         | the page |
| `background_fade`        | 0 to 90 percent blended into the page's colour       | 0        |
| `background_dark_fade`   | the same in the dark theme                           | the same |
| `background_blur`        | 0 to 20 pixels                                       | 0        |
| `background_phones`      | `drawer` or `none`                                   | `drawer` |

The focal point is the part of the picture kept in view when a window crops
it; `cover` and `contain` are anchored there and a tile starts from it. The
picture stays put while the page scrolls: a timeline has no end, so a picture
scrolled with it would be stretched over the whole of it. Two more uploads may
take the background's place: `background_dark` in the dark theme, and
`background_portrait` in a window taller than it is wide, for a picture whose
subject a narrow crop would lose. On a phone the reading column fills the
screen and hides the background, so with `background_phones = drawer` it is
drawn behind the navigation drawer, the portrait picture if there is one. The
sign-in page and the others the server draws itself are cards with the
background around them, on a phone too unless `background_phones = none`.
An uploaded thumbnail is shown as the server's banner at the top of the
About page, on the overview, and where an empty local timeline introduces the
server to visitors. Unlike Mastodon's web client, Eunha shows it nowhere else,
and with no thumbnail uploaded the About page has no banner rather than the
default picture below.

With no thumbnail uploaded, the instance API names the web frontend's own
picture, `/images/preview.png`, and describes it, where Mastodon names and
describes its mascots; with no app icon, it names the frontend's
`/icons/android-chrome-<size>x<size>.png` at each Android size. A page's
head names the favicon and app icon too, or else the frontend's
`/icons/favicon-<size>x<size>.png` and
`/icons/apple-touch-icon-<size>x<size>.png`. All of them are cut from the
brand symbol by `mise run site:images`. The `icon_url` key of the
instance configuration, which Eunha showed before it had uploads, is no longer
read, and a server that finds it set warns.

### What the settings drive

The web client keeps the last loaded instance branding while navigating,
so the sidebar's domain, title and icon stay visible while it refreshes the
instance details.

The web client offers the local timeline (`/local`) to whoever
`local_live_feed_access` lets read it, and the federated timeline (`/public`)
to whoever `remote_live_feed_access` does, as tabs over the timeline and, for
visitors, as rows in the desktop sidebar and mobile drawer. It does so as
Mastodon's web client shows its live feeds: everyone when it is `public`, the
signed in when it is `authenticated`, and otherwise only a role whose
permissions carry the `view_feeds` bit. Like Mastodon's client, that last check
reads the bit alone, so a role with only `administrator`, which the server lets
read the feeds, is not offered them. Unlike Mastodon, Eunha defaults
`remote_live_feed_access` to `authenticated`, so a visitor sees the local
timeline and not the federated one until an administrator saves `public`. A
visitor who opens `/public` while it is not `public` is sent to `/`. In limited
federation mode, unlike Mastodon, nobody is offered the federated timeline,
whatever `remote_live_feed_access` says: it is left out of the timeline's tabs,
the sidebar, the phone menu, the command palette and the advanced layout's
columns, and `/public` sends everyone to `/`. The API still serves the feed to
whoever the setting lets read it.

What a visitor finds at `/` is **Landing page for new visitors**
(`landing_page`), on the Visitors page beside the feed access settings, which
unlike in Mastodon is `local_feed` until an administrator saves another:

 -  `local_feed`: the local timeline, under the server's name and description
    if it has one, and a link to About. While it has no posts, what the About
    page says is in their place. `/local` shows a visitor the same, whichever
    landing page is chosen. Since the two pages are then alike, the sidebar and
    the phone menu offer a visitor About alone, and the timeline's tab is named
    About, until the page is loaded again after the first post.
 -  `overview`: a cover page at `/` with the server's thumbnail, or its icon
    if none is uploaded, its title and description, **Create account** and
    **Sign in**, and links to the local timeline and the About page. It has no
    navigation and shows no posts. Mastodon's `/overview` is another page,
    with the latest posts and About under tabs.
 -  `trends`: Explore's Posts tab, or the local timeline while no post is
    trending, even if hashtags or links are.
 -  `about`: the About page.

Where visitors may not read the local timeline (`local_live_feed_access` is
not `public`), the About page is shown in its place. In limited federation mode
or with `disallow_unauthenticated_api_access`, when the API shows a visitor
neither posts nor trends, it is shown in place of Explore too. `overview` is
shown whatever visitors may read, without the link to the local timeline where
they may not read it. The setting does nothing for the signed in, whose `/` is
their home timeline.

The two live feeds are named by the site's own name (`/local`) and
**Elsewhere** (`/public`), not Mastodon's Local and Federated, which mean little
to someone who has not read about the fediverse. The rest of the web client
speaks to members the same way: the instance goes by its `site_title` where
Mastodon says “this server”, and the others are “other sites”. The page carries
the title, so a new one shows once the page is reloaded. The pages for staff
still say server. The home, local and federated timelines are not
headed by a title but switched between by a row of tabs, **Following**,
the site's name and **Elsewhere**, each shown to whoever may read that
feed. On a phone the tabs ride in the top bar, which stays on screen.
Unlike Mastodon's Federated feed, Elsewhere shows only posts from other
servers (`remote=true` and the `public:remote` stream), since the site's own
feed already shows the rest. For a member, neither the site's own feed nor
Elsewhere has the posts of accounts they follow or their own, which are in
Following. That goes too for the local timeline shown
where their home timeline is empty or ends. The web client asks for this with
`exclude_following=true`, a parameter of Eunha's on `/api/v1/timelines/public`
and in the URL of a [stream](../mastodon/streaming.md#filtering-for-the-viewer);
without it the API answers as Mastodon's does, so other apps show every post.
A follow request not yet accepted leaves the account's posts in. On a small
server, where most posts from elsewhere come from people somebody here follows,
little may be left.

Signed in, the sidebar lists Home, Explore, Notifications, Messages, Saved and
the member's Profile, then the **New post** button, so that a long list of feeds
never scrolls it away. The button is the same on every page. The two live feeds
have no rows of their own, being tabs over the timeline Home opens, and Home
stays marked while either is open. Under them, **Feeds** lists each of the
member's lists and followed hashtags by name, at every window size, and is left
out for a member who has neither; the open feed's row is square where the
places above have a pill. Search is the box at the top of the right sidebar, or
in Explore. No rules divide the sidebar and there is no More menu: its parts
are told apart by space. What is the server's rather than the member's, About,
Invite people while there are invites to give and Administration for staff, is
in the account menu that the card at the foot opens, under Settings and Install
app. **Lists** and **Hashtags**, the pages that manage the feeds, are under
Feeds in Settings, for a member who has none yet too. A window too short for
all of it scrolls the sidebar, with the theme, the language and the account
kept at its foot. Signed out, it lists the two live feeds, Explore and About.

On a phone the top bar has the member's avatar on the left, which opens the
navigation drawer, and the instance's icon (`site_uploads`‘ `app_icon`, else
Eunha's) in the middle; signed in, nothing more. An
instance with no icon of its own has its title there instead. A visitor has
**Create account** or **Sign in** on the right, which is its icon alone where
its words would push the title off the middle or cut it short.
**New post** is a round
button floating over the bottom-right corner of the page, above the
tab bar, with a pencil. On Messages it is **New message** instead, and on
someone else's profile, unless the member blocks them, **Mention**, which starts
a post with their handle, each with its own icon. It is not on the share page,
a post's page or in a private conversation, which have composers of their own.
A member's page with a way back, such as a post, a profile, a chat, a list or a
hashtag, has no top bar on a phone: its own header, with the back arrow and the
title, is in its place. The member's own profile, being a tab, keeps the bar.
Saved, Lists, Hashtags, Collections, Filters, Follow requests, Scheduled posts,
a hashtag's page, Settings with its pages, the blocked accounts and domains,
invites and Account status have the arrow on a phone alone.
Home, Explore, Notifications, Messages and Profile stay in the tab bar at the
foot of the screen. The drawer opens with the member: their avatar, name and
`@username`, as one button that opens the accounts under them, each as
`@username`: the other accounts to switch to, Add account, then what the
desktop sidebar's account menu holds, Settings, Install app, About, Invite
people and Administration, and last Sign out and, while more than one account
is signed in, Sign out of all accounts. Under the avatar are how many people
the member follows and how many follow them, each a link to the list. Below are
Profile, Home, Search, Messages, with its unread count, and Saved, then
Scheduled posts while there are any, in one run; Explore and Notifications are
only in the tab bar. Then come **Feeds**, with each of the member's lists and
followed hashtags, as in the desktop sidebar. No rules divide them, and they
scroll as one list; only the theme and the language stay at the foot. The two
live feeds are only tabs over the timeline, as in the desktop sidebar. While
Explore has neither trends nor people to show, Search is also a tab, in its
place. A visitor has no tab bar, so their drawer lists every place. The
browser's back gesture closes the drawer, the new-post window and the image
viewer rather than leaving the page under them. The tab bar, the floating New
post button and the drawer's foot keep clear of the home indicator on a phone
that has one, as an installed app reaches the bottom of the screen. In the
installed app, which has no reload button and no pull to refresh of the
browser's, pulling the page down from its top reloads it in place, as clicking
the navigation's row for the page already open does. A circle comes down over
the list with the finger, and once let go turns there while the page reloads;
the list, the header, the page's title and tabs, and the tab bar all stay where
they are. The page does not bounce at its ends there, as an iPhone's otherwise
do, because Safari's engine can leave a fixed header out of its place after a
bounce. A finger moved left or right across a timeline takes it along and brings
in the one whose tab is beside it (Following, the site's own feed, Elsewhere),
as X's app does. Let go past the middle, or with a flick, it goes there; let go
sooner, or flicked back, it stays where it was. On an iPhone or iPad it is there
about a quarter of a second after it is let go, without the long slowing down of
the system's own scrolling. The ones beside it are drawn before the
finger moves, with the pictures one will see first, so that they come in whole.
Following, the site's own feed and Notifications' tabs are fetched for that
before they are first opened, unless the browser was asked to save data; the
tabs of other pages once they have been opened. A swipe that starts at the
screen's side is left to the system's back gesture. The bar under the current
tab is its name's width and moves with the finger; a tap on a tab glides it to
the new name while the feed comes in from that side. A timeline gone back to
that way is where it was left, with the posts it had loaded; one left at its
top loads its newest. Neither a swipe nor a tap on a tab adds to the history,
so going back leaves the timelines. Explore's tabs (Posts, Hashtags, People,
Links) do the same. A phone that can gives a light tap as a reaction is made,
and as a pull goes far enough to reload. On a phone, a page opened slides in
from the right, and going back slides it out again. A profile opened by its
picture grows out of that picture, and goes back into it. The tab bar's own
pages change without sliding, and so does every page where less motion was
asked for or the browser cannot do it. A list that has run out ends with
**End**, one too short to scroll included. A tap on a post anywhere but its
links, buttons and media opens it, on a phone and on a computer, where **Ctrl**
or **Command** opens it in a new tab and dragging still selects its text.

A finger held on a message in a chat opens the emoji to
react with and under them Reply, Copy and the rest; with a mouse they are beside
the message under the pointer. In **Messages** a finger held on a chat brings
out its **Delete** button, which asks before it deletes. With a mouse the
button is at the end of each row. A phone's Messages has no **New** at the top,
as the round button starts one. The button at the top of **Notifications**
opens the requests and the policy, and has on it how many requests wait.

Back closes what is open over the page before it leaves the page: the drawer,
the composer, a picture, a menu, a window such as a report, and a question such
as whether to delete a chat, which it answers no. It asks before throwing away
what was written in the composer or changed in a profile.

Lists and Collections start with the ones there are; **New list** and **New
collection** in the header open a window to make another. A list says **End**
where it has run out, unless all of it is on the screen at once.

The icon on Notifications opens the notification requests. The policy that says
whose notifications wait there is in **Settings → Notifications**, which an icon
on the requests' page opens too.

**Saved** has two tabs, **Bookmarks** (`/bookmarks`), which it opens on, and
**Likes** (`/favourites`), the posts the member has bookmarked and those they
have liked, the latest first. They go from one to the other as
the timelines do, by a tap or, on a phone, a finger moved across the list, each
where it was left.

A member removes a follower from the menu on the follower's profile, or in their
own list of followers: it ends the follow, and tells the follower's server so,
without blocking them.

On a wider screen the account card at the foot of the sidebar shows the
member's avatar, name and `@username`, with up and down arrows; the whole
card opens the account menu. At the top of the phone's drawer the member's
avatar and name are likewise one wide button, which opens the accounts in the
drawer. Both list the accounts by name and `@username`, since every account
there is this server's, with the one in use first and ticked. While another of
them has unread notifications, the avatar that opens them has a dot, and so does
the one in the phone's top bar; the list has each account's count beside it
(see *Multiple accounts in the web client* in [Accounts](accounts.md)). The menu
then offers the profile, Settings and Install app, which the drawer has among
its rows.

The theme switch (Light, Dark, System) and the language button, which names
the language the interface is in, stand at the foot of the sidebar, above
the account card, and at the foot of the phone's drawer, signed in or not, so
either is one tap away. A visitor's choices are kept in the browser; a
member's language is saved to the account. Settings offers both too.

Both the drawer, under Settings, and the account menu offer
**Install app** where the browser can install the web client as an app of
its own, and not once it is open as one. In Chrome, Edge and Samsung
Internet, which say so with `beforeinstallprompt`, it opens the browser's
install window; on an iPhone or iPad, where a page cannot start an install,
it explains the Share menu's Add to Home Screen, which web push there also
needs. Firefox installs no web apps, so it offers nothing. Installing takes
the manifest at `/manifest.json`, whose name and icons are the server's.

The web client shows a local account's handle as `@alice` and a remote one's in
full, `@alice@community.example`, going on to another line rather than cutting
it short, in the text of a post too. On a profile, the
server's half of the handle, or all of a local one, opens an explanation of it:
what a handle is, as Mastodon's says, or for a local one that the name alone is
enough here and what the whole handle is elsewhere. The button beside it copies
the handle with its domain, a local account's too. As in Mastodon's, the posts,
media, followers and follows of an account on another server end by saying that
some may be missing, with a link to its own server. The web client, mail and
push use X's words, Repost, Like and Post, where Mastodon says Boost, Favourite
and Publish, and 재게시 in Korean rather than 부스트. A post's
menu mutes its conversation, on your own posts and those that mention you, so
that it notifies you no more. It shows Mastodon's grouped notifications the same
way the server would group them: favourites and boosts of one post, follows, and
sign-ups that arrive within twelve hours of each other read as one entry, even
with other notifications between them. A tab beside all of them has only
mentions, replies and quotes, and looking at it leaves the others unread. The
two tabs stay at the top as the list scrolls, and on a phone a finger goes
between them as between the timelines.

A post's own page has a box under the post to write a reply in; on a phone it
opens the composer's window. A post for everyone has no mark, and any other says
who it is for with an icon.

The last button under a post opens the phone's share window with the post's
link, or copies the link on a computer. A direct message has none. One picture
or video by itself is drawn in its own shape, up to a third taller than it is
wide.

Where the right sidebar is not shown, on a phone, in a narrower window or in
the advanced layout, Explore has a search box above its tabs, for a member.

Explore shows the instance's [trends](./moderation#trends) and its people, so
the sidebar, and a phone's tab bar, have it while either has something: the
`trends` setting is on and something is allowed to trend, or the profile
directory is on and someone in it has posted (see People, below). Mastodon's
web client goes by the `trends` setting alone, but on a small instance few
things reach the trend thresholds. With neither, the page would be empty, so
for a member Search takes its place. Signed out, nothing takes its place,
since Eunha offers visitors no Search, in the rail or as the wide window's
search box. `/explore` itself still answers. Explore comes back on the next
page load after someone in the directory posts, or after a trend is allowed,
which the five-minute rescoring decides.

A bare `/explore` opens on the first tab with enough in it: Posts with five
trending, People with three suggested or, failing that, three in the directory,
then Hashtags and Links with three trending. While a server is small that is
mostly People, and once enough posts trend it is Posts, with nothing to set.
With enough in none, it opens on the first of them with anything, and with
nothing anywhere on Posts, where Mastodon's always opens. The Posts tab itself
is at `/explore/posts`.

Signed in, Explore also has Mastodon's **People** tab
(`/explore/suggestions`): the member's follow suggestions from
`/api/v2/suggestions`, grouped by the reason for them, which heads each
group, each with a follow button and **Don't show again**, which removes it
from their suggestions. They come from who is followed and active here, not
from a threshold, so this tab has people in it even when nothing trends yet;
the right sidebar's **Who to follow** links to it with **View all**, even
while the sidebar leaves Explore out. While `profile_directory` is on and
someone in it has posted, chips under the tab switch between **Suggested** and
**Directory** (`/explore/directory`): the local [profile directory], the most
recently active first, with a follow button on each, leaving out whom the
member blocks or mutes and anyone who has never posted. Direct messages do not
count as posting. `/api/v1/directory`, which other apps use, lists those who
never posted last, as Mastodon's does. A new member who follows no one may have
no suggestions yet, so people in the directory whom they do not follow are
shown in their place, wherever suggestions are, those with nothing of their own
to read, and those a moderator suppressed, left out as
[suggestions](#follow-recommendations) leave them out: the web client asks for
them with `has_posts=true`, a parameter of Eunha's on `/api/v1/directory`.
Mastodon's web client offers members no directory from Explore, and its
`/directory` page redirects here.

A member's empty home timeline shows the same suggestions in its place, under
**Your timeline is empty**, and under them the local timeline, **What people
here are posting**, scrolling on as the local page does; where members
may not read the local timeline, a link to Explore takes its place. It is what
a new member sees on their first sign-in, single sign-on included, and on a
phone, which has no sidebar. Following someone there brings a button that
loads the timeline again, since the server merges the posts of someone newly
followed without telling the stream. Up to ten people are suggested there, with
the start of their bios, each to be followed by themselves.
With nobody to suggest, as on a new server, it says how to follow people on
other servers and leads to Search, to the invites of a member who may invite,
and to the composer. Until they follow five people, three of
the suggestions stay in the timeline after its first posts, where there is no
right sidebar to show them. Search shows them too before anything is searched
for: on a phone it has Explore's place in the tab bar while Explore is empty.
Until then, too, a timeline that has posts goes on where it ends with the local
timeline, under **What people here are posting** and without the posts already
shown above, where members may read it: a new member's own first post is not
all they see. The home timeline of the API is as it was, so other apps do not
show these.
Mastodon instead sends a new account to `/start`, an onboarding page of
suggestions, once.

A new member's posts reach nobody's home timeline, and only the staff are told
of a sign-up, so the local timeline introduces new members to the others: after
its first posts, **New here, say hello** names up to three people who joined in
the last week and have posted, leaving out those the reader follows. They come
from the [profile directory], so nobody is named who is not discoverable, was
suppressed by a moderator, or is on a server whose `profile_directory` is off.

Signed out, the People tab is the directory alone, at either address;
Mastodon has no People tab for visitors. The directory lists only
discoverable accounts that have posted, so those are the people a visitor sees,
and a member leaves it by turning on **Protect your posts** under **Privacy and
safety**. While it lists someone, the sidebar offers visitors Explore even when
nothing trends. Without it, a visitor has no People tab, and its addresses show
the posts. An instance closed to visitors, in limited federation mode or with
`disallow_unauthenticated_api_access`, never offers them the directory, as its
API refuses it to them; members still have theirs. The page says which in two
`<meta>` elements, `directory-has-people` and `directory-for-visitors`.

| Setting                                                          | What reads it                                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `site_title`                                                     | both versions of `/api/v1/instance`, NodeInfo, the web client's page title                       |
| `site_short_description`                                         | `/api/v2/instance`'s `description`, `/api/v1/instance`'s `short_description`, NodeInfo           |
| `site_extended_description`                                      | `/api/v1/instance/extended_description`, rendered as Markdown                                    |
| `site_contact_email`, `site_contact_username`                    | the instance's contact address and account                                                       |
| `site_terms`                                                     | the privacy policy (see [terms of service](./terms-of-service))                                  |
| `registrations_mode`                                             | sign-ups, approval of new accounts, the instance API, NodeInfo                                   |
| `closed_registrations_message`                                   | `/api/v2/instance`'s `registrations.message` while sign-ups are closed                           |
| `require_invite_text`                                            | a sign-up waiting for approval must give a reason                                                |
| `min_age`                                                        | the sign-up age check (see [account security](./accounts)) and the instance API                  |
| `status_page_url`                                                | `/api/v2/instance`'s `configuration.urls.status`                                                 |
| `thumbnail`, `thumbnail_description`                             | the instance thumbnail                                                                           |
| `app_icon`, `favicon`                                            | the instance's icons, and the web client's favicon                                               |
| `background`, `background_*`                                     | the picture behind every page of the web client, and how it is drawn (Eunha's own); see below    |
| `custom_css`                                                     | `/custom.css`, linked from every page of the web client and the server-rendered pages            |
| `theme_color`                                                    | the web client's palette until a member chooses one, and nodeinfo's `themeColor`; see below      |
| `accent_color`, `background_color*`, `font_family`               | Eunha's: the web client's own accent, page colours and font; see below                           |
| `sidebar_links`                                                  | Eunha's: links of the administrator's own in the web client's navigation; see below              |
| `allow_referrer_origin`                                          | the web client's `Referrer-Policy`                                                               |
| `profile_directory`                                              | `/api/v1/directory` and the `/directory` page, a 404 when off                                    |
| `trends`, `trendable_by_default`                                 | trends (see [moderation](./moderation#trends))                                                   |
| `skip_generic_hashtags`                                          | Eunha's: everyday words do not trend (see [moderation](./moderation#generic-hashtags))           |
| `*_feed_access`                                                  | the public, hashtag and link timelines                                                           |
| `show_domain_blocks`, `show_domain_blocks_rationale`             | `/api/v1/instance/domain_blocks`                                                                 |
| `peers_api_enabled`, `activity_api_enabled`                      | `/api/v1/instance/peers` and `/api/v1/instance/activity`                                         |
| `postpone_confirmation_emails`                                   | no confirmation mail until approved; see [signing up](./accounts.md#signing-up)                  |
| `welcome_email`                                                  | Eunha's: send new users the welcome mail an hour after joining; off unless turned on             |
| `opt_in_*`                                                       | the `optIn*` metadata in nodeinfo                                                                |
| `media_cache_retention_period`, `content_cache_retention_period` | the daily vacuum, below                                                                          |
| `bootstrap_timeline_accounts`                                    | follow suggestions (see [below](#follow-recommendations))                                        |
| `local_suggestions_only`                                         | Eunha's: no remote accounts in follow suggestions ([below](#follow-recommendations))             |
| `noindex`                                                        | the default of each member's `noindex` (see [account security](./accounts))                      |
| `override_robots`, `custom_robots`                               | `/robots.txt`: `custom_robots` when `override_robots` is on, the default rules otherwise (below) |
| `backups_retention_period`                                       | archive takeouts are deleted after it (see [import and export](./import-export))                 |

`theme_color` names one of Eunha's palettes, `mint`, `lilac`, `ocean`,
`rose` or `amber`, where Mastodon's names a colour of its own default theme
(`indigo`, `lime`, …). A value that is not one of Eunha's, such as Mastodon's
default `indigo` in an imported database, reads as `mint`. The web client
draws a visitor, and a member who has chosen no palette, in the site's from
first paint; a member's own choice is their account's `web.theme_color`
(see [account preferences](./accounts.md#look-and-feel)). Nodeinfo's
`metadata.themeColor` is the palette's accent as the light theme draws it:
Misskey and its forks colour the instance ticker of a post from this server
with it (`theme-color-palettes`, `nodeinfo-theme-color`).

Eunha's Appearance page also has settings of its own, for an instance that
wants to look like itself rather than like every other Eunha:

 -  `theme_color = custom` with `accent_color`, a `#rrggbb` colour, draws the
    site in that accent rather than one of Eunha's palettes. The light theme
    darkens it until the cream text on a button reads, and the dark theme
    lightens it until the navy does, so any colour stays legible; a second
    colour, for the states the palettes mark apart (a bookmark beside a
    boost), turns its hue halfway. Nodeinfo's `themeColor` is the accent as
    saved. A member may still choose one of Eunha's palettes, and gets
    **Default colour** back from the same menu, which clears their
    `web.theme_color`.
 -  `background_color` and `background_color_dark`, each `#rrggbb` or blank
    for Eunha's cream and navy, are the page's colour in the light and dark
    theme. Cards, panels, borders, fields and the sidebar are shaded from it,
    and in the dark theme are never darker than Eunha's own, so they still
    show on pure black; the text keeps its colour, so the light theme wants
    a light one and the dark a dark one. The web client installed as an app
    colours the phone's status bar with the same ground (the page's
    `theme-color`), following the theme the member picked. Android's
    navigation bar keeps the phone's own light or dark colour: Chrome would
    paint it with one manifest colour in both modes.
 -  `font_family` is `default` (the system's sans-serif), `serif`, `rounded`
    or `mono`. The first three name fonts already on the reader's device.
    `mono` is JetBrains Mono, which the instance serves itself from
    */assets/*, so no font file is fetched from anyone else; Korean, Japanese
    and Chinese in it are drawn in the device's own sans-serif. Its ligatures
    are off, so `!=` and `->` in a post stay as they were typed. Code in posts
    is drawn in the same font whatever the site's is. A font of your own goes
    in `custom_css`, with an `@font-face`.
 -  `sidebar_links`, one link a line as `Label | https://example.com`, puts up
    to eight links of your own at the end of the sidebar, under **New post**
    and the feeds, or under **Create account** and **Sign in** for a visitor,
    and in the phone's navigation drawer, as a section of their own. Each
    opens in a new tab, or in Safari from the web client installed on an iPhone
    or iPad, where a new tab would be a sheet over the app. Only `http` and
    `https` addresses are saved.

The page carries them in its head, before the `custom_css` stylesheet, which
can still override any of them.

The pages the server draws itself (signing in and up, authorizing an app, the
two-factor and email-code steps, resetting a password, the account pages,
unsubscribing from emails, and the page of a server that is closing) are drawn
in the same look: the palette, the page colours and the font, the background,
the favicon and app icon, and the `custom_css` stylesheet, which comes last
there too. A visitor sees it before signing in. A rule that names the web
client's own elements finds nothing on them, so set the colours through the
tokens both share (`--background`, `--card`, `--primary` and the rest), or name
these pages' own classes (`.card`, `.site-header`). A post embedded in another
site, and its media player, keep a plain look of their own.

Until you save a site title, Eunha displays the instance’s web hostname.

`/robots.txt` is Mastodon's `RobotsController`, cached publicly for a month.
Its default rules keep AI crawlers that honour robots.txt (`GPTBot`,
`ClaudeBot`, `CCBot`, `Google-Extended` and the rest of Mastodon's list) out
of the whole site, and every crawler out of `/authorize_follow`,
`/authorize_interaction`, `/intent`, `/invite/`, `/media/`, `/media_proxy/`,
`/remote_interaction_helper` and `/share`. With `override_robots` on, the
file is `custom_robots` as saved, and nothing of the default.

The rest are saved for a Mastodon on the same database and read by nothing in
Eunha yet: `theme` (Mastodon 4.7 has only the default), `mascot`,
`preview_sensitive_media` and `captcha_enabled` (Eunha has no CAPTCHA). The web
client's settings form offers neither `theme`, which has one choice, nor the
mascot, which Mastodon draws in its advanced interface and Eunha's has no place
for; the API still takes both.

[profile directory]: https://docs.joinmastodon.org/methods/directory/

### Settings and the instance configuration

The settings are read from the `settings` table alone, as Mastodon reads them;
a setting nobody has saved has `config/settings.yml`'s default: the title
`Mastodon`, blank descriptions and contact, no contact account, and
registrations `none`. As in Mastodon, an invite to a server that is not open
lets its holder sign up, but approves them only if whoever wrote it may bypass
approval (see [invites](./invites)). `site_contact_username` may name a remote
account (`@name@domain`).

Each instance keeps its settings in memory rather than reading the table on
every request, as Mastodon keeps them in `Rails.cache`. Saving them, in the
server settings or through an API that changes one, takes effect at once in
every process serving the instance, which are told over its `eunha:wake`
channel in Redis. A change made any other way, such as
`eunha settings import-config` or an `UPDATE` in `psql`, is seen within a
minute. The user, post and domain counts of `/api/v1/instance` are kept for ten
minutes, as Mastodon keeps them.

Eunha's instance configuration carried the title, descriptions, contact
address, whether registrations are open, the privacy policy and the terms of
service before Eunha read the settings, and served them until an administrator
saved the settings. It no longer reads them. An instance upgrading has them
copied into the database once, by the first `eunha migrate` of the release
that stopped reading them (see [migrations](./migrations#site-settings)). The
same import can be run by hand:

~~~~ sh
eunha settings import-config            # --dry-run to see what it would write
eunha --tenants /etc/eunha settings import-config --instance example.com
~~~~

It writes each setting nobody has saved and keeps every saved one, so it is
safe to run again:

| Configuration                                            | Setting                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| `title`                                                  | `site_title`                                                 |
| `short_description`, or `description` when that is blank | `site_short_description`                                     |
| `description`                                            | `site_extended_description`, `site_description`              |
| `contact_email`                                          | `site_contact_email`                                         |
| `privacy_policy`                                         | `site_terms`                                                 |
| `registrations_open = false`                             | `registrations_mode` `none`                                  |
| `registrations_open = true`, `approval_required = true`  | `registrations_mode` `approved`                              |
| `registrations_open = true`, `approval_required = false` | `registrations_mode` `open`                                  |
| the local account with the highest role                  | `site_contact_username`, the contact Eunha showed by default |

and, while nothing is published, publishes `terms_of_service` as the version it
was served as (see
[terms of service](./terms-of-service#terms-from-the-instance-configuration)).
The server never does this. A server whose configuration still sets any of
these keys logs a warning naming them; remove them once imported.

Mastodon's `authorized_fetch` setting is not among them: Eunha has no
authorized fetch mode (see
[instances](./instances#signed-fetches-and-limited-federation)), and ignores
one saved by Mastodon.

### Registrations close themselves on an idle server

Once an hour each instance runs Mastodon's
`Scheduler::AutoCloseRegistrationsScheduler`. When registrations are `open`
and no one whose role can manage reports has been active for eight days (a
week, and the day a sign-in time may lag), it saves `registrations_mode` as
`approved` and mails everyone whose role can manage settings that it did
(`AdminMailer#auto_close_registrations`). Nothing reopens them: an
administrator who wants open registrations back saves the setting again.
Registrations that are `approved` or `none`, configured or saved, are left
alone.

This changes sign-ups on an instance whose moderators have gone quiet, an
instance that was configured open and never had its settings saved included:
after an upgrade it may start asking for approval within the hour. To keep
registrations open regardless, as Mastodon's
`DISABLE_AUTOMATIC_SWITCHING_TO_APPROVED_REGISTRATIONS=true` does, set in the
instance configuration:

~~~~ toml
[instance]
disable_automatic_switching_to_approved_registrations = true
~~~~

A moderator counts as active by `users.current_sign_in_at` alone, as in
Mastodon. Signing in on the authorization page sets it (and counts the sign-in),
and every authenticated request, Eunha's own client's included, moves it again
once it is a day old (`UserTrackingConcern`), keeping the previous one in
`last_sign_in_at`. Such a request also counts a confirmed user towards the day's
logins in Redis (`activity:logins:<day>`), as Mastodon's `ActivityTracker` does,
and has its home feed regenerated when the sign-in before was more than a week
ago (see [accounts](./accounts.md)).

### Activity counts

Eunha keeps Mastodon's `ActivityTracker` counters in Redis, a key per day named
by the day's midnight in UTC, each kept six months: the users who signed in
(`activity:logins:<day>`), sign-ups (`activity:accounts:local:<day>`), local
public and unlisted posts, boosts included (`activity:statuses:local:<day>`),
and interactions (`activity:interactions:<day>`): a new favourite, a boost, a
follow or follow request, a poll vote, and a reply to someone else's post. A
Mastodon process sharing the Redis and the key prefix counts into the same keys.

They are what the numbers that sound like activity are made of:

 -  `GET /api/v1/instance/activity` is always twelve weeks, the first from now
    back seven days, with that week's posts, logins and registrations. It is
    rendered once a day and kept in Redis under Mastodon's own cache key,
    `cache:api/v1/instances/activity/show`.
 -  `usage.users.active_month` in `GET /api/v2/instance`, and the active users
    in NodeInfo, are the users who signed in over the last four weeks (and
    twenty-four, for the half year), cached for ten minutes.
 -  The `active_users` and `interactions` measures of
    `POST /api/v1/admin/measures` add up the days asked for, and the same
    number of days before them.

Counting starts when Eunha does: a database imported from Mastodon brings no
history unless its Redis comes along.

### The dashboard's metrics

`POST /api/v1/admin/measures`, `/dimensions` and `/retention` answer what
Mastodon's `Admin::Metrics` classes do, key for key; a key Mastodon does not
have is left out of the answer. The measures are `active_users`,
`interactions`, `new_users`, `opened_reports`, `resolved_reports`, the tag
measures `tag_accounts`, `tag_uses` and `tag_servers` (each with
`<key>[id]`), and the instance measures below; the dimensions are `languages`,
`sources`, `servers`, `space_usage`, `software_versions`, `tag_servers`
and `tag_languages` (with `<key>[id]`), and the instance dimensions. As in
Mastodon:

 -  The range starts no more than two years before it ends, and the period it
    is compared with is the same number of days before it. A counted total
    covers its dates up to midnight of the last one.
 -  Each day of a counted measure is dated `YYYY-MM-DD`, and of one counted
    in Redis `YYYY-MM-DDT00:00:00Z`. Only `instance_media_attachments` has a
    `human_value`.
 -  New users, servers and the languages of posts are counted by the
    snowflake ids of accounts and posts. The local server is listed under its
    domain, and sign-ups through no application under `web`, named in the
    asker's language.
 -  A dimension's `limit` is read as a number; without one, every row is
    listed.
 -  Retention requires both ends of its range, starts no more than 31 days
    (or 12 months) before the end, and gives each cohort's periods as
    `YYYY-MM-DDT00:00:00+00:00` and its rate unrounded.

`software_versions` lists Eunha's version string (under `mastodon`),
PostgreSQL's, the Redis-compatible store's (Redis, Valkey or Dragonfly), the
search cluster's when search is on, and FFmpeg's when `ffprobe` runs; there is
no Ruby or libvips to list. `space_usage` lists the database, the store's
memory when the Redis is the instance's alone (see [Redis](./redis)), the
media (attachments, custom emoji, preview cards, avatars and headers, archive
takeouts and site uploads), and the instance's search indexes.

Mastodon caches each answer for five minutes; Eunha computes it every time.
Asked without a range, Eunha covers the last week, where Mastodon fails.

### Content retention

Once a day, at a time of its own between 03:00 and 05:59 UTC (see [scheduled
tasks](./jobs.md#scheduled-tasks)), each instance runs what Mastodon's
`VacuumScheduler` runs for the retention settings. A period that is not a
positive number of days keeps everything.

 -  With `content_cache_retention_period`, posts from other servers older than
    that many days are deleted, boosts and replies included, whatever local
    users did with them. Private mentions are taken out of their conversations
    first.
 -  With `media_cache_retention_period`, remote media cached longer than that
    is forgotten; its remote URL stays. Link preview images not refreshed for
    that long are forgotten too.
 -  Uploads that were never attached to a post are deleted after a day, as
    Mastodon deletes them. Media waiting on a scheduled post is attached.
 -  The home and list feeds of members who have not signed in for a week are
    removed from Redis, and rebuilt when they return (see
    [accounts](./accounts.md#the-home-feed-while-away)).
 -  Access tokens and authorization grants that have expired or been revoked
    are deleted (`Vacuum::AccessTokensVacuum`).
 -  With `backups_retention_period`, archives older than that many days are
    deleted, and imports past their time are cleared away (see [imports and
    exports](./import-export.md)).

Eunha does not cache remote media itself, so the media retention matters only
for a database that came from Mastodon. The [maintenance
commands](./maintenance) do the same on demand, with their own thresholds.

### Deleted posts

A post is removed as Mastodon's `RemoveStatusService` removes it, whether its
author deletes it, a moderator does, its server sends a `Delete` (or an `Undo`
of a boost), or its server answers 404 for a public post. It is discarded at
once, with the boosts of it, taken off every feed, stream and featured tag
count, and, when local, deleted on the servers that have it. Then the row is
destroyed with its favourites, bookmarks, mentions, poll, quote, edits and the
notifications about them; only then does it stop counting in its author's
posts and its parent's replies.

A post cited by an unresolved report or by a strike is kept, discarded, for
moderators, and so is a local post a moderator deleted from a report. The
daily user cleanup (Mastodon's `Scheduler::UserCleanupScheduler`) queues a
`RemovalWorker` that destroys every post discarded more than thirty days
earlier. Until then the API, its ActivityPub URLs and oEmbed answer 404 for
it, as for a post that is gone, and as Mastodon answers.

Deleting a post through the API keeps its media for delete-and-redraft: the
attachments are left unattached, for the new post to take, and the daily
vacuum deletes them if nothing does. `delete_media=true` deletes them, and
their files, with the post. A kept post keeps its media.

### Addresses

Once a day, at a time of its own between 03:00 and 05:59 UTC, each instance
runs Mastodon's `IpCleanupScheduler`, which keeps what is known of people's
addresses for a year:

 -  web sessions not used for a year are signed out, their access tokens and
    web push subscriptions with them, and their streams closed;
 -  a session's address, a user's sign-up address (once they have not signed
    in for a year) and the address an access token was last used from are
    cleared a year on;
 -  sign-in attempts older than a year are deleted;
 -  IP blocks whose expiry has passed are deleted.

Mastodon reads the year from `IP_RETENTION_PERIOD` and
`SESSION_RETENTION_PERIOD`; Eunha keeps the default year and has no setting for
either.

### Other clean-ups

 -  Every hour, collection items that were rejected or revoked more than a day
    ago are deleted (`CollectionItemCleanupScheduler`), and their collections'
    item counts recounted.
 -  Every hour, staff who take the mail hear about new accounts awaiting
    approval under `postpone_confirmation_emails`
    (`PendingAccountsNotificationScheduler`); see
    [Server settings](#server-settings).
 -  Every minute while any member has one enabled, the posts that members'
    automated deletion policies say should go are deleted; see
    [accounts](./accounts.md#automated-post-deletion).


Server rules
------------

`/api/v1/admin/rules` lists, creates, edits and deletes the server rules, for a
role with `manage_rules`; `…/move_up` and `…/move_down` reorder them. A rule's
text is required and at most 300 characters, and so is each translation's,
one per language. Translations are given as Rails' nested attributes,
`translations_attributes`, each with an `id` to change or `_destroy` to remove
an existing one; one with blank text is ignored. Deleting a rule discards it
(`deleted_at`), so reports that cite it still show it. Moving the first rule
up puts it last, as Mastodon's `Rule#move!` does. As in Mastodon, none of this
is logged.


Roles
-----

`/api/v1/admin/roles` lists the roles a user can be given, lowest first, and
creates one; `/api/v1/admin/roles/:id` shows, edits and deletes one. The
everyone role, id -99, is reached by its id. All of it needs `manage_roles`,
and each role says whether the acting role may edit (`can_update`) or delete
(`can_destroy`) it, as Mastodon's `UserRolePolicy` decides:

 -  a role may be edited only by a role positioned above it, or by its own
    holder;
 -  a role may be deleted only by a role above it, and never by its own holder.
    The everyone role cannot be deleted. Deleting a role leaves its users with
    none, which is the everyone role.

A role's permissions are given by name, as `permissions_as_keys`, and a save
is checked against the editor's own role, with Mastodon's messages:

 -  it may not grant a permission the editor's role lacks, or be positioned
    above the editor's role;
 -  the editor may not change the permissions or position of their own role,
    nor whether it requires two-factor authentication unless it is an
    administrator role;
 -  the everyone role may hold only `invite_users` and `invite_bypass_approval`;
 -  a name is required (except for the everyone role), a color must be a CSS
    hex color, and the collection limit may not be negative.

Creating, editing and deleting a role are logged.


Announcements
-------------

`/api/v1/admin/announcements` lists announcements, newest first (`?published=1`
or `?unpublished=1` to narrow it), and creates one; `…/:id` shows, edits and
deletes one, and `…/:id/publish` and `…/:id/unpublish` do what they say. All
need `manage_announcements`. An announcement needs text, and a start once it
has an end, and the other way round. Creating, editing, publishing,
unpublishing and deleting are logged, the publishing as updates, as in
Mastodon.

A new announcement is published at once unless `scheduled_at` is later. Every
minute each instance publishes the scheduled announcements that are due, and
unpublishes the ones whose `ends_at` has passed. Publishing an announcement, or
editing a published one, links the posts its text names (`status_ids`, which
`/api/v1/announcements` serves as `statuses`) and sends it to every signed-in
user's stream as an `announcement` event. Unpublishing or deleting sends
`announcement.delete`, and a reaction sends `announcement.reaction` with its new
count. `/api/v1/announcements` lists the published ones in Mastodon's order,
by start, schedule or publication. The web client shows them from the home
column, as [How posts are shown](./accounts#how-posts-are-shown) describes.

`…/:id/preview`, `…/:id/test` and `…/:id/distribution` mail a published
announcement, as Mastodon's announcement notifications do: the preview counts
the confirmed users who are not suspended, the test mails the moderator alone,
and the distribution mails everyone once. They need `manage_settings` as well,
and are refused once the announcement has been mailed.


Federation
----------

`/api/v1/admin/instances` lists the servers this one knows, as Mastodon's
`instances` view has them: every domain with accounts here, a domain block or a
domain allow, with the most accounts first and forty a page (`?page=`). It
takes Mastodon's filters, `limited` (blocked domains, newest block first),
`by_domain` and `availability` (`failing` or `unavailable`); in limited
federation mode it lists only the allowed domains. Each server comes with its
block, its allow, whether it is unavailable, and how many days deliveries to
it have failed. All of this needs `manage_federation`.

A domain given to these endpoints, to the domain block and allow APIs, to
the audit log's `target_domain` filter, and in a report's
`forward_to_domains` is written as Mastodon's `TagManager#normalize_domain`
writes it: stripped, one trailing `/` removed, lower case, in its ASCII
form, and with its port, if it has one, kept. A domain with a space, `/` or
`@` in it is one Mastodon's URL library refuses, and is refused as Mastodon
refuses it there: a domain allow with
`422 Validation failed: Domain is invalid`; a domain block, the audit log
filter and a report with a 500, which nothing in Mastodon rescues; the peers
search with no domains.

A domain block covers its domain and every subdomain of it, port included, as
Mastodon's `DomainBlock.rule_for` matches them: a block on `example.com`
covers `a.example.com` but not `example.com:8080`, an account on a server at
that port, and a block on `example.com:8080` covers only that port. Where a
URL is checked rather than an account's domain, as when an incoming request is
signed, only its host counts, without the port.

The `instances` materialized view itself is refreshed on the hour, as
Mastodon's `Scheduler::InstanceRefreshScheduler` does, so a Mastodon sharing
the database, or anything else reading the view, sees current servers. The
schema creates it empty, so the first refresh fills it plainly and later ones
run concurrently.

`/api/v1/admin/instances/:domain` is one server's page: the same, plus the
fourteen days of delivery failures Mastodon's availability strip shows, and
its moderation notes. On it:

 -  `…/clear_delivery_errors` forgets the failures;
 -  `…/stop_delivery` marks the domain unavailable now, and is logged;
 -  `…/restart_delivery` lifts that mark and the failures, and logs the mark's
    removal;
 -  `DELETE` purges the domain, as `PurgeDomainService` does: every account
    from it is deleted, its custom emoji with them, and the severed
    relationships recorded against it are marked purged. It is logged as
    destroying the instance. The web client offers it for a domain that is
    unavailable or suspended.
 -  `…/moderation_notes` adds a note of at most 2,000 characters, and
    `…/moderation_notes/:id` deletes one, for its author or a role that
    manages federation and outranks the author's. Notes are not logged.

The counters on the page are Mastodon's instance measures,
`instance_accounts`, `instance_statuses`, `instance_media_attachments`,
`instance_follows`, `instance_followers` and `instance_reports`, which
`POST /api/v1/admin/measures` now serves with a `domain` parameter for each,
as Mastodon's admin API does; `POST /api/v1/admin/dimensions` serves
`instance_accounts` and `instance_languages` the same way. Their totals are of
all time, and with `include_subdomains` take in the subdomains too (the daily
series, as in Mastodon, still the domain alone).

Finding the failing domains scans this instance's delivery failure keys in
Redis, which is why `SCAN` is among the commands a tenant's Redis user needs
(see [shared Redis](./redis)).

### Exporting and importing blocks

`/api/v1/admin/export_domain_blocks/export` downloads the domain blocks with
any limitation as Mastodon's CSV, with the columns `#domain`, `#severity`,
`#reject_media`, `#reject_reports`, `#public_comment` and `#obfuscate`, and
`/api/v1/admin/export_domain_allows/export` the allowed domains under
`#domain`. A file Mastodon exported imports here, and the other way round.

`…/export_domain_blocks/import` takes such a file, as the multipart field
`data`, and answers with the blocks it would create, without creating any, as
Mastodon's import shows a form to confirm: a domain already covered by a block
is left out, a row Mastodon would refuse is reported, and each block's private
comment says which file it came from and when. The domains among them that
local accounts follow, or are followed from, are listed apart. The moderator
then creates the ones they keep with `POST /api/v1/admin/domain_blocks`.
`…/export_domain_allows/import` allows every domain in its file at once,
logging each. A file without a `#domain` header is read as one domain a line.
Both need `manage_federation`, and refuse a file of more than 20,000 rows.


Relays
------

`/api/v1/admin/relays` lists and adds relays, and `…/:id/enable`,
`…/:id/disable` and `DELETE …/:id` do the rest, for a role with
`manage_federation`; each is logged, under the relay actor's id.

A relay is added by its actor's handle, `acct` (`relay@relay.example`), as
Mastodon's `ActivityPub::FetchRelayService` adds it: the handle is resolved
to an account, which has to be an `Application` or a `Service`, and the relay
takes its id, inbox and display name. No other relay may have the same actor.
Two more choices go with it:

 -  `direction`: `bidirectional`, the default, sends the relay this server's
    public posts and takes the posts it passes on from others; `broadcast`
    only sends.
 -  `requires_opt_in`: when true, the relay is sent only the posts of members
    who have opted in to it.

Adding or enabling a relay sends it a `Follow` of the public collection from
the instance actor, as Mastodon's `Relay#enable!` does, and the relay is
pending until it answers: its `Accept` of that `Follow` enables it, and a
`Reject` marks it rejected. Disabling sends the `Undo` of the `Follow`, and
deleting an enabled relay disables it first. Both start the relay's host's
delivery failures afresh.

An enabled relay gets the instance's public posts, its accounts' profile
updates, deletions and moves, as Mastodon sends them, with their authors'
[Linked Data signatures](../mastodon/http-signatures#linked-data-signatures)
so that the servers the relay passes them to can tell who wrote them; a relay
that requires opt-in gets those of the members who opted in. An `Announce`
from an enabled bidirectional relay brings the post it names here without
making it a boost. A post such a relay passes on as its author wrote it is
taken on its author's Linked Data signature, from an account nobody here
follows too, as long as the relay is enabled. A broadcast relay's actor is
treated as any other account.

### Turning relays off

A busy relay sends an instance a constant stream of posts, which whoever runs
the server pays for. They can keep administrators from adding one:

~~~~ toml
[instance]
relays = false
~~~~

Adding and enabling a relay then answer 403, and the Relays page says so in
place of its form. Relays already enabled go on working, and one waiting for
its answer can still be accepted; each can be disabled and deleted, but not
enabled again. The web client learns of it from `GET /api/eunha/v1/instance`,
which has `"relays": false` while they are off and leaves `relays` out
otherwise. The setting is on by default, as Mastodon has no such switch, and
is independent of [`hosted`](./hosted.md).

### Opting in to relays

When there is an enabled relay that requires opt-in, a member's privacy
settings list it, with its actor's name and bio, and a switch for each, as
Mastodon's relay preferences page does. `GET /api/eunha/v1/relay_preferences`
lists them with whether the member is opted in, and `PUT` with `relay_ids`
opts in to those and out of every other; both take the `read:accounts` and
`write:accounts` scopes. Opting out of a relay blocks its actor, opting in
again unblocks it, and blocking a relay's actor anywhere else opts out of it.
A relay that does not require opt-in is sent everyone's posts, a member who
blocked it included, as Mastodon sends them.
A relay needs unsigned fetches, and in
limited federation mode, which requires signed fetches, posts go without their
Linked Data signatures, as Mastodon sends them in authorized fetch mode, so a
relay does not work there.


Invites
-------

Every invite on the server is listed, and all of them deactivated, at
`/api/v1/admin/invites`, for a role with `manage_invites`; see
[invites](./invites#every-invite).


Webhooks
--------

`/api/v1/admin/webhooks` lists and adds webhooks, `…/:id` shows, edits and
deletes one, `…/:id/enable` and `…/:id/disable` switch one, and
`…/:id/secret/rotate` gives it a new secret, all for a role with
`manage_webhooks`, as Mastodon's `WebhookPolicy` allows. Editing or deleting a
webhook also needs the permissions its events need: `manage_users` for the
account events, `manage_reports` for the report events, and `view_devops` for
the status events; each webhook says whether the acting role may
(`can_update`). A new webhook gets a random secret, as Mastodon makes one.

A webhook needs an http or https URL no other webhook has, and at least one of
the events [moderation](./moderation#webhooks) lists, each one the moderator's
role could see. Its template, if any, must parse as Mastodon's does: text, and
<code v-pre>{{path.to.value}}</code> expressions of lower-case names and array
indices. As in Mastodon, none of this is logged.


Follow recommendations
----------------------

`/api/v1/suggestions` and `/api/v2/suggestions` suggest whom to follow from
Mastodon's sources, each suggestion with the sources that put it there:

 -  `featured`: the accounts the `bootstrap_timeline_accounts` setting names;
 -  `friends_of_friends`: accounts followed by the accounts one follows, most
    often first. As in Mastodon, an account whose `hide_collections` is unset
    counts as hiding whom it follows;
 -  `most_followed` and `most_interactions`: the server's recommendations,
    those mostly posting in the user's language first.

A new local account starts discoverable and indexable, however it was made:
by signing up in the web client or an app, through single sign-on, or with
`eunha accounts create`. In Mastodon only the web client's onboarding step
turns them on, so its other accounts start out of suggestions, the profile
directory, trends and post search; the difference is in
[the divergence list](../mastodon/divergences). A member turns both off by
protecting their posts, and accounts that already exist keep what they have.

Only discoverable accounts that are not limited, suspended, moved or a
memorial are suggested, and never one the user follows, has asked to follow,
blocks, is blocked by, mutes, dismissed, or whose domain the user blocks. The
list is shuffled, and keeps its order for a quarter of an hour, so paging
through it with `offset` sees one list, as Mastodon's cached list does. The
`featured` accounts come before all the others, where Mastodon shuffles them in
(`promoted-accounts`).
Mastodon's similar-profiles source needs Elasticsearch, which Eunha does not
have; its FASP source (`fasp`) joins the others while the `fasp` experimental
feature is on and a provider recommends accounts (see [FASP](./fasp)).

Every source but `featured` also leaves out an account with nothing to read,
however many followers it has (`empty-accounts-not-suggested`): one without a
public or quiet public post of its own. Boosts and replies do not count, and
neither does a post that opens with a mention of someone else, which the
timelines take for a reply too (see [posts](../mastodon/statuses.md)); a post
that mentions someone further in does. Eunha may have only a few of the posts
of an account on another server, often just those that mention someone here, so
such an account is kept while its server counts more posts than Eunha has, up
to 20 of them: from then on it is judged by those, as a local account is. The
accounts an administrator named are suggested whatever they have posted.

Every source but `featured` suggests remote accounts as readily as local ones:
a remote account followed by someone the member follows is a friend of a
friend, and one enough local members follow, or whose posts they boost and
favourite, is among the server's recommendations. With Eunha's
`local_suggestions_only` setting on (**Recommend only local accounts** under
Discovery), those sources suggest only local accounts. The accounts
`bootstrap_timeline_accounts` names are still suggested, remote or not, since
an administrator named each of them; the recommendations themselves, and the
moderators' list of them below, are unchanged. Mastodon has no such setting;
it is off by default (`local-suggestions-only`).

Once a day, at a time of its own between 06:00 and 09:59 UTC, each instance
refreshes the recommendations as Mastodon's
`FollowRecommendationsScheduler` does: it records the language and
sensitivity each discoverable, unlocked account mostly posts with
(`account_summaries`), then recommends the accounts at least five recently
active local users follow, and those whose posts of the last 30 days at least
five people boosted or favourited (`global_follow_recommendations`), leaving
out sensitive ones. Each person counts once, however many of the posts they
boosted, and the author not at all, where Mastodon adds up the boosts and
favourites (`interactions-counted-by-person`).

A role with `manage_taxonomies` can also name an account from its profile:
**Recommend to everyone** in the **⋯** menu adds it to
`bootstrap_timeline_accounts`, and **Stop recommending to everyone** takes it
out, without `manage_settings`, which the setting itself asks for. An account
that is not discoverable, or is limited, suspended, moved or a memorial, is
refused, since it would not be suggested. While an account is named, its menu
does not offer to hide it from recommendations, which would not. The API is
`GET`, `PUT` and `DELETE` on `/api/eunha/v1/admin/promoted_accounts/:id`.

`/api/v1/admin/follow_recommendations` lists the recommendations, those in a
`language` first (the moderator's own by default), or with
`status=suppressed` the accounts kept out of them, for a role with
`manage_taxonomies`. `…/suppress` and `…/unsuppress` with `account_ids` keep
accounts out and let them back, at once. As in Mastodon, neither is logged.
A suppressed account is left out of friends of friends and a FASP's
recommendations too, and of the directory's people the web client shows for want
of suggestions, where Mastodon keeps it out of the server's recommendations
alone (`suppressed-from-every-source`). The profile directory still lists it,
and an account `bootstrap_timeline_accounts` names is still suggested.

In the web client a role with `manage_taxonomies` can do this without opening
the administration. Wherever people to follow are listed, a **⋯** menu beside
one, in place of the **×** that others dismiss it with, offers **Hide from
everyone's recommendations**, under a **Moderation** heading that sets it apart
from **Don't show again**, which hides it from the moderator alone; a profile's
**⋯** menu has it too, and **Allow in recommendations** for an account already
hidden, if the role also has `manage_users`. The message that follows has an
**Undo**. An account `bootstrap_timeline_accounts` names is not offered it in
the lists, as it would still be suggested.


Software updates
----------------

`/api/v1/admin/software_updates` lists the newer releases the update check
recorded; see [update notices](./update-notices).


Donation campaigns
------------------

Mastodon's web interface can show a donation banner, which it asks for at
`GET /api/v1/donation_campaigns`. Without a campaign API configured the answer
is `204 No Content`, and no banner is shown. To ask one, as Mastodon's
`DONATION_CAMPAIGNS_URL` and `DONATION_CAMPAIGNS_ENVIRONMENT` do (which Eunha
also reads from the environment):

~~~~ toml
[instance.donation_campaigns]
api_url = "https://api.joinmastodon.org/v1/donations/campaigns/active"
environment = "production"  # optional
~~~~

For a signed-in user, Eunha asks the API with `platform=web`, the
`environment`, the user's interface locale, and a seed from 0 to 99 that the
user's account id always gives (Ruby's `Random.new(id).rand(100)`, so a user
gets the same seed from Mastodon); any query the URL had is replaced. A `200`
with JSON is the campaign, kept an hour in Redis under Mastodon's own cache
keys (`cache:donation_campaign_request:<seed>:<locale>` and
`cache:donation_campaign:<id>:<locale>`); anything else is `204`. The request
goes through the same guard as federation, so a private address needs
`allowed_private_networks`. Ten failures in a row turn the circuit breaker
(`stoplight:donation_campaigns:*`) red for a minute, during which the endpoint
answers `503`.


Annual reports
--------------

Eunha has no Wrapstodon, Mastodon's annual reports: there is no `wrapstodon`
setting, `/api/v2/instance` always gives `wrapstodon` as `null`, and
`/api/v1/annual_reports` is not found, nor is any shared report page. Reports in
an imported database stay in `generated_annual_reports`, unread, and go with
their account when it is deleted. This is the `no-wrapstodon` divergence.


Custom emoji
------------

`/api/v1/admin/custom_emojis` lists, uploads, lists or unlists, enables or
disables and deletes the server's own custom emoji, with the
`manage_custom_emojis` permission (`admin-custom-emoji-rest-api`). An upload
is a multipart `shortcode`, `image` and optional `visible_in_picker`, checked
as `CustomEmoji` checks one: a PNG, GIF or WebP image under 256 KB (the type
is read from the bytes, as Paperclip asks `file`), a GIF no larger than
1280×720 pixels, and a shortcode of letters, digits and underscores, two to
128 characters long, that no other local emoji has. What fails answers `422`
with Mastodon's messages, such as
`Validation failed: Shortcode has already been taken`.

The image is stored as Paperclip stores it, so a Mastodon on the same database
and bucket shows it: `image_file_name` (sixteen random hex digits and the
type's extension), `image_content_type`, `image_file_size`,
`image_updated_at` and `image_storage_schema_version`, and the files at
`custom_emojis/images/<id partition>/original/<name>` as uploaded and
`custom_emojis/images/<id partition>/static/<name>.png`, a PNG of its first
frame without the original's metadata. `url` and `static_url` are those two,
and an emoji's ActivityPub `icon` the original, at the emoji's own
`/emojis/<id>`. Deleting an emoji deletes both files. Each change is written
to the audit log as Mastodon's pages write it: `create`, `update` for listing,
unlisting or a new shortcode, `enable`, `disable` and `destroy`.

`GET /api/v1/custom_emojis` lists what Mastodon's does: local emoji that are
enabled and visible in the picker, each with its `category` and whether it is
the category's `featured` one when it has a category. A remote emoji is shown
from the server it came from rather than from a copy
(`remote-account-images-not-downloaded`).

`eunha emoji` imports packs of emoji, exports them, and purges them, as
`tootctl emoji` does; see
[Accounts, domains and emoji](./maintenance-commands#custom-emoji).


The dashboard
-------------

`GET /api/v1/admin/dashboard`, for a role with `view_dashboard`, is what
Mastodon's dashboard shows above its charts: how many reports are unresolved,
users await approval, hashtags await review and appeals await a decision, and
in `pending_server_checks`, how many of the [server health](#server-health)
checks the role may see want attention: pending, not ignored, and critical or
a warning. The web client's dashboard shows each count to a role that may act
on it, beside its charts with the audit log's latest entries, and the checks
as a link to the server health page. The side of every administration page
shows the same counts against their sections. The charts count over the last
7, 30 or 90 days, against as many before.


Mail
----

Eunha's mail is shaped as Mastodon's mailers send theirs. What the staff are
told (new reports, appeals, accounts and trends to review, closed
registrations, software updates and the end of support) is plain text alone,
as `AdminMailer`'s templates are; every other mail is `multipart/alternative`,
its text beside its HTML. The text is made from the HTML, and the wording is
Eunha's own, in English and Korean, rather than Mastodon's translations.

Each mail is a [MiniJinja] template in *src/email/templates/*, with a `subject`
block and a `body` block; what a member gets has its Korean beside its English,
under `{% if ko %}`. Values are escaped in the body and not in the subject, and
a name the template is not given is an error. The `every_mail_renders` test in
*src/email.rs* renders every mail in every form: add a new one there.

Mail to a member is in the language of their account (`locale`, see
[preferences](./accounts.md)), or the instance's `default_locale` when they
have none: Korean for `ko`, and English for every other. What the staff are
told is in English.

Mail to members names the site, never Eunha. It comes from the site's title
(**Server name**, `site_title`), which also starts the subject of account and
security mail, as in “Naru: Password changed”. While the title is blank or not
saved, the web domain stands in for it. A name written into `from` in
[`[smtp]`](./instances.md#email-delivery) is the sender's name instead; the
subjects still start with the title.

Every mail but those to an account about itself (`UserMailer`, a
`Devise::Mailer`) carries `ApplicationMailer`'s
`Auto-Submitted: auto-generated`, `Precedence: list` and
`X-Auto-Response-Suppress: All`, so that an out-of-office reply is not sent
back. The mail about a critical software update, and the one saying the tracked
release is out of support, carry `Importance: high`, `Priority: urgent` and
`X-Priority: 1` besides; the earlier end-of-support warnings do not.

[MiniJinja]: https://docs.rs/minijinja


Server health
-------------

*Server health* in the admin pages lists `Admin::ServerCheck`'s checks, by what
they found: critical, warnings, suggestions, errors, unprocessed, completed and
ignored. Each can be ignored, and restored; it keeps running either way. Someone
sees the page with `view_dashboard`, and only the checks they may act on:
`rules` with `manage_rules`, the others with `view_devops`.

| Check              | Pending when                                                     |
| ------------------ | ---------------------------------------------------------------- |
| `database_schema`  | a migration waits for `eunha migrate`                            |
| `elastic_search`   | search is on, and the cluster is down, old, unhealthy or differs |
| `media_privacy`    | the media bucket lists its contents to anyone                    |
| `rules`            | the server has no rules (a warning)                              |
| `sidekiq_process`  | a job has been due for ten minutes in a queue with none running  |
| `software_version` | the update check reports a newer release                         |

A scheduler runs them every 15 minutes and keeps the results in
`admin_server_checks`, except `sidekiq_process`, which is run for each reading
of the page. See also `server-checks-for-eunha` in
[the divergences](../mastodon/divergences.md).

Apps read the same list from `GET /api/v2/admin/server_checks`, with an
`admin:read` token: each check's `key`, `status`, `severity`, `category`,
`ignored`, `checked_at`, `title`, `explanation` and an absolute `setup_url`.
