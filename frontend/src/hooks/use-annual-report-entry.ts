import { useEffect, useState } from 'react'

import { annualReportEntry } from '../lib/annual-report.ts'

/**
 * The year of the Wrapstodon the account menu offers, or null: Mastodon's
 * `AnnualReportMenuItem` shows while there is a campaign and the member is
 * not ineligible for it.
 */
export function useAnnualReportYear(token: string | null): number | null {
  const [year, setYear] = useState<number | null>(null)
  useEffect(() => {
    if (!token) {
      setYear(null)
      return
    }
    let cancelled = false
    annualReportEntry(token)
      .then((entry) => {
        if (!cancelled) setYear(entry?.year ?? null)
      })
      .catch(() => {
        if (!cancelled) setYear(null)
      })
    return () => {
      cancelled = true
    }
  }, [token])
  return year
}
