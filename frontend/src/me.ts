// Caches the signed-in account so UI can synchronously render current-user
// affordances without a request per component mount.
import { MastoHttpError } from 'masto'
import { forgetToken, getToken } from './auth.ts'
import { getCurrentAccount } from './api.ts'
import { sharedRequest } from './lib/shared-request.ts'
import type { mastodon } from './masto.ts'
import type { QuotePolicy } from './api.ts'

const ID_KEY = 'eunha:me-id'
const ACCOUNT_KEY = 'eunha:me-account'

export interface MeAccount {
  id: string
  acct: string
  defaultVisibility: mastodon.v1.StatusVisibility
  defaultSensitive?: boolean
  // Who may quote a new post unless the composer says otherwise: the
  // account's `source[quote_policy]`, Mastodon's `default_quote_policy`.
  defaultQuotePolicy?: QuotePolicy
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
          defaultQuotePolicy: isQuotePolicy(parsed.defaultQuotePolicy)
            ? parsed.defaultQuotePolicy
            : undefined,
          // A record cached before these were stored still has to parse; the
          // next `loadMe` fills them in.
          displayName: parsed.displayName ?? parsed.acct,
          avatar: parsed.avatar ?? '',
          avatarStatic: parsed.avatarStatic,
          emojis: Array.isArray(parsed.emojis) ? parsed.emojis : [],
          permissions: parsed.permissions,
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

function isQuotePolicy(value: unknown): value is QuotePolicy {
  return value === 'public' || value === 'followers' || value === 'nobody'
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

export function getDefaultQuotePolicy(): QuotePolicy {
  return cachedAccount?.defaultQuotePolicy ?? 'public'
}

// `verify_credentials`, asked for by every page's navigation and by the
// composer; see lib/shared-request.ts.
const meRequest = sharedRequest<Awaited<ReturnType<typeof getCurrentAccount>>>(30_000)

/** The signed-in account, as `verify_credentials` last said. `fresh` asks
 *  the server again, after a change to the account. */
export async function loadMe(token: string, fresh = false): Promise<MeAccount | null> {
  try {
    const me = await meRequest.get(token, () => getCurrentAccount(token), fresh)
    if (getToken() !== token) return null
    cachedId = me.id
    cachedAccount = {
      id: me.id,
      acct: me.acct,
      defaultVisibility: me.source.privacy ?? 'public',
      defaultSensitive: me.source.sensitive ?? false,
      protected: isProtected(me),
      // masto files `quote_policy` under the account rather than its source.
      defaultQuotePolicy: (() => {
        const policy = (me.source as unknown as { quotePolicy?: unknown }).quotePolicy
        return isQuotePolicy(policy) ? policy : 'public'
      })(),
      displayName: me.displayName || me.username,
      avatar: me.avatar,
      avatarStatic: me.avatarStatic,
      emojis: me.emojis,
      // masto.js does not model `role` on the credential account.
      permissions: Number(
        (me as unknown as { role?: { permissions?: string } }).role?.permissions ?? 0,
      ),
    }
    localStorage.setItem(ID_KEY, me.id)
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify(cachedAccount))
    return cachedAccount
  } catch (e) {
    // A token the server refuses is one it will keep refusing.
    if (e instanceof MastoHttpError && e.statusCode === 401) forgetToken(token)
    // Otherwise ignore: controls just won't render until known.
    return cachedAccount
  }
}

export function clearMe(): void {
  meRequest.clear()
  cachedId = null
  cachedAccount = null
  localStorage.removeItem(ID_KEY)
  localStorage.removeItem(ACCOUNT_KEY)
}
