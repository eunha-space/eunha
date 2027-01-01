// Mastodon C2S API calls, backed by masto.js. The same API is consumed by
// third-party mobile apps; this frontend is just one client.
import { joins } from './lib/notification-groups.ts'
import { restClient, type mastodon } from './masto.ts'
import { t } from '@/i18n.tsx'
import { sharedRequest } from '@/lib/shared-request.ts'
import { camelize } from '@/lib/camelize.ts'
import { setAccountHidden, setRepostsHidden } from '@/lib/hidden-accounts.ts'
import { ApiError, responseError } from './eunha-api.ts'
import type { BackgroundOptions } from './lib/site-background.ts'

const INSTANCE_KEY = 'eunha:instance'

// The instance as this browser last had it, for the pages to be drawn as they
// will be from the start: its name and icon, the timelines' tabs, the ways in.
// Every page asks for it anew all the same.
let cachedInstance = readInstance()
let loadedInstance: mastodon.v2.Instance | null = null

function readInstance(): mastodon.v2.Instance | null {
  try {
    const kept = JSON.parse(localStorage.getItem(INSTANCE_KEY) ?? 'null') as mastodon.v2.Instance | null
    return kept?.registrations && kept.configuration ? kept : null
  } catch {
    return null
  }
}

/** The instance as last known, maybe from an earlier visit: for what is drawn,
 *  which changes with the answer. */
export function getCachedInstance(): mastodon.v2.Instance | null {
  return cachedInstance
}

/** The instance as this page has loaded it, for what is decided once. */
export function getLoadedInstance(): mastodon.v2.Instance | null {
  return loadedInstance
}

// Asked for by every page's navigation; see lib/shared-request.ts.
const instanceRequest = sharedRequest<mastodon.v2.Instance>(60_000)

export async function getInstance(fresh = false): Promise<mastodon.v2.Instance> {
  const instance = await instanceRequest.get(
    '',
    () => restClient().v2.instance.fetch(),
    fresh,
  )
  if (instance !== loadedInstance) {
    loadedInstance = cachedInstance = instance
    try {
      localStorage.setItem(INSTANCE_KEY, JSON.stringify(instance))
    } catch {
      // Storage is full or refused: the next visit waits for the answer.
    }
  }
  return instance
}

/**
 * Whether the instance runs in limited federation mode, federating only with
 * the domains on its allow list: eunha's `configuration.limited_federation`,
 * which masto neither types nor leaves in snake case. Reads the cached
 * instance unless given one.
 */
export function limitedFederation(instance: mastodon.v2.Instance | null = cachedInstance): boolean {
  const configuration = instance?.configuration as { limitedFederation?: boolean } | undefined
  return configuration?.limitedFederation === true
}

// The instance's own policy documents. masto types neither, and both are plain
// public GETs, so they are fetched directly. `content` is HTML the server
// rendered from Markdown with HTML escaped (Mastodon's Redcarpet settings).

/** `REST::TermsOfServiceSerializer`. */
export interface TermsOfService {
  /** `YYYY-MM-DD`. */
  effective_date: string
  effective: boolean
  content: string
  succeeded_by: string | null
}

/** `REST::PrivacyPolicySerializer`. */
export interface PrivacyPolicy {
  updated_at: string
  content: string
}

/**
 * The current terms, or with `date` the version effective then; `null` when
 * there are none (the server answers 404).
 */
export async function getTermsOfService(date?: string): Promise<TermsOfService | null> {
  const path = date
    ? `/api/v1/instance/terms_of_service/${encodeURIComponent(date)}`
    : '/api/v1/instance/terms_of_service'
  const res = await fetch(`${window.location.origin}${path}`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(t({ id: 'eunha.api.get_failed', defaultMessage: 'GET {path} failed: {status}' }, { path, status: res.status }))
  return (await res.json()) as TermsOfService
}

export async function getPrivacyPolicy(): Promise<PrivacyPolicy> {
  const res = await fetch(`${window.location.origin}/api/v1/instance/privacy_policy`)
  if (!res.ok) throw new Error(t({ id: 'eunha.api.get_api_v1_instance_privacy_policy', defaultMessage: 'GET /api/v1/instance/privacy_policy failed: {status}' }, { status: res.status }))
  return (await res.json()) as PrivacyPolicy
}

// The terms of service interstitial: terms a notification flagged this user to
// be shown, until they open the terms page (eunha's stand-in for the page
// Mastodon's web app renders; the `terms-of-service-interstitial-api`
// divergence).
const INTERSTITIAL = '/api/eunha/v1/terms_of_service/interstitial'
const interstitialRequest = sharedRequest<TermsOfService | null>(0, 'terms')

export const getTermsOfServiceInterstitial = (token: string) =>
  interstitialRequest.get(token, () => fetchInterstitial(token))

async function fetchInterstitial(token: string): Promise<TermsOfService | null> {
  const res = await fetch(`${window.location.origin}${INTERSTITIAL}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw await responseError(res)
  const body = (await res.json()) as { terms_of_service: TermsOfService | null }
  return body.terms_of_service
}

export async function dismissTermsOfServiceInterstitial(token: string): Promise<void> {
  await fetch(`${window.location.origin}${INTERSTITIAL}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  })
  interstitialRequest.clear()
}

export async function getHomeTimeline(
  token: string,
  maxId?: string,
): Promise<mastodon.v1.Status[]> {
  // `with_above` is eunha's own, so masto's types do not know it: replies
  // come with the posts drawn above them (`lib/posts-above.ts`).
  const params = { limit: maxId ? 40 : 20, maxId, withAbove: true }
  // The paginator is awaitable and resolves to the first page.
  return restClient(token).v1.timelines.home.list(params)
}

// masto declares `QuoteApprovalPolicy` twice: the entity's — public,
// followers, following, unsupported_policy — and the create parameter's, which
// drops the last two and adds `nobody`. `mastodon.v1.QuoteApprovalPolicy`
// resolves to the entity one, so naming it here would be the wrong union by a
// value that matters. This is the create parameter's set, spelled out.
export type QuotePolicy = 'public' | 'followers' | 'nobody'

