// Standard Mastodon OAuth `authorization_code` flow, run client-side against
// eunha's own endpoints, with PKCE.
import { restClient } from './masto.ts'
import { disableBrowserPush } from './lib/browser-push.ts'
import { forgetDrafts } from './lib/drafts.ts'
import { forgetLastHome } from './lib/last-home.ts'
import { clearMe, loadMe, type MeAccount } from './me.ts'
import { fetchAccountLocale, keepAccountLocale, t } from '@/i18n.tsx'

// `admin:read` and `admin:write` are what the moderation pages call the admin
// API with. Every account asks for them, as Mastodon's own web client does: the
// scope only says what the token may be used for, and the server still checks
// the account's role before it answers an admin request.
const SCOPES = 'read write follow push admin:read admin:write'
const CLIENT_KEY = 'eunha:client'
const ACTIVE_ACCOUNT_KEY = 'eunha:active-account'
const ACCOUNTS_KEY = 'eunha:accounts'
const RETURN_PATH_KEY = 'eunha:return-path'
const VERIFIER_KEY = 'eunha:code-verifier'
const RESUME_KEY = 'eunha:resume-session'
const SIGNED_OUT_KEY = 'eunha:signed-out'
const RESUMED_AFTER_REFUSAL_KEY = 'eunha:resumed-after-refusal'

export interface SavedAccount {
  token: string
  account: MeAccount
}

// Sent when a saved account's name or picture has changed.
export const ACCOUNTS_CHANGED = 'eunha:accounts-changed'

export function getSavedAccounts(): SavedAccount[] {
  return parseAccounts(localStorage.getItem(ACCOUNTS_KEY))
}

function parseAccounts(raw: string | null): SavedAccount[] {
  try {
    const entries: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(entries)) return []
    return entries.filter((entry): entry is SavedAccount =>
      typeof entry?.token === 'string' && typeof entry?.account?.id === 'string' &&
      typeof entry?.account?.acct === 'string',
    )
  } catch {
    return []
  }
}

export function rememberAccount(token: string, account: MeAccount) {
  const others = getSavedAccounts().filter((entry) => entry.account.id !== account.id)
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify([...others, { token, account }]))
}

/**
 * Keeps what the switcher shows of a saved account as the server last gave
 * it: signing in saved it as it was then, and its name and picture change.
 */
export function updateSavedAccount(token: string, account: MeAccount) {
  const saved = getSavedAccounts()
  const entry = saved.find((entry) => entry.token === token && entry.account.id === account.id)
  if (!entry) return
  const { id, acct, displayName, avatar, avatarStatic, emojis, defaultVisibility } = account
  const updated = { id, acct, displayName, avatar, avatarStatic, emojis, defaultVisibility }
  if (JSON.stringify(entry.account) === JSON.stringify(updated)) return
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(
    saved.map((other) => (other === entry ? { token, account: updated } : other)),
  ))
  window.dispatchEvent(new Event(ACCOUNTS_CHANGED))
}

/**
 * The server no longer takes `token`: it was revoked or ran out, as when the
 * password changed, the session was ended under Account settings, or the
 * account signed out on another browser. Every request made with it is
 * answered 401, so forget it rather than keep showing that. When it is the
 * active account's, the page loads again signed out, and `resumeSession`
 * signs it back in when the browser is still signed in to the account pages.
 * The other saved accounts stay as they are, and none of them takes over.
 */
export function forgetToken(token: string) {
  const saved = getSavedAccounts()
  const dead = saved.find((entry) => entry.token === token)
  if (!dead) return
  forgetLastHome(dead.account.id)
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(saved.filter((entry) => entry.token !== token)))
  if (localStorage.getItem(ACTIVE_ACCOUNT_KEY) !== dead.account.id) return
  localStorage.removeItem(ACTIVE_ACCOUNT_KEY)
  clearMe()
  // One more attempt to sign back in for this tab, and only one, so a token
  // that is refused as soon as it is made does not go round forever.
  if (!sessionStorage.getItem(RESUMED_AFTER_REFUSAL_KEY)) {
    sessionStorage.setItem(RESUMED_AFTER_REFUSAL_KEY, '1')
    sessionStorage.removeItem(RESUME_KEY)
  }
  sessionStorage.setItem(SIGNED_OUT_KEY, dead.account.acct)
  window.location.reload()
}

/** The account whose sign-in `forgetToken` dropped, once, for a notice. */
export function takeSignedOutAccount(): string | null {
  const acct = sessionStorage.getItem(SIGNED_OUT_KEY)
  sessionStorage.removeItem(SIGNED_OUT_KEY)
  return acct && !getToken() ? acct : null
}

