Apps with a web view
====================

An app may show an instance's web client in a web view of its own, signed in
through the instance like any browser. The web client is the same there as in a
browser, and takes two things from the app. Neither gives the app anything a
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
close it. On that page already, the web client loads what is new on it.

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

The account menu then has no **Add account**, which would sign the web view out
of the account the app is using.
