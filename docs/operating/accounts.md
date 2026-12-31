Account security
================

What a member can do to keep their own account safe, as Mastodon offers it on
its web settings pages. Mastodon has these only as server-rendered forms behind
a browser session; Eunha's settings page is a single-page app holding an OAuth
token, so each is also served under `/api/eunha/v1/`, and each of those is a
recorded divergence (`divergences.toml`).


Two-factor authentication
-------------------------

An authenticator app (TOTP), security keys, or both, as Mastodon 5.0 has it:
each is a second factor on its own, and either can be added without the other.
Everything is stored the way Mastodon 4.7 stores it, so either can read what
the other wrote:

 -  `users.otp_secret`: a 32-byte base32 secret behind `encrypts :otp_secret`,
    the Rails `ActiveRecord::Encryption` envelope. Eunha needs the instance's
    `active_record_encryption` keys to set it up or to check a code; without
    them the settings page says two-factor authentication is not available,
    as a Mastodon without the keys cannot offer it either. A secret the
    configured keys cannot open counts as a wrong code, as in Mastodon, so
    Eunha also logs a warning naming the user, which is
    [reported](./error-reporting.md) as `secret_undecryptable`. An imported
    instance given keys other than its Mastodon's shows it this way: every
    secret Mastodon wrote fails, and those members can only get in with a
    recovery code until `eunha accounts modify --disable-2fa` lets them set
    TOTP up again.
 -  `users.otp_backup_codes`: bcrypt digests of ten 16-character recovery
    codes, each usable once.
 -  `users.consumed_timestep`: the time step of the last code used, so a code
    works only once. A code is accepted thirty seconds either side of now.
 -  `webauthn_credentials` and `users.webauthn_id`: a key's id, its COSE
    public key and counter, base64url as webauthn-ruby writes them. The
    relying party is the instance's domain over HTTPS; ES256, PS256 and RS256
    keys are accepted.

Mastodon asks for no attestation, so browsers mostly send the `none` format.
Whatever statement does come is verified as webauthn-ruby 3.4.3 verifies it
under Mastodon's configuration, which adds no trust roots of its own, so each
format is checked against the roots its gem ships:

 -  `none` must carry an empty statement, and `packed` self attestation must
    be signed by the new key.
 -  `packed` with a certificate chain, and `fido-u2f`, are checked and then
    refused: their gems ship no roots, so no chain can be trusted.
 -  `android-key` is checked against the Google hardware attestation root,
    which expired in May 2026, so it is now refused too.
 -  `android-safetynet` is checked against Google's six roots, its response
    must be no more than a minute old, and the device must match a
    compatible profile.
 -  `tpm` is checked against the TPM vendors' roots, and `apple` against
    Apple's WebAuthn root.
 -  Any other format is refused.

Certificate chains are checked as OpenSSL's store checks them (validity
periods, CA flags, path lengths, key usage, unknown critical extensions and
signatures), except that name constraints are not enforced.

The API, each with a `read:accounts` or `write:accounts` token of Eunha's own
web app (the `superapp` application) or of an account page's session. Any
other app's token is refused with a 403 (“This method is only available to
the web app”), whatever its scopes, as Mastodon manages these only in a
browser session:

| Request                                                     | Mastodon's                                         |
| ----------------------------------------------------------- | -------------------------------------------------- |
| `GET /api/eunha/v1/two_factor_authentication`               | the methods page                                   |
| `POST …/otp` with `password`                                | `OtpAuthenticationController#create`               |
| `POST …/otp/confirm` with `otp_attempt`                     | `ConfirmationsController#create`                   |
| `DELETE …/otp` with `password`                              | `OtpAuthenticationController#destroy`              |
| `POST …/recovery_codes` with `password`                     | `RecoveryCodesController#create`                   |
| `DELETE …` with `password`                                  | `TwoFactorAuthenticationMethodsController#disable` |
| `POST …/webauthn_credentials/options` with `password`       | `WebauthnCredentialsController#options`            |
| `POST …/webauthn_credentials` with `credential`, `nickname` | `#create`                                          |
| `DELETE …/webauthn_credentials/:id` with `password`         | `#destroy`                                         |

The first second factor brings the recovery codes: confirming an
authenticator app, or adding a security key, makes ten and answers with them
(`recovery_codes`) when the user has none, and otherwise leaves the ones they
have (`recovery_codes` is `null` from `…/otp/confirm`, and absent from
`…/webauthn_credentials`). Regenerating them, and turning two-factor
authentication off, need it to be on by either method.

Removing a method keeps the other:

 -  `DELETE …/otp` with security keys left turns TOTP off and forgets its
    secret, keeping the keys and the recovery codes (`disable_otp_login!`),
    and mails nothing. Without keys it turns two-factor authentication off.
 -  Deleting the last security key without TOTP turns two-factor
    authentication off.

Turning it off (`disable_two_factor!`) forgets the secret, the recovery codes
and every security key.

Each change mails what Mastodon's `UserMailer` mails: two-factor enabled,
disabled, recovery codes regenerated, security keys enabled or disabled, a key
added or deleted.

### Signing in

The OAuth authorization page and the account pages (`/account/login`) take the
password, then ask for the second factor when the user has one: a code from the
app or a recovery code, or a security key. Mastodon keeps that half-finished
sign-in in its session; Eunha keeps it in Redis under a random token the form
carries (`sign_in_attempt:*`), for an hour. Mastodon's own paths to the forms,
`/auth/sign_in` and `/auth/sign_up`, redirect to `/account/login` and
`/auth/signup` with a `302`, so apps and links made for Mastodon reach them.
As upstream does:

 -  the password is checked before anything else, so whether the account
    wants a second factor or a security code is never told to someone
    without it;
 -  a change to the user in between (`users.updated_at`) sends the person back
    to the password;
 -  ten wrong codes in an hour (`2fa_auth_attempts:<user>:<hour>`) stop further
    attempts until the hour is over;
 -  each attempt is recorded in `login_activities` with its method, and a
    failed second factor mails the user, at most once an hour
    (`2fa_failure_notification:<user>`);
 -  a sign-in without TOTP from an address unlike any the user signed in from
    before mails them that it happened (`SuspiciousSignInDetector`).

As in Mastodon, `/oauth/token` takes only the `authorization_code` and
`client_credentials` grants; any other, the password grant among them, answers
400 `unsupported_grant_type`, so a password alone never gets a token.

### A role that requires it

A role with `require_2fa` (and the everyone role, id -99, if it has it) leaves a
member without two-factor authentication unable to use the API: every request
`require_user!` guards answers 403, `Your login is currently disabled`. Signing
in on the authorization page or the account pages leads straight into setting up
an authenticator app, then shows the recovery codes (unless the member already
has some, which stand), then carries on with the
authorization, as Mastodon's `require_functional!` sends the person to the setup
first. The settings page says so too, and its setup works for such a member.


A security code after a long absence
------------------------------------

A sign-in with the right password, to an account with no second factor that has
not been used for a long time, is asked for a code sent by mail
(`Auth::SignInTokenAuthenticationConcern`). An administrator can waive this for
a limited time, with `POST` and `DELETE` on
`/api/v1/admin/accounts/:id/sign_in_token_authentication`, or with
`eunha accounts modify --disable-sign-in-token` and `--enable-sign-in-token`.


The OAuth server
----------------

`/.well-known/oauth-authorization-server` describes the OAuth server as
Mastodon's does (RFC 8414): its endpoints, the scopes Doorkeeper is configured
with, the `code` response type, the `authorization_code` and
`client_credentials` grants, `client_secret_basic` and `client_secret_post`,
PKCE with `S256`, and `/api/v1/apps` as the non-standard
`app_registration_endpoint`.

The authorization page takes Doorkeeper's parameters: `response_type=code`
(anything else, or none, is refused), `state`, which comes back with the code,
`response_mode` (`query`, `fragment` or `form_post`), and a PKCE
`code_challenge` with `code_challenge_method=S256`, whose `code_verifier`
`/oauth/token` then requires. A client whose redirect URI is
`urn:ietf:wg:oauth:2.0:oob` is shown the code at `/oauth/authorize/native` to
copy.