export function switchAccount(id: string) {
  const saved = getSavedAccounts().find((entry) => entry.account.id === id)
  if (!saved) return
  clearMe()
  localStorage.setItem(ACTIVE_ACCOUNT_KEY, id)
  window.location.assign('/')
}

// All tabs share the active token. Reset mounted user state when another tab
// switches or signs out, including its streaming connections and drafts.
// An account's new name or picture is no reason to: only the switcher shows it.
const signIns = (raw: string | null) =>
  JSON.stringify(parseAccounts(raw).map(({ account, token }) => [account.id, token]))

window.addEventListener('storage', (event) => {
  if (event.key === ACCOUNTS_KEY && signIns(event.oldValue) === signIns(event.newValue)) {
    window.dispatchEvent(new Event(ACCOUNTS_CHANGED))
    return
  }
  if (event.key === ACTIVE_ACCOUNT_KEY || event.key === ACCOUNTS_KEY || event.key === null) {
    clearMe()
    window.location.assign('/')
  }
})

interface ClientCreds {
  client_id: string
  // None for the instance's own app, which is public: PKCE proves the code.
  client_secret?: string
  // What the app was registered for. An authorization may not ask for more
  // than that, so an app registered before the scopes grew is registered again.
  scopes?: string
}

const redirectUri = () => `${window.location.origin}/auth/callback`

/** The id of the account this tab acts as, before `loadMe` has confirmed it. */
export function getActiveAccountId(): string | null {
  return localStorage.getItem(ACTIVE_ACCOUNT_KEY)
}

export function getToken(): string | null {
  const id = localStorage.getItem(ACTIVE_ACCOUNT_KEY)
  return getSavedAccounts().find((entry) => entry.account.id === id)?.token ?? null
}

export async function logout() {
  const id = localStorage.getItem(ACTIVE_ACCOUNT_KEY)
  await signOutOf(id, getToken())
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(
    getSavedAccounts().filter((entry) => entry.account.id !== id),
  ))
  const remaining = getSavedAccounts()[0]
  if (remaining) localStorage.setItem(ACTIVE_ACCOUNT_KEY, remaining.account.id)
  else localStorage.removeItem(ACTIVE_ACCOUNT_KEY)
  clearMe()
}

/**
 * Signs out every account saved in this browser, as `logout` signs out one,
 * and forgets them all: the browser is left signed in to none.
 */
export async function logoutAll() {
  await Promise.all(getSavedAccounts().map(({ account, token }) => signOutOf(account.id, token)))
  localStorage.removeItem(ACCOUNTS_KEY)
  localStorage.removeItem(ACTIVE_ACCOUNT_KEY)
  clearMe()
}

async function signOutOf(id: string | null, token: string | null) {
  if (id && token) await disableBrowserPush(id, token).catch(() => {})
  if (id) {
    forgetDrafts(id)
    forgetLastHome(id)
  }

  // Mastodon's `logOut` signs the browser out of the server too
  // (`DELETE /auth/sign_out`), which ends the session and its token. Without
  // that, the authorization page would still know this browser and sign it
  // straight back in. So revoke this account's token, and end the account
  // pages' cookie session when it is this account's (the switcher may hold
  // another account, whose session it leaves alone). Neither may keep the
  // browser signed in when it fails, as for an account just deleted, whose
  // token is already dead.
  await fetch('/account/logout', {
    method: 'POST',
    headers: { 'HX-Request': 'true' },
    credentials: 'same-origin',
    body: new URLSearchParams(id ? { account_id: id } : {}),
  }).catch(() => {})
  const client = storedClient()
  if (token && client) {
    await fetch('/oauth/revoke', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: client.client_id,
        ...(client.client_secret ? { client_secret: client.client_secret } : {}),
        token,
      }),
    }).catch(() => {})
  }
}

function storedClient(): ClientCreds | null {
  const raw = localStorage.getItem(CLIENT_KEY)
  return raw ? (JSON.parse(raw) as ClientCreds) : null
}

// The instance's own app (`GET /api/eunha/v1/web_app`), which the
// authorization page answers at once, when it is for this origin. Elsewhere,
// as on a development server, an app registered for this browser once and
// then reused, which the page asks the person to authorize.
async function ensureClient(): Promise<ClientCreds> {
  const own = await fetch('/api/eunha/v1/web_app', { headers: { Accept: 'application/json' } })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null) as { client_id?: string, redirect_uri?: string, scopes?: string } | null
  if (own?.client_id && own.redirect_uri === redirectUri() && own.scopes === SCOPES) {
    const creds: ClientCreds = { client_id: own.client_id, scopes: SCOPES }
    localStorage.setItem(CLIENT_KEY, JSON.stringify(creds))
    return creds
  }

  const existing = storedClient()
  if (existing?.client_secret && existing.scopes === SCOPES) return existing

  const app = await restClient().v1.apps.create({
    clientName: 'Eunha', // i18n-ignore
    redirectUris: redirectUri(),
    scopes: SCOPES,
    website: window.location.origin,
  })
  if (!app.clientId || !app.clientSecret) {
    throw new Error('app registration returned no credentials')
  }
  const creds: ClientCreds = {
    client_id: app.clientId,
    client_secret: app.clientSecret,
    scopes: SCOPES,
  }
  localStorage.setItem(CLIENT_KEY, JSON.stringify(creds))
  return creds
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// A PKCE verifier kept for the callback, and its `S256` challenge.
async function codeChallenge(): Promise<string> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  sessionStorage.setItem(VERIFIER_KEY, verifier)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

