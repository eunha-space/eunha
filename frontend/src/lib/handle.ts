import { getCachedInstance } from '../api.ts'
import type { mastodon } from '../masto.ts'

/**
 * An account's `acct` with its domain, a local account's too: `alice` reads
 * as `alice@community.example`. A handle is how someone is found from another
 * server, and the short form hid which server that was, so eunha shows every
 * handle in full outside the sidebars and moderation notifications
 * (`full-handles`). Until the instance has loaded, the page's own host stands
 * in for its domain.
 */
export function fullAcct(acct: string): string
export function fullAcct(acct: string | null | undefined): string | undefined
export function fullAcct(acct: string | null | undefined): string | undefined {
  if (!acct) return acct ?? undefined
  return acct.includes('@') ? acct : `${acct}@${getCachedInstance()?.domain ?? window.location.host}`
}

/** `@user@domain`, as a handle is shown. */
export function handle(acct: string | null | undefined): string {
  return `@${fullAcct(acct) ?? ''}`
}

/** A remote account's profile on its own server, named by the host that
 *  serves it, which may not be the handle's domain; null for a local one. */
export function originalPage(account: mastodon.v1.Account): { href: string; host: string } | null {
  if (!account.acct.includes('@') || !account.url) return null
  try {
    const url = new URL(account.url)
    return /^https?:$/.test(url.protocol) ? { href: url.href, host: url.host } : null
  } catch {
    return null
  }
}
