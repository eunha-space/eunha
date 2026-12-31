Apps with a web view
====================

An app may show an instance's web client in a web view of its own, signed in
through the instance like any browser. The web client is the same there as in a
browser, but for what the app says to it. None of it gives the app anything a
page's own script could not do.


Opening a page
--------------

Loading an address in the web view starts the web client over. To go to a page
in the one already there, such as a notification's, the app dispatches the event
`eunha:open` on the window, with the page's address as its `detail`:

~~~~ js
const event = new CustomEvent("eunha:open", {
  cancelable: true,
  detail: "https://social.example/@alice/123",
});
window.dispatchEvent(event);
event.defaultPrevented; // whether the web client took it
~~~~

What is open over the page, such as the composer, closes first, as Back would
close it. A window that asks before it closes, as a profile being changed does,
asks, and the page is gone to only once that is let go; `eunha:compose` does the
same. An app that marks the tab pressed at once is told the state anew as it
asks (`onState`, below): first with the path of the tab the page is in, then
with its own. On that page already, the web client loads what is new on it.

The event is left alone when nobody is signed in, and for an address that is not
one of the web client's pages: another site's, or one the server draws itself,
such as the sign-in. The app then loads the address.


Accounts
--------

An app that signs in and switches accounts by itself says so before the page's
scripts run, with a script the web view adds at the start of the document:

~~~~ js
window.eunhaHost = { managesAccounts: true };
~~~~

The account menu then has no **Add account** and no **Sign out**, which would
sign the web view out of the account the app is using.

Each account has a web view of its own there, so the page knows of one. An app
says which others it has, and takes over when one is chosen:

~~~~ js
window.eunhaHost = {
  managesAccounts: true,
  accounts: [
    {
      id: "bob",
      name: "bob",
      detail: "@bob@social.example",
      avatar: "https://social.example/avatars/bob.png",
      unread: 3,
    },
  ],
  onSwitchAccount: (id) => {},
  onAddAccount: () => {},
  onChooseAccount: () => {},
};
~~~~

`accounts` are the ones besides the page's own. `id` is whatever the app knows
one by, and `detail` the line under its name; `detail`, `avatar` and `unread`
may be left out. As they change, the app dispatches `eunha:accounts` with all of
them again:

~~~~ js
window.dispatchEvent(new CustomEvent("eunha:accounts", { detail: accounts }));
~~~~

The drawer shows up to three of them beside the member's own picture, and lists
them all under the name. `onSwitchAccount` is called with the one chosen, once
the drawer is on its way out, and `onAddAccount` for **Add account**, which is
there only with it. The picture that opens the drawer has a dot while any of
them has something unread.

`onChooseAccount` asks the app for its own list of accounts, when that picture
is held.


Navigation
----------

An app with a tab bar and a **New post** button of its own says so the same way:

~~~~ js
window.eunhaHost = { managesAccounts: true, drawsNavigation: true };
~~~~

On a phone's width the web client then draws neither, and its drawer lists the
pages that were tabs. The page runs to the foot of the web view and keeps clear
of `safe-area-inset-bottom`, which is to include the app's bar where that lies
over the web view. From 768 pixels the rail stays.

The web view is best made to end at the keyboard while that is up, with nothing
of the app's bar in the inset: the page then fits what is seen of it. Under a
keyboard that lies over the web view, the page keeps no room for the bar, but it
is still as tall as the web view and scrolls that much further.

An app that draws the navigation on a tablet too, in a sidebar or a bar of its
own, adds `drawsSidebar: true`. The page then has no rail at any width: it is
one column in the middle, with the phone's header and the drawer behind it,
which holds what the rail would.

While the app's sidebar is open beside the page, `sidebarOpen: true` has the
page fill the width it is given instead, up to 1328 pixels, from where it is the
column again with the web client's right sidebar beside it. As the sidebar opens
or closes, the app dispatches `eunha:sidebar` with `true` or `false`:

~~~~ js
window.dispatchEvent(new CustomEvent("eunha:sidebar", { detail: false }));
~~~~

No swipe opens the drawer while it is open; the header's menu button still does.
That button is not on a page with a way back, whose own header takes the place
of the one with the button on it.

A page the app's tabs open (`/`, `/local`, `/public`, `/explore`,
`/notifications` and `/messages`), asked for with `eunha:open`, takes the place
of every page before it in the web view's history: going back from one tab
doesn't lead to another. Any other page goes on top, and going back from it
leads to the tab it was opened over. The web view can't go back from a tab's
page, so there the app decides what Back does.

