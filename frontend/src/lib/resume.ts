import { NavigationType, type Location } from 'react-router-dom'
import { getToken } from '../auth.ts'

// Where each history entry's page was scrolled to when it was left, and which
// entry last showed each timeline. Back and Forward bring a page back as it
// was from its own entry; going from one timeline to another (`TimelineTabs`)
// makes a new entry, which names the one it takes up from.

const positions = new Map<string, number>()
const visits = new Map<string, string>()

const keyOf = (id: string) => JSON.stringify([getToken(), id])

export function savePosition(entry: string, position: number) {
  const key = keyOf(entry)
  positions.delete(key)
  positions.set(key, position)
  if (positions.size > 30) positions.delete(positions.keys().next().value!)
}

export const positionOf = (entry: string | null) => (entry === null ? 0 : positions.get(keyOf(entry)) ?? 0)

/** Notes that the history entry `entry` is showing the timeline at `path`. */
export const noteVisit = (path: string, entry: string) => {
  visits.set(keyOf(path), entry)
}

/** The state of a link to the timeline at `path`, to take it up where it was left. */
export function resumeState(path: string) {
  const resume = visits.get(keyOf(path))
  return resume === undefined ? undefined : { resume }
}

/**
 * The entry whose posts and position the page at `location` starts from, if
 * any. A timeline left at its top is not taken up: there it is its newest
 * posts one comes back for, so it loads as any other visit does.
 */
export function resumedEntry(location: Location, type: NavigationType): string | null {
  if (type === NavigationType.Pop) return location.key
  const resume = (location.state as { resume?: string } | null)?.resume
  return resume !== undefined && positionOf(resume) > 0 ? resume : null
}
