import { useEffect, useState } from 'react'

import { getInstance, limitedFederation } from '../api.ts'

/**
 * Whether the instance runs in limited federation mode, federating only with
 * the domains on its allow list: the instance API's
 * `configuration.limited_federation`, read from the cached instance first.
 */
export function useLimitedFederation(): boolean {
  const [limited, setLimited] = useState(() => limitedFederation())
  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((instance) => {
        if (!cancelled) setLimited(limitedFederation(instance))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  return limited
}
