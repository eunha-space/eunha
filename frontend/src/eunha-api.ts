import { t } from '@/i18n.tsx'
import { getToken } from './auth.ts'
import type { mastodon } from './masto.ts'
import { camelize } from '@/lib/camelize.ts'
// eunha-specific APIs with no Mastodon C2S equivalent. Mastodon has no
// invite-tree endpoint nor a REST API for invite CRUD, so these are served by
// eunha's own routes and called with a plain fetch (masto.js only models the
// C2S surface).

// Carries the HTTP status so callers can tell "you typed the wrong password"
// (401) from "something broke", which the message alone doesn't say.
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** For a `429`, when the server takes requests again (`Date.now()`'s ms). */
    public retryAt?: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** The error a response that is not `ok` stands for, in the server's words. Its
 *  message is empty when a proxy answered instead: HTTP/2 has no status text. */
export async function responseError(res: Response): Promise<ApiError> {
  const reset = res.status === 429 ? Date.parse(res.headers.get('X-RateLimit-Reset') ?? '') : NaN
  const said = await res.json().then(
    (body: { error?: unknown } | null) => body?.error,
    () => undefined,
  )
  return new ApiError(
    res.status,
    typeof said === 'string' && said ? said : res.statusText,
    Number.isNaN(reset) ? undefined : reset,
  )
}

async function eunhaFetch(
  path: string,
  token: string,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(`${window.location.origin}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!res.ok) {
    throw new ApiError(res.status, `${path} failed: ${res.status}`)
  }
  return res
}

/**
 * One place in the invite tree. A `member` is named; a `former_member` (an
 * inviter no longer a member) or `hidden_member` (a member who hides their
 * network) is an anonymous place that keeps the branch below it together.
 */
export interface InviteTreeMember {
  id: string
  kind: 'member' | 'former_member' | 'hidden_member'
  parent_id: string | null
  username?: string
  acct?: string
  display_name?: string
  avatar?: string
  avatar_static?: string
  joined_at?: string
  root_reason?: 'no_recorded_inviter' | 'lineage_unavailable'
}

export interface InviteTree {
  /** Parents before children; otherwise in joining order. */
  members: InviteTreeMember[]
  /** Local members on the instance, whichever view was asked for. */
  total: number
}

export interface InviteNode extends InviteTreeMember {
  children: InviteNode[]
}

/** Nest a flat tree, iteratively, keeping the server's order. */
export function nestInviteTree(members: InviteTreeMember[]): InviteNode[] {
  const nodes = new Map<string, InviteNode>()
  const roots: InviteNode[] = []
  for (const member of members) {
    const node: InviteNode = { ...member, children: [] }
    nodes.set(member.id, node)
    const parent = member.parent_id ? nodes.get(member.parent_id) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

/**
 * `scope: 'branch'` is the viewer's line up to a root and everyone below
 * them. The browser revalidates with the tree's ETag, so an unchanged tree
 * costs a 304.
 */
export async function getInviteTree(
  token: string,
  scope: 'branch' | 'all' = 'all',
): Promise<InviteTree> {
  const res = await eunhaFetch(
    `/api/eunha/v1/invite_tree${scope === 'branch' ? '?scope=branch' : ''}`,
    token,
  )
  return res.json() as Promise<InviteTree>
}

// ── Invites ────────────────────────────────────────────────────────────────
// Served by eunha's /api/v1/invites (a non-standard extension: Mastodon exposes
// invite CRUD only through its web UI, never the REST API).

export const INVITES_CHANGED = 'eunha:invites-changed'

export interface Invite {
  id: string
  code: string
  expired: boolean
  valid_for_use: boolean
  url: string
  max_uses: number | null
  uses: number
  expires_at: string | null
  autofollow: boolean
  comment: string | null
  created_at: string
  bypass_approval: boolean
  grant: { id: string; created_at: string; granted_by: string | null } | null
  /** Who signed up with it: members by name unless they hide their network. */
  joined: {
    accounts: { id: string; acct: string }[]
    hidden: number
    /** Sign-ups still awaiting confirmation or approval. */
    pending: number
  }
}

export interface CreateInviteParams {
  max_uses?: number
  /** Seconds until expiry; omit for never. */
  expires_in?: number
  autofollow?: boolean
  comment?: string
}

export async function getInvites(token: string): Promise<Invite[]> {
  const res = await eunhaFetch('/api/v1/invites', token)
  return res.json() as Promise<Invite[]>
}

export async function createInvite(
  token: string,
  params: CreateInviteParams,
): Promise<Invite> {
  const res = await eunhaFetch('/api/v1/invites', token, {
    method: 'POST',
    body: JSON.stringify(params),
  })
  const invite = await res.json() as Invite
  window.dispatchEvent(new Event(INVITES_CHANGED))
  return invite
}

export type GrantInvitesParams = (
  | { /** Whose account to mint them into. */ account_id: string; all?: never }
  | { /** Every eligible local member; must be said explicitly. */ all: true; account_id?: never }
) & {
  count: number
  /** Uses per code; 1 by default. */
  max_uses?: number
  /** Seconds until expiry; omit for never. */
  expires_in?: number
}

/** One staff handout, as `GET /api/eunha/v1/invite_grants` lists it. */
export interface InviteGrantSummary {
  id: string
  created_at: string
  granted_by: string | null
  revoked_at: string | null
  revoked_by: string | null
  expires_at: string | null
  /** The member's handle when the grant went to one member. */
  recipient: string | null
  recipients: number
  links: number
  uses: number
  available: number
}

export async function getInviteGrants(
  token: string,
  maxId?: string,
): Promise<InviteGrantSummary[]> {
  const query = maxId ? `?max_id=${encodeURIComponent(maxId)}` : ''
  const res = await eunhaFetch(`/api/eunha/v1/invite_grants${query}`, token)
  return res.json()
}

/** Expire a handout's links that can still be used; every row stays. */
export async function revokeInviteGrant(token: string, id: string): Promise<{ expired: number }> {
  const res = await eunhaFetch(`/api/eunha/v1/invite_grants/${encodeURIComponent(id)}/revoke`, token, {
    method: 'POST',
    body: '{}',
  })
  window.dispatchEvent(new Event(INVITES_CHANGED))
  return res.json()
}

export async function getGrantRecipients(token: string): Promise<{ id: string; acct: string }[]> {
  const res = await eunhaFetch('/api/eunha/v1/invite_grants/recipients', token)
  return res.json()
}

export interface GrantInvitesResult {
  granted: number
  accounts: number
}

/**
 * Mint invites into other members' accounts (admin only).
 *
 * Under `/api/eunha/` because Mastodon has no such action at all: there an
 * invite is made by whoever hands it out. The codes belong to the member they
 * are minted for, so a signup through one lands under them in the invite tree.
 */
export async function grantInvites(
  token: string,
  params: GrantInvitesParams,
): Promise<GrantInvitesResult> {
  const res = await eunhaFetch('/api/eunha/v1/invite_grants', token, {
    method: 'POST',
    body: JSON.stringify(params),
  })
  const result = await res.json() as GrantInvitesResult
  window.dispatchEvent(new Event(INVITES_CHANGED))
  return result
}

export async function deleteInvite(token: string, id: string): Promise<void> {
  await eunhaFetch(`/api/v1/invites/${id}`, token, { method: 'DELETE' })
  window.dispatchEvent(new Event(INVITES_CHANGED))
}

// ── Account deletion ───────────────────────────────────────────────────────
// Mastodon deletes accounts through a web form (`/settings/delete`) and has no
// REST equivalent, so `DELETE /api/v1/accounts` is eunha's own. It runs the
// same challenge as that form: the current password, or — for accounts with no
// password — the username.

export interface DeleteAccountChallenge {
  password?: string
  username?: string
}

// Suspends the account immediately and purges it in the background. The
// caller's token stops working as soon as this returns.
export async function deleteAccount(
  token: string,
  challenge: DeleteAccountChallenge,
): Promise<void> {
  await eunhaFetch('/api/v1/accounts', token, {
    method: 'DELETE',
    body: JSON.stringify(challenge),
  })
}

// ── Email subscriptions ────────────────────────────────────────────────────
// Mastodon 4.7. Subscribing is `POST /api/v1/accounts/:id/email_subscriptions`,
// which asks for no token; an account's own switch lives on Mastodon's web
// privacy settings page, so eunha serves it at /api/eunha/v1/email_subscriptions.

/** `ValidationErrorFormatter`'s `details`: per attribute, `ERR_*` codes. */
export type ValidationDetails = Record<string, { error: string; description: string }[]>

export class SubscribeError extends Error {
  constructor(
    public status: number,
    message: string,
    public details: ValidationDetails | null,
  ) {
    super(message)
    this.name = 'SubscribeError'
  }
}

/**
 * Subscribe `email` to an account's posts, with the signed-in account's token
 * when there is one, as Mastodon's client sends it: the subscription then
 * keeps that account's language, and otherwise the browser's.
 */
export async function subscribeByEmail(accountId: string, email: string): Promise<void> {
  const token = getToken()
  const res = await fetch(
    `${window.location.origin}/api/v1/accounts/${accountId}/email_subscriptions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ email }),
    },
  )
  if (res.ok) return
  let message = t({ id: 'eunha.api.subscribing_failed', defaultMessage: 'Subscribing failed ({status})' }, { status: res.status })
  let details: ValidationDetails | null = null
  try {
    const body = (await res.json()) as { error?: string; details?: ValidationDetails }
    if (body.error) message = body.error
    details = body.details ?? null
  } catch {
    // A 404 from a feature that is off has no body.
  }
  throw new SubscribeError(res.status, message, details)
}

