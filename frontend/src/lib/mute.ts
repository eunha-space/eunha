import type { mastodon } from '../masto.ts'

import { t } from '@/i18n.tsx'

/** What a mute just made does. An account you follow still reaches your
 *  notifications, and one you do not follow no longer does (the
 *  `mute-keeps-notifications-from-followed` divergence); the server says which
 *  in `muting_notifications`. */
export function mutedMessage(acct: string, relationship: mastodon.v1.Relationship): string {
  return relationship.mutingNotifications
    ? t({ id: 'eunha.mute.done_with_notifications', defaultMessage: 'Muted @{acct}. Their posts and reposts are hidden from your timelines, and you get no notifications from them.' }, { acct })
    : t({ id: 'eunha.mute.done', defaultMessage: 'Muted @{acct}. Their posts and reposts are hidden from your timelines, but you still get notifications from them.' }, { acct })
}

/** What muting only an account's reposts does. */
export const mutedRepostsMessage = (acct: string) =>
  t({ id: 'eunha.mute.reposts_done', defaultMessage: 'Muted reposts from @{acct}. They are gone from your home and list timelines.' }, { acct })
