// A member's own Wrapstodon: `/api/v1/annual_reports`, as Mastodon's
// `annualReport` slice and its `api/annual_report.ts` use it.

import { getInstance } from '../api.ts'
import { ApiError } from '../eunha-api.ts'
import { sharedRequest } from './shared-request.ts'

/** `AnnualReport#state`. */
export type AnnualReportState = 'available' | 'generating' | 'eligible' | 'ineligible'

/** `REST::AnnualReportsSerializer`: the reports, and the accounts and posts they name. */
export interface AnnualReports {
  annual_reports: {
    year: number
    account_id: string
    share_url: string | null
    schema_version: number
    data: unknown
  }[]
  accounts: unknown[]
  statuses: unknown[]
}

async function request(token: string, method: string, path: string): Promise<Response> {
  const res = await fetch(`${window.location.origin}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) throw new ApiError(res.status, `${method} ${path} failed: ${res.status}`)
  return res
}

/**
 * `AnnualReport.current_campaign`, as `/api/v2/instance` gives it in
 * `wrapstodon`: the year whose reports are on offer, or none.
 */
export async function currentCampaign(): Promise<number | null> {
  const instance = (await getInstance()) as { wrapstodon?: number | null }
  return typeof instance.wrapstodon === 'number' ? instance.wrapstodon : null
}

/**
 * `GET /api/v1/annual_reports/:year/state`, with how many seconds to wait
 * before asking again while it is generating (`Mastodon-Async-Refresh`).
 */
export async function annualReportState(
  token: string,
  year: number,
): Promise<{ state: AnnualReportState; retry: number | null }> {
  const res = await request(token, 'GET', `/api/v1/annual_reports/${year}/state`)
  const { state } = (await res.json()) as { state: AnnualReportState }
  const header = res.headers.get('Mastodon-Async-Refresh')
  const retry = header?.match(/retry=(\d+)/)?.[1]
  return { state, retry: retry ? Number(retry) : null }
}

/** `POST /api/v1/annual_reports/:year/generate`. */
export async function generateAnnualReport(token: string, year: number): Promise<void> {
  await request(token, 'POST', `/api/v1/annual_reports/${year}/generate`)
}

/** `GET /api/v1/annual_reports/:year`. */
export async function annualReport(token: string, year: number): Promise<AnnualReports> {
  const res = await request(token, 'GET', `/api/v1/annual_reports/${year}`)
  return (await res.json()) as AnnualReports
}

// The desktop rail and the mobile drawer both ask; see shared-request.ts.
const entryRequest = sharedRequest<{ year: number; state: AnnualReportState } | null>(60_000)

/**
 * The campaign year and the member's state in it, for the account menu's
 * entry, which Mastodon shows while there is a campaign and the member is not
 * `ineligible` for it (`AnnualReportMenuItem`). Null while there is nothing to
 * show.
 */
export function annualReportEntry(
  token: string,
): Promise<{ year: number; state: AnnualReportState } | null> {
  return entryRequest.get(token, async () => {
    const year = await currentCampaign()
    if (year === null) return null
    const { state } = await annualReportState(token, year)
    return state === 'ineligible' ? null : { year, state }
  })
}
