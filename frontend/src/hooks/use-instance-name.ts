import { useEffect, useState } from 'react'
import { getCachedInstance, getInstance } from '../api.ts'

/**
 * The instance's name, which the installed app carries too: null until
 * `/api/v2/instance` answers, and its domain if that fails.
 */
export function useInstanceName(): string | null {
  const [name, setName] = useState(() => getCachedInstance()?.title || null)
  useEffect(() => {
    let cancelled = false
    getInstance()
      .then((instance) => instance.title || location.hostname, () => location.hostname)
      .then((value) => {
        if (!cancelled) setName(value)
      })
    return () => {
      cancelled = true
    }
  }, [])
  return name
}