// Kick off login: register (or reuse) the app, then send the browser to the
// server-rendered authorize page. (masto.js doesn't navigate the browser.)
export async function beginLogin(addAccount = false, returnPath?: string) {
  const { client_id } = await ensureClient()
  if (returnPath) sessionStorage.setItem(RETURN_PATH_KEY, returnPath)
  const params = new URLSearchParams({
    client_id,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES,
    code_challenge: await codeChallenge(),
    code_challenge_method: 'S256',
  })
  const authorize = `/oauth/authorize?${params}`
  if (!addAccount) {
    window.location.assign(authorize)
    return
  }
  // Adding an account: the browser is most likely still signed in to the
  // account pages as the current account, and the authorization page would
  // only offer to authorize that account again. Sign the browser out of those
  // pages first; the logout's `continue` brings it on to the authorization
  // page, which then asks for the other account's email and password. This
  // ends only the cookie session, not the tokens saved in the switcher.
  params.set('force_login', 'true')
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = '/account/logout'
  const input = document.createElement('input')
  input.type = 'hidden'
  input.name = 'continue'
  input.value = `/oauth/authorize?${params}`
  form.append(input)
  document.body.append(form)
  form.submit()
}

// Where to go once signed in: the page that asked for it, which is always one
// of this site's own paths, or home.
// Signed in on this browser's account pages but holding no token here, as
// after signing in through the provider or with a password, which land on
// the web app: sign in here too, back to this page. The instance's own app is
// answered at once, so it is a redirect there and back, not a page to answer.
// Once a tab, so a sign-in that cannot finish (the account must confirm its
// address, say) is not started again on every page.
export async function resumeSession(): Promise<boolean> {
  if (getToken() || sessionStorage.getItem(RESUME_KEY)) return false
  if (window.location.pathname.startsWith('/auth/')) return false
  const session = await fetch('/api/eunha/v1/web_app/session', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null) as { signed_in?: boolean } | null
  if (!session?.signed_in) return false
  sessionStorage.setItem(RESUME_KEY, '1')
  const { pathname, search, hash } = window.location
  await beginLogin(false, pathname + search + hash)
  return true
}

export function takeReturnPath(): string {
  const path = sessionStorage.getItem(RETURN_PATH_KEY)
  sessionStorage.removeItem(RETURN_PATH_KEY)
  return path && path.startsWith('/') && !path.startsWith('//') ? path : '/'
}

// Exchange the authorization code for a bearer token.
export async function completeLogin(code: string): Promise<void> {
  const creds = storedClient()
  if (!creds) throw new Error('missing client credentials')

  const verifier = sessionStorage.getItem(VERIFIER_KEY)
  sessionStorage.removeItem(VERIFIER_KEY)
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: creds.client_id,
    redirect_uri: redirectUri(),
    code,
    scope: SCOPES,
  })
  if (creds.client_secret) body.set('client_secret', creds.client_secret)
  if (verifier) body.set('code_verifier', verifier)
  const res = await fetch('/oauth/token', { method: 'POST', body })
  if (!res.ok) throw new Error(t({ id: 'eunha.auth.token_exchange_failed', defaultMessage: 'token exchange failed: {status}' }, { status: res.status }))
  const token = { accessToken: ((await res.json()) as { access_token: string }).access_token }
  // Asked for while the account is verified, so it adds no wait of its own.
  const locale = fetchAccountLocale(token.accessToken)
  // Verify before replacing the active session, so a failed login preserves it.
  const me = await restClient(token.accessToken).v1.accounts.verifyCredentials()
  const account: MeAccount = {
    id: me.id, acct: me.acct, displayName: me.displayName || me.username,
    avatar: me.avatar, avatarStatic: me.avatarStatic, emojis: me.emojis,
    defaultVisibility: me.source.privacy ?? 'public',
  }
  keepAccountLocale(account.id, await locale)
  rememberAccount(token.accessToken, account)
  sessionStorage.removeItem(SIGNED_OUT_KEY)
  clearMe()
  localStorage.setItem(ACTIVE_ACCOUNT_KEY, account.id)
  await loadMe(token.accessToken, true)
}