`/oauth/token`, `/oauth/revoke` and `/oauth/introspect` find the client as
Doorkeeper does: by HTTP Basic, taken as it decodes with no URL-decoding, or
by `client_id` and `client_secret` in the request, and a public client
(`confidential` false) by its id alone. Giving a secret both ways, or naming
two clients, is 400 `invalid_request`; an unknown client or a wrong secret is
401 `invalid_client`. The token endpoint follows Mastodon's Doorkeeper
configuration: tokens never expire and come without a refresh token, a used
code is revoked rather than deleted, and `reuse_access_token` hands back the
newest unrevoked token the client already holds for the same owner and scopes,
with its original `created_at`, rather than making another. The client
credentials grant without `scope` gets the default scopes the application has,
`read`. Errors are Doorkeeper's: a missing parameter is `invalid_request`, a
code that is unknown, expired, used, another client's, or given with another
redirect URI or a wrong PKCE verifier is `invalid_grant`, both 400.

`POST /api/v1/apps` validates the application as `Doorkeeper::Application`
does under Mastodon's configuration, and answers 422
`Validation failed: …` naming everything wrong: a name, at most 60
characters; redirect URIs, a line each or an array, which may not be left
out, each `urn:ietf:wg:oauth:2.0:oob` or an absolute URI without a fragment,
not `data:`, `javascript:` or `vbscript:`, and `http` as well as `https`;
scopes among those Doorkeeper is configured with, separated by spaces, `read`
when none are given; and a website, if any, an `http` or `https` URL.

A signed-out browser is asked to sign in on the authorization page itself,
where Mastodon sends it to its sign-in page. The form names the client as
what signing in continues to, except the instance's own web app (a redirect
URI of `/auth/callback` on one of the instance's hosts). Signing in starts a
session and comes back to the page with a 302. A signed-in user is shown
Mastodon's choice: the client's name, the permissions it asks for grouped as
Mastodon groups them, and **Authorize** and **Deny**, with who is signed in and
a logout that comes back to the page. The page answers at once, without asking,
for the instance's own app (`superapp`), and for a confidential client the user
already holds an unrevoked token of with the same scopes, or that belongs to
the instance's only [single sign-on](./single-sign-on.md) provider, unless the
request says `force_login=true`.

Eunha's web app signs in with the instance's own app, so a new member is not
asked to authorize the site they just joined. `GET /api/eunha/v1/web_app`
answers its `client_id`, `redirect_uri` and `scopes`, making the application
the first time it is asked: a `superapp` named `Eunha`, public
(`confidential = false`, so it has no secret to share among browsers), whose
only redirect URI is `https://{web_domain}/auth/callback`. The web app proves
each code its own with PKCE (`S256`). Served from another origin, as on a
development server, the web app registers an app of its own from the browser
instead, which the page asks the person to authorize.

A browser signed in to the account pages is signed in to the web app as well,
as Mastodon's web client is that session. Signing in through the provider or
with a password signs in the account pages; the web app, holding no token
there, asks `GET /api/eunha/v1/web_app/session` (`{"signed_in": true}`, never
cached) and signs itself in through the instance's own app, a redirect there
and back. It tries once a tab, so a sign-in that can't finish, such as for an
address not yet confirmed, doesn't start again on every page.

`prompt=login` asks for a fresh sign-in: a browser already signed in is asked to
log out and continue, and the page goes on once a session has begun since it
asked. `prompt=create` does the same, and a signed-out browser goes to the
sign-up page and comes straight back: the new account gets its code without a
consent page, without having to be confirmed or approved first, and redeeming
the code records the application in `users.created_by_application_id`.

The code, and a denial, come back with a 302, as Rails redirects. **Deny**
posts `_method=delete`, which is `DELETE /oauth/authorize`: from a signed-in
browser it turns the client away, sending `access_denied`, with its `state`, to
a redirect URI it registered. As Doorkeeper 5.9.9 (Mastodon 4.7.3) does, the
client is checked first, and a refusal is shown rather than sent anywhere: 400
when `client_id` is missing, 401 when no app has it, and 400 for a redirect URI
it did not register.

Before any of that, the page, the authorize button and deny each run
Mastodon's `require_functional!` for a signed-in user who is not functional:
one whose role requires two-factor authentication they lack is taken through
setting it up, then back to the page; one pending approval, a memorial or
moved goes to the account page; and one with an unconfirmed address to
`/auth/setup`. Each keeps the page to come back to. The account page says why,
as Mastodon's account settings page does: that the application is pending
review, or which account it redirects to. Mastodon also links to cancelling
the redirect there; Eunha's web client has no page for that yet, only
`DELETE /api/v1/accounts/redirect`.

A request's token is read as Doorkeeper reads it: from an
`Authorization: Bearer` header (`bearer` in any case), an `access_token`
parameter or a `bearer_token` one, in the query or in a form or JSON body (not
in a multipart one, which Eunha does not read for it). As of Doorkeeper 5.9.7
(Mastodon 4.7.3), a request that sends a token more than one of those ways,
the query and the body counting apart, carries none, even when the tokens
are the same (RFC 6750 §2).

When the database cannot be asked whether a token is good, the request is
answered 503 with `Retry-After`, never 401: the web client and other apps forget
a token that is refused with 401, so a moment without the database would sign
people out.

`POST /oauth/revoke` is RFC 7009 revocation as Doorkeeper answers it. The
request names its client, by HTTP Basic or in the request, with the client's
secret unless the application is a public one (`confidential` false); without
that it is refused with 403 `unauthorized_client`, and a secret given both ways
is 400 `invalid_request`. A token issued to another client is refused the same
way; one issued to no client may be revoked by any. A token nobody holds, or
one already revoked, is a 200 `{}`. The token is looked up as an access token,
then as a refresh token, or only as a refresh token with
`token_type_hint=refresh_token`.

`GET /oauth/token/info` describes the bearer token as Doorkeeper does (its
scopes, owner, application and remaining lifetime), or answers 401
`invalid_token` saying whether it is unknown, revoked or expired.
`POST /oauth/introspect` is RFC 7662 introspection: a client, by HTTP Basic or
its id and secret in the request, or a bearer token other than the one asked
about, learns whether a token of its own application is active, with its
scope, client and issue time, and gets `{"active":false}` about anything else.
The `/oauth/applications` pages answer 403 to everyone, as Mastodon configures
Doorkeeper's `admin_authenticator`; authorized apps are under
[their own heading](#authorized-apps-and-sign-in-history).

`GET` and `POST /oauth/userinfo` is OpenID Connect's UserInfo endpoint, for a
token with the `profile` scope (401 without a token, 403 without the scope):
`iss` the instance's root URL, `sub` the actor's URI, `name`,
`preferred_username`, `profile` the profile page, and `picture` the avatar.
Besides UserInfo, `profile` is good for
`GET /api/v1/accounts/verify_credentials` and nothing else; every other
endpoint that asks for `read:accounts` answers it 403.


Push notifications
------------------

`POST /api/v1/push/subscription` destroys the token's subscription and makes
a new one, with a new id, under the member's `lock:push_subscription:<user>`
lock; a request that finds it held is a 503. The endpoint must be an `http` or
`https` URL and the keys must be able to encrypt a message, or the request is a
422 (the old subscription stays destroyed, as in Mastodon). The endpoints take
JSON or a form (`subscription[keys][auth]`, `data[alerts][mention]`).
A push is sent through the same SSRF guard as link previews: an endpoint, or
a redirect from one, at a private, loopback or link-local address is refused
unless `allowed_private_networks` names it.

A subscription's `data` is stored as given: the `policy` and the
`alerts` named in Mastodon's notification types, nothing else, and no
defaults. An alert that is not given is off. `PUT` replaces the data
wholesale, and blank data is stored as `{}`, whose policy reads `all`. The
response reads each alert back cast as Rails casts a boolean, so a form's
`"1"` reads `true`.

A notification is pushed to each of the recipient's subscriptions whose alert
for its type is on and whose policy allows the sender: `all`, `followed`
(the recipient follows the sender), `follower` (the sender follows the
recipient) or `none`. Every type can be pushed, the staff types
(`admin.sign_up`, `admin.report`), `moderation_warning` and
`severed_relationships` among them.

A push is sent as Mastodon's `Web::PushNotificationWorker` sends it:
`aes128gcm` with RFC 8292 VAPID for a subscription made with `standard`,
`aesgcm` otherwise, with a 48-hour `TTL`, `Urgency: normal`, and an
`Unsubscribe-URL`. That URL, `DELETE /api/web/push_subscriptions/:token`,
removes the subscription for whoever calls it while the token is good, 48
hours. An endpoint answering a 4xx other than 408 or 429 has the subscription
removed; any other failure is tried again, up to five times.

When the push is sent, not when it is queued, the worker checks again: a
notification last updated more than 48 hours ago, one whose post or other
activity is gone, or one the subscription no longer wants is dropped, and a
subscription that is no longer valid is removed. The payload is rendered
then too, as `Web::NotificationSerializer` renders it: the subscription's
access token, the subscriber's locale, the notification's id and type, the
sender's avatar, a title from `notification_mailer.<type>.subject` naming the
sender in the subscriber's locale (English or Korean; any other locale gets
the English subject), and a body that is the post's content warning or text,
or else the sender's bio, without tags and cut to 140 characters. A type
Mastodon has no subject for, `annual_report`, is titled as Rails titles a
missing translation; the collection types are titled with what happened
instead (see *divergences.toml*).


