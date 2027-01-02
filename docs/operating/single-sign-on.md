Single sign-on
==============

An instance can sign its members in through an OpenID Connect provider, as
Mastodon does with OmniAuth's `openid_connect` strategy. Eunha keeps
Mastodon's contract, so a database moves between the two with its
sign-ins: the same `identities` rows, the same paths, and the same
settings, read from Mastodon's `OIDC_*` variables or from `[instance.oidc]`.
It can have more providers beside that one, or instead of it, such as
[Google and Apple](#google-apple-and-other-providers).


Settings
--------

~~~~ toml
[instance.oidc]
enabled = true
display_name = "Naru"
issuer = "https://naru.pub/oidc"
client_id = "…"
client_secret = "…"
~~~~

| `[instance.oidc]`          | Mastodon                                 | Unset                             |
| -------------------------- | ---------------------------------------- | --------------------------------- |
| `enabled`                  | `OIDC_ENABLED`                           | off                               |
| `display_name`             | `OIDC_DISPLAY_NAME`                      | `OpenID Connect`                  |
| `issuer`                   | `OIDC_ISSUER`                            | required                          |
| `client_id`                | `OIDC_CLIENT_ID`                         | required                          |
| `client_secret`            | `OIDC_CLIENT_SECRET`                     | required                          |
| `redirect_uri`             | `OIDC_REDIRECT_URI`                      | the callback on `web_domain`      |
| `scope`                    | `OIDC_SCOPE`                             | `openid,profile,email`            |
| `prompt`                   | `OIDC_PROMPT`                            | none                              |
| `uid_field`                | `OIDC_UID_FIELD`                         | `sub`                             |
| `assume_email_is_verified` | `OIDC_SECURITY_ASSUME_EMAIL_IS_VERIFIED` | off                               |
| `only`                     | `OMNIAUTH_ONLY`                          | off                               |
| `one_click`                | `ONE_CLICK_SSO_LOGIN`                    | off                               |
| `username_claim`           | none                                     | the username is made from the uid |

The provider is registered with the callback,
`https://{web_domain}/auth/auth/openid_connect/callback`. Eunha always reads
its discovery document, at `{issuer}/.well-known/openid-configuration`,
and uses PKCE (S256), a nonce, and HTTP Basic authentication at the token
endpoint, so Mastodon's settings for each endpoint, the response type and
mode, and the client authentication method are not read
(`oidc-discovery-and-pkce-always` in `divergences.toml`). The discovery
document and the provider's keys are kept for an hour. An ID token signed
with a key they lack, one the provider rotated in since, has Eunha fetch
the keys from the `jwks_uri` again and check the same token with them, so
the sign-in goes through. Another such refetch waits 30 seconds; an ID
token that arrives in that time is checked with the keys the last one
brought.


Google, Apple and other providers
---------------------------------

Mastodon has one OpenID Connect provider. Eunha takes any number more, each a
table under `[instance.oidc.providers]` named by its id
(`oidc-several-providers` in `divergences.toml`):

~~~~ toml
[instance.oidc.providers.google]
client_id = "….apps.googleusercontent.com"
client_secret = "…"

[instance.oidc.providers.apple]
client_id = "com.example.social"
team_id = "ABCDE12345"
key_id = "FGHIJ67890"
private_key = """
-----BEGIN PRIVATE KEY-----
…
-----END PRIVATE KEY-----
"""

[instance.oidc.providers.work]
display_name = "Work"
issuer = "https://login.example.com"
client_id = "…"
client_secret = "…"
~~~~

Every provider that is on and complete has its button on the sign-in pages:
`[instance.oidc]`'s own first, when it is set up, and then these by id. The id
is the provider's in `identities.provider` and in its callback,
`https://{web_domain}/auth/auth/{id}/callback`, so it can't change once people
have signed in. It is up to 32 lowercase letters, digits and underscores, and
not `openid_connect`, `saml`, `cas`, `ldap` or `pam`, which are Mastodon's.

A provider takes `display_name`, `issuer`, `client_id`, `client_secret`,
`redirect_uri`, `scope`, `prompt`, `uid_field`, `username_claim` and
`assume_email_is_verified` as `[instance.oidc]` does, and these:

| Setting                | Unset                                                |
| ---------------------- | ---------------------------------------------------- |
| `enabled`              | on                                                   |
| `follow_registrations` | on for `google` and `apple`, off for any other       |
| `team_id`              | required for `apple`: the Apple Developer team       |
| `key_id`               | required for `apple`: the key's id                   |
| `private_key`          | required for `apple`: the contents of its `.p8` file |

`only` and `one_click` stay in `[instance.oidc]` and are about all of them:
`only` makes the providers together the only way in, and `one_click` goes
straight to the provider when there is a single one.

For Google, make an OAuth client of the *Web application* type in Google
Cloud, with `https://{web_domain}/auth/auth/google/callback` as an authorized
redirect URI.

For Apple, in Certificates, Identifiers & Profiles:

1.  Make an App ID with *Sign in with Apple*, if there is none to use.
2.  Make a Services ID, whose identifier is the `client_id`. Configure its
    *Sign in with Apple* with the web domain and
    `https://{web_domain}/auth/auth/apple/callback` as a return URL.
3.  Make a key with *Sign in with Apple*, and download its `.p8` file, which
    Apple gives once.

Apple's client secret is a token signed with that key, which Eunha makes anew
for each request, so none has to be renewed. Apple takes no PKCE or `prompt`,
has no user info endpoint, so its ID token is read instead, and posts its
answer to the callback, which sends the browser on to the same address with a
`GET` so that it brings its cookies. To mail the addresses of members who
choose *Hide My Email*, register the instance's sending domain with Apple's
private email relay.


Signing up through Google or Apple
----------------------------------

Anyone can have an account at Google or Apple, so they decide nothing about
who joins. With `follow_registrations`, a provider signs in the accounts
linked to it, and someone new is sent to the
[sign-up form](./accounts.md), which has all of its rules: whether
registrations are open, invites, review, the blocks, and the minimum age. It
asks for a username, and not for a password or for an address the provider has
verified, which needs no confirming. Nothing else is taken from the provider,
not even a name, which may be one the person doesn't use in public.

The sign-up form has the buttons too, and an invite it was opened with is kept
on the way to the provider and back. Who the provider said it was waits for the
form for an hour, in Redis, by a cookie. This form works with `only` as well,
which closes the one with a password.

When an account here has the address already, no one is signed in to it: the
page says to sign in with the password and link the provider
([below](#linking-an-account-that-exists)). `username_claim` is not read with
`follow_registrations`, since the person chooses the name.


Signing in
----------

The sign-in page and the authorization page show a **Sign in with**
button for each provider beside the password form. It posts to
`/auth/auth/{id}`, `/auth/auth/openid_connect` for `[instance.oidc]`'s own,
which keeps where the browser was going and sends it to the provider; the
provider sends it back to the callback, which checks that the same browser
started the sign-in (a cookie holding the `state`), exchanges the code,
checks the ID token, and asks the provider's user info endpoint who signed
in. A started sign-in waits ten minutes, in Redis, for its callback. The
browser goes on to where it was going, or to `/`, the web client, when it
was going nowhere, such as from a link to `/auth/sign_in` on the provider's
site, where the web client signs itself in with the session (see
[accounts](./accounts.md)); an account whose address is not confirmed goes
to `/auth/setup`.

With `only`, the button is all the pages show, and nobody signs up here, by
the form or the API, not even with an invite: the sign-up page sends the
browser to `/`, and an app's lookup of an invite code answers 403, as
Mastodon's `allowed_registration?` has them. The web client offers no invites
then, as with open registrations: the account menu's **Invite people**, the
about page's links, and the invite and invite tree pages are hidden. The
settings leave out the email address, password, two-factor authentication,
the sessions and the sign-in history, which are the provider's to keep, and the
account page its password link; what is left is the authorized apps and deleting
the account. Apps can do the same by `registrations.provider_only` in
`/api/v2/instance`. With
`one_click` as well, signing in skips the page and goes straight to the
provider, as Mastodon's web client does.

`only` also refuses passwords, which Mastodon only hides: a password signs
in, at the account pages or the authorization page, only an account whose
role can manage reports (Mastodon's staff), and a password reset is mailed,
or a mailed link sets a password, only for such an account. Everyone else
signs in through the provider, so an account the provider disables can't
come in by a password set beforehand or by a reset
(`oidc-only-refuses-passwords` in `divergences.toml`). Staff keep a way in
while the provider is down: `/account/login?password=1` shows the password
form, and skips `one_click`. A staff account made through the provider has
no password; give it one with **Forgot password** while the provider is up.

With `only`, the provider's own applications are not asked about either: the
authorization page answers at once for a confidential application whose
redirect URI is on the issuer's origin, for an account linked to the provider,
which could sign in as it anyway (`oauth-sign-on-provider-is-not-asked-about`
in `divergences.toml`).

An account signed in this way skips the second factor, as on Mastodon, and
its sign-in is recorded as `omniauth` from the provider's id among its
sessions.


Accounts
--------

The account is the one whose `identities` row (`provider` the provider's id,
`openid_connect` for `[instance.oidc]`'s own) holds the `uid_field` claim. With
none, and without `follow_registrations`, one is made, as `User::Omniauthable`
makes it, and linked:

 -  The address is the provider's `email`, confirmed when `email_verified`
    says so or `assume_email_is_verified` is on; otherwise a confirmation
    is mailed. Without an address it is Mastodon's placeholder,
    `change@me-{uid}-openid_connect.com`, which setup asks to replace.
 -  The display name is the `name` claim, cut to 30 characters, taken only
    when the account is made: it is the person's own afterwards, and a later
    sign-in leaves it as they set it. The avatar is not taken from
    `picture`.
 -  Its language, which its mail is written in, is the one picked on the
    account pages, or else the one the browser asks for. A later sign-in
    fills it in for an account that has none, and never changes one it has.
 -  It has no password. It is approved unless a block asks for review,
    whatever the registrations mode, and it is refused when the address is
    taken or the instance is over its user allowance.
 -  Without `username_claim`, the username is the uid's part before an
    `@`, with what isn't a letter, digit or underscore taken out, cut to 30,
    and `_1`, `_2` added while it is taken.

A suspended, disabled or deleted account is not signed in.


Linking an account that exists
------------------------------

An account made with a password, such as the instance's first Owner, is
linked to the provider by signing in through it while signed in here: sign
in with the password, then use the **Sign in with** button on the sign-in
page. The callback links the identity to the signed-in account, as
Mastodon's `signed_in_resource` does, instead of making another one, and
from then on the provider signs that account in. Link the Owner's account
before turning `only` on, which hides the password form; the Owner's
password still works at `/account/login?password=1`.

An account can be linked to one account at each provider, and signs in through
any of them. The account page (`/account`) names those it is linked to and has
a button to connect each of the others, which links it the same way.

**Disconnect** beside a linked provider deletes its `identities` row, and the
provider no longer signs the account in. Sessions and authorized apps stay as
they are. It is there only while another way in is left: a password, or another
linked provider that is on. An account made through its one provider has no
password, so the page sends its member to **Forgot password** to set one
first. With `only`, nothing can be disconnected, by staff either. The provider
is not told: an app's access is taken back at Google or Apple. Mastodon has no
such button (`oidc-disconnect` in `divergences.toml`).

Someone who comes back through a provider they disconnected is new to it: an
address an account here already has sends them to sign in with their password
and connect it again, and a different one can make another account.

The link is made only when the same account was signed in when the sign-in
started and still is at the callback. A sign-in another site starts, with a
form posted from it, carries no session (the cookie is `SameSite=Lax`), so
it can't link a provider account to whoever is signed in here
(`oidc-link-started-signed-in` in `divergences.toml`).

Only an account with no identity at the provider yet is linked. Signed in
through the provider already, someone who comes back from it as another of
their accounts there is switching accounts: they are signed in as that
account's own here, made for it if it has none. So is anyone who comes back
as an identity another account already has. Mastodon keeps the signed-in
user signed in instead.


Adding an account
-----------------

The web client keeps several accounts signed in, and **Add account** asks
for the authorization with `force_login`. A sign-in through the provider for
such an authorization asks the provider for `prompt=select_account`, added to
`prompt` (in place of `none`), so that a provider signed in as one account
lets the person choose another instead of answering for the same one again
(`oidc-select-account-on-force-login`). A provider that ignores
`select_account` answers for its current account, and **Add account** adds
the account already there.

With `username_claim`, a linked account is renamed to the claim at its next
sign-in, as below: an Owner named `admin` linked to the provider's `alice`
becomes `alice`. To keep the name, link a provider account whose username
is the same.


Usernames from the provider
---------------------------

`username_claim` names a claim, such as `preferred_username`, that the
username is taken from exactly: letters and digits joined by hyphens or
underscores, up to 63 characters. A name that is taken, or one Eunha cannot
use, makes no account rather than another name.

A deleted account doesn't keep its name from the next person the provider
gives it to, or its address from someone who comes back with it. When someone
with no account here signs in, a deleted account with their username is
renamed to `deleted_<id>`, and one with their verified address gives it up
(`oidc-username-claim-releases-deleted` in `divergences.toml`). That is once
its deletion is done: a suspended account keeps both for the 30 days it can
be brought back, unless it is deleted before.

At every later sign-in an account whose username differs from the claim is
renamed to it, when the new name is free. Its actor id is numeric, so only
the handle changes: the username and profile URL, then an `Update` to the
servers that know the account, which look the new handle up at WebFinger and
rename their copy. The old `@name` stops answering. Mastodon renames no local
account (`oidc-username-claim` in `divergences.toml`).


Renaming from the admin API
---------------------------

A provider whose usernames change can rename the account the moment they do,
without waiting for the person's next sign-in:
`PUT /api/v1/admin/accounts/:id/username` with `username`, by a moderator
with `manage_users` who outranks the user, through a token with
`admin:write:accounts`. It answers the account, as the other admin account
actions do, and logs `change_username`.

The rename is the one sign-in makes: only an account whose actor id is
numeric can be renamed, the name follows the local username rules, up to 63
characters for an account linked to the provider and 30 for any other, and a
name that is taken, case aside and hyphens read as underscores, is a 422
with `ERR_TAKEN`. With `dry_run=true` the same checks answer and nothing
changes, so the provider can ask before it renames on its own side.
Mastodon's admin API renames nothing (`admin-account-renames` in
`divergences.toml`).


When a member leaves the provider
---------------------------------

A provider whose member deletes their account there can have the one here
deleted too: suspend it, then `DELETE /api/v1/admin/accounts/:id` with
`release=true`, by a moderator with `delete_user_data`. Once its data is gone
the account is renamed to `deleted_<id>`, and its user record goes with the
address, the sign-in and the block on the address. The account record stays for
its key, which signs the `Delete` other servers get, and for its reports and
strikes. An account whose actor id is not numeric keeps its username.

The same request gives up what an account deleted earlier without `release`
still keeps, so it can be repeated.


A link to the provider
----------------------

A provider that gives its members a page of their own can link to it from their
profiles here: `PUT /api/v1/admin/accounts/:id/profile_link` with `name` and
`url`, by a moderator with `manage_users`, for their own account or one they
outrank, through a token with `admin:write:accounts`. It answers
`{ "changed": true }`, or `false` when the profile stays as it was.

The link goes on top of the profile's fields. A field that has the same address
already is moved there under the name it has, so it isn't shown twice. A profile
with ten fields already has no room, which is a 422. An `Update` tells the
servers that know the account.

From then on it is an ordinary field, which the member can rename, move or
remove. When the page's address changes, the provider sends the new one with the
one before it as `previous_url`: that field's address is changed where it is,
under the name it has, and nothing is added for a member who removed it.
Mastodon's admin API edits no profile (`admin-profile-links` in
`divergences.toml`).