export function postStatus(
  token: string,
  params: {
    status: string
    visibility?: mastodon.v1.StatusVisibility
    inReplyToId?: string
    quotedStatusId?: string
    mediaIds?: string[]
    spoilerText?: string
    sensitive?: boolean
    language?: string
    poll?: { options: string[]; expiresIn: number; multiple: boolean }
    quoteApprovalPolicy?: QuotePolicy
    // The ids of the accounts to mention; a handle of anyone else in the text
    // is only text. Without it, everyone the text names is mentioned.
    onlyMention?: string[]
    // What a direct message, which has to say it, renames its group chat to for
    // everyone in it.
    chatName?: string
  },
): Promise<mastodon.v1.Status> {
  const { mediaIds, poll, ...post } = params
  const statuses = restClient(token).v1.statuses
  return mediaIds?.length ? statuses.create({ ...post, mediaIds }) : statuses.create({ ...post, poll })
}

/** `POST /api/v1/statuses` with `scheduled_at`: the post is kept, to be
 *  published at that time, which must be at least five minutes away. */
export function scheduleStatus(
  token: string,
  params: Parameters<typeof postStatus>[1],
  scheduledAt: string,
): Promise<mastodon.v1.ScheduledStatus> {
  const { mediaIds, poll, ...post } = params
  const statuses = restClient(token).v1.statuses
  const created = mediaIds?.length
    ? statuses.create({ ...post, mediaIds, scheduledAt })
    : statuses.create({ ...post, poll, scheduledAt })
  return (created as unknown as Promise<mastodon.v1.ScheduledStatus>).then(scheduledChanged)
}

/** Fired when a post is scheduled or a scheduled one cancelled, so the
 *  rail's Scheduled posts button asks again whether there are any. */
export const SCHEDULED_CHANGED = 'eunha:scheduled-changed'

function scheduledChanged<T>(value: T): T {
  window.dispatchEvent(new Event(SCHEDULED_CHANGED))
  return value
}

/** Whether any post is waiting to be published, for the rail. */
export async function hasScheduledStatuses(token: string): Promise<boolean> {
  const scheduled = await restClient(token).v1.scheduledStatuses.list({ limit: 1 })
  return scheduled.length > 0
}

export function listScheduledStatuses(token: string) {
  return restClient(token).v1.scheduledStatuses.list({ limit: 40 })
}

export function rescheduleStatus(token: string, id: string, scheduledAt: string) {
  return restClient(token).v1.scheduledStatuses.$select(id).update({ scheduledAt })
}

export function cancelScheduledStatus(token: string, id: string) {
  return restClient(token).v1.scheduledStatuses.$select(id).remove().then(scheduledChanged)
}

// Leave out what there is no value for: masto.js sends an upload as form data,
// where an `undefined` description arrives as the word "undefined". The caption
// is saved afterwards, by `updateMediaDescription`.
/**
 * Uploads a file, telling how much of it has gone (0 to 1), which `fetch`, and
 * so masto.js, cannot. Answers once the server has processed it, as masto.js
 * does.
 */
export async function uploadMedia(
  file: File,
  token: string,
  { onProgress, signal }: { onProgress?: (sent: number) => void; signal?: AbortSignal } = {},
): Promise<mastodon.v1.MediaAttachment> {
  const uploaded = await new Promise<mastodon.v1.MediaAttachment>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `${window.location.origin}/api/v2/media`)
    request.setRequestHeader('Authorization', `Bearer ${token}`) // i18n-ignore
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total) onProgress?.(event.loaded / event.total)
    }
    request.onload = () => {
      let body: unknown = null
      try {
        body = JSON.parse(request.responseText)
      } catch {
        // A proxy's own page; its status says enough.
      }
      if (request.status >= 200 && request.status < 300 && body) {
        resolve(camelize(body) as mastodon.v1.MediaAttachment)
        return
      }
      const said = (body as { error?: unknown } | null)?.error
      // Without the server's words, as for one that did not answer.
      reject(typeof said === 'string' ? new ApiError(request.status, said) : new TypeError(request.statusText))
    }
    // What `fetch` fails with for no connection.
    request.onerror = () => reject(new TypeError('Failed to upload')) // i18n-ignore
    request.onabort = () => reject(new DOMException('Aborted', 'AbortError')) // i18n-ignore
    signal?.addEventListener('abort', () => request.abort(), { once: true })
    const form = new FormData()
    form.append('file', file)
    request.send(form)
  })
  let media = uploaded
  // A video has no address until the server has made it ready.
  while (!media.url) {
    await new Promise((resolve) => window.setTimeout(resolve, 1000))
    signal?.throwIfAborted()
    media = await restClient(token).v1.media.$select(media.id).fetch()
  }
  return media
}

export function updateMediaDescription(
  id: string,
  description: string,
  token: string,
): Promise<mastodon.v1.MediaAttachment> {
  return restClient(token).v1.media.$select(id).update({ description })
}

// Status interactions. Each returns the updated status; the caller normalizes
// reblog wrappers (a boost response wraps the original in `.reblog`).
export function setFavourite(token: string, id: string, on: boolean) {
  const s = restClient(token).v1.statuses.$select(id)
  return on ? s.favourite() : s.unfavourite()
}

export function setReblog(token: string, id: string, on: boolean) {
  const s = restClient(token).v1.statuses.$select(id)
  return on ? s.reblog() : s.unreblog()
}

export function setBookmark(token: string, id: string, on: boolean) {
  const s = restClient(token).v1.statuses.$select(id)
  return on ? s.bookmark() : s.unbookmark()
}

// Mutes the whole conversation a post is in: nothing said in it notifies the
// member again.
export function setConversationMute(token: string, id: string, on: boolean) {
  const s = restClient(token).v1.statuses.$select(id)
  return on ? s.mute() : s.unmute()
}

/** What `GET /api/v1/preferences` says about posting: the language a post is
 *  in, and whether the member's own posts are on their home timeline. */
export async function getPostingPreferences(token: string) {
  const preferences = await restClient(token).v1.preferences.fetch()
  return {
    language: preferences['posting:default:language'],
    // masto.js does not model it.
    ownPostsAtHome: (preferences as unknown as Record<string, unknown>)['displaying:own:posts'] !== false,
  }
}

