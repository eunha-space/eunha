import { getAsyncRefresh, type AsyncRefreshHeader } from '@/api.ts'
import { ApiError } from '@/eunha-api.ts'

/** The longest a refresh is left between two looks at it. */
const LONGEST_WAIT_MS = 10_000

/** How long to wait on a `429` that does not say when it ends. */
const LIMITED_WAIT_MS = 30_000

/** No limit on requests to the API lasts longer than its five-minute period. */
const LONGEST_LIMIT_MS = 5 * 60_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Resolves once the tab is on screen: at once, if it is. */
const visible = () =>
  new Promise<void>((resolve) => {
    if (document.visibilityState === 'visible') return resolve()
    const look = () => {
      if (document.visibilityState !== 'visible') return
      document.removeEventListener('visibilitychange', look)
      resolve()
    }
    document.addEventListener('visibilitychange', look)
  })

/**
 * Asks after a refresh until it has finished, `patience` ms have gone by, or
 * `cancelled` says so. `onLook` hears each time how much has come and whether
 * that is all; what it does is waited for.
 *
 * A token has 300 requests in five minutes for everything the client does, so
 * the looks grow further apart, and a request refused for being one too many
 * (here or in `onLook`) is tried again once the server takes them, which does
 * not count against `patience`. Nor does the time a tab is out of sight, when
 * it asks nothing: several profiles opened in tabs of their own would otherwise
 * use up the token's requests between them, for posts no one is looking at.
 */
export async function followRefresh(
  refresh: AsyncRefreshHeader,
  token: string,
  {
    patience,
    cancelled = () => false,
    onLook,
  }: {
    patience: number
    cancelled?: () => boolean
    onLook?: (count: number, finished: boolean) => void | Promise<void>
  },
): Promise<void> {
  let deadline = Date.now() + patience
  let wait = refresh.retry * 1000
  while (Date.now() < deadline) {
    await sleep(wait)
    if (document.visibilityState !== 'visible') {
      const left = Date.now()
      await visible()
      deadline += Date.now() - left
    }
    if (cancelled()) return
    try {
      const { status, resultCount } = await getAsyncRefresh(refresh.id, token)
      if (cancelled()) return
      const finished = status === 'finished'
      await onLook?.(resultCount ?? 0, finished)
      if (finished) return
      wait = Math.min(wait * 1.5, Math.max(LONGEST_WAIT_MS, refresh.retry * 1000))
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 429) throw error
      const limited = error.retryAt === undefined ? LIMITED_WAIT_MS : error.retryAt - Date.now()
      // Never at once, whatever the two clocks say.
      wait = Math.min(Math.max(limited, 1000), LONGEST_LIMIT_MS)
      deadline += wait
    }
  }
}
