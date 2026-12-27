import { useEffect, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'

import { can, listTrendingTags, reviewTrend, type AdminTag } from '../admin-api.ts'
import { useMyPermissions } from '@/hooks/use-my-permissions.ts'
import { t } from '@/i18n.tsx'
import { trendsSettingOn } from '@/lib/server-meta.ts'
import { sharedRequest } from '@/lib/shared-request.ts'
import { errorMessage } from '@/lib/utils.ts'

// The hashtags a moderator allowed to trend (true) or kept from trending
// (false) since the page was loaded. The server's trends follow a decision
// only at the next rescoring, minutes later, so what is drawn asks here.
let decided: ReadonlyMap<string, boolean> = new Map()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// Every page draws its own sidebar; one answer serves them for five minutes,
// as the sidebar's other parts.
const request = sharedRequest<AdminTag[]>(5 * 60_000)

async function firstPage(token: string): Promise<AdminTag[]> {
  for await (const page of listTrendingTags(token)) return page
  return []
}

/** Draws a hashtag as allowed to trend, or kept from it, from here on. */
export function noteTagDecision(id: string, allowed: boolean) {
  decided = new Map(decided).set(id, allowed)
  listeners.forEach((listener) => listener())
}

/**
 * What a moderator with `manage_taxonomies` may decide about the trending
 * hashtags: whether they may at all, the hashtags awaiting review, and whether
 * one that is listed has been kept from trending.
 */
export function useTagReview(token: string | null) {
  const may = can(useMyPermissions(token).permissions, 'manage_taxonomies') && trendsSettingOn()
  const [tags, setTags] = useState<AdminTag[]>([])
  const decisions = useSyncExternalStore(subscribe, () => decided)
  useEffect(() => {
    if (!may || !token) return
    let cancelled = false
    request
      .get(token, () => firstPage(token))
      .then((found) => {
        if (!cancelled) setTags(found)
      })
      // The public trends still show, and can still be decided about.
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [may, token])
  return {
    may,
    // Those `trendable_by_default` lets trend unreviewed are listed already.
    pending: may ? tags.filter((tag) => tag.requires_review && !tag.trendable && !decisions.has(tag.id)) : [],
    rejected: (id: string) =>
      may && !(decisions.get(id) ?? tags.find((tag) => tag.id === id)?.trendable ?? true),
  }
}

/**
 * Allows a hashtag to trend or keeps it from trending, and says so, with the
 * other decision beside it for a slip.
 */
export async function reviewTag(
  tag: { id: string; name: string },
  token: string,
  allow: boolean,
): Promise<void> {
  try {
    await reviewTrend(token, 'tags', tag.id, allow ? 'approve' : 'reject')
  } catch (e) {
    toast.error(errorMessage(e))
    return
  }
  noteTagDecision(tag.id, allow)
  toast.success(
    allow
      ? t({ id: 'eunha.trend_review.may_trend', defaultMessage: '#{name} may trend. Everyone sees it within a few minutes.' }, { name: tag.name })
      : t({ id: 'eunha.trend_review.kept_from_trending', defaultMessage: '#{name} is kept from trending. It is gone for everyone within a few minutes.' }, { name: tag.name }),
    {
      action: {
        label: allow
          ? t({ id: 'mastodon.admin.trends.disallow', defaultMessage: 'Disallow' })
          : t({ id: 'mastodon.admin.trends.allow', defaultMessage: 'Allow' }),
        onClick: () => void reviewTag(tag, token, !allow),
      },
    },
  )
}
