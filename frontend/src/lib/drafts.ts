// What is typed in the composer and in a chat's box, kept in this browser
// until it is sent or thrown away: a phone reloads the page when it needs the
// memory back, and leaving a chat takes its box with it. Kept per account, and
// per what is being written (a post, an answer to one post, a chat), so none
// turns up under something it was not written for.
//
// Files are not kept: the server drops one that no post has taken after a day.
import type { mastodon } from '../masto.ts'
import { getActiveAccountId } from '../auth.ts'

const DRAFTS_KEY = 'eunha:drafts'
/** A draft left this long is not coming back to be finished. */
const KEPT_FOR_MS = 14 * 24 * 60 * 60 * 1000
const MOST_KEPT = 50

export interface Draft {
  text: string
  /** The content warning, when it is turned on. */
  warning?: string
  /** Whom it was going to, so that it never goes wider than it was meant to. */
  visibility?: mastodon.v1.StatusVisibility
  recipients?: mastodon.v1.Account[]
  poll?: { options: string[]; expiresIn: number; multiple: boolean }
  scheduledAt?: string
}

type Stored = Record<string, Draft & { at: number }>

function read(): Stored {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? '{}')
    return all && typeof all === 'object' ? (all as Stored) : {}
  } catch {
    return {}
  }
}

function write(all: Stored) {
  const kept = Object.entries(all)
    .filter(([, draft]) => Date.now() - draft.at < KEPT_FOR_MS)
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MOST_KEPT)
  try {
    if (kept.length) localStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(kept)))
    else localStorage.removeItem(DRAFTS_KEY)
  } catch {
    // A private window, or no room left: the draft lasts as long as the page.
  }
}

const own = (key: string) => `${getActiveAccountId() ?? ''}/${key}`

export function readDraft(key: string): Draft | null {
  const draft = read()[own(key)]
  return draft && typeof draft.text === 'string' && Date.now() - draft.at < KEPT_FOR_MS ? draft : null
}

export function saveDraft(key: string, draft: Draft) {
  write({ ...read(), [own(key)]: { ...draft, at: Date.now() } })
}

export function clearDraft(key: string) {
  const all = read()
  if (!(own(key) in all)) return
  delete all[own(key)]
  write(all)
}

/** Forgets everything an account left unsent here, as it signs out. */
export function forgetDrafts(accountId: string) {
  write(Object.fromEntries(Object.entries(read()).filter(([key]) => !key.startsWith(`${accountId}/`))))
}

/** The key of what a chat's box holds: whom the chat is with. */
export const chatDraftKey = (accountIds: string[]) => `chat:${[...new Set(accountIds)].sort().join(',')}`
