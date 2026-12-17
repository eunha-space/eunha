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
  return e instanceof Error ? e.message : String(e)
}