Each tab keeps its pages while another is open. `/`, `/explore`,
`/notifications` or `/messages`, asked for from another tab, brings that tab
back as it was left: the page opened last in it, those under it to go back to,
and how far down each was. A tab left at the top of its own page loads what is
new instead. Asked for while it is the tab open, it goes back to the tab's own
page, sliding as Back does, and from there to the top of it, with what is new;
from `/explore`, into the search box at its top. For that the app has the
keyboard come up as it does for a post ([*Starting a post*](#starting-a-post)).
`/local` and `/public` are the home tab's own pages as much as `/` is: asked for
`/` on one of them, the web client stays on that timeline and goes to its top. A
page is in the tab it was opened from, unless it is another's own, such as
`/search`, which is in the tab of `/explore`. Loading the web client anew
forgets all of it.

A page brought back is held where it was for as long as it is still loading, up
to ten seconds, and let go of as soon as the reader touches it, or the app asks
for its top.

What `/explore`, `/notifications` and `/messages` open on is fetched once the
page the web view starts on is there, so that each is drawn at once the first
time too, and then brought up to date. Loading the web client in a web view out
of sight, before the member turns to it, has all of it ready; nothing is marked
as read by it. A web view that starts on a page of another kind, such as a post,
fetches each as it is opened.

A finger going right brings in the drawer, on the pages an app's tabs would open
and wherever the web client has no page to go back to; one going left puts it
back. From a timeline or a tab that has another before it, the finger goes to
that one. On any other page, on a phone's width with `drawsNavigation`, it takes
the page along and goes back to the one before. Let go before the middle, it
leaves the page where it was. However aslant it goes, the page does not scroll
up and down under it. A swipe from the side of the screen is the app's own for
going back, and starts the drawer only where there is nothing to go back to.

WebKit's swipe from the side (`allowsBackForwardNavigationGestures`) shows its
picture of the page before under the one it moves. It keeps the last few
pictures alone, and shows an empty page for any page further back. An app that
sets `leavesBackSwipe: true` has the web client go back from there itself, with
the page before under it, wherever the state it is told
([below](#what-the-page-tells-the-app)) has `swipesBack`. The app is to hold
WebKit's swipe from the left side back meanwhile, as both would go back
otherwise, but not turn it off: WebKit then keeps no picture of the pages left,
which it needs where the swipe is still its own.

~~~~ swift
for case let swipe as UIScreenEdgePanGestureRecognizer in webView.gestureRecognizers ?? []
where swipe.edges == .left {
    swipe.isEnabled = !swipesBack
}
~~~~


Starting a post
---------------

The event `eunha:compose` opens the composer, with `text` in it if the app gives
one:

~~~~ js
const event = new CustomEvent("eunha:compose", {
  cancelable: true,
  detail: { text: "https://alice.example/" },
});
window.dispatchEvent(event);
event.defaultPrevented; // whether the web client took it
~~~~

The box to write in has the focus by the time the event returns, which is when
an iPhone raises its keyboard for it: the web view should have the app's focus
first (`becomeFirstResponder`), and the page know it (`document.hasFocus()`). On
Android the app shows the keyboard itself.

On `/messages`, without `text`, it starts a message instead, with the focus in
the field for whom it is to. On someone else's profile, without `text`, the post
starts with a mention of them, unless the member blocks them. The web client's
own button, where the app draws none, does the same. Which of these it
would be is in the state the app is told, as `composes`
([below](#what-the-page-tells-the-app)).

A drawer or a picture open over the page closes first. A post already being
written is kept, and the event changes nothing in it. Signed out, the event is
left alone.


What the page tells the app
---------------------------

Its `theme-color` is the colour the page is drawn on, for the app to draw behind
the system's bars, and as dim as the page is while a menu or a window
is open over it.

`onState`, if the app gives one, is called with the state of the page as it
starts and whenever it changes:

~~~~ js
window.eunhaHost = {
  drawsNavigation: true,
  onState: ({ path, composes, overlay, drawer, swipesBack, goesBack, unreadNotifications, unreadMessages }) => {},
};
~~~~

`composes` is what `eunha:compose` without `text` starts on the page, for the
icon and the name of the app's button: `"post"`, `"message"` or `"mention"`.
`overlay` is whether something covers the page, such as the composer, the
profile editor or a picture, or comes up from the foot of a phone's screen, as
a menu or a window does: the app hides its bar meanwhile. `drawer` is whether
the drawer is open, or a window or a question on a screen wider than a phone's:
the bar stays, as moving it would resize the page while the drawer slides, but
a button that floats over the page is to go, or it would cover what is in the
window. `swipesBack` is whether a finger from the left side of the screen is
the page's ([*Navigation*](#navigation)). `goesBack` is whether there is
something for a phone's Back button to go back over in the page: something
open, a question or a menu too, or a page gone to from another. The app then
runs `history.back()` in the page. Android's web view cannot be asked instead:
its `canGoBack()` and `goBack()` skip what was gone to before the page was
touched, such as the composer the app's own button opens. `unreadNotifications`
and `unreadMessages` are the counts the web client's own tabs would show.

`onHaptic`, if the app gives one, is called with nothing when the phone is to
give a light tap under the finger: as a like or another reaction is made, though
not as it is taken back; as a switch is turned, a post or a message is sent, or
a finger was held long enough for what that does; and as a pull goes far enough
to refresh. Without it the web client asks the browser to vibrate, which
Android's do and an iPhone's do not.