export async function getDefaultPostLanguage(token: string) {
  return (await getPostingPreferences(token)).language
}

/** Protects the account, or stops: eunha's `source[protected]`. */
export function setProtected(token: string, on: boolean) {
  return restClient(token).v1.accounts.updateCredentials({
    // masto.js does not model it.
    source: { protected: on } as { language?: string },
  })
}

export function getCurrentAccount(token: string): Promise<mastodon.v1.AccountCredentials> {
  return restClient(token).v1.accounts.verifyCredentials()
}

/** Mastodon `UserRole::FLAGS`, the two an invite page turns on. */
const INVITE_USERS = 1 << 16
const MANAGE_INVITES = 1 << 11

export interface InvitePermissions {
  /** May create invites of their own. */
  canInvite: boolean
  /** May hand invites out to other members, and revoke anyone's. */
  canGrant: boolean
}

/**
 * What the signed-in account may do with invites.
 *
 * `verify_credentials` carries the role's *computed* permissions — the account's
 * own role unioned with the everyone role's, which is where `invite_users` sits
 * by default — so this reads the same set the server authorizes against. An
 * instance that would rather hand invites out itself clears that bit, and
 * `canInvite` turns false for everyone but its staff.
 */
export async function getInvitePermissions(
  token: string,
): Promise<InvitePermissions> {
  const me = await getCurrentAccount(token)
  // masto.js does not model `role` on the credential account.
  const { role } = me as unknown as { role?: { permissions?: string } }
  const permissions = Number(role?.permissions ?? 0)
  return {
    canInvite: (permissions & INVITE_USERS) !== 0,
    canGrant: (permissions & MANAGE_INVITES) !== 0,
  }
}

export function updateAccountImages(
  token: string,
  params: { avatar?: File; header?: File },
): Promise<mastodon.v1.AccountCredentials> {
  return restClient(token).v1.accounts.updateCredentials(params)
}

export function updateAccountProfile(
  token: string,
  params: {
    displayName?: string
    note?: string
    fieldsAttributes?: { name: string; value: string }[]
  },
): Promise<mastodon.v1.AccountCredentials> {
  return restClient(token).v1.accounts.updateCredentials(params)
}

export async function getFeaturedTags(
  token: string,
): Promise<mastodon.v1.FeaturedTag[]> {
  return restClient(token).v1.featuredTags.list()
}

export async function getFeaturedTagSuggestions(
  token: string,
): Promise<mastodon.v1.Tag[]> {
  return restClient(token).v1.featuredTags.suggestions.list()
}

export function createFeaturedTag(
  token: string,
  name: string,
): Promise<mastodon.v1.FeaturedTag> {
  return restClient(token).v1.featuredTags.create({ name })
}

export function deleteFeaturedTag(token: string, id: string): Promise<void> {
  return restClient(token).v1.featuredTags.$select(id).remove()
}

export function deleteProfileAvatar(token: string): Promise<mastodon.v1.Account> {
  return restClient(token).v1.profile.avatar.remove()
}

export function deleteProfileHeader(token: string): Promise<mastodon.v1.Account> {
  return restClient(token).v1.profile.header.remove()
}

export function lookupAccount(
  acct: string,
  token?: string,
): Promise<mastodon.v1.Account> {
  return restClient(token).v1.accounts.lookup({ acct })
}

export function getAccounts(ids: string[], token: string): Promise<mastodon.v1.Account[]> {
  return restClient(token).v1.accounts.fetch({ id: ids })
}

// What a profile's tabs ask for: the Posts and Replies tabs' filters and
// featured hashtag (`tagged`), or the media tab's `onlyMedia`.
export interface AccountStatusesFilter {
  excludeReplies?: boolean
  /** Eunha's own: leaves out posts that open with a mention of someone else. */
  excludeLeadingMentions?: boolean
  excludeReblogs?: boolean
  onlyMedia?: boolean
  tagged?: string
}

/**
 * A page of an account's posts. For a remote account, eunha also says when it
 * is reading posts from the account's own server (`refresh`), and the id below
 * which posts may still be missing here (`completeTo`).
 */
