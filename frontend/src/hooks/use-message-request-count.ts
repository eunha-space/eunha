import { useEffect, useState } from 'react'

import { restClient } from '../masto.ts'

const POLL_MS = 60_000

/**
 * How many people have messages held as requests: those whose newest filtered
 * post is a direct message, out of the newest eighty requests. Asked again on
 * a slow timer, as nothing filtered is streamed.
 */
export function useMessageRequestCount(token: string): number {
  const [snapshot, setSnapshot] = useState<{ token: string; count: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const requests = await restClient(token).v1.notifications.requests.list({ limit: 80 })
        if (cancelled) return
        const count = requests.filter((r) => r.lastStatus?.visibility === 'direct').length
        setSnapshot({ token, count })
      } catch {
        // Asked again on the timer.
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [token])

  return snapshot?.token === token ? snapshot.count : 0
}
