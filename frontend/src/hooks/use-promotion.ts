import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { getPromotion, setPromotion, type Promotable, type Promotion } from '../eunha-api.ts'
import { errorMessage } from '@/lib/utils.ts'

/**
 * Whether a hashtag (by name) or an account (by id) is promoted, and changing
 * it. `promoted` is undefined until the server has said, and for good where it
 * is not asked: `key` is undefined for a member who may not promote.
 */
export function usePromotion(kind: Promotable, key: string | undefined, token: string | null) {
  const [known, setKnown] = useState<{ key: string; promoted: boolean }>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!token || !key) return
    let cancelled = false
    getPromotion(token, kind, key)
      .then(({ promoted }) => {
        if (!cancelled) setKnown({ key, promoted })
      })
      // Without an answer there is no button, and the page is whole without it.
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [kind, key, token])

  /** Promotes it or stops; what the server answered, or nothing if it refused,
   *  which is said. */
  const set = async (promoted: boolean): Promise<Promotion | undefined> => {
    if (!token || !key || busy) return
    setBusy(true)
    try {
      const now = await setPromotion(token, kind, key, promoted)
      setKnown({ key, promoted: now.promoted })
      return now
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return { promoted: key && known?.key === key ? known.promoted : undefined, busy, set }
}