Multiple accounts in the web client
-----------------------------------

The account menu in the desktop sidebar, and the accounts that the member's
name at the top of the mobile drawer opens (the whole of it is one button),
list the account in use first, ticked, and under it the other accounts signed
in on this instance in this browser. Choose **Add account** to sign in through
OAuth without removing the current account, then choose an account in the menu
to switch to it. Adding one first signs the browser out of the account pages,
whose session would otherwise only be offered for authorization again, and
continues to the authorization page with `force_login=true`, which asks for
the other account's email and password. Signing out there ends only that
cookie session; the tokens saved in the switcher stay. Signing in again to the
same account replaces its saved token. Only completed OAuth logins are saved
in the switcher. **Sign out of all accounts**, offered while more than one
account is saved, signs each of them out as signing out signs out one, and
leaves the browser signed in to none. Either way of signing out asks for
confirmation first. If a password reset revokes the saved token, search offers
**Sign in again**. Completing OAuth from there returns to the same search.
Legacy `eunha:token` logins are no longer read or migrated; sign in again.
Tokens live only in `eunha:accounts`, and `eunha:active-account` selects the
account used for API requests. **Sign out** in the menu names the current
account, and signs out only that one.

Accounts and their OAuth tokens are kept in this browser's local storage, scoped
to the instance's origin. Switching reloads the home page and clears the
previous account's cached profile, open composer and streaming connections.
Other tabs on the same origin follow the switch. Theme and layout preferences
remain shared.

Each account's name and picture are saved with its token, so that the list is
there at once. The current account's are saved again whenever the web client
loads the account, editing its profile included, and the others' are asked for
when the accounts are opened, at most once a minute.

While another account in the switcher has unread notifications, a dot on the
avatar that opens the accounts says so, and each account in the list has its
own count, as Notifications has the current account's. The web client asks for
each count with that account's own token
(`GET /api/v1/notifications/unread_count`, without direct messages), once a
minute while the page is on screen, and again when the accounts are opened or
the page is returned to. An account whose saved token the server refuses has no
count, and stays in the list. As with any request made with a token, being asked
after counts as using the account, once a day: an account only kept signed in
is counted among the active ones.