/** A code that did not confirm a subscription; `locked` when too many wrong ones were typed. */
export class ConfirmCodeError extends Error {
  constructor(public locked: boolean) {
    super(locked ? 'Too many wrong codes' : 'Wrong code') // i18n-ignore: never shown
    this.name = 'ConfirmCodeError'
  }
}

/** Confirm a subscription with the code mailed beside its link. */
export async function confirmEmailSubscription(accountId: string, email: string, code: string): Promise<void> {
  const res = await fetch(
    `${window.location.origin}/api/eunha/v1/accounts/${accountId}/email_subscriptions/confirmation`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code }),
    },
  )
  if (res.ok) return
  let locked = false
  try {
    locked = ((await res.json()) as { locked?: boolean }).locked === true
  } catch {
    // A throttled request has no JSON body.
  }
  throw new ConfirmCodeError(locked)
}

export interface OwnEmailSubscriptions {
  /** The feature is enabled and this account's role may use it. */
  available: boolean
  enabled: boolean
  /** Confirmed subscribers. */
  subscribers: number
}

export async function getOwnEmailSubscriptions(token: string): Promise<OwnEmailSubscriptions> {
  const res = await eunhaFetch('/api/eunha/v1/email_subscriptions', token)
  return res.json() as Promise<OwnEmailSubscriptions>
}