export async function getAccountStatuses(
  id: string,
  token?: string,
  maxId?: string,
  filter: AccountStatusesFilter = {},
): Promise<{ statuses: mastodon.v1.Status[]; refresh: AsyncRefreshHeader | null; completeTo: string | null }> {
  const params = new URLSearchParams({ limit: '40' })
  if (maxId) params.set('max_id', maxId)
  if (filter.excludeReplies !== undefined) params.set('exclude_replies', String(filter.excludeReplies))
  if (filter.excludeLeadingMentions) params.set('exclude_leading_mentions', 'true')
  if (filter.excludeReblogs !== undefined) params.set('exclude_reblogs', String(filter.excludeReblogs))
  if (filter.onlyMedia !== undefined) params.set('only_media', String(filter.onlyMedia))
  if (filter.tagged) params.set('tagged', filter.tagged)
  const res = await fetch(`${window.location.origin}/api/v1/accounts/${encodeURIComponent(id)}/statuses?${params}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw await responseError(res)
  return {
    statuses: camelize(await res.json()) as mastodon.v1.Status[],
    refresh: token ? parseAsyncRefresh(res.headers.get('Mastodon-Async-Refresh')) : null,
    completeTo: res.headers.get('Eunha-Posts-Complete-To'),
  }
}

// The hashtags an account features, which its activity tab offers as filters.
export async function getAccountFeaturedTags(
  id: string,
  token?: string,
): Promise<mastodon.v1.FeaturedTag[]> {
  return restClient(token).v1.accounts.$select(id).featuredTags.list()
}

// The accounts an account endorses: the featured tab's "Profiles".
export async function getEndorsements(
  id: string,
  token?: string,
): Promise<mastodon.v1.Account[]> {
  return restClient(token).v1.accounts.$select(id).endorsements.list({ limit: 40 })
}

// A collection as `GET /api/v1/accounts/:id/collections` lists it.
export interface AccountCollection {
  id: string
  name: string
  description: string | null
  discoverable: boolean
  item_count: number
}

// An account's collections: the discoverable ones, or all of them to their
// owner. masto.js has no binding for collections yet.
export async function getAccountCollections(
  id: string,
  token?: string,
): Promise<AccountCollection[]> {
  const res = await fetch(`${window.location.origin}/api/v1/accounts/${id}/collections`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) return []
  const body = (await res.json()) as { collections?: AccountCollection[] }
  return body.collections ?? []
}

// Report an account, optionally naming posts of theirs and the rules they
// break. `rule_ids` only means something with the `violation` category, and
// `forward_to_domains` only for a remote account: the servers, beyond the
// account's own, whose posts the report names and that should hear of it too.
export function fileReport(
  token: string,
  params: {
    accountId: string
    statusIds?: string[]
    comment?: string
    forward?: boolean
    forwardToDomains?: string[]
    category?: mastodon.v1.ReportCategory
    ruleIds?: string[]
  },
): Promise<mastodon.v1.Report> {
  return restClient(token).v1.reports.create(params)
}

export interface InstanceRule {
  id: string
  text: string
  hint?: string
}

export interface HostingProvider {
  name: string
  url: string | null
}

// Who hosts the instance, when its configuration credits anyone: eunha's own
// addition to what `/api/v2/instance` says. Public.
export async function getHostingProvider(): Promise<HostingProvider | null> {
  return (await getInstanceExtras())?.hosting_provider ?? null
}

// The picture every page is drawn over, if the instance's administrators
// uploaded one, and how to draw it: eunha's own, as Misskey's instance
// background.
export async function getSiteBackground(): Promise<{ url: string; options: BackgroundOptions | null } | null> {
  const found = await getInstanceExtras()
  return found?.background ? { url: found.background, options: found.background_options ?? null } : null
}

// Whether administrators may add and enable relays, which the instance's
// configuration can turn off: eunha's own.
export async function relaysAllowed(): Promise<boolean> {
  return (await getInstanceExtras())?.relays !== false
}

let extras: Promise<{
  hosting_provider?: HostingProvider | null
  background?: string | null
  background_options?: BackgroundOptions
  relays?: boolean
} | null> | null = null

// `/api/eunha/v1/instance`, asked once a page load.
function getInstanceExtras() {
  extras ??= fetch(`${window.location.origin}/api/eunha/v1/instance`)
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => {
      extras = null
      return null
    })
  return extras
}

// The server's rules. Public, and empty on a server that has written none —
// which is how the report flow knows to leave the rule step out.
export async function getInstanceRules(): Promise<InstanceRule[]> {
  const res = await fetch(`${window.location.origin}/api/v1/instance/rules`)
  if (!res.ok) return []
  const body: unknown = await res.json()
  return Array.isArray(body) ? (body as InstanceRule[]) : []
}

/**
 * `REST::TranslationSerializer`. masto's `Translation` type predates most of
 * these fields, so this is fetched directly.
 */
export interface StatusTranslation {
  content: string
  spoiler_text: string
  detected_source_language: string | null
  language: string
  provider: string | null
  poll: { id: string; options: { title: string }[] } | null
  media_attachments: { id: string; description: string }[]
}

/**
 * Which languages each source language translates into, with `und` for a
 * post whose language is unknown; `{}` when the server translates nothing.
 */
export type TranslationLanguages = Record<string, string[]>

let translationLanguages: Promise<TranslationLanguages | null> | null = null

// Asked once per page load, as Mastodon's web client asks once at start-up,
// and only when `configuration.translation.enabled` says there is anything
// to ask about. `null` when the server did not answer.
export function getTranslationLanguages(): Promise<TranslationLanguages | null> {
  translationLanguages ??= (async () => {
    try {
      const instance = await getInstance()
      if (!instance.configuration.translation.enabled) return {}
      const res = await fetch(
        `${window.location.origin}/api/v1/instance/translation_languages`,
      )
      return res.ok ? ((await res.json()) as TranslationLanguages) : null
    } catch {
      return null
    }
  })()
  return translationLanguages
}

export function translateStatus(id: string, token: string, lang: string): Promise<StatusTranslation> {
  return translate(`/api/v1/statuses/${id}/translate`, token, lang)
}

/** An account's bio and fields, every one in its place; Eunha's own. */
export interface ProfileTranslation
  extends Pick<StatusTranslation, 'content' | 'detected_source_language' | 'language' | 'provider'> {
  fields: { name: string; value: string }[]
}

/** An account as it is now, with the language its profile is in. */
export function getAccount(id: string, token: string): Promise<mastodon.v1.Account> {
  return restClient(token).v1.accounts.$select(id).fetch()
}

export function translateProfile(id: string, token: string, lang: string): Promise<ProfileTranslation> {
  return translate(`/api/eunha/v1/accounts/${id}/translate`, token, lang)
}

/** Nobody has had this translated, and the reader may not; `url` says who may. */
export class TranslationRestricted extends Error {
  readonly url: string | null
  constructor(message: string, url: string | null) {
    super(message)
    this.url = url
  }
}

async function translate<T>(path: string, token: string, lang: string): Promise<T> {
  const res = await fetch(
    `${window.location.origin}${path}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ lang }),
    },
  )
  const body: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : t({ id: 'eunha.api.translation_failed', defaultMessage: 'Translation failed ({status})' }, { status: res.status })
    const { code, notice, url } = (body ?? {}) as { code?: string; notice?: string | null; url?: string | null }
    if (code === 'translation_restricted') {
      throw new TranslationRestricted(
        notice ||
          t({ id: 'eunha.api.translation_restricted', defaultMessage: 'Nobody has translated this yet, and only some members can.' }),
        url && /^https?:\/\//i.test(url) ? url : null,
      )
    }
    throw new Error(message)
  }
  return body as T
}

// An account's pinned posts. eunha also serves `/api/v1/accounts/:id/pins`, but
// `?pinned=true` is the form Mastodon documents and masto types, and the one
// every other client already asks for. It returns all of them at once — pins
// cap at five — so there is nothing to paginate.
export async function getPinnedStatuses(
  id: string,
  token?: string,
  tagged?: string,
): Promise<mastodon.v1.Status[]> {
  return restClient(token).v1.accounts.$select(id).statuses.list({ pinned: true, tagged })
}

