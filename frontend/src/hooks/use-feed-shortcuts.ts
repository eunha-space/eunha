import { useEffect, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { restClient } from '../masto.ts'
import { sharedRequest } from '@/lib/shared-request.ts'

/** A member's lists and followed hashtags, for the navigation's feeds. */
export type FeedShortcuts = {
  lists: mastodon.v1.List[]
  tags: mastodon.v1.Tag[]
  /** Whether to say nothing of lists, or of followed hashtags: the member has
   *  none, or the answer has not arrived, so that Feeds never shows only to
   *  vanish. When asking failed they are not left out. */
  noLists: boolean
  noTags: boolean
}

const EMPTY: FeedShortcuts = { lists: [], tags: [], noLists: true, noTags: true }

// Every page draws its own navigation; one answer serves them for a minute.
const request = sharedRequest<FeedShortcuts>(60_000)
let cached: { key: string; data: FeedShortcuts } | null = null

async function first<T>(paginator: PromiseLike<T[]>): Promise<T[] | null> {
  try {
    return await paginator
  } catch {
    return null
  }
}

async function load(token: string): Promise<FeedShortcuts> {
  const client = restClient(token)
  const [lists, tags] = await Promise.all([
    first(client.v1.lists.list()),
    first(client.v1.followedTags.list({ limit: 200 })),
  ])
  return {
    lists: lists ?? [],
    tags: tags ?? [],
    noLists: lists?.length === 0,
    noTags: tags?.length === 0,
  }
}

/**
 * The lists and followed hashtags of the signed-in member, so the navigation
 * can link each one, and leave out Lists and Hashtags while there are none
 * (`empty-feeds-hidden`).
 */
export function useFeedShortcuts(token: string | null): FeedShortcuts {
  const key = token ?? ''
  const [data, setData] = useState<FeedShortcuts>(() =>
    cached?.key === key ? cached.data : EMPTY,
  )
  useEffect(() => {
    if (!token) return
    let cancelled = false
    request
      .get(key, () => load(token))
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
