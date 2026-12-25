// Caches the signed-in account so UI can synchronously render current-user
// affordances without a request per component mount.
import { MastoHttpError } from 'masto'
import { forgetToken, getActiveAccountId, getSavedAccounts, getToken, updateSavedAccount } from './auth.ts'
import { getCurrentAccount } from './api.ts'
import { sharedRequest } from './lib/shared-request.ts'
import type { mastodon } from './masto.ts'

const ID_KEY = 'eunha:me-id'
const ACCOUNT_KEY = 'eunha:me-account'

export interface MeAccount {
  id: string
  acct: string
  defaultVisibility: mastodon.v1.StatusVisibility
  defaultSensitive?: boolean
  // Whether only approved followers see what is posted, which leaves the
  // composer no wider audience to offer.
  protected?: boolean
  // For the account card in the sidebar. Cached with the rest so the card
  // renders on first paint instead of appearing a request later.
  displayName: string
  avatar: string
  // The still avatar, shown unless GIFs auto-play or it is hovered. Absent
  // from an account cached before it was stored; until the next `loadMe`
  // fills it in, the card draws no image rather than an animating one.
  avatarStatic?: string
  // The display name's custom emoji.
  emojis?: mastodon.v1.CustomEmoji[]
  // The role's computed permissions, Mastodon's `UserRole::FLAGS` bitmask, for
  // deciding which moderation pages to offer. The server decides what each
  // admin request may do; this only keeps the rail from offering what it would
  // refuse. Absent from an account cached before it was stored, until the next
  // `loadMe` fills it in.
  permissions?: number
  // How many people the member follows, when last asked.
  followingCount?: number
  // And how many follow them.
  followersCount?: number
}

let cachedId: string | null = localStorage.getItem(ID_KEY)
let cachedAccount: MeAccount | null = readCachedAccount()

function readCachedAccount(): MeAccount | null {
  const raw = localStorage.getItem(ACCOUNT_KEY)
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw) as Partial<MeAccount>
    return parsed.id && parsed.acct
      ? {
          id: parsed.id,
          acct: parsed.acct,
          defaultVisibility: isStatusVisibility(parsed.defaultVisibility)
            ? parsed.defaultVisibility
            : 'public',
          defaultSensitive: parsed.defaultSensitive === true,
          protected: parsed.protected === true,
          // A record cached before these were stored still has to parse; the
          // next `loadMe` fills them in.
          displayName: parsed.displayName ?? parsed.acct,
          avatar: parsed.avatar ?? '',
          avatarStatic: parsed.avatarStatic,
          emojis: Array.isArray(parsed.emojis) ? parsed.emojis : [],
          permissions: parsed.permissions,
          followingCount: parsed.followingCount,
          followersCount: parsed.followersCount,
        }
      : null
  } catch {
    return null
  }
}

function isStatusVisibility(
  value: unknown,
): value is mastodon.v1.StatusVisibility {
  return (
    value === 'public' ||
    value === 'unlisted' ||
    value === 'private' ||
    value === 'direct'
  )
}

export function getMeId(): string | null {
  return cachedId
}

export function getMeAccount(): MeAccount | null {
  return cachedAccount
}

export function getDefaultVisibility(): mastodon.v1.StatusVisibility {
  return cachedAccount?.defaultVisibility ?? 'public'
}

/** Whether `me` protects their posts: eunha's `source[protected]`. */
export function isProtected(me: { source: object }): boolean {
  return (me.source as { protected?: unknown }).protected === true
}

// `verify_credentials`, asked for by every page's navigation and by the
// composer; see lib/shared-request.ts.
const meRequest = sharedRequest<Awaited<ReturnType<typeof getCurrentAccount>>>(30_000)

// Sent when the signed-in account is not as it was last shown: a new name or
// picture, say. Whatever draws it draws it again.
export const ME_CHANGED = 'eunha:me-changed'

function asMeAccount(me: Awaited<ReturnType<typeof getCurrentAccount>>): MeAccount {
  return {
    id: me.id,
    acct: me.acct,
    defaultVisibility: me.source.privacy ?? 'public',
    defaultSensitive: me.source.sensitive ?? false,
    protected: isProtected(me),
    displayName: me.displayName || me.username,
    avatar: me.avatar,
    avatarStatic: me.avatarStatic,
    emojis: me.emojis,
    // masto.js does not model `role` on the credential account.
    permissions: Number(
      (me as unknown as { role?: { permissions?: string } }).role?.permissions ?? 0,
    ),
    followingCount: me.followingCount,
    followersCount: me.followersCount,
  }
}

/** The signed-in account, as `verify_credentials` last said. `fresh` asks
 *  the server again, after a change to the account. */
export async function loadMe(token: string, fresh = false): Promise<MeAccount | null> {
  try {
    const me = await meRequest.get(token, () => getCurrentAccount(token), fresh)
    if (getToken() !== token) return null
    cachedId = me.id
    const before = JSON.stringify(cachedAccount)
    cachedAccount = asMeAccount(me)
    const now = JSON.stringify(cachedAccount)
    localStorage.setItem(ID_KEY, me.id)
    localStorage.setItem(ACCOUNT_KEY, now)
    updateSavedAccount(token, cachedAccount)
    if (now !== before) window.dispatchEvent(new Event(ME_CHANGED))
    return cachedAccount
  } catch (e) {
    // A token the server refuses is one it will keep refusing.
    if (e instanceof MastoHttpError && e.statusCode === 401) forgetToken(token)
    // Otherwise ignore: controls just won't render until known.
    return cachedAccount
  }
}

let othersAskedAt = -Infinity

/**
 * Asks for the switcher's other accounts, for a name or a picture changed
 * elsewhere, at most once a minute. One that cannot be had stays as it was.
 */
export function refreshOtherAccounts(): void {
  if (Date.now() - othersAskedAt < 60_000) return
  othersAskedAt = Date.now()
  const active = getActiveAccountId()
  for (const { account, token } of getSavedAccounts()) {
    if (account.id === active) continue
    getCurrentAccount(token)
      .then((me) => updateSavedAccount(token, asMeAccount(me)))
      .catch(() => {})
  }
}

export function clearMe(): void {
  meRequest.clear()
  cachedId = null
  cachedAccount = null
  localStorage.removeItem(ID_KEY)
  localStorage.removeItem(ACCOUNT_KEY)
}