export async function setOwnEmailSubscriptions(
  token: string,
  enabled: boolean,
): Promise<OwnEmailSubscriptions> {
  const res = await eunhaFetch('/api/eunha/v1/email_subscriptions', token, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  })
  return res.json() as Promise<OwnEmailSubscriptions>
}

// ── Data export and import ─────────────────────────────────────────────────
// Mastodon's "Import and export" settings pages, which have no REST API
// upstream; eunha serves them under /api/eunha/v1/ (docs/operating/import-export.md).

export interface Backup {
  id: string
  processed: boolean
  dump_file_size: number | null
  created_at: string
}

export interface ExportSummary {
  storage: number
  statuses: number
  follows: number
  followers: number
  lists: number
  mutes: number
  blocks: number
  domain_blocks: number
  bookmarks: number
  custom_filters: number
  backups: Backup[]
  can_request_backup: boolean
}

export type ImportType =
  | 'following'
  | 'blocking'
  | 'muting'
  | 'domain_blocking'
  | 'bookmarks'
  | 'lists'
  | 'custom_filters'

export interface BulkImport {
  id: string
  type: ImportType
  state: 'unconfirmed' | 'scheduled' | 'in_progress' | 'finished'
  overwrite: boolean
  original_filename: string
  likely_mismatched: boolean
  missing_status: boolean
  total_items: number
  processed_items: number
  imported_items: number
  failure_count: number
  created_at: string
  finished_at: string | null
}

export async function getExportSummary(token: string): Promise<ExportSummary> {
  const res = await eunhaFetch('/api/eunha/v1/exports', token)
  return res.json() as Promise<ExportSummary>
}

