// The web client's ads (`/api/eunha/v1/ads`) and their administration
// (`/api/eunha/v1/admin/ads`). Mastodon has no ads; only this client draws
// them, so apps and other servers never see one.
import { getToken } from './auth.ts'
import { json, request } from './admin-api.ts'

/** Between a timeline's posts, or in the right sidebar. */
export type AdPlacement = 'timeline' | 'sidebar'

export type AdTimeline = 'home' | 'local' | 'public'

/** An ad as a timeline or the sidebar draws it. */
export interface Ad {
  id: string
  /** `sidebar` in a timeline too, for one standing in where there is no sidebar. */
  placement: AdPlacement
  /** Who it is for, beside the label. */
  advertiser: string
  /** The link's host. */
  domain: string
  text: string
  link: { url: string; title: string; description: string }
  image: { url: string; blurhash: string | null; description: string } | null
  /** Times one browser shows it a day; null for no limit, as only a sidebar ad may have. */
  daily_per_member: number | null
  /** False for one its menu does not offer to hide. */
  hideable: boolean
}

/** A timeline's ads, and where they go between its posts. */
export interface TimelineAdsAnswer {
  first_after: number
  every: number
  ads: Ad[]
}

function headers(): HeadersInit {
  const token = getToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function getAds(params: Record<string, string>): Promise<TimelineAdsAnswer> {
  const none: TimelineAdsAnswer = { first_after: 0, every: 0, ads: [] }
  const res = await fetch(`${window.location.origin}/api/eunha/v1/ads?${new URLSearchParams(params)}`, { headers: headers() })
  if (!res.ok) return none
  // A server too old to know ads, or a proxy's page, answers something else.
  const body: unknown = await res.json().catch(() => null)
  if (typeof body !== 'object' || body === null || !Array.isArray((body as TimelineAdsAnswer).ads)) return none
  const placement = body as TimelineAdsAnswer
  return {
    first_after: Number(placement.first_after) || 0,
    every: Number(placement.every) || 0,
    // An ad the card could not draw is left out rather than taking what is
    // around it down with it.
    ads: placement.ads.filter(
      (ad) =>
        typeof ad === 'object' && ad !== null &&
        typeof ad.id === 'string' && typeof ad.advertiser === 'string' &&
        typeof ad.link === 'object' && ad.link !== null && typeof ad.link.url === 'string',
    ),
  }
}

/** The ads that go between a timeline's posts, `sidebar` being whether the
 *  right sidebar is beside it: without one, some sidebar ads go there too. */
export const getTimelineAds = (timeline: AdTimeline, language: string, sidebar: boolean): Promise<TimelineAdsAnswer> =>
  getAds({ placement: 'timeline', timeline, language, sidebar: String(sidebar) })

/** The ads the right sidebar shows, one at a time. */
export const getSidebarAds = async (language: string): Promise<Ad[]> =>
  (await getAds({ placement: 'sidebar', language })).ads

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

async function signedIn(method: string, path: string, body?: object): Promise<void> {
  const res = await fetch(`${window.location.origin}${path}`, {
    method,
    headers: body ? { ...headers(), 'Content-Type': 'application/json' } : headers(),
    body: body && JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`)
}

export const hideAd = (id: string) => signedIn('PUT', `/api/eunha/v1/ads/${encodeURIComponent(id)}/hide`)
export const unhideAd = (id: string) => signedIn('DELETE', `/api/eunha/v1/ads/${encodeURIComponent(id)}/hide`)

export type AdReportCategory = 'misleading' | 'inappropriate' | 'legal' | 'other'

/** Tell the staff what is wrong with an ad. Again, it changes what was said. */
export const reportAd = (id: string, report: { category: AdReportCategory; comment: string }) =>
  signedIn('POST', `/api/eunha/v1/ads/${encodeURIComponent(id)}/report`, report)

// ── administration ─────────────────────────────────────────────────────────

export interface AdSettings {
  timeline_enabled: boolean
  timeline_first_after: number
  timeline_every: number
  sidebar_enabled: boolean
  exempt_role_ids: string[]
}

export type AdStatus = 'running' | 'paused' | 'scheduled' | 'ended' | 'finished'

export interface AdminAd extends Ad {
  /** Whether a sidebar ad also goes in timelines where there is no sidebar. */
  in_timelines: boolean
  /** Empty for a sidebar ad. */
  timelines: AdTimeline[]
  language: string | null
  signed_out: boolean
  starts_at: string | null
  ends_at: string | null
  max_impressions: number | null
  paused: boolean
  status: AdStatus
  /** The last 30 days, and every time it was shown. */
  totals: { shown: number; clicked: number; hidden: number; reported: number; shown_ever: number; /** Not resolved yet. */ open_reports: number }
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
  placement: AdPlacement
  /** Empty for a sidebar ad. */
  timelines: AdTimeline[]
  /** Empty for any language. */
  language: string
  signed_out: boolean
  /** ISO times; empty for none. */
  starts_at: string
  ends_at: string
  /** Empty for no limit, as only a sidebar ad may have. */
  daily_per_member: number | ''
  /** Empty for no limit. */
  max_impressions: string
  hideable: boolean
  /** For a sidebar ad alone. */
  in_timelines: boolean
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

/** A member's report of an ad. */
export interface AdReport {
  id: string
  ad: { id: string; advertiser: string }
  account: { id: string; acct: string }
  category: AdReportCategory
  comment: string
  created_at: string
  action_taken_at: string | null
  action_taken_by: { id: string; acct: string } | null
}

/** The open reports, or the resolved ones, newest first. */
export async function* listAdReports(token: string, params: { resolved: boolean; adId?: string }): AsyncIterable<AdReport[]> {
  for (let maxId: string | undefined; ; ) {
    const query = new URLSearchParams({ resolved: String(params.resolved) })
    if (params.adId) query.set('ad_id', params.adId)
    if (maxId) query.set('max_id', maxId)
    const page = await json<AdReport[]>(token, 'GET', `/api/eunha/v1/admin/ads/reports?${query}`)
    if (maxId && !page.length) return
    yield page
    if (!page.length) return
    maxId = page.at(-1)!.id
  }
}

export async function setAdReportResolved(token: string, id: string, resolved: boolean) {
  await request(token, 'POST', `/api/eunha/v1/admin/ads/reports/${encodeURIComponent(id)}/${resolved ? 'resolve' : 'reopen'}`)
}
