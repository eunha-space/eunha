import { useEffect, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { restClient } from '../masto.ts'
import { sharedRequest } from '@/lib/shared-request.ts'

/** A member's lists and followed hashtags, for the navigation's feeds. */
export type FeedShortcuts = {
  lists: mastodon.v1.List[]
  tags: mastodon.v1.Tag[]
}

const EMPTY: FeedShortcuts = { lists: [], tags: [] }

// Every page draws its own navigation; one answer serves them for a minute.
// Asked for apart, so that either failing is not taken for there being none.
const listsRequest = sharedRequest<mastodon.v1.List[]>(60_000, 'lists')
const tagsRequest = sharedRequest<mastodon.v1.Tag[]>(60_000, 'followed-tags')
let cached: { key: string; data: FeedShortcuts } | null = null

async function load(token: string): Promise<FeedShortcuts> {
  const client = restClient(token)
  const [lists, tags] = await Promise.all([
    listsRequest.get(token, async () => await client.v1.lists.list()).catch(() => []),
    tagsRequest.get(token, async () => await client.v1.followedTags.list({ limit: 200 })).catch(() => []),
  ])
  return { lists, tags }
}

/**
 * The lists and followed hashtags of the signed-in member, so the navigation
 * can link each one (`empty-feeds-hidden`). Empty until the answer arrives,
 * and when asking fails.
 */
export function useFeedShortcuts(token: string | null): FeedShortcuts {
  const key = token ?? ''
  const [data, setData] = useState<FeedShortcuts>(() =>
    cached?.key === key ? cached.data : EMPTY,
  )
  useEffect(() => {
    if (!token) return
    let cancelled = false
    load(token)
      .then((loaded) => {
        cached = { key, data: loaded }
        if (!cancelled) setData(loaded)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [key, token])
  return data
}
