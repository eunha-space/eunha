import { useEffect, useState } from 'react'

import { getMeAccount, loadMe, ME_CHANGED } from '../me.ts'

/**
 * What the signed-in member's role lets them do, for `can`: as last known, and
 * again when the server has answered, which is when `known` is true.
 */
export function useMyPermissions(token: string | null): { permissions: number; known: boolean } {
  const [permissions, setPermissions] = useState(() => getMeAccount()?.permissions ?? 0)
  const [known, setKnown] = useState(false)
  useEffect(() => {
    if (!token) return
    let cancelled = false
    const read = () => setPermissions(getMeAccount()?.permissions ?? 0)
    void loadMe(token).then(() => {
      if (cancelled) return
      read()
      setKnown(true)
    })
    window.addEventListener(ME_CHANGED, read)
    return () => {
      cancelled = true
      window.removeEventListener(ME_CHANGED, read)
    }
  }, [token])
  return { permissions: token ? permissions : 0, known }
}