// Pinning is capped at five by the server, and it refuses a boost or someone
// else's post — the caller surfaces what it says rather than guessing here.
export function setPin(id: string, token: string, on: boolean) {
  const s = restClient(token).v1.statuses.$select(id)
  return on ? s.pin() : s.unpin()
}

export function getStatus(id: string, token?: string): Promise<mastodon.v1.Status> {
  return restClient(token).v1.statuses.$select(id).fetch()
}

// Several statuses at once (`GET /api/v1/statuses?id[]=…`), at most 20, as
// the server allows. Those the reader may not see are left out.
/** Posts by id, a reply with the posts drawn above it in Home. */
export function getStatusesWithAbove(ids: string[], token?: string): Promise<mastodon.v1.Status[]> {
  const params = { id: ids, withAbove: true }
  return restClient(token).v1.statuses.fetch(params)
}

/**
 * A post's thread, with the refresh the server answers with while it fetches
 * the thread's missing posts from other servers.
 */
export async function getStatusContextWithRefresh(
  id: string,
  token?: string,
): Promise<{ context: mastodon.v1.Context; refresh: AsyncRefreshHeader | null }> {
  const res = await fetch(`${window.location.origin}/api/v1/statuses/${encodeURIComponent(id)}/context`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw await responseError(res)
  return {
    context: camelize(await res.json()) as mastodon.v1.Context,
    refresh: token ? parseAsyncRefresh(res.headers.get('Mastodon-Async-Refresh')) : null,
  }
}

export function deleteStatus(id: string, token: string): Promise<mastodon.v1.Status> {
  return restClient(token).v1.statuses.$select(id).remove()
}

// Every known version of a status, oldest first, with the current one appended
// by the server. Unlike the other lists here this one does not paginate — the
// handler returns the whole history in one response and emits no `Link` header
// — so awaiting the paginator for its first (and only) page is the whole call.
export async function getStatusHistory(
  id: string,
  token?: string,
): Promise<mastodon.v1.StatusEdit[]> {
  return restClient(token).v1.statuses.$select(id).history.list()
}

export function getStatusSource(
  id: string,
  token: string,
): Promise<mastodon.v1.StatusSource> {
  return restClient(token).v1.statuses.$select(id).source.fetch()
}

// An edit says what the post now is, whole: attachments left out of `mediaIds`
// are taken off it, media left without `sensitive` is no longer hidden, and a
// poll neither sent nor kept (`keepPoll`, Eunha's) is deleted with its votes.
export function updateStatus(
  id: string,
  params: { status: string; spoilerText?: string; mediaIds: string[]; sensitive: boolean; keepPoll: boolean; onlyMention?: string[] },
  token: string,
): Promise<mastodon.v1.Status> {
  return restClient(token).v1.statuses.$select(id).update(params)
}

export function setAccountNote(id: string, token: string, comment: string) {
  return restClient(token).v1.accounts.$select(id).note.create({ comment })
}

export async function getRelationship(
  id: string,
  token: string,
): Promise<mastodon.v1.Relationship | undefined> {
  const rels = await restClient(token).v1.accounts.relationships.fetch({ id: [id] })
  return rels[0]
}

/** The accounts the reader follows that follow this one, all of them. The
 *  server leaves out those of an account that hides its follows. */
export async function getFamiliarFollowers(
  id: string,
  token: string,
): Promise<mastodon.v1.Account[]> {
  // masto types the parameters as a bare array, which it would send without
  // the `id[]` the endpoint reads.
  const params = { id: [id] } as unknown as readonly string[]
  const [found] = await restClient(token).v1.accounts.familiarFollowers.fetch(params)
  return found?.accounts ?? []
}

// Several accounts' relationships in one request, for a list that offers to
// follow each of them.
export function getRelationships(
  ids: string[],
  token: string,
): Promise<mastodon.v1.Relationship[]> {
  return restClient(token).v1.accounts.relationships.fetch({ id: ids })
}

export function setFollow(
  id: string,
  token: string,
  on: boolean,
  params?: { reblogs?: boolean | null },
) {
  const a = restClient(token).v1.accounts.$select(id)
  return (on ? a.follow(params) : a.unfollow(params)).then((relationship) => {
    // Takes its reposts off the timelines already on screen, or puts them back.
    setRepostsHidden(relationship.id, relationship.following && !relationship.showingReblogs)
    return relationship
  })
}

export function setMute(
  id: string,
  token: string,
  on: boolean,
  params?: { notifications?: boolean; duration?: number },
) {
  const a = restClient(token).v1.accounts.$select(id)
  return (on ? a.mute(params) : a.unmute()).then(noteHidden)
}

/** Ends an account's follow of the member, and tells its server so. */
export function removeFromFollowers(id: string, token: string): Promise<void> {
  return restClient(token).v1.accounts.$select(id).removeFromFollowers()
}

// Blocking severs follows in both directions and drops pending requests, which
// unblocking does not put back — the confirmation before this says so.
export function setBlock(id: string, token: string, on: boolean) {
  const a = restClient(token).v1.accounts.$select(id)
  return (on ? a.block() : a.unblock()).then(noteHidden)
}

// Takes the account's posts off the timelines already on screen, or puts them
// back.
function noteHidden(relationship: mastodon.v1.Relationship) {
  setAccountHidden(relationship.id, relationship.muting || relationship.blocking)
  return relationship
}

// Blocks and mutes paginate by the id of the block or mute row rather than by
// the account they return — the same reason `getFavouritedBy` hands back a
// paginator. See `useInfinitePaginator`.
export function getBlocks(token: string): mastodon.Paginator<mastodon.v1.Account[]> {
  return restClient(token).v1.blocks.list()
}

export function getMutes(token: string): mastodon.Paginator<mastodon.v1.Account[]> {
  return restClient(token).v1.mutes.list()
}

/**
 * A page of the posts the member has bookmarked, or of those they have liked,
 * the latest first. Both are ordered, and paged, by when that was done rather
 * than by the post, so a page comes with where the next one starts.
 */
export function getSavedPosts(kind: 'bookmarks' | 'favourites', token: string, maxId?: string) {
  return cursorPage<mastodon.v1.Status>(`/api/v1/${kind}`, token, { maxId, limit: maxId ? 40 : 20 })
}

// Trends paginate by `offset` rather than by a cursor, and the server only
// emits a `next` link while a page came back full — so these walk the paginator
// too, and it stops on its own at the first short page.
export function getTrendingStatuses(
  token?: string,
): mastodon.Paginator<mastodon.v1.Status[]> {
  return restClient(token).v1.trends.statuses.list()
}

export function getTrendingTags(token?: string): mastodon.Paginator<mastodon.v1.Tag[]> {
  return restClient(token).v1.trends.tags.list()
}

export function getTrendingLinks(
  token?: string,
): mastodon.Paginator<mastodon.v1.TrendLink[]> {
  return restClient(token).v1.trends.links.list()
}

/** People of the local directory with a post of their own to read, the most
 *  recently active first. Those who never posted, or have only replied to and
 *  mentioned others, have nothing to follow them for; `hasPosts`, a parameter
 *  of eunha's, has the server leave them out as its suggestions do. */
export async function getPeopleHere(token: string): Promise<mastodon.v1.Account[]> {
  const params = { local: true, order: 'active' as const, limit: 20, hasPosts: true }
  return restClient(token).v1.directory.list(params)
}

// The newest of them, for the local timeline to introduce.
export async function getNewPeopleHere(token: string): Promise<mastodon.v1.Account[]> {
  const params = { local: true, order: 'new' as const, limit: 20, hasPosts: true }
  return restClient(token).v1.directory.list(params)
}

// Who to follow, as Mastodon's Explore asks for them: one page of up to 40,
// each with the reasons it is suggested. `/api/v2/suggestions` does not
// paginate, so there is nothing to scroll for.
export async function getSuggestions(token: string): Promise<mastodon.v1.Suggestion[]> {
  return restClient(token).v2.suggestions.list({ limit: 40 })
}

// "Don't show again": the account is left out of this member's suggestions.
// masto types the call as taking a body it has no use for, so it is asked for
// directly.
export async function dismissSuggestion(id: string, token: string): Promise<void> {
  const res = await fetch(`${window.location.origin}/api/v1/suggestions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new Error(t({ id: 'eunha.api.request_failed', defaultMessage: 'Request failed ({status})' }, { status: res.status }))
}

// This server's posts, or only other servers': the federated feed leaves out
// local posts, which the local feed already shows. Neither has the posts of
// people the reader follows or their own, which Following shows.
export async function getPublicTimeline(
  scope: 'local' | 'remote',
  token?: string,
  maxId?: string,
): Promise<mastodon.v1.Status[]> {
  return restClient(token).v1.timelines.public.list({
    ...(scope === 'local' ? { local: true } : { remote: true }),
    ...(token ? { excludeFollowing: true } : {}),
    limit: maxId ? 40 : 20,
    maxId,
  })
}

// A page of a list whose `Link` header alone says where the next one starts,
// as `next`: the ids that page it are not always those of what it holds.
async function cursorPage<T>(
  path: string,
  token: string,
  { accountIds = [], maxId, limit }: { accountIds?: string[]; maxId?: string; limit?: number },
): Promise<{ items: T[]; next: string | null }> {
  const params = new URLSearchParams(accountIds.map((id) => ['account_ids[]', id]))
  if (maxId) params.set('max_id', maxId)
  if (limit) params.set('limit', String(limit))
  const res = await fetch(`${window.location.origin}${path}?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw await responseError(res)
  const next = /[?&]max_id=(\d+)[^>]*>; rel="next"/.exec(res.headers.get('Link') ?? '')
  return { items: camelize(await res.json()) as T[], next: next?.[1] ?? null }
}

/**
 * A chat as it is told of when it changes: a conversation, and whom the chat is
 * with, which is what tells one from another. That is everyone but the reader,
 * or the reader alone for their notes to themself. `accounts` leaves out one
 * whose account has been removed since.
 */
export type ChatChange = mastodon.v1.Conversation & { accountIds: string[] }

/** A chat in the list, with the name its people gave it, if it is a group's. */
export type Chat = ChatChange & { name: string | null }

/**
 * The reader's chats, newest first, a page at a time. A chat is every direct
 * message between the same people, whichever threads they are in:
 * `/api/eunha/v1/chats`, where Mastodon's conversations are one for each
 * thread.
 */
export async function* getChats(token: string): AsyncGenerator<Chat[]> {
  let maxId: string | null = null
  do {
    const page: { items: Chat[]; next: string | null } =
      await cursorPage('/api/eunha/v1/chats', token, { maxId: maxId ?? undefined })
    if (page.items.length === 0) return
    yield page.items
    maxId = page.next
  } while (maxId)
}

/** The chat the reader has with exactly `accountIds`, or `null`. */
export async function findChatWith(
  token: string,
  accountIds: string[],
): Promise<Chat | null> {
  // Without anyone to look for, the list would answer with its newest chat.
  if (accountIds.length === 0) return null
  const { items } = await cursorPage<Chat>('/api/eunha/v1/chats', token, { accountIds, limit: 1 })
  return items[0] ?? null
}

/** The longest name a group chat takes. */
export const CHAT_NAME_LENGTH = 50

/** What the reader calls a group chat, if anything, and whether only they do. */
export type ChatName = { name: string | null; own: boolean }

async function chatName(token: string, accountIds: string[], init?: RequestInit): Promise<ChatName> {
  const params = new URLSearchParams(accountIds.map((id) => ['account_ids[]', id]))
  const res = await fetch(`${window.location.origin}/api/eunha/v1/chats/name${init ? '' : `?${params}`}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  })
  if (!res.ok) throw await responseError(res)
  return res.json()
}

/** What the reader calls the group chat with `accountIds`. */
export const getChatName = (token: string, accountIds: string[]) => chatName(token, accountIds)

/**
 * Names that chat for the reader, and for everyone in it if they go on to send
 * its first message; `''` goes back to the name it has for everyone. A message
 * with `chatName` (`postStatus`) renames it for everyone after that.
 */
export const setChatName = (token: string, accountIds: string[], name: string) =>
  chatName(token, accountIds, { method: 'PUT', body: JSON.stringify({ account_ids: accountIds, name }) })

/**
 * The messages of the chat with exactly `accountIds`, who may include the
 * reader, newest first; `next` is the `maxId` of the page before, if any.
 */
export function getChatMessages(token: string, accountIds: string[], maxId?: string) {
  return cursorPage<mastodon.v1.Status>('/api/eunha/v1/chats/messages', token, { accountIds, maxId })
}

/** Fired when a chat is read, so the Messages badge asks again. */
export const CONVERSATIONS_CHANGED = 'eunha:conversations-changed'

/** How many chats are unread, for the Messages badge. */
export async function getUnreadChatCount(token: string): Promise<number> {
  const res = await fetch(`${window.location.origin}/api/eunha/v1/chats/unread_count`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw await responseError(res)
  const { count } = (await res.json()) as { count: number }
  return count
}

async function changeChat(token: string, accountIds: string[], path: string, method: string) {
  const params = new URLSearchParams(accountIds.map((id) => ['account_ids[]', id]))
  const res = await fetch(`${window.location.origin}/api/eunha/v1/chats${path}?${params}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw await responseError(res)
  window.dispatchEvent(new Event(CONVERSATIONS_CHANGED))
}

/** Marks the chat with `accountIds` read. */
export const markChatRead = (token: string, accountIds: string[]) =>
  changeChat(token, accountIds, '/read', 'POST')

/** Takes the chat with `accountIds` off the reader's list. Its messages are not deleted. */
export const deleteChat = (token: string, accountIds: string[]) =>
  changeChat(token, accountIds, '', 'DELETE')

export async function getNotifications(
  token: string,
  maxId?: string,
  types?: readonly mastodon.v1.NotificationType[],
  limit = 40,
): Promise<mastodon.v1.Notification[]> {
  // Direct messages have Messages, and its badge, to themselves
  // (`notifications-exclude-visibilities` in the divergences).
  return restClient(token).v1.notifications.list({
    limit,
    maxId,
    types,
    excludeVisibilities: ['direct'],
  } as Parameters<ReturnType<typeof restClient>['v1']['notifications']['list']>[0])
}

export function getNotification(id: string, token: string): Promise<mastodon.v1.Notification> {
  return restClient(token).v1.notifications.$select(id).fetch()
}

/**
 * Who a group of notifications is from (`groupNotifications`), newest first
 * and each once, by the group's newest notification. All of them, where the
 * entry it is drawn as has only those of the pages loaded so far.
 */
export async function* getNotificationGroupAccounts(
  newest: mastodon.v1.Notification,
  token: string,
): AsyncGenerator<mastodon.v1.Account[], void> {
  const seen = new Set([newest.account.id])
  let page = [newest.account]
  let maxId = newest.id
  while (joins(newest, newest) === true) {
    const older = await getNotifications(token, maxId, [newest.type], 80)
    let past = older.length === 0
    for (const n of older) {
      const joined = joins(newest, n)
      if (joined === 'past') {
        past = true
        break
      }
      if (!joined || seen.has(n.account.id)) continue
      seen.add(n.account.id)
      page.push(n.account)
    }
    if (past) break
    // A page with nobody new in it is not the end: others liked other posts.
    if (page.length) yield page
    page = []
    maxId = older[older.length - 1].id
  }
  if (page.length) yield page
}

// How many notifications have arrived since the reader last marked the
// timeline. The server caps the count, so this is "how many, up to a point"
// rather than a total — which is all a badge needs.
export async function getNotificationsUnreadCount(token: string): Promise<number> {
  const { count } = await restClient(token).v1.notifications.unreadCount.fetch({
    excludeVisibilities: ['direct'],
  } as Parameters<ReturnType<typeof restClient>['v1']['notifications']['unreadCount']['fetch']>[0])
  return count
}

// Sent when the unread notification count may have changed: the marker moved,
// or a notification streamed in (`NotificationsStream`). The badges ask again.
export const NOTIFICATIONS_CHANGED = 'eunha:notifications-changed'

/** The id of the last notification read, as the server counts from; null when none was. */
export async function getNotificationsReadPosition(token: string): Promise<string | null> {
  const markers = await restClient(token).v1.markers.fetch({ timeline: ['notifications'] })
  return markers.notifications?.lastReadId ?? null
}

// Marking the notification timeline read is what makes the badge clear. Without
// it the count is measured from a marker nobody ever moves, so it only grows.
export async function markNotificationsRead(token: string, lastReadId: string) {
  const marker = await restClient(token).v1.markers.create({ notifications: { lastReadId } })
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED))
  return marker
}

export function votePoll(
  pollId: string,
  choices: number[],
  token: string,
): Promise<mastodon.v1.Poll> {
  return restClient(token).v1.polls.$select(pollId).votes.create({ choices })
}

// A search asks the instance's discovery providers (FASP) only when it is the
// one that starts the refresh for its query, and a request naming a refresh
// (`Mastodon-Async-Refresh-Id`) starts none. A search sent beside the account
// search for the same query carries this, so the account search is the one
// that asks, whichever of them arrives first.
const BESIDE_ACCOUNT_SEARCH = { 'Mastodon-Async-Refresh-Id': 'none' }

/** How many of each kind a search brings, unless told otherwise. */
export const SEARCH_PAGE = 20

export async function search(
  q: string,
  token?: string,
  options: {
    type?: 'accounts' | 'hashtags' | 'statuses'
    resolve?: boolean
    besideAccountSearch?: boolean
    limit?: number
    /** Where a page of people or hashtags starts; a member's to ask for. */
    offset?: number
    /** Only posts older than this one. */
    maxId?: string
    /** Only posts by this account. */
    accountId?: string
  } = {},
): Promise<mastodon.v2.Search> {
  // Remote accounts and posts are resolved only for authenticated searches.
  const resolve = !!token && (options.resolve ?? true)
  const headers = options.besideAccountSearch ? BESIDE_ACCOUNT_SEARCH : undefined
  const { type, limit = SEARCH_PAGE, offset, maxId, accountId } = options
  return restClient(token, headers).v2.search.list({ q, resolve, type, limit, offset, maxId, accountId })
}

/** A `Mastodon-Async-Refresh` header: what to ask about, and how soon. */
export interface AsyncRefreshHeader {
  id: string
  retry: number
}

function parseAsyncRefresh(header: string | null): AsyncRefreshHeader | null {
  const id = header?.match(/id="([^"]+)"/)?.[1]
  const retry = header?.match(/retry=(\d+)/)?.[1]
  return id ? { id, retry: retry ? Number(retry) : 3 } : null
}

