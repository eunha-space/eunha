import { getCachedInstance } from '../api.ts'
import type { mastodon } from '../masto.ts'

/**
 * `@acct`, as a handle is shown, and what every handle on a page is: an
 * account's `acct` is its username alone where it is of this server and
 * `user@domain` where it is not, so a local account shows no domain and a
 * remote one always shows its own (`remote-handles`). Where one is drawn
 * rather than put in a sentence or a label, use `<Handle>`, which wraps it
 * instead of letting it be cut short.
 */
export function handle(acct: string | null | undefined): string {
  return `@${acct ?? ''}`
}

/**
 * `user@domain`, a local account's too: what someone types on another server
 * to find them. It is for a handle that leaves the page, as the profile's copy
 * button takes it, and for saying what a local account's domain is; not for
 * showing one. Until the instance has loaded, the page's own host stands in
 * for its domain, which `web_domain` can make another one.
 */
export function fullAcct(acct: string): string {
  return acct.includes('@') ? acct : `${acct}@${getCachedInstance()?.domain ?? window.location.host}`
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
