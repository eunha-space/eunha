import { useEffect, useState } from 'react'

/** Whether the window matches `query`, answered on the first render. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mql = window.matchMedia(query)
    const change = () => setMatches(mql.matches)
    change()
    mql.addEventListener('change', change)
    return () => mql.removeEventListener('change', change)
  }, [query])
  return matches
}
