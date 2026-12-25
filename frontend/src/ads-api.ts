// The web client's ads (`/api/eunha/v1/ads`) and their administration
// (`/api/eunha/v1/admin/ads`). Mastodon has no ads; only this client draws
// them, so apps and other servers never see one.
import { getToken } from './auth.ts'
import { json, request } from './admin-api.ts'

export type AdTimeline = 'home' | 'local' | 'public'

/** An ad as the timelines draw it. */
export interface Ad {
  id: string
  /** Who it is for, beside the label. */
  advertiser: string
  /** The link's host. */
  domain: string
  text: string
  link: { url: string; title: string; description: string }
  image: { url: string; blurhash: string | null; description: string } | null
  /** Times one browser shows it a day. */
  daily_per_member: number
}

/** A timeline's ads, and where they go between its posts. */
export interface AdPlacement {
  first_after: number
  every: number
  ads: Ad[]
}

function headers(): HeadersInit {
  const token = getToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export async function getAds(timeline: AdTimeline, language: string): Promise<AdPlacement> {
  const params = new URLSearchParams({ timeline, language })
  const none: AdPlacement = { first_after: 0, every: 0, ads: [] }
  const res = await fetch(`${window.location.origin}/api/eunha/v1/ads?${params}`, { headers: headers() })
  if (!res.ok) return none
  // A server too old to know ads, or a proxy's page, answers something else.
  const body: unknown = await res.json().catch(() => null)
  if (typeof body !== 'object' || body === null || !Array.isArray((body as AdPlacement).ads)) return none
  const placement = body as AdPlacement
  return {
    first_after: Number(placement.first_after) || 0,
    every: Number(placement.every) || 0,
    // An ad the card could not draw is left out rather than taking the
    // timeline down with it.
    ads: placement.ads.filter(
      (ad) =>
        typeof ad === 'object' && ad !== null &&
        typeof ad.id === 'string' && typeof ad.advertiser === 'string' &&
        typeof ad.link === 'object' && ad.link !== null && typeof ad.link.url === 'string',
    ),
  }
}

/**
 * Count that an ad was on screen, or that its link was opened. Kept alive
 * past the page, since a click usually leaves it.
 */
export function countAd(id: string, event: 'impressions' | 'clicks'): void {
  void fetch(`${window.location.origin}/api/eunha/v1/ads/${encodeURIComponent(id)}/${event}`, {
    method: 'POST',
    keepalive: true,
  }).catch(() => {})
}

async function signedIn(method: string, path: string): Promise<void> {
  const res = await fetch(`${window.location.origin}${path}`, { method, headers: headers() })
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`)
}

export const hideAd = (id: string) => signedIn('PUT', `/api/eunha/v1/ads/${encodeURIComponent(id)}/hide`)
export const unhideAd = (id: string) => signedIn('DELETE', `/api/eunha/v1/ads/${encodeURIComponent(id)}/hide`)
export const reportAd = (id: string) => signedIn('POST', `/api/eunha/v1/ads/${encodeURIComponent(id)}/report`)

// ── administration ─────────────────────────────────────────────────────────

export interface AdSettings {
  enabled: boolean
  first_after: number
  every: number
  exempt_role_ids: string[]
}

export type AdStatus = 'running' | 'paused' | 'scheduled' | 'ended' | 'finished'

export interface AdminAd extends Ad {
  timelines: AdTimeline[]
  language: string | null
  signed_out: boolean
  starts_at: string | null
  ends_at: string | null
  max_impressions: number | null
  paused: boolean
  status: AdStatus
  /** The last 30 days, and every time it was shown. */
  totals: { shown: number; clicked: number; hidden: number; reported: number; shown_ever: number }
  created_at: string
  updated_at: string
}

export interface AdParams {
  advertiser: string
  text: string
  link_url: string
  link_title: string
  link_description: string
  image_description: string
  timelines: AdTimeline[]
  /** Empty for any language. */
  language: string
  signed_out: boolean
  /** ISO times; empty for none. */
  starts_at: string
  ends_at: string
  daily_per_member: number
  /** Empty for no limit. */
  max_impressions: string
}

export function listAdminAds(token: string) {
  return json<{ settings: AdSettings; ads: AdminAd[] }>(token, 'GET', '/api/eunha/v1/admin/ads')
}

export function getAdminAd(token: string, id: string) {
  return json<AdminAd>(token, 'GET', `/api/eunha/v1/admin/ads/${encodeURIComponent(id)}`)
}

export function updateAdSettings(token: string, settings: Partial<AdSettings>) {
  return json<AdSettings>(token, 'PUT', '/api/eunha/v1/admin/ads/settings', settings)
}

export function createAd(token: string, params: AdParams) {
  return json<AdminAd>(token, 'POST', '/api/eunha/v1/admin/ads', params)
}

export function updateAd(token: string, id: string, params: AdParams) {
  return json<AdminAd>(token, 'PUT', `/api/eunha/v1/admin/ads/${encodeURIComponent(id)}`, params)
}

export function setAdPaused(token: string, id: string, paused: boolean) {
  return json<AdminAd>(token, 'POST', `/api/eunha/v1/admin/ads/${encodeURIComponent(id)}/${paused ? 'pause' : 'resume'}`)
}

export async function deleteAd(token: string, id: string) {
  await request(token, 'DELETE', `/api/eunha/v1/admin/ads/${encodeURIComponent(id)}`)
}

export function setAdImage(token: string, id: string, file: File) {
  const form = new FormData()
  form.append('image', file)
  return json<AdminAd>(token, 'PUT', `/api/eunha/v1/admin/ads/${encodeURIComponent(id)}/image`, form)
}

export function removeAdImage(token: string, id: string) {
  return json<AdminAd>(token, 'DELETE', `/api/eunha/v1/admin/ads/${encodeURIComponent(id)}/image`)
}