/**
 * `GET /api/v2/search` for accounts or posts on this server, with the refresh it
 * answers with when the instance's discovery providers are asked too. What
 * they name that this server did not know is fetched meanwhile; a search
 * naming the refresh (`refreshId`) finds it without asking again.
 */
export async function searchWithRefresh(
  type: 'accounts' | 'statuses',
  q: string,
  token: string,
  refreshId?: string,
): Promise<{ result: mastodon.v2.Search; refresh: AsyncRefreshHeader | null }> {
  const params = new URLSearchParams({ q, type, resolve: 'false', limit: String(SEARCH_PAGE) })
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  // Sent beside the account search, a search for posts may ask only the
  // providers that search posts, which eunha takes `posts` to mean.
  const id = refreshId ?? (type === 'statuses' ? 'posts' : undefined)
  if (id) headers['Mastodon-Async-Refresh-Id'] = id
  const res = await fetch(`${window.location.origin}/api/v2/search?${params}`, { headers })
  if (!res.ok) throw await responseError(res)
  return {
    result: camelize(await res.json()) as mastodon.v2.Search,
    refresh: parseAsyncRefresh(res.headers.get('Mastodon-Async-Refresh')),
  }
}

/** `GET /api/v1_alpha/async_refreshes/:id`. */
export async function getAsyncRefresh(
  id: string,
  token: string,
): Promise<{ status: 'running' | 'finished'; resultCount: number | null }> {
  const res = await fetch(`${window.location.origin}/api/v1_alpha/async_refreshes/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw await responseError(res)
  const { async_refresh } = (await res.json()) as {
    async_refresh: { status: 'running' | 'finished'; result_count: number | null }
  }
  return { status: async_refresh.status, resultCount: async_refresh.result_count }
}

export function getFollowedTags(token: string): mastodon.Paginator<mastodon.v1.Tag[]> {
  return restClient(token).v1.followedTags.list({ limit: 40 })
}

export function getTag(name: string, token: string) {
  return restClient(token).v1.tags.$select(name).fetch()
}

export function setTagFollow(name: string, token: string, following: boolean) {
  const tag = restClient(token).v1.tags.$select(name)
  return following ? tag.follow() : tag.unfollow()
}

export async function getTagTimeline(
  name: string,
  token?: string,
  maxId?: string,
): Promise<mastodon.v1.Status[]> {
  return restClient(token).v1.timelines.tag.$select(name).list({ limit: 40, maxId })
}

export async function searchAccounts(
  q: string,
  token: string,
  limit = 6,
  // Whether to look a whole handle up on its own server. As one types, no:
  // the accounts already known here answer at once.
  resolve = false,
): Promise<mastodon.v1.Account[]> {
  return restClient(token).v1.accounts.search.list({ q, limit, resolve })
}

export function getFollowRequests(
  token: string,
): mastodon.Paginator<mastodon.v1.Account[]> {
  return restClient(token).v1.followRequests.list({ limit: 40 })
}

/** Fired when a follow request arrives or is answered, so the profile's
 *  Follow requests button asks again whether any are waiting. */
export const FOLLOW_REQUESTS_CHANGED = 'eunha:follow-requests-changed'

function followRequestsChanged<T>(value: T): T {
  window.dispatchEvent(new Event(FOLLOW_REQUESTS_CHANGED))
  return value
}

export function authorizeFollowRequest(
  id: string,
  token: string,
): Promise<mastodon.v1.Relationship> {
  return restClient(token).v1.followRequests.$select(id).authorize().then(followRequestsChanged)
}

export function rejectFollowRequest(
  id: string,
  token: string,
): Promise<mastodon.v1.Relationship> {
  return restClient(token).v1.followRequests.$select(id).reject().then(followRequestsChanged)
}

export function getFollowers(
  id: string,
  token?: string,
): mastodon.Paginator<mastodon.v1.Account[]> {
  return restClient(token).v1.accounts.$select(id).followers.list({ limit: 40 })
}

export function getFollowing(
  id: string,
  token?: string,
): mastodon.Paginator<mastodon.v1.Account[]> {
  return restClient(token).v1.accounts.$select(id).following.list({ limit: 40 })
}

// Who favourited / boosted a status. Unlike the account lists above, these
// paginate by favourite id and reblog id — cursors the client never sees, since
// they belong to rows the response body doesn't carry. The cursor lives only in
// the response's `Link` header, so these hand back masto's paginator (which
// follows that header) instead of a page, and callers walk it with
// `useInfinitePaginator` rather than `useInfiniteFeed`.
export function getFavouritedBy(
  id: string,
  token?: string,
): mastodon.Paginator<mastodon.v1.Account[]> {
  return restClient(token).v1.statuses.$select(id).favouritedBy.list()
}

export function getRebloggedBy(
  id: string,
  token?: string,
): mastodon.Paginator<mastodon.v1.Account[]> {
  return restClient(token).v1.statuses.$select(id).rebloggedBy.list()
}

// The server's own custom emoji, for the composer's picker and suggestions:
// Mastodon's `CustomEmoji.listed`, so only those shown in the picker.
export async function getCustomEmojis(): Promise<mastodon.v1.CustomEmoji[]> {
  return restClient().v1.customEmojis.list()
}

// Announcements, as Mastodon's home column shows them.
export async function getAnnouncements(token: string): Promise<mastodon.v1.Announcement[]> {
  return restClient(token).v1.announcements.list()
}

export function dismissAnnouncement(token: string, id: string): Promise<void> {
  return restClient(token).v1.announcements.$select(id).dismiss()
}

export function setAnnouncementReaction(
  token: string,
  id: string,
  name: string,
  on: boolean,
): Promise<void> {
  const reaction = restClient(token).v1.announcements.$select(id).reactions.$select(name)
  return on ? reaction.update() : reaction.remove()
}