**Sign out** removes only the current account from this browser and selects a
remaining account, if there is one. As Mastodon's web client does, it also signs
the browser out of the server: it revokes the current account's token
(`POST /oauth/revoke`) and ends the account pages' cookie session
(`POST /account/logout` with the account's `account_id`), so the next
**Sign in** asks for an email and password again instead of signing straight
back in. A cookie session that belongs to another account in the switcher is
left alone: that account is still signed in.

A saved sign-in whose token the server no longer takes, because it was
revoked or ran out (a changed password, a session ended under the account's
settings, a sign-out on another browser), is dropped when
`verify_credentials` answers `401`. The page loads again signed out and says
which account was signed out; when the browser still has a session on the
account pages, it signs in again on its own, once a tab. The other accounts in
the switcher stay, and none of them takes over. A request that the server
answers `401` shows “You are signed out” rather than the server's
“Unauthorized”.


Sessions
--------

A sign-in on the account pages starts a session in `session_activations`, as a
Mastodon web sign-in does: a random `session_id` in the `account_session`
cookie, the browser's address and user agent, and an access token for the
instance's web app with `read write follow`. Signing out ends it; at most ten
are kept, the oldest purged first. Changing the password ends every other
session.

A page that needs a session, such as an archive's download link, sends a
signed-out browser to `/account/login` with a `302` and remembers where it
was going in the `account_return_to` cookie, Devise's `user_return_to`;
signing in then lands there rather than on `/account`.

`GET /api/eunha/v1/sessions` lists them, newest activity first, with the
browser and platform Mastodon would name and which one the asking token
belongs to; `DELETE /api/eunha/v1/sessions/:id` ends one. Eunha's own web
client signs in through OAuth rather than a session, with the instance's own
app, which the authorized apps below do not offer to revoke.


Authorized apps and sign-in history
-----------------------------------

`GET /api/eunha/v1/authorized_applications` lists every app holding a token the
member has not revoked (Doorkeeper's `authorized_for`), with its scopes and when
a token of it was last used. Eunha records that as Mastodon does, at most once a
day per token (`oauth_access_tokens.last_used_at` and `last_used_ip`).
The “Authorized on” date is the application's creation date, as on Mastodon's
page. Application creation records both Rails timestamps. Migration 027 repairs
older Eunha rows that omitted them, using the earliest recorded token when
possible; the original creation time cannot be recovered exactly.

`DELETE /api/eunha/v1/authorized_applications/:id` revokes the app's tokens and
grants for the member, removes their web push subscriptions and closes their
streaming connections; the instance's own web app (`superapp`) is not offered,
as Mastodon's page does not offer it. Revoking a single token at
`/oauth/revoke` removes its push subscriptions and closes its streams too.

`GET /api/eunha/v1/login_activities` is the sign-in history, newest first, paged
with `max_id` and `limit`: each attempt's method (`password`, `otp`,
`webauthn`), whether it succeeded and why not, the address and the browser.

These endpoints, and `/api/eunha/v1/sessions`, take only a token of Eunha's
own web app or of an account page's session, as the two-factor endpoints do;
another app's is refused with a 403 whatever its scopes.


Development: a member's own applications
----------------------------------------

Settings → Development (*/settings/applications*, as on Mastodon) is where a
member makes an application of their own, for a bot or a program that uses the
API. The application's page has its client key and secret and an access token
for the member's own account, so a bot needs no sign-in: it sends the token as
`Authorization: Bearer …`. A bot that posts as another account needs an
application made while signed in to that account.

| Request                                          | What it does                                                   |
| ------------------------------------------------ | -------------------------------------------------------------- |
| `GET /api/eunha/v1/applications`                 | the member's applications, newest first, without their secrets |
| `POST /api/eunha/v1/applications`                | makes one from `name`, `website`, `redirect_uris` and `scopes` |
| `GET /api/eunha/v1/applications/:id`             | one, with `client_id`, `client_secret` and `access_token`      |
| `PUT /api/eunha/v1/applications/:id`             | changes it; what is left out stays as it is                    |
| `DELETE /api/eunha/v1/applications/:id`          | deletes it, with everyone's tokens for it                      |
| `POST /api/eunha/v1/applications/:id/regenerate` | replaces the member's token                                    |

`redirect_uris` and `scopes` are arrays, checked as `POST /api/v1/apps` checks
them. A token keeps the scopes it was made with, so changing the scopes
replaces the member's token too. Regenerating deletes every token the member
has for the application and closes their streams; other people who authorized
it keep theirs. An application is found only by the member who owns it
(`oauth_applications.owner_id`), and these endpoints take the same tokens as
the ones above.


Signing up
----------

When the `postpone_confirmation_emails` setting is on, someone who has to wait
for approval is created disabled and mailed nothing. `/auth/setup` tells them
to wait, and lets them correct the address. Approving them, or enabling them,
sends the confirmation link at last. Every hour, staff who take the
`pending_account` mail hear about the people waiting this way, resuming after
the last one they were told about (`PendingAccountsNotificationScheduler`,
`pending_accounts_notification_scheduler:resume_at_user_id` in Redis).

There is one sign-up form, server-rendered at `/auth/signup` as Mastodon's
is, so the web app's **Create account**, Mastodon's `/auth/sign_up`, invite
links and the web app's old `/signup` all reach it. It asks only what the
instance needs: a date of birth when `Setting.min_age` is set, a reason when
sign-ups are reviewed and the invite, if any, does not skip review, and
agreement to the terms of service only when there are any (the privacy policy
otherwise). The password is typed once, with **Show password** to check it, and
the form says how long it has to be. It shows the handle the username will
make, `@username@domain`, and checks the username as it is typed against
`GET /auth/signup/username?username=`, which answers with the same `details` a
sign-up would (an empty object when nothing is wrong) and is limited to 100
checks per address every five minutes. A refused sign-up shows each problem
under its field. The form needs no script from elsewhere.

The sign-up and sign-in forms mark the email field with
`autocomplete="username"`, because the email address is the login identifier
password managers should save. The public handle on the sign-up form uses
`autocomplete="off"`, and the password field uses `new-password`. Password
managers may apply their own heuristics, so these hints cannot guarantee what
every manager saves.

A sign-up is saved the moment it is sent, as Mastodon's `AppSignUpService` and
`Auth::RegistrationsController` save it: the account with its signing key, and
a `users` row with no `confirmed_at`, its `confirmation_token` and
`confirmation_sent_at`, whether it is approved (`User#set_approved`), the
address it came from (`sign_up_ip`), its reason (`user_invite_requests`) and
the app it came through (`created_by_application_id`). An invite's use is
counted then, and the `account.created` webhook goes out. The username and the
address are taken from that moment, by a user confirmed or not. The link the
mail carries confirms the user within two days of being sent (Devise's
`confirm_within`); confirming welcomes an approved user in (the welcome mail,
`admin.sign_up` to staff) or puts one awaiting approval before the staff. A
user whose link went out a week ago and was never followed is removed by the
daily user cleanup, as Mastodon's `Scheduler::UserCleanupScheduler` removes it.

There are two ways in, as on Mastodon:

 -  `POST /api/v1/accounts`, for an app with a client-credentials token
    carrying `write:accounts` (a user's token is refused with Mastodon's
    `This method requires an client credentials authentication`). It answers
    with an access token for the new user, with the app's scopes. Until the
    address is confirmed that token authenticates, but where Mastodon's
    `require_user!` runs it is refused with `403` and
    `Your login is missing a confirmed e-mail address`. The link mailed to a
    user who signed up through an app carries `redirect_to_app=true`, and
    following it sends the browser to the app's first redirect URI as it
    stands; the app learns the address is confirmed by asking
    `GET /api/v1/emails/check_confirmation` with its token. Without an app
    a browser signed in as the new user, as the one they signed up in is, goes
    straight on into the web app. Any other is shown the sign-in page with a
    confirmation result, even when another account is already signed in: this
    keeps the account switcher's current account from hiding the result and
    lets the user sign in to the newly confirmed account. The six-digit code
    in the same mail ends the same way. Both go on into the web app at
    `/start`, Mastodon's first stop after confirming, which signs the web app
    in and lands on `/start/profile`, Mastodon's onboarding profile step; a
    browser already on its way to an app's authorization page goes there
    instead. The profile step takes a display name, a bio, a picture and a
    header, and goes on to the home timeline, or to the post, profile or
    hashtag that **Create account** was pressed on, which the browser keeps for
    two days (`eunha:sign-up-from`). Mastodon's also asks whether the
    profile is discoverable; Eunha's accounts start so
    (`discoverable-indexable-by-default`).
 -  `POST /auth`, which the sign-up page posts to (form-encoded or JSON, no
    token). The new user is signed in and sent to `/auth/setup`, Mastodon's
    `Auth::SetupController`: it names the address the link went to and lets the
    user correct it and have the link sent again. An unconfirmed user who signs
    in later is sent there too, from the sign-in page or the authorization
    page an app sends them to, and so is one who opens the account pages.
    The sign-up form posts it with `HX-Request: true`, which has it answer
    `200` with the next page in `HX-Redirect` rather than redirect, since
    that page may be an app's own address.

`POST /api/v1/emails/confirmations` is Mastodon's: for the app the user signed
up through, while the address awaits confirmation, it sends the link again,
and with `email` it puts the address right first; the new address waits in
`unconfirmed_email` and the link goes to it once. Mastodon sends it twice, as
Devise does, once for the address held back and once as the resend, but each
mail carries a new [code](#email-codes), so the second would spend the first's.
Correcting the address on `/auth/setup` does the same.
`GET /api/v1/emails/check_confirmation` answers whether the address is
confirmed.

Both check what Mastodon 4.7's `User` validates, and answer a refusal as
`ValidationErrorFormatter` does: `Validation failed: …` with per-attribute
`ERR_*` codes in `details`, the attribute named in the message as Mastodon's
locale names it (`E-mail address`, `Service agreement`, `Reason`). Every
validation runs, the moderation ones among them, so a refusal names
everything wrong with the sign-up at once. The username is kept as entered,
case and all; whether it is taken ignores case, as every lookup by username
does, and also reads hyphens as underscores.

 -  The username is at most 30 characters of letters, digits and either
    underscores or hyphens, never both, with each hyphen between two letters
    or digits: `foo_bar` or `foo-bar`, but not `-foo`, `foo-`, `foo--bar` or
    `jane_doe-art` (`ERR_INVALID`). One kind of separator per name leaves
    one thing to remember about it. Mastodon allows no hyphens in a local
    username, though it reads them in a remote one, so other servers can
    mention and follow such an account.
 -  It is not taken by another local account (`ERR_TAKEN`) once case is
    ignored and hyphens are read as underscores, so `foo-bar`, `foo_bar` and
    `Foo_Bar` cannot belong to three people. Nor is it reserved by a username
    block (`ERR_RESERVED`), which reads hyphens as underscores in the same
    way: blocking `help_desk` also blocks `help-desk`. `eunha accounts create`
    checks the same, and its `--reattach` takes back only the username itself,
    not one that only passes for it.
 -  The address is not taken by another user, confirmed or not (`ERR_TAKEN`),
    resolves to a mail server, and is not under an email domain block or a
    canonical email block.
 -  `agreement` must be accepted: `true`, `"true"` or `"1"`. The forms ask for
    it with a checkbox linking the terms of service (when there are any) and the
    privacy policy.
 -  When `Setting.min_age` is set, `date_of_birth` (an ISO 8601 date) is
    required, and someone born less than that many years ago is refused
    (`ERR_BELOW_LIMIT`). The date is not stored; the account's
    `users.age_verified_at` is set when it is created, as
    `User#set_age_verified_at` does. `registrations.min_age` in
    `/api/v2/instance` advertises it.
 -  When `Setting.require_invite_text` is on and registrations need approval,
    `reason` is required unless the invite's creator may bypass approval, and
    is at most 420 characters. `registrations.reason_required` advertises it.
 -  The password is 8 to 72 characters, Devise's `password_length`.
 -  `time_zone`, as `AppSignUpService` takes it, becomes `users.time_zone`
    when it names a zone Rails knows (see [Time zones](#time-zones)); any
    other value is dropped rather than refused.
 -  `locale`, as `AppSignUpService` takes it, becomes `users.locale` when it
    is one of Mastodon's interface locales (`I18n.available_locales`, spelled
    as Mastodon spells them, such as `en` or `pt-BR`); any other value is
    dropped rather than refused, as `User` normalizes it. The web sign-up
    saves the locale the page was asked in instead (`lang` or the language
    picked with the pages' language switcher, then `Accept-Language`, then
    the instance's default locale), whatever the form says.

Registrations closed with no invite good for use, or an IP block on signing
up, refuse the sign-up with `403`, as `check_enabled_registrations` does.

Eunha used to keep sign-ups in a table of its own, `eunha.pending_signups`,
until their link was followed. `eunha migrate` turns those still within their
day into unconfirmed users before the migration that drops the table, keeping
the token their mail carries, so the link they were sent still works; the rest
go with it (see [Migrations](./migrations.md)).


Passwords
---------

Changing the password on the account pages asks for the current one, ends every
other session and mails Devise's `password_change`. Passwords are 8 to 72
characters everywhere they are set.

A forgotten password is Devise's recoverable module, as Mastodon's
`Auth::PasswordsController` serves it:

 -  `/auth/password/new` asks for the address, linked from both sign-in forms.
    `POST /auth/password` answers the same whether or not the address has an
    account (`config.paranoid`), and mails a link only to a confirmed user
    with a password whose account is not a memorial.
 -  The link, `/auth/password/edit?reset_password_token=…`, works for six hours
    (`reset_password_within`). The token is `Devise.friendly_token`, and
    `users.reset_password_token` holds a digest of it, never the token: with
    the instance's [`secret_key_base`](./instances#mastodon-s-secret-key-base),
    Devise's own, so a link Mastodon mailed works too; without it, the
    token's SHA-256, which is still read once the secret is configured.
 -  Setting the new password there, or with `PUT /auth/password`
    (`reset_password_token`, `password`, `password_confirmation`), ends every
    session, revokes every token and grant with their push subscriptions and
    streams (`User#revoke_access!`), and mails `password_change`. The person is
    not signed in afterwards (`sign_in_after_reset_password = false`).
 -  The mail also carries a six-digit [code](#email-codes). After asking,
    the page asks for it; `/auth/password/code` takes the address and the
    code for someone who closed that page. A right code leads to the same new
    password form, with a fresh reset token in place of the mailed one, so the
    link stops working. `POST /auth/password/code` without `text/html` in
    `Accept` answers `{"reset_password_token": …}` for `PUT /auth/password`,
    or `422`.


Changing the email address
--------------------------

Mastodon changes a member's address on its account settings form, Devise's
`update_with_password` with `reconfirmable`; Eunha serves the same at
`PUT /api/eunha/v1/email` (`email`, `current_password`, a `write:accounts`
token), and `GET` says what the address is and which one is waiting:

 -  the current password is required, and a suspended account cannot change
    it;
 -  the address is stripped and lowercased, then checked as `User` checks a
    changed email: present, well formed, at most 320 characters, not another
    user's, and — `EmailMxValidator` — a domain that takes mail and that no
    email domain block covers, nor its mail hosts. A user not yet confirmed
    is also held to `UserEmailValidator`: the domain blocks and the canonical
    email blocks. Refusals answer `422` as `Validation failed: …` with
    per-attribute codes, as the sign-up does;
 -  a different address waits in `users.unconfirmed_email`, with a new
    confirmation token, until the link mailed to it
    (`reconfirmation_instructions`, valid two days) is followed; the address
    being left is told (`email_changed`). Mail goes to the old address until
    then.

The admin's change of address (`POST /api/v1/admin/accounts/:id/change_email`)
writes `unconfirmed_email` the same way and mails the same reconfirmation
link, without the notice to the old address, as upstream's does.


Email codes
-----------

Each mail that proves an address carries a six-digit code beside its link: a
new account's confirmation, a changed address's reconfirmation, a password
reset, and an [email subscription](./email-subscriptions.md)'s confirmation.
Mastodon mails only the link. Typing the code does what following the link
does, on the page the person is already on:

| Mail               | Where the code is typed                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Confirmation       | `/auth/setup`, while signed in; `/auth/confirmation/code`, with the address, otherwise (someone who signed up in an app)        |
| Changed address    | the email settings page (`POST /api/eunha/v1/email/confirmation`), while signed in; `/auth/confirmation/code`, with the address |
| Password reset     | the page that asked for the reset; `/auth/password/code`, with the address                                                      |
| Email subscription | the form on the profile; `/email_subscriptions/confirmation/code?id=…`, which the mail links to                                 |

Each mail names the second page, so the code can be typed after the first one
is closed. The code ends the mail's subject too, so it can be read off a
notification without opening the mail. The confirmation, changed-address and
password reset mails are written in English and Korean, in the member's
locale; other locales get English. The link works as it always has, and
whichever is used spends the other.

A code is good for as long as its link: two days for a confirmation, six
hours for a reset, seven days for a subscription. Asking again mails a new
code, and only the newest works; a confirmation link asked for again is the
same link while it is good, as Devise's is. A code proves only the address it
was mailed to: once a different address awaits confirmation, or the account's
address has changed, the code is refused.

Codes are kept in `eunha.email_codes`, one per purpose and account or
subscription, as an HMAC-SHA256 keyed from the instance's
`vapid_private_key`, never as the code. Six digits are a million values, so
wrong codes are limited three ways. Five wrong entries spend a code. Twenty
against one account or subscription in a day refuse every code for it until
the day is out, and asking for a new code does not start the day over. Every
address is held to `throttle_email_codes/ip` ([rate limits](./rate-limits.md)).
The link is never refused for wrong codes, so they cannot lock the owner out.


Deleting the account
--------------------

`/account/delete`, and `DELETE /api/v1/accounts` for the settings page, are
Mastodon's `Settings::DeletesController`: the username, and the password for
an account that has one, as the challenge, then `Account#mark_deleted!` —
`requested_deletion_at` and the suspension that hides the account at once — the
purge as an `AccountDeletionWorker` in the [job queue](./jobs.md), with the
username kept reserved, and the browser signed out. The page warns a confirmed,
approved member that this is irreversible and their username stays taken; a
member not yet confirmed or approved is told instead how to fix their address
and that the username becomes available again, as upstream's page does. The
page is titled with the account's `username@domain`, and the username is read
as Mastodon 4.7.3 reads it: surrounding spaces and one leading `@` are dropped,
case does not matter, and the full `username@domain` will do. Eunha's
`DELETE /api/v1/accounts` has no Mastodon counterpart and is recorded as a
divergence.


Automated post deletion
-----------------------

A member can have their own posts deleted once they reach an age, from a week
to two years, on the settings page or at `/api/eunha/v1/statuses_cleanup`. They
can keep pinned posts, direct messages, polls, posts with media, posts they
favourited or bookmarked themselves, and posts with at least a number of
favourites or boosts. It is off until a member turns it on. A policy saved on
Mastodon is carried out too, and its owner can change it or turn it off here.

Deleted posts do not come back. Posts go at low priority, a few per account
each minute, so one may stay a while past the age. If a member makes a policy
delete more than it did, the next run looks through their posts from the start.


Privacy and preferences
-----------------------

What Mastodon's privacy page and preference pages set without an API is served
at `GET` and `PATCH /api/eunha/v1/preferences`; what Mastodon's API already
sets (`discoverable`, `locked`, `indexable`, `hide_collections`, the posting
defaults under `source`) stays with `update_credentials`. The web client's
settings offer none of these but “Protect your posts” (see
[Protected accounts](#protected-accounts)); other apps can still set them.

 -  `noindex` (the privacy form's “include profile page in search engines”,
    posted inverted as `indexable`, which is also accepted) asks search
    engines to stay away: the account entity's `noindex` says so, and the web
    client's profile page carries
    `<meta name="robots" content="noindex, noarchive">`. A member who never
    chose follows `Setting.noindex`.
 -  `show_application` off hides the app a post was sent from from everyone
    but its author, as `show_application?` does.
 -  `chosen_languages` limits public timelines to those languages; an empty
    list clears it. `locale` is the language Eunha writes mail in; one that is
    not among Mastodon's interface locales is cleared.
 -  `time_zone` is the zone the times in mail are written in (see
    [Time zones](#time-zones)).
 -  `aggregate_reblogs` (on unless turned off) groups boosts in the home
    timeline and lists (see [Boosts in timelines](#boosts-in-timelines)).
 -  `display_media` (`default`, which hides media marked sensitive,
    `show_all` or `hide_all`), `expand_content_warnings` and `auto_play`
    are the appearance page's `web.display_media`,
    `web.expand_content_warnings` and `web.auto_play`. Apps read them from
    `GET /api/v1/preferences` as `reading:expand:media`,
    `reading:expand:spoilers` and `reading:autoplay:gifs`. The web client
    applies them as Mastodon's does; see [How posts are
    shown](#how-posts-are-shown).
 -  `show_stats_in_feed`, Mastodon 5.0's `web.show_stats_in_feed` (on unless
    turned off), shows reply, boost and favourite counts on posts in feeds.
    Mastodon has it only in its web client's initial state, so
    `GET /api/v1/preferences` does not carry it.
 -  `show_remote_reactions`, Eunha's `web.show_remote_reactions` (on unless
    turned off), draws other servers' custom emoji reactions; off, they are
    only counted among the post's likes. See [emoji
    reactions](./reactions.md#in-the-web-client).
 -  `theme_color` is the member's palette, `web.theme_color`: one of
    Eunha's (`mint`, `lilac`, `ocean`, `rose`, `amber`), or null when none
    has been chosen and the site's is drawn. Mastodon's own colours are
    refused (`theme-color-palettes`).
 -  `reduce_motion` and `contrast` (`auto` or `high`) are the appearance
    page's `web.reduce_motion` and `web.contrast`. The web client's
    motions are few and short, and play only when the member did something
    or something new arrived: a favourite, boost or bookmark taking hold,
    counts rolling, a poll's bars growing after a vote, one timeline giving way
    to another, a content warning or **Read more** opening, an image fading in
    over its blurhash, a follow button's label changing, the composer's
    suggestions sliding in and out, the member's own new post going in at the
    top of a timeline, and a first page replacing its placeholder. It
    cuts every one of them short while `reduce_motion` is on, as it also does
    when the system asks for reduced motion; only spinners go on turning. With
    `high` it darkens secondary text and borders (lightens them in the dark
    theme). It mirrors both into the browser so the next load draws with them
    before the preferences arrive.
 -  `notification_emails` turns the mails Eunha sends on or off: the
    notification emails `follow`, `follow_request`, `reblog`, `favourite`,
    `mention` and `quote` (see [Notification emails](#notification-emails)),
    and for staff `report`, `pending_account`, `trends`, `appeal`,
    `end_of_support`, and `software_updates` (`none`, `critical`, `patch` or
    `all`). `always_send_emails` mails notifications even while the member is
    online.

`source[sensitive]` is kept under Mastodon's `default_sensitive` key in
`users.settings`; Eunha used to write `web.default_sensitive`, and before
that `sensitive`, `privacy`, `language` and `quote_policy` for the other
posting defaults, which it still reads when Mastodon's key is missing.
There is no page of posting defaults (`no-posting-defaults-page`), and
Mastodon's address for it leads to the privacy page, where protecting posts is
what decides the default audience (`source[privacy]`), and so
[who sees a post](#who-sees-a-post). The web client has no setting for the
posting language; other apps can set it through `default_language` at
`PATCH /api/eunha/v1/preferences`: `update_credentials` sets the same, but
sends the profile to every follower's server. A member's collections are
managed from the Featured tab of their profile.
`GET /api/v1/preferences` gives as the posting language the one chosen, else
the member's interface language, else the request's
(`preferred_posting_language`).

### Post language and web management

The web composer posts in the account's effective posting language, with no
picker and no guess from the text. Editing a post keeps the language it has.
The composer also shows the character count and can create polls.

The signed-in web client can manage lists, collections, keyword filters,
personal domain blocks, notification requests and notification policy.
A profile's private note is visible only to the signed-in account that
wrote it. It is added from the profile's menu, and the profile shows it,
with a button to edit it, only once there is one. Browser notifications are
available in supported browsers over HTTPS when the instance has a Web Push
key. They are turned on in **Settings**, under **Notifications**, or with
**Turn on notifications**, which a row over the Notifications page offers until
this browser has them for the account, or the member dismisses the offer or
turns them off in Settings. The browser asks for its permission only once the
button is pressed, and one that has refused is not offered it. In a browser's
tab on an iPhone or iPad, where only an installed app may have web push, the
offer explains Add to Home Screen instead, and is made again in the installed
app.

### Followed hashtags

The web client's *Hashtags* page, `/followed_tags`, lists the tags a member
follows. It is under Feeds in Settings. Each tag links to its timeline and can
be unfollowed from the list. The list follows the pagination links from
`GET /api/v1/followed_tags`.


Who sees a post
---------------

The web composer has no choice of audience (`audience-follows-the-account`).
A post goes to everyone, or to followers alone if the account
[protects its posts](#protected-accounts), and a reply does too, whoever it
answers:

 -  A public account's reply to a followers-only post is public, as on X. The
    post it answers still shows to nobody but its author's followers. Kept to
    the followers of whoever answers, the reply would not reach the author,
    who may not be one of them.
 -  A protected account's reply reaches its followers alone, so not whoever it
    answers unless they follow
    ([followers-only posts](../mastodon/statuses.md#followers-only-posts)).
 -  A reply to a quiet public post (`unlisted`) is quiet public, a quote of
    one's own followers-only post is for followers, and an answer to a message
    is a message. A new message cannot be turned into a post.
 -  A draft goes no wider than it was written for, and no wider than the account
    goes when it is sent.

Under the text, the composer says who will see the post wherever that is not
simply everyone: that only followers will, that the author of the post being
answered does not follow and will not, that a post is quiet public, or that a
reply to a followers-only post is public.

An account whose default audience came from Mastodon or another app keeps it,
so one that is not protected may still post quiet public or to followers.
Protecting posts and then stopping makes it public. Other apps choose an
audience for each post as they do on Mastodon, within what a protected account
may post.


Protected accounts
------------------

“Protect your posts”, at the top of the privacy settings, is X's protected
account (`protected-accounts`): the member approves each follower, only
followers see what they post from then on, and strangers are not led to the
profile. It is the only choice on the web client's privacy page
(`protection-is-the-only-privacy-setting`): an account is open or it is
protected. It is `source[protected]` in `update_credentials`, kept as
`protected` in `users.settings`, and shown in `source` only while it is on.

 -  Turning it on sets `locked` and makes followers-only the default audience.
    While it is on neither can be undone, and a public or quiet public post or
    boost is refused with a 422, whichever app sends it.
 -  It turns `discoverable` and `indexable` off, and `noindex` and
    `hide_collections` on, and refuses to undo any of them with a 422. So the
    directory, follow suggestions, trends, post search and search engines leave
    the member out, on other servers too. Searching the server for their name
    still finds the profile, and its follower and following counts stay public.
 -  Who they follow and who follows them is shown to the member and to local
    followers they approved, but to nobody else. Other servers are told that the
    lists are hidden, as ActivityPub cannot say to whom they may be shown, and
    may still show the follows of their own members. A member who hid the lists
    from everyone before keeps them hidden from followers too.
 -  What they like, react to and repost while protected is seen by them and
    their followers alone (`protected-interactions-hidden`). The post's author
    is told nothing unless they follow the member: no notification, no name in
    a list, and nothing in the counts, which include it only for those who may
    see it. Neither is their server, which is sent no `Like`; as it would
    notify them of a repost sent to anyone on it, the member's followers there
    do not get the repost either. Likes and reposts made before stay visible,
    and those made while protected stay hidden after. Reactions to a direct
    message are still shown to everyone in it.
 -  A post already scheduled as public is published to followers.
 -  Posts made before stay as they were, as other servers may have copies, and
    current followers stay. The switch says both before it is turned on.
 -  Turning it off accepts the waiting follow requests, as unlocking an account
    does on Mastodon, makes new posts public by default, and turns on
    discovery, search, search engines, the follow lists and the app name on
    posts, whatever they were before. The prompt says so. An account that never
    was protected keeps what it had. Posts made while it was on stay
    followers-only.
 -  Either way, what X does otherwise has to be ticked first. Turning it on:
    that earlier public posts, and earlier likes and reposts, stay visible, and
    that a follower's server is sent the posts. Turning it off: that posts,
    likes and reposts made while protected stay with followers, where X makes
    the posts public, and that waiting requests are accepted, where X accepts
    none. The latter links to */follow-requests*. What works as on X is only
    summed up above the list.
 -  An account can be `locked` without being protected, as one set up on
    Mastodon may be, even with followers-only as its default audience. Its
    likes and reposts then work as on Mastodon: the post's author is notified,
    whether or not they follow the member. As its profile has a lock all the
    same, the privacy page says under the switch that the account is not
    protected and what turning it on would change.
 -  The member's own profile has a Follow requests button only while requests
    wait, filled in the primary color, and only if they approve followers
    (`locked`). An open account can still hold a request, from an account
    moderators limited; its button stays away then, and */follow-requests*
    lists it.

A follower's server is sent the posts, so whoever runs it can read them. A
profile whose owner approves followers, protected or not, has a lock beside its
name. Mastodon run on the same database ignores `protected`, but keeps `locked`
and the default audience.


Look and feel
-------------

The appearance page's *Look and feel* sets the theme (light, dark or the
system's), the text size and how round corners are. These three belong to the
browser rather than the account: each browser keeps its own, and draws with
them from first paint. Text size scales the page's root
font size, so the whole layout grows with the text rather than being zoomed; on
an iPhone or iPad it goes on top of the size chosen in the phone's own settings,
which the page follows from 85% to 135%, also as it is changed with the page
open, as Android's browsers and web views already have a page do. Corner
roundness changes every rounded corner but leaves avatars and pills round. Both
are Eunha's own (`web-text-size-and-corners`).

The same section saves the colour palette, reduced motion and contrast to the
account (`theme_color`, `reduce_motion` and `contrast` above), so they follow
the member to every browser they sign in on. Until a member chooses a palette
they see the site's (see [server settings](./administration.md)); signed out,
a palette chosen in the browser is kept there.


How posts are shown
-------------------

The appearance page's *How posts are shown* offers two choices: whether media
is hidden, and whether GIFs play by themselves. `aggregate_reblogs`,
`show_stats_in_feed`, `show_remote_reactions`, `display_own_posts`,
`display_own_boosts` and `expand_content_warnings` have no switch there
(`few-timeline-preferences`): they keep their defaults unless set through
`PATCH /api/eunha/v1/preferences` or before, on Mastodon, and are still
followed.

The web client loads the signed-in account's `display_media`,
`expand_content_warnings`, `auto_play` and `show_stats_in_feed` when it
starts, keeps a copy per
account so the next load paints with them, and takes a new value as soon as
the settings page saves it. Switching accounts reloads the page with the other
account's preferences. Signed out, it uses Mastodon's defaults: sensitive
media hidden, content warnings folded, and nothing animated until hovered.
Each post on a timeline, a thread, a profile, the notifications and search
follows them, as Mastodon's web client does:

 -  Media starts shown with `show_all`, hidden with `hide_all`, and with
    `default` hidden only when the post is marked sensitive (the server
    already marks every post of an account forced sensitive). A custom filter
    that blurs media hides it whatever the setting. The cover says why
    (“Sensitive content”, “Media hidden”, or the filter's name), and Hide puts
    it back. Media with no reason to be covered has no Hide button
    (`hide-button-only-on-covered-media`). Hidden media is drawn from its
    blurhash alone: none of it is loaded until it is shown.
 -  A post with a content warning starts folded, or open with
    `expand_content_warnings`. The same goes for a quoted post.
 -  With `show_stats_in_feed` off, a post on a timeline, a profile, the
    notifications, search or under a thread shows no reply, boost or
    favourite counts beside its buttons (Mastodon's `withCounters`). A post's
    own page shows them whatever the setting. A boost or favourite count is
    a link to who boosted or favourited the post, and a reply count to the
    post's page, where it brings the replies into view. A post's page shows each
    count once, beside its button. Mastodon's page instead puts the counts
    in a line of their own and leaves its buttons bare.
 -  A reply's own page opens scrolled to the reply, with the posts it answers
    above it. Going back to the page finds it where it was left. The time on
    every post, in full on the post's own page, links to that page.
 -  With `auto_play`, GIFs (`gifv` attachments), avatars, profile headers
    and custom emoji animate. Without it, a GIF plays while the pointer is
    over it, an avatar shows its `avatar_static` until hovered (your own in
    the rail, the composer's suggestions, the invite tree and the moderation
    pages too), a header shows its `header_static`, and a custom emoji shows
    its `static_url` until the pointer is over what it is part of: a post's
    text, its content warning, a name, a poll option, a profile's header, or
    an announcement. A GIF from another server that did not turn it into a
    video is shown as an image, and animates whatever the setting.
 -  A post's link preview card is shown when the post has no media and quotes
    nothing, as Mastodon's `StatusAttachments` does. Its image starts hidden
    when the post is sensitive or with `hide_all`; `show_all` does not
    uncover a sensitive post's card, since Mastodon's card does not read it.
    A hidden image is drawn from its blurhash and not loaded until it is
    shown, as for media, where Mastodon's card loads it behind the cover
    (`web-hidden-card-image-not-loaded`). A video card loads its player only
    when Play is clicked, in an `iframe` given the sandbox Mastodon's oEmbed
    sanitizer gives it; only the player's address is taken from the card's HTML.
 -  A quoted post is drawn in full only on a thread's focused post, as
    Mastodon's legacy `QuotedStatus` draws it: its content warning, content
    and poll, then its media under the same rules as a post's own, or, with
    no media and no quote of its own, its link card. A quote the quoted post
    makes is not drawn again, only named (“Quoted a post by @…”), as Mastodon
    stops at one level of nesting. Everywhere else, and in the composer, it
    is drawn compact, as Mastodon's redesigned `QuotedStatus` draws it: a
    content warning stands alone in its place (“Content: …”), a poll is only
    said to be one (“Poll • Closed”), and its link card and its own quote
    are each a link (“Post from …”) unless it has a content warning. A click
    on the quote, other than on its media, poll or links, opens its thread.
    Filters act on a quoted post in the quoting post's context: one that
    hides it leaves “Hidden due to your filter “…”” in its place (“Hidden
    due to one of your filters” on a thread's focused post), one that warns
    does the same with Show anyway (on a thread's focused post, folds it
    under “Matches filter “…””), and one that blurs covers its media. A quoted
    post by someone the reader blocked or muted, or on a domain they blocked,
    is hidden and names them (“This post is hidden because you've blocked @…”),
    and one by an account this server's moderators limited, unless the reader
    follows it, says so; both can be shown anyway.

A `:shortcode:` is drawn as an image only when the post, account, poll or
announcement it belongs to lists that shortcode in its `emojis`, and only in
text: a shortcode inside a tag's attribute stays as it is. Its `alt` and
`title` are the shortcode, as in Mastodon. An emoji whose URL is not an
`http` or `https` one is left as text.

The composer suggests emoji once a `:` and two more characters are typed,
and offers a picker beside the media button. Both offer Unicode emoji, from
the same `emojibase-data` set and shortcodes (CLDR, and iamcal's as the
legacy ones) Mastodon uses, alongside the server's custom emoji
(`GET /api/v1/custom_emojis`, those `visible_in_picker`). The suggestions are
five at most, ranked as Mastodon's emoji search ranks them: a match on what
names an emoji (its label, shortcode, shortcodes or emoticons) before one on
what describes it, then exact before prefix before substring, then a custom
emoji before a Unicode one. A Unicode suggestion is named by its label in
snake case and inserts the emoji itself; a custom one inserts `:shortcode:`.
The picker lists, as Mastodon's does, the frequently used emoji (Mastodon's
sixteen defaults until there is a history), the custom emoji by category,
then People, Nature, Food & Drink, Activity, Travel & Places, Objects,
Symbols and Flags, with a search over all of them. The counts behind
“Frequently used” are kept in the browser, per account, where Mastodon keeps
them in the account's web settings, and the picker has no skin tone choice.
The Unicode data is fetched the first time a picker or a suggestion needs it.
The home column's
announcements button, in the single column and in the advanced layout's home
column alike, opens the published announcements, newest first, marks the one
on screen read, and shows their reactions, which can be added to from the
same picker. They follow the user stream as Mastodon's do: an `announcement`
event adds one or updates it (keeping whether it is read and which reactions
are the reader's), `announcement.reaction` sets a reaction's count, and
`announcement.delete` takes one away.


Boosts in timelines
-------------------

A member's own posts and boosts join their home feed, unless
`display_own_posts` and `display_own_boosts` say otherwise. Mastodon leaves
boosts out unless `display_own_boosts` is turned on; Eunha puts them in (the
`own-boosts-in-home-feed` divergence). Changing either setting
rebuilds what the feed holds of their own (`MultiMergeIntoOwnHomeWorker`).
`GET /api/v1/timelines/home` takes `exclude_direct`, `exclude_reblogs`,
`exclude_quotes` and `exclude_replies`.

With `aggregate_reblogs` on, the home feed and each list's feed keep a post
from showing up again and again as people boost it, the way Mastodon's
`FeedManager#add_to_feed` does:

 -  a boost of a post that is among the 80 newest entries of the feed
    (`REBLOG_FALLOFF`) is not added;
 -  nor is a second boost of a post whose first boost is among them; it is
    kept aside instead, and if the first boost is undone or deleted, the
    oldest boost kept aside takes its place;
 -  a post whose boost arrived before it is not added again.

What a feed tracks for this lives in Redis beside the feed, under Mastodon's
key names (`feed:home:<id>:reblogs`, `feed:home:<id>:reblogs:<post>`), and
goes with it. Turning the setting off affects only boosts that arrive
afterwards.


The home feed while away
------------------------

As in Mastodon, Redis keeps the home feed and list feeds only of members who
signed in within the last seven days (`User::ACTIVE_DURATION`). New posts are
not added to anyone else's, and the daily vacuum removes them
(`Vacuum::FeedsVacuum`). Every authenticated request records the sign-in at
most once a day, as `UserTrackingConcern` does; when the sign-in before was
more than seven days ago, the member's feeds are rebuilt in the background
(`RegenerationWorker`). Signing in on the authorization page records a new
sign-in too.

While the home feed is being rebuilt, `GET /api/v1/timelines/home` answers
`206 Partial Content` with what the feed already holds and a
`Mastodon-Async-Refresh` header carrying `retry=5`, whose id the client polls at
`GET /api/v1_alpha/async_refreshes/:id`. The refresh lives in the coordination
Redis under Mastodon's key, `account:<id>:regeneration`. A member who follows no
one is answered the same way after their first follow, until that account's
posts are merged into the feed — for a follow request, once it is accepted, or
for a day at most.

What may enter a feed is decided as it is written, by Mastodon's
`FeedManager` filters (blocks, mutes, domain blocks, hidden boosts, exclusive
lists, languages and replies); reading the home or a list timeline answers
the posts the feed holds that are not deleted, filtering nothing more.

Nothing else rebuilds a feed. Reading one never fills it: a new member's empty
feed is answered `200` and empty, and a feed Redis lost stays empty, apart from
what is posted afterwards, until the member's next return after a week away.
The feeds are kept under Mastodon's keys alone (`feed:home:<id>`,
`feed:list:<id>`), so a Mastodon process sharing the Redis reads and feeds
the same ones. A follow merges the followed account's recent posts into the
home feed and the lists that hold it (`MergeWorker`), an unmute does the same,
and an unfollow takes them out again (`UnmergeWorker`), as does removing an
account from a list; these run on the [job queue](./jobs.md). Muting an account
takes its posts, boosts of them and posts mentioning it out of the home feed
and every list (`MuteWorker`); blocking it, or muting its notifications too,
does that and also deletes its notifications, notification requests and the
conversations it is in (`BlockWorker`).

Muting only the reposts of an account you follow (`reblogs=false` on
`POST /api/v1/accounts/:id/follow`) takes those already there out of the home
feed and every list (`Eunha::MuteReblogsWorker`), where Mastodon leaves them
(the `muting-boosts-clears-them` divergence). If someone else's boost of the
same post was kept aside, it takes the place of the one removed. Unmuting them
lets new ones in, and does not bring back those removed.

A mute hides the account's notifications too, unless the app that made it said
otherwise, but only from a member who does not follow the account. Muting an
account you follow is about its posts and boosts alone: its notifications still
arrive, but for those that only say it has posted, and those already there are
kept. This is decided as each notification is made, so following or unfollowing
a muted account changes it, and `muting_notifications` in the API says which
holds.

A mute for a while is lifted when it expires by the `DeleteMuteWorker` queued
with it, which unmutes as above. Until that job has run the mute stands:
nothing that reads mutes looks at `expires_at`, as nothing in Mastodon does.
Re-muting queues a job for the new expiry, and the old one finds the mute
unexpired and leaves it. Timed mutes that came without their job (a database
from before Eunha queued them, or one imported from Mastodon, whose jobs stayed
in its Sidekiq) are given one by migration 030 and by `eunha import-mastodon`.

Unfollowing a hashtag takes its posts out of the home feed (`TagUnmergeWorker`),
except those that are the member's own, from accounts they follow, or tagged
with another hashtag they still follow. Unfollowing an account, however it
happens, also removes the member's endorsement of it, as Mastodon's `Follow`
does when it is destroyed.

Whatever deletes a feed, or takes an account's or a hashtag's posts out of
it, logs a line at `info` saying whose feed it was (`account_id` or
`list_id`), how many entries went (`entries`), the account whose posts went
(`target_account_id`) where there is one, and the `reason`, named after the
Mastodon worker that does the same: `FeedsVacuum`, `UnmergeWorker`,
`MuteWorker or BlockWorker`, `Eunha::MuteReblogsWorker`, `TagUnmergeWorker`,
`account suspended or deleted`, `list deleted`, `lists import`, `feeds clear`
or `feeds vacuum`. A feed with nothing in it, or nothing to take out, logs
nothing, and neither do single posts coming and going or the trim to 800
entries. The vacuum's lines also give the user row it went by and that row's
`current_sign_in_at`; it logs a warning instead when another user row of the
same account signed in within the week, since the fan-out counts that account
as active and keeps filling a feed the vacuum then removes, as Mastodon's does.
Each regeneration logs the entries a feed held `before` and after (`entries`),
with the reason `RegenerationWorker` or `feeds build`.

When a notification reaches a member, Eunha mails it where Mastodon's
`NotifyService#send_email!` would, written as `NotificationMailer` writes it:

 -  only a notification that was delivered, not one the member's notification
    policy filtered;
 -  only the types `NotificationMailer` has: `follow`, `follow_request`,
    `mention`, `quote`, `favourite` and `reblog`, each when the member has
    `notification_emails.<type>` on — by default none of them, where
    Mastodon has all but `favourite` and `reblog` on;
 -  only while nothing of the member's is listening — no streaming connection
    subscribed to their `user` or `user:notification` stream, and no web push
    subscription — unless they set `always_send_emails`;
 -  two minutes after the notification (`deliver_later(wait: 2.minutes)`), and
    only if the notification and its post still exist then and the member is
    still functional: confirmed, approved, not disabled, not suspended, moved
    or a memorial, and with the second factor their role asks for.

A mail names the other account in the subject, shows the post (its date in
the member's time zone) or the account, and links to it, to the follow
requests, to the notification settings and to unsubscribing. It carries
`List-ID: <type.username.domain>`, `List-Unsubscribe` with
`List-Unsubscribe-Post: List-Unsubscribe=One-Click`, the auto-reply
suppression headers every Mastodon mail has, and for a post in a conversation
`In-Reply-To` and `References` so mail clients thread it. English and Korean
are written; other locales get English.

The unsubscribe link is `/unsubscribe?token=…&type=…`, the address email
subscriptions use. `GET` asks, as `UnsubscriptionsController#show` does, and
`POST` — the page's button, or a mail client's one-click request — turns
`notification_emails.<type>` off. With the instance's
[`secret_key_base`](./instances#mastodon-s-secret-key-base), the token is
Mastodon's signed GlobalID of the user, good for a month, and one Mastodon
mailed works. Without it, the token names the user signed with a key derived
from the instance's VAPID key; it does not expire, it is still read once the
secret is configured, and a link Mastodon mailed is not recognised.


Automated post deletion
-----------------------

A member can have their old posts deleted automatically, by a row in
`account_statuses_cleanup_policies`: posts older than `min_status_age`
seconds go, except those the policy keeps — by default direct posts, pinned
posts and posts the member favourited or bookmarked themselves, and as chosen
polls, posts with media, and posts with at least `min_favs` favourites or
`min_reblogs` boosts. Mastodon edits the policy on its web settings page
(`/statuses_cleanup`), not through its REST API, and Eunha's web client has no
page for it yet; a policy saved by Mastodon on the same database is carried
out all the same.

Every minute while any member has a policy enabled, Mastodon's
`AccountsStatusesCleanupScheduler` deletes up to five
posts per job thread (`[workers] job_workers × job_concurrency`), at most 300,
and at most five of one member's at a time, going round the members from where
it stopped last time and then back to those who still had posts to delete. It
skips its turn while the `default` job queue is more than five seconds behind,
deliveries ten seconds, or the `pull` queue five minutes. Each member's
progress is remembered in Redis for two weeks (`account_cleanup:<id>`), so
posts already looked at and kept are not looked at again; taking back a
favourite, bookmark or pin that kept a post makes it a candidate again. Each
post is deleted as its author deleting it would, and other servers are told.


The pages' language
-------------------

The server-rendered pages (signing in and up, authorizing an app, the
two-factor and email-code steps, resetting a password, and the account pages)
speak English or Korean. Each takes its language from `lang` in the address
or the form, then from the language picked with the pages' language switcher,
then from `Accept-Language`, then English.

The switcher sits in the header of every page that can be loaded again where
it stands; a page shown in answer to a form, such as a failed sign-in, has
none. Picking a language keeps it in the `eunha_locale` cookie for a year, and
in the web client's own `eunha:locale` so the web client opens in it too, then
fetches the page again in that language and puts it in place without a
reload, keeping whatever was already typed into the form. Without script the
switcher's links are ordinary ones that add `lang`.


Time zones
----------

`users.time_zone` holds what Rails' `ActiveSupport::TimeZone[name]` finds:
one of the friendly names in `ActiveSupport::TimeZone::MAPPING` (`Seoul`,
`Eastern Time (US & Canada)`) or any IANA identifier (`Asia/Seoul`). As
Mastodon's `User` normalizes it, a name Rails would not find is stored as no
time zone at all, which reads as UTC. Eunha carries the mapping as Mastodon
4.7.1's Rails (8.1) has it, and the IANA zones through `chrono-tz`.

`GET /api/eunha/v1/preferences/time_zones` lists the appearance page's
choices, `SettingsHelper#time_zone_options`: every zone in the mapping,
ordered by its standard offset and then its name, labelled with its offset now
(`(GMT+09:00) Seoul`), with the IANA identifier the form submits.

The time zone is where Mastodon puts it to use: the times written into a
member's mail (`:with_time_zone`, as `Mar 05, 2026, 00:06 KST`), in the
failed second factor and new sign-in notices, the appeal decisions, and the
posts quoted in notification emails.
