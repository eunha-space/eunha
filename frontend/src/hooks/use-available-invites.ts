import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { getInvites, INVITES_CHANGED, type Invite } from '../eunha-api.ts'
import { availableInviteCount, inviteDate, inviteStatus } from '../lib/invites.ts'
import { pollWhileVisible } from '../lib/poll.ts'
import { sharedRequest } from '../lib/shared-request.ts'

type InviteSnapshot = { token: string; invites: Invite[] }

// Pages remount the navigation. Keep the last successful result so a refresh
// does not hide the entry while the new page is loading.
let cachedSnapshot: InviteSnapshot | null = null

// The desktop rail and the mobile drawer both ask, on every page; they share
// one request (lib/shared-request.ts). A change to the invites asks afresh.
const invitesRequest = sharedRequest<Invite[]>(30_000, 'invites')

export function useAvailableInvites(token: string | null): { count: number | null; hasAvailable: boolean } {
  const pathname = useLocation().pathname
  const [snapshot, setSnapshot] = useState<InviteSnapshot | null>(() =>
    cachedSnapshot?.token === token ? cachedSnapshot : null,
  )
  const [, tick] = useState(0)
  useEffect(() => {
    if (!token) {
      cachedSnapshot = null
      return
    }
    let cancelled = false
    let sequence = 0
    const load = async (fresh = false) => {
      const request = ++sequence
      try {
        const invites = await invitesRequest.get(token, () => getInvites(token), fresh)
        if (!cancelled && request === sequence) {
          cachedSnapshot = { token, invites }
          setSnapshot(cachedSnapshot)
        }
      } catch {
        // A failed refresh says nothing about the links already loaded.
        // Their local expiry checks still apply while the server is unavailable.
      }
    }
    const refresh = () => void load()
    const changed = () => void load(true)
    refresh()
    const stopPolling = pollWhileVisible(refresh, 60_000)
    window.addEventListener(INVITES_CHANGED, changed)
    window.addEventListener('focus', refresh)
    return () => {
      cancelled = true
      stopPolling()
      window.removeEventListener(INVITES_CHANGED, changed)
      window.removeEventListener('focus', refresh)
    }
  }, [token, pathname])
  useEffect(() => {
    if (snapshot?.token !== token) return
    const expiries = snapshot.invites
      .flatMap((i) =>
        i.expires_at ? [inviteDate(i.expires_at).getTime()] : [],
      )
      .filter((t) => t > Date.now())
    if (!expiries.length) return
    const timer = window.setTimeout(
      () => tick((n) => n + 1),
      Math.min(
        2_147_483_647,
        Math.max(1, Math.min(...expiries) - Date.now() + 1),
      ),
    )
    return () => window.clearTimeout(timer)
  })
  const invites = token && snapshot?.token === token ? snapshot.invites : []
  return {
    count: availableInviteCount(invites),
    hasAvailable: invites.some(i => inviteStatus(i) === 'Available'),
  }
}