/** Fetch a file the API serves as an attachment, and hand it to the browser to save. */
export async function downloadFile(token: string, path: string): Promise<void> {
  const res = await eunhaFetch(path, token)
  const disposition = res.headers.get('content-disposition') ?? ''
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'download'
  const url = URL.createObjectURL(await res.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

export async function requestBackup(token: string): Promise<Backup> {
  const res = await eunhaFetch('/api/eunha/v1/backups', token, { method: 'POST' })
  return res.json() as Promise<Backup>
}

export async function getBackupDownloadUrl(token: string, id: string): Promise<string> {
  const res = await eunhaFetch(`/api/eunha/v1/backups/${id}/download`, token)
  const body = (await res.json()) as { url: string }
  return body.url
}

export async function getRecentImports(token: string): Promise<BulkImport[]> {
  const res = await eunhaFetch('/api/eunha/v1/imports', token)
  return res.json() as Promise<BulkImport[]>
}

/** Upload a file to import; a refusal throws with Mastodon's message. */
export async function uploadImport(
  token: string,
  type: ImportType,
  mode: 'merge' | 'overwrite',
  file: File,
): Promise<BulkImport> {
  const form = new FormData()
  form.append('type', type)
  form.append('mode', mode)
  form.append('data', file)
  const res = await fetch(`${window.location.origin}/api/eunha/v1/imports`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  })
  if (!res.ok) {
    let message = t({ id: 'eunha.api.upload_failed', defaultMessage: 'Upload failed: {status}' }, { status: res.status })
    try {
      message = ((await res.json()) as { error?: string }).error ?? message
    } catch {
      // No JSON body: keep the status.
    }
    throw new ApiError(res.status, message)
  }
  return res.json() as Promise<BulkImport>
}

export async function confirmImport(token: string, id: string): Promise<BulkImport> {
  const res = await eunhaFetch(`/api/eunha/v1/imports/${id}/confirm`, token, {
    method: 'POST',
  })
  return res.json() as Promise<BulkImport>
}

export async function cancelImport(token: string, id: string): Promise<void> {
  await eunhaFetch(`/api/eunha/v1/imports/${id}`, token, { method: 'DELETE' })
}

/**
 * The link preview a post with `text` would get, for the composer: the server
 * picks the link as it does once the post is made, and fetches the card if it
 * has none fresh. `null` when the text gets no card.
 */
export async function getLinkCard(
  token: string,
  text: string,
  signal?: AbortSignal,
): Promise<mastodon.v1.PreviewCard | null> {
  const res = await eunhaFetch('/api/eunha/v1/link_card', token, {
    method: 'POST',
    body: JSON.stringify({ text }),
    signal,
  })
  return camelize(await res.json()) as mastodon.v1.PreviewCard | null
}

/**
 * One of a post's emoji reactions, as eunha carries them under Pleroma's
 * `pleroma.emoji_reactions` (camelized): a Unicode emoji, or a custom emoji's
 * shortcode, `@domain` for another server's, with its image.
 */
export interface EmojiReaction {
  name: string
  count: number
  me: boolean
  url?: string
  staticUrl?: string
}

/** A post's reactions, most first; none when it has none. */
export function reactionsOf(status: mastodon.v1.Status): EmojiReaction[] {
  return (status as { pleroma?: { emojiReactions?: EmojiReaction[] } }).pleroma?.emojiReactions ?? []
}

/** One person's reaction to a direct message, as `EmojiReaction` names the
 *  emoji; `null` for a plain like. */
export interface ReactedBy {
  name: string | null
  url?: string
  staticUrl?: string
  account: mastodon.v1.Account
}

/** Who reacted to a direct message with what, first to last. Only messages
 *  say; other posts are asked about with `getReactionAccounts`. */
export function reactedBy(message: mastodon.v1.Status): ReactedBy[] {
  return (message as { reactedBy?: ReactedBy[] }).reactedBy ?? []
}

/**
 * The language a post is in, `und` when unknown: what the server read off its
 * text where that is not what the post is tagged with, and otherwise the tag.
 */
export function languageOf(status: mastodon.v1.Status): string {
  return (status as { detectedLanguage?: string }).detectedLanguage || status.language || 'und'
}

/** The language an account's profile is in, `und` when the server cannot tell. */
export function profileLanguageOf(account: mastodon.v1.Account): string {
  return (account as { detectedLanguage?: string }).detectedLanguage || 'und'
}

/** A reaction with who made it: `GET /api/v1/pleroma/statuses/:id/reactions`. */
export interface EmojiReactionWithAccounts extends EmojiReaction {
  accounts: mastodon.v1.Account[]
}

/** Who reacted to a post with what, as Pleroma lists it. */
export async function getReactionAccounts(
  statusId: string,
  token?: string,
): Promise<EmojiReactionWithAccounts[]> {
  const path = `/api/v1/pleroma/statuses/${encodeURIComponent(statusId)}/reactions`
  const res = await fetch(`${window.location.origin}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw new ApiError(res.status, `${path} failed: ${res.status}`)
  return camelize(await res.json()) as EmojiReactionWithAccounts[]
}

/**
 * Reacts to a post with `emoji` (a Unicode emoji or one of this server's
 * custom emoji's shortcodes), replacing the reaction or favourite it had, or
 * takes the reaction back. Pleroma's API; the post comes back.
 */
export async function setReaction(
  token: string,
  statusId: string,
  emoji: string,
  on: boolean,
): Promise<mastodon.v1.Status> {
  const res = await eunhaFetch(
    `/api/v1/pleroma/statuses/${encodeURIComponent(statusId)}/reactions/${encodeURIComponent(emoji)}`,
    token,
    { method: on ? 'PUT' : 'DELETE' },
  )
  return camelize(await res.json()) as mastodon.v1.Status
}

/** A post saved to finish later (`/api/eunha/v1/drafts`), kept with the
 *  account rather than in one browser. */
export interface SavedDraft {
  id: string
  text: string
  spoilerText: string | null
  visibility: mastodon.v1.StatusVisibility | null
  sensitive: boolean | null
  poll: { options: string[]; expiresIn: number; multiple: boolean } | null
  scheduledAt: string | null
  // The posts it answers and quotes, which may be gone by now.
  inReplyToId: string | null
  quotedStatusId: string | null
  mediaAttachments: mastodon.v1.MediaAttachment[]
  updatedAt: string
}

export interface DraftParams {
  text: string
  spoilerText?: string
  visibility?: mastodon.v1.StatusVisibility
  sensitive?: boolean
  poll?: { options: string[]; expiresIn: number; multiple: boolean }
  scheduledAt?: string
  inReplyToId?: string
  quotedStatusId?: string
  mediaIds: string[]
}

/** All of the member's drafts, the last saved first. */
export async function listDrafts(token: string): Promise<SavedDraft[]> {
  const res = await eunhaFetch('/api/eunha/v1/drafts', token)
  return camelize(await res.json()) as SavedDraft[]
}

/** Saves a draft: a new one, or over the one with `id`, which is saved as a
 *  new one if it was deleted meanwhile. What it has none of is `null`: left
 *  out, it would stay as it was. */
export async function putDraft(token: string, draft: DraftParams, id?: string): Promise<SavedDraft> {
  const body = JSON.stringify({
    text: draft.text,
    spoiler_text: draft.spoilerText ?? null,
    visibility: draft.visibility ?? null,
    sensitive: draft.sensitive ?? null,
    poll: draft.poll ? {
      options: draft.poll.options,
      expires_in: draft.poll.expiresIn,
      multiple: draft.poll.multiple,
    } : null,
    scheduled_at: draft.scheduledAt ?? null,
    in_reply_to_id: draft.inReplyToId ?? null,
    quoted_status_id: draft.quotedStatusId ?? null,
    media_ids: draft.mediaIds,
  })
  try {
    const res = await eunhaFetch(`/api/eunha/v1/drafts${id ? `/${id}` : ''}`, token, {
      method: id ? 'PUT' : 'POST',
      body,
    })
    return camelize(await res.json()) as SavedDraft
  } catch (error) {
    if (id && error instanceof ApiError && error.status === 404) return putDraft(token, draft)
    throw error
  }
}

/** Throws a draft away. One already gone is as good as deleted. */
export async function deleteDraft(token: string, id: string): Promise<void> {
  try {
    await eunhaFetch(`/api/eunha/v1/drafts/${id}`, token, { method: 'DELETE' })
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error
  }
}

/** Whether a moderator promoted a hashtag, which then trends whatever its
 *  score, or an account, which is then recommended to everyone first. */
export interface Promotion {
  id: string | null
  promoted: boolean
}

/** `tags` by name, `accounts` by id. */
export type Promotable = 'tags' | 'accounts'

const promotionPath = (kind: Promotable, key: string) =>
  `/api/eunha/v1/admin/promoted_${kind}/${encodeURIComponent(key)}`

/** Needs `manage_taxonomies`, as changing it does. */
export async function getPromotion(token: string, kind: Promotable, key: string): Promise<Promotion> {
  return (await eunhaFetch(promotionPath(kind, key), token)).json()
}

export async function setPromotion(token: string, kind: Promotable, key: string, promoted: boolean): Promise<Promotion> {
  return (await eunhaFetch(promotionPath(kind, key), token, { method: promoted ? 'PUT' : 'DELETE' })).json()
}
