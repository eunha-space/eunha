Drafts
======

A member can save a post they are writing and finish it later, on any device.
Mastodon has no drafts: its web client keeps what is typed in the page alone,
and each app keeps its own. The web client's are laid out as x.com's are.


In the web client
-----------------

Closing the composer with something in it asks whether to save the post.
**Save** puts it in the account's drafts, **Discard** throws it away, and
**Resume draft** goes back to it. A draft that was opened and not changed closes
without asking; one that was changed asks whether to save the changes, and
discarding them leaves the draft as it was last saved. A message is not saved:
closing one only asks whether to discard it.

**Drafts**, at the top of the composer while nothing is written in it, opens the
list, the last saved first. So does **G F** (see
[Keyboard shortcuts](./keyboard-shortcuts.md)). Choosing a draft opens it in the
composer, and it is deleted once the post is made or scheduled. **Edit** selects
drafts to delete. The list's other tab holds the scheduled posts.

A draft keeps its text, content warning, poll, attached files, chosen time, and
the posts it answers and quotes. If one of those posts is gone when the draft is
opened, the composer says so and opens without it. A draft is never posted to a
wider audience than it was written for, and its chosen time does not publish it:
only a scheduled post goes out by itself.

Separately, the browser keeps what is being typed until it is sent, saved or
discarded, for two weeks at most, so that a reload in the middle of a post loses
none of its text.


On the server
-------------

Drafts are in `eunha.drafts`, in plain text like posts, and are deleted with the
account. A member may keep 300, with up to four files each. The daily vacuum and
`eunha statuses remove`, which delete uploads that no post has taken, spare
those of a draft; once it is deleted, they are deleted like any other.


API
---

| Route                             | Scope            |                                       |
| --------------------------------- | ---------------- | ------------------------------------- |
| `GET /api/eunha/v1/drafts`        | `read:statuses`  | All of the member's, last saved first |
| `POST /api/eunha/v1/drafts`       | `write:statuses` | Save a draft                          |
| `PUT /api/eunha/v1/drafts/:id`    | `write:statuses` | Change it                             |
| `DELETE /api/eunha/v1/drafts/:id` | `write:statuses` | Delete it                             |

A draft is sent as `text`, `spoiler_text`, `visibility`, `sensitive`, `poll`
(`options`, `expires_in`, `multiple`), `scheduled_at`, `in_reply_to_id`,
`quoted_status_id` and `media_ids`, all optional. A `PUT` keeps what it leaves
out, and clears what it gives as `null`. A draft comes back with an `id`,
`updated_at`, and `media_attachments` in place of `media_ids`.
