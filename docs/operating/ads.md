Ads
===

An instance's staff can place ads in the web client's timelines: the home
timeline, this server's and other servers'. They are written and turned on in
**Administration** › **Ads**, which takes `manage_settings`, as the server's
other settings do. Mastodon has no ads, so this is Eunha's own
(`web-client-ads` in the divergences).

Ads are off until an administrator turns them on.


What members see
----------------

An ad is drawn between posts as a post is, but it is not one. It starts with
an **Ad** label and *From staff*, in the reader's own language, then the
advertiser, the ad's text, and its link drawn as a link preview, with the
picture above the link's title. It has no replies, reposts or likes. Its menu
says why it is shown, hides it, and reports it to the staff.

A hidden ad leaves a line in its place with **Undo**, and is not shown to that
member again on any device. A visitor who is not signed in can hide an ad too,
in that browser only.

Only the web client draws ads. The Mastodon API, apps and other servers never
see one: nothing there would label it.


Where they go
-------------

The first ad comes after a number of posts, five by default, and the next ones
at most every so many posts after it, fifteen by default; both are set on the
Ads page. With more than one ad, they take turns.

An ad is shown in the timelines it was set for, and only:

 -  between its start and end dates, when it has them;
 -  in one interface language, when it is set to one;
 -  to members, unless it is set to be shown to visitors too;
 -  while it is not paused, and until it has been shown as many times in all
    as it was set to be.

Each browser shows an ad at most so many times a day, two by default; this is
counted in the browser, not on the server. Going back to a timeline brings back
the ads it had, where they were, and does not count them again. Members of the
roles the Ads page names see no ads at all.

Ads are chosen by the timeline, the interface language and whether the reader
is signed in, never by what the reader reads, likes or follows. Nothing about
the reader is sent to the advertiser, and the link is marked
`rel="sponsored"`.


What is counted
---------------

An ad's impressions, clicks, hides and reports are each added to the ad's total
for the day in `eunha.ad_counts`, which keeps nothing about who. The Ads page
shows the last 30 days, with hides and reports per 1,000 times shown, and
marks an ad whose reports pass 2 per 1,000. The one thing kept per member is
the list of ads they hid, in `eunha.ad_hides`, so that a hidden ad stays
hidden; it goes when the ad or the account does.

A server that shows ads may want to say so in its privacy policy.


Pictures
--------

An ad's picture is cut to 1.91:1, 1200 by 628, as a link preview is, and kept
as a JPEG at `eunha/ads/:id_partition/:file` in the media storage. Replacing or
removing it, or deleting the ad, deletes the file.


API
---

 -  `GET /api/eunha/v1/ads?timeline=home&language=ko`: a timeline's ads, with
    `first_after` and `every`. It answers without a token too, for visitors.
 -  `POST /api/eunha/v1/ads/:id/impressions` and `…/clicks`: one more on the
    day's total.
 -  `PUT` and `DELETE /api/eunha/v1/ads/:id/hide`, and
    `POST /api/eunha/v1/ads/:id/report`: a member's, with `write:accounts`.
 -  `GET`, `POST /api/eunha/v1/admin/ads`; `GET`, `PUT`,
    `DELETE /api/eunha/v1/admin/ads/:id`; `POST …/:id/pause` and
    `…/:id/resume`; `PUT` and `DELETE …/:id/image` (a multipart `image`); and
    `GET`, `PUT /api/eunha/v1/admin/ads/settings`. These take
    `manage_settings`, and `admin:read` or `admin:write`.
