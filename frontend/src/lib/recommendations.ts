import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'

import { setFollowRecommendationsSuppressed } from '../admin-api.ts'
import type { mastodon } from '../masto.ts'
import { t } from '@/i18n.tsx'
import { errorMessage } from '@/lib/utils.ts'

// The accounts a moderator hid from the server's recommendations, or put back,
// since the page was loaded. The server leaves a hidden one out of what it is
// asked for next, but a list already drawn holds it, and so may another beside
// it: they all ask here.
let changed: ReadonlyMap<string, boolean> = new Map()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function note(id: string, hidden: boolean) {
  changed = new Map(changed).set(id, hidden)
  listeners.forEach((listener) => listener())
}

/** Accounts hidden from recommendations here (true), or put back (false). */
export const useRecommendationChanges = () => useSyncExternalStore(subscribe, () => changed)

/**
 * Hides an account from everyone's follow recommendations on this server, or
 * puts it back, and says so, with the way back from hiding. Needs
 * `manage_taxonomies`.
 */
export async function setRecommended(
  account: Pick<mastodon.v1.Account, 'id' | 'acct'>,
  token: string,
  recommended: boolean,
): Promise<void> {
  try {
    await setFollowRecommendationsSuppressed(token, account.id, !recommended)
  } catch (e) {
    toast.error(errorMessage(e))
    return
  }
  note(account.id, !recommended)
  if (recommended) {
    toast.success(t({ id: 'eunha.recommendations.can_be_recommended_again', defaultMessage: '@{acct} can be recommended again.' }, { acct: account.acct }))
    return
  }
  toast.success(t({ id: 'eunha.recommendations.no_longer_recommended', defaultMessage: '@{acct} is no longer recommended to anyone on this server.' }, { acct: account.acct }), {
    action: {
      label: t({ id: 'eunha.status_card.undo', defaultMessage: 'Undo' }),
      onClick: () => void setRecommended(account, token, true),
    },
  })
}
