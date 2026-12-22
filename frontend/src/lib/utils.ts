// `cn` is shadcn's engine for the same job `twMerge(clsx(...))` did — same API,
// no dependencies. It arrives with any component added through the shadcn CLI,
// which writes `import { cn } from "cn"` into what it generates. Re-exporting it
// here means the components that predate that import the same function rather
// than a second implementation of it.
export { cn, type ClassValue } from 'cn'

import { MastoHttpError } from 'masto'
import { t } from '@/i18n.tsx'

// What to put in a toast when a call fails. masto raises `MastoHttpError` with
// the server's own message, which is the useful half of a 422 — "You have
// already pinned the maximum number of statuses" says more than "failed" can.
//
// A 401 means this browser's sign-in is no longer taken (see `forgetToken`),
// which the server's "Unauthorized" does not say.
export function errorMessage(e: unknown): string {
  // eunha's own `ApiError` carries `status`.
  const status = e instanceof MastoHttpError ? e.statusCode : (e as { status?: unknown } | null)?.status
  if (status === 401) {
    return t({
      id: 'eunha.errors.signed_out',
      defaultMessage: 'You are signed out. Sign in again to see this.',
    })
  }
  if (status === 404) {
    return t({
      id: 'eunha.errors.not_found',
      defaultMessage: 'This is not here. It may have been deleted, or the address may be wrong.',
    })
  }
  // The browser's words for no connection, and masto's for an answer that is
  // not the API's (a proxy's error page, say), are in English and mean little.
  if (e instanceof TypeError || (e instanceof Error && e.name === 'MastoUnexpectedError')) {
    return t({
      id: 'eunha.errors.no_answer',
      defaultMessage: 'The server did not answer as expected. Try again in a moment.',
    })
  }
  return e instanceof Error ? e.message : String(e)
}
