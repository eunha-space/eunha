Ads
===

An instance's staff can place two kinds of ad in the web client:

 -  **Timeline ads** go between the posts of a timeline: the home timeline,
    this server's and other servers'.
 -  **Sidebar ads** go in the right sidebar, beside every page that has one.

They are written and turned on in **Administration** › **Ads**, which takes
`manage_settings`, as the server's other settings do. Mastodon has no ads, so
this is Eunha's own (`web-client-ads` in the divergences).

Both kinds are off until an administrator turns them on, each by its own
switch.


What members see
----------------

A timeline ad is drawn between posts as a post is, but it is not one. It starts
with an **Ad** label and *From staff*, in the reader's own language, then the
advertiser, the ad's text, and its link drawn as a link preview, with the
picture above the site's address and the link's title. A title that only
repeats the advertiser is left out. It has no replies, reposts or likes. Its
menu says why it is shown, hides it, and reports it to the staff.

A sidebar ad is shorter, at the bottom of the sidebar, under what is trending
and who to follow: the **Ad** label and the advertiser on one line, then the
picture, the link's title, the text and the site's address as one link. A title
that only repeats the advertiser is left out here too, and an ad kept to the
sidebar needs none. That the staff placed it is said in its menu, under **Why
am I seeing this ad?**

A hidden ad leaves a line in its place with **Undo**, and is not shown to that
member again on any device. A visitor who is not signed in can hide an ad too,
in that browser only.

An ad can be made one nobody can hide, by turning off **Let people hide this
ad** on its form. Its menu then has no **Hide this ad**, and those who hid it
before see it again; their hides come back if it is made hideable again.
Members can still report it.

Only the web client draws ads. The Mastodon API, apps and other servers never
see one: nothing there would label it.


Where they go
-------------

A timeline's first ad comes after a number of posts, five by default, and the
next ones at most every so many posts after it, fifteen by default; both are
set on the Ads page. With more than one ad, they take turns. A timeline ad is
shown in the timelines it was set for.

The right sidebar shows one ad at a time. It stays for five minutes as the
reader goes from page to page, which counts as shown once, and then the ad that
browser has shown least that day takes its place. Phones, windows narrower than
83rem (1328 pixels at the usual text size) and the advanced layout have no right
sidebar, so they show no sidebar ads, unless an ad is set to **Also show in
timelines where there's no sidebar**. That one then goes between posts there, in
every timeline (in the advanced layout, home alone), drawn as a timeline ad and
in the same places, taking turns with the timeline ads. Each time a timeline is
loaded it has one place there, until the reader hides it or it reaches its
daily limit, if it has one, which counts the sidebar and the timelines
together. Each of those counts as shown once. It goes by the sidebar ads'
switch, so it shows even while timeline ads are off, and it is counted as the
one ad it is.

An ad of either kind is shown only:

 -  between its start and end dates, when it has them;
 -  in one interface language, when it is set to one;
 -  to members, unless it is set to be shown to visitors too;
 -  while it is not paused, and until it has been shown as many times in all
    as it was set to be.

Each browser shows an ad at most so many times a day, from 1 to 20 and two by
default; this is counted in the browser, not on the server. A sidebar ad may
have no daily limit instead, as a new one does unless it is given one: it stays
up all day, taking turns with the other sidebar ads. It still counts as shown
once every five minutes or so of browsing, so a limit on the times it is shown
in all is used up sooner. Going back to a timeline brings back the ads it had,
where they were, and does not count them again. Members of the roles the Ads
page names see no ads at all.

Ads are chosen by the placement, the timeline, the interface language and
whether the reader is signed in, never by what the reader reads, likes or
follows. Nothing about the reader is sent to the advertiser, and the link is
marked `rel="sponsored"`.


What is counted
---------------

An ad's impressions, clicks, hides and reports are each added to the ad's total
for the day in `eunha.ad_counts`, which keeps nothing about who. The Ads page
shows the last 30 days, with hides and reports per 1,000 times shown, and
marks an ad whose reports pass 2 per 1,000. Two things are kept per member: the
list of ads they hid, in `eunha.ad_hides`, so that a hidden ad stays hidden, and
their [reports](#reports). Both go when the ad or the account does.

A server that shows ads may want to say so in its privacy policy.


Reports
-------

**Report this ad** asks what is wrong with it, *Misleading or a scam*,
*Offensive or inappropriate*, *Illegal content* or *Something else*, and for
more in the member's own words, which *Something else* needs. It says that the
staff will see their name. A member has one open report of an ad: reporting it
again before it is resolved changes what the report says.

**Administration** › **Ads** › **Reports** lists the open reports, each with the
ad, the reason, the comment and who sent it, to mark as resolved, and the
resolved ones, to reopen. The Ads page counts the open reports of each ad, and
the administration's menu those of all of them. This takes `manage_settings`, as
the ads do, and not `manage_reports`: they are not among the reports of
accounts, and Mastodon's API and apps do not see them.

Everyone with `manage_settings` is mailed about a report, unless they turned
report emails off or an earlier report of the same ad is still open. It goes
through the [staff alert digests](./moderation#staff-alert-digests), as a report
of an account does. There is no in-app notification, which Mastodon's apps would
have no type for.

They are kept in `eunha.ad_reports`.


Pictures
--------

An ad's picture is cut to 1.91:1, 1200 by 628, as a link preview is, and kept
as a JPEG at `eunha/ads/:id_partition/:file` in the media storage. Replacing or
removing it, or deleting the ad, deletes the file.


API
---

 -  `GET /api/eunha/v1/ads?placement=timeline&timeline=home&language=ko`: a
    timeline's ads, with `first_after` and `every`. With `placement=sidebar`,
    the sidebar's `ads` alone. `placement` is `timeline` when left out. With
    `sidebar=false`, a timeline's ads include the sidebar ads that go there when
    there is no sidebar, whose `placement` is `sidebar`. It
    answers without a token too, for visitors.
 -  `POST /api/eunha/v1/ads/:id/impressions` and `…/clicks`: one more on the
    day's total.
 -  `PUT` and `DELETE /api/eunha/v1/ads/:id/hide`, and
    `POST /api/eunha/v1/ads/:id/report`: a member's, with `write:accounts`. A
    report takes a `category`, `misleading`, `inappropriate`, `legal` or
    `other`, which it is when left out, and a `comment` of up to 1,000
    characters.
 -  `GET`, `POST /api/eunha/v1/admin/ads`; `GET`, `PUT`,
    `DELETE /api/eunha/v1/admin/ads/:id`; `POST …/:id/pause` and
    `…/:id/resume`; `PUT` and `DELETE …/:id/image` (a multipart `image`); and
    `GET`, `PUT /api/eunha/v1/admin/ads/settings`;
    `GET /api/eunha/v1/admin/ads/reports`, the open reports, or the others with
    `resolved=true`, of one ad with `ad_id`, 40 at a time by `max_id`; and
    `POST …/reports/:id/resolve` and `…/reopen`. These take
    `manage_settings`, and `admin:read` or `admin:write`. An ad's `placement`
    is `timeline` or `sidebar`, and its `timelines` are for a timeline ad
    alone. Its `daily_per_member` is 1 to 20, or for a sidebar ad empty for no
    limit, which is answered as `null`. A sidebar ad's
    `in_timelines` puts it in timelines where there is no sidebar. With
    `hideable` false, `PUT …/:id/hide`
    answers 403. The settings are `timeline_enabled`,
    `timeline_first_after`, `timeline_every`, `sidebar_enabled` and
    `exempt_role_ids`.
