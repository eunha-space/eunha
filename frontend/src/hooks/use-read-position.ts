import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { NavigationType, useLocation, useNavigationType } from 'react-router-dom'

import { getNotificationsReadPosition } from '../api.ts'
import { kept } from '../lib/kept.ts'
import { useRefreshFetch } from '../lib/refresh.ts'

/**
 * How far the notifications were read before this visit: the id of the last
 * one read, null when none was, and undefined while, or if, it isn't known.
 */
export type ReadPosition = string | null | undefined

// By history entry, so that coming back from a post that was opened finds the
// same ones marked.
const positions = kept<{ upTo: string | null }>(30)

/**
 * The read position as this visit found it. Showing the notifications moves
 * the marker to the newest at once, so what was unread is told by where the
 * marker was: it is asked for before it is moved, and again on refreshing and
 * on coming back to the tab, from when on those seen by then are old.
 *
 * `asked` turns true once the marker may be moved.
 */
export function useReadPosition(token: string | null): { upTo: ReadPosition; asked: boolean } {
  const entry = useLocation().key
  const type = useNavigationType()
  const refresh = useRefreshFetch()
  const [found] = useState(() => (type === NavigationType.Pop ? positions.get(entry) : undefined))
  const [upTo, setUpTo] = useState<ReadPosition>(found?.upTo)
  const [asked, setAsked] = useState(found !== undefined)
  const request = useRef(0)

  const ask = useCallback(() => {
    if (!token) return
    const mine = ++request.current
    setAsked(false)
    getNotificationsReadPosition(token)
      .then((position) => { if (mine === request.current) setUpTo(position) })
      // Not known: what is marked stays as it is.
      .catch(() => {})
      .finally(() => { if (mine === request.current) setAsked(true) })
  }, [token])

  // Found by its entry, it is not asked for until the page is refreshed.
  const settledAt = useRef(found ? refresh : null)
  useEffect(() => {
    if (settledAt.current === refresh) return
    settledAt.current = null
    ask()
  }, [ask, refresh])
  useEffect(() => () => { request.current++ }, [])

  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') ask() }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [ask])

  useEffect(() => {
    if (upTo !== undefined) positions.set(entry, { upTo })
  }, [entry, upTo])

  return { upTo, asked }
}

/** Whether the notification with this id came after what was read. */
export const isUnread = (id: string, upTo: ReadPosition) =>
  upTo !== undefined && (upTo === null || BigInt(id) > BigInt(upTo))

/** Whether the notification being drawn is an unread one. */
export const UnreadContext = createContext(false)
export const useIsUnread = () => useContext(UnreadContext)
