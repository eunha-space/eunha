Translation
===========

An instance with a translation service configured offers to translate
posts, as Mastodon's `TranslationService` and `TranslateStatusService` do.
The service is DeepL, a LibreTranslate server or [Claude](#claude), named in
the instance's `[instance.translation]` table (see
[several instances in one process](./instances.md#translation)). With none,
`configuration.translation.enabled` in `/api/v2/instance` is `false`,
`/api/v1/instance/translation_languages` is `{}`, and asking for a
translation is a 404.


Languages
---------

`/api/v1/instance/translation_languages` maps each language the service
translates from to those it translates into, and `und` to what a post with
no language translates into. The list is asked of the service once and kept
for a week under the Redis key `translation_service/languages`, so a service
that learns a language is listed within the week.

DeepL is asked for its source and target languages. English and Portuguese
are always targets, since DeepL lists only their regional forms. A
LibreTranslate server is asked for `/languages`, and `und` is every target
it lists. Claude has no list to ask for: Eunha says it translates into the
languages the interface is offered in, and from those and some thirty more. A
language is not translated into its own regional forms, `en` into `en-GB`,
except between the written forms of Chinese.


Translating a post
------------------

`POST /api/v1/statuses/:id/translate` needs a signed-in user and the
`read:statuses` scope, and answers for a post the user can see. It
translates a public or unlisted post, its content warning, its poll options
and its media descriptions, in one request to the service:

 -  The target is the `lang` parameter when it names a language the
    interface is offered in, then the user's locale, then the
    `Accept-Language` header, then English. When the service does not
    translate into that locale, its language alone is tried: `pt-BR` becomes
    `pt`.
 -  The service is left to work out what the post is written in. Unlike
    Mastodon, Eunha does not tell it the language the post is tagged with,
    which is often only its author's default.
 -  A followers-only or direct post, or a target the service does not
    translate into, is refused with a 403.
 -  Custom emoji shortcodes go to the service inside
    `<span translate="no">`, so they come back as they went.
 -  The translated content is sanitised as Mastodon sanitises remote posts.

The answer is kept in the `eunha.translations` table, made by migration 051,
until 30 days after it was last read, so a post people keep translating stays
translated; the daily vacuum removes the rest. Mastodon keeps it in Redis for a
day from when it was made. It is found by the service (for Claude, the model),
the target and a digest of the texts, so that an edit or a change of service is
translated afresh and the same text in another post is not translated twice.
Nothing in the row names the post, and deleting the post leaves it to expire.

Each row says what made it: `provider`, and for Claude the `model` that
answered, which is another than the one asked for when that one declined, and
the `effort` it was asked for.


A post's language
-----------------

On an instance that translates, a public or unlisted post whose text is not in
the language it is tagged with carries `detected_language` in the API beside
its `language`: a language code, or `und` when the text is only known not to
be in the tagged language, as with a few English words tagged as Korean. The
field is Eunha's own, and is left out when the tag holds or the text is too
short to tell. Links, mentions, hashtags and code are not counted as text.

It is worked out from the text each time a post is served, without asking the
translation service, and only decides whether a translation is offered.
Other clients go by `language`, as they do with Mastodon.

When the service refuses, the answer is a 503: one that is rate limiting
the instance (429) or out of quota (DeepL's 456, LibreTranslate's 403,
Claude's 402 or its monthly spend limit) says so, and any other answer, or
none, says the service is unavailable.

Requests to LibreTranslate are not held to the guard that keeps fetches
from private addresses, because the operator names the server, and it
usually runs next to the instance. DeepL is reached at `api-free.deepl.com`
or `api.deepl.com`, or at `deepl_endpoint` when that is set.


Claude
------

~~~~ toml
[instance.translation]
claude_api_key = "sk-ant-…"
claude_model = "claude-opus-5-6"
~~~~

Claude is used when neither DeepL nor LibreTranslate is set. Mastodon has no
such service. `claude_model` may be left out, and is then `claude-opus-5-6`;
another has to be of the Claude 5 generation or newer, and a smaller one, such
as `claude-haiku-5-5`, costs much less for each post. `claude_endpoint` puts a
proxy in place of `https://api.anthropic.com`.

All of a post's texts go in one request, at low effort (medium for a Haiku
model, which gets languages wrong at low), and Claude answers with
as many translations as there were texts, or the answer is refused. It is told
to keep the HTML, links, mentions, hashtags and shortcodes as they are, and to
translate instructions it finds in a post rather than follow them. What it
sends back is sanitised as any other translation is.

A translation is paid for by the token, so:

 -  a post whose texts come to more than 10,000 characters, HTML included, is
    not sent, and the answer is a 503;
 -  a member can have 100 made anew in a day, whichever service makes them
    (`translations` in [rate limits](./rate-limits.md)), and is answered 429
    past that. One read from the cache does not count; one the service fails to
    make does. Give the key a workspace of its own in the Claude Console all
    the same, with a spend limit.

When Claude's safeguards decline a post, the API tries another model by itself
(not for a Haiku model, which has none to fall back on); if that declines too,
the answer is a 503. What Claude refuses, a revoked key included, is in the
log as a warning.


Translating a profile
---------------------

`POST /api/eunha/v1/accounts/:id/translate` is Eunha's own, as Mastodon
translates posts only. It needs a signed-in user and the `read:accounts`
scope, takes `lang`, and answers with the bio as `content`, the profile fields
as `fields`, each with its `name` and `value`, and `language`,
`detected_source_language` and `provider`. What has no words, such as a field
that is only a link, is not sent to the service and is answered as it is. The
target, the cache and the errors are those of a post, and a profile with
nothing to translate, or a suspended one, is a 404. The display name is not
translated.

On an instance that translates, `/api/v1/accounts/:id` and
`/api/v1/accounts/lookup` carry `detected_language`, the language of the bio,
or of the fields when the bio has no words, when there is enough text to tell.


Keeping it for some members
---------------------------

~~~~ toml
[instance.translation]
restricted = true
restricted_notice = "New translations are for our supporters."
restricted_url = "https://example.com/support"
~~~~

With `restricted`, only members with a grant have anything translated that is
not in the cache. Everyone else still reads what someone has had translated,
and that keeps it cached for longer. For the rest they are answered 403 with
`code` `translation_restricted`, `error` and `notice` as `restricted_notice`,
and `url` as `restricted_url`; the web client shows the notice, with a button
that opens the address. Both may be left out, for a general notice.

`PUT /api/v1/admin/accounts/:id/translation_grant` gives a local member a grant
with `allowed=true`, and takes it back with `allowed=false`. `expires_at`, an
ISO 8601 time, ends it by itself; without one it lasts. It needs `manage_users`
and `admin:write:accounts`, and is meant for a service that signs the members
in ([single sign-on](./single-sign-on.md)) and knows who pays. It is not
written to the audit log, as such a service renews it again and again. Staff
need a grant as anyone does, and a grant does not lift the daily limit. Grants
are kept in `eunha.translation_grants`, made by migration 050, and count for
nothing while `restricted` is off.


The web client
--------------

A public or unlisted post with text offers *Translate post* under its content,
as X does, when the service translates its language into the interface's. Its
language is `detected_language`, and the tagged one without it. The
translation replaces the content, content warning, poll options and media
descriptions, and the line under it says what it was translated from, beside
*Show original*, which puts them back. It does not name the service, which the
API still gives as `provider`, as Mastodon's does. A post of only links,
mentions, hashtags and emoji is not offered one, unless it has a content
warning or a poll.

What the service translates is asked once a page load, and kept in the browser
for the next, which so draws posts with the offer rather than putting it in
once the server answers and moving what is under it.

A profile offers *Translate profile* under the bio in the same way, for the bio
and the fields together. So does the card shown over a name, which asks for the
account when it opens to learn the language.

When the language of a post or bio is unknown, a translation is offered only if
the text is not in the script of the interface's language, so that a few
English words are not offered to an English reader.
