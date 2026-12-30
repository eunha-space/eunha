import { createContext } from 'react'
import { NavigationType, type Location } from 'react-router-dom'
import { getToken } from '../auth.ts'

// Where each history entry's page was scrolled to when it was left, and which
// entry last showed each timeline. Back and Forward bring a page back as it
// was from its own entry; going from one timeline to another (`TimelineTabs`),
// or from one of a profile's tabs to another (`ProfileTabs`), makes a new
// entry, which names the one it takes up from.

const positions = new Map<string, number>()
const visits = new Map<string, string>()

const keyOf = (id: string) => JSON.stringify([getToken(), id])

export function savePosition(entry: string, position: number) {
  const key = keyOf(entry)
  positions.delete(key)
  positions.set(key, position)
  if (positions.size > 30) positions.delete(positions.keys().next().value!)
}

// Saves where the page on screen is.
let saveOnScreen: (() => void) | null = null
/** Has `save` be what saves the position of the page on screen, until undone. */
export function onScreenSavedBy(save: () => void): () => void {
  saveOnScreen = save
  return () => {
    if (saveOnScreen === save) saveOnScreen = null
  }
}
/**
 * Saves where the page on screen is before it is left, for whoever asks for it
 * before the next one is drawn, which is when it is saved otherwise: the
 * address changes first, on a slow phone well before.
 */
export const savePositionOnScreen = () => saveOnScreen?.()

export const positionOf = (entry: string | null) => (entry === null ? 0 : positions.get(keyOf(entry)) ?? 0)

/** Notes that the history entry `entry` is showing the timeline at `path`. */
export const noteVisit = (path: string, entry: string) => {
  visits.set(keyOf(path), entry)
}

/** Whether the timeline at `path` has been on screen in this tab. */
export const wasVisited = (path: string) => visits.has(keyOf(path))

/** The state of a link to the timeline at `path`, to take it up where it was left. */
export function resumeState(path: string) {
  const resume = visits.get(keyOf(path))
  return resume === undefined ? undefined : { resume }
}

/**
 * How the timeline at `path` is taken up from the one on screen. `floor` is
 * how far down the page the tabs reach the top of the window, for tabs with
 * something over them (a profile). Until the page is that far down, what is
 * over the tabs is on screen and stays where it is, over the start of the
 * timeline; from there on the tabs stay put, and the timeline is where it was
 * left, or at its start.
 */
export function takeUp(path: string, floor = 0): { resume: string | null; scroll: number } {
  const at = Math.max(0, window.scrollY)
  if (at < floor) return { resume: null, scroll: at }
  const resume = resumeState(path)?.resume ?? null
  const left = positionOf(resume)
  return left > floor ? { resume, scroll: left } : { resume: null, scroll: floor }
}

/**
 * A timeline drawn beside the page's own while a finger brings it in
 * (`TimelinePager`), which has no history entry yet. Its feed keeps its posts
 * under `entry` in place of one, and starts from those of `resume`.
 *
 * `still` while it is only drawn there for a finger to find (`useBeside`):
 * what it holds is shown, and nothing is asked for again or plays.
 */
export type Peek = { entry: string; resume: string | null; still?: boolean }
export const PeekContext = createContext<Peek | null>(null)

/** What the history state of a page taken up from another says of it. */
export type Arrival = { resume?: string | null; scroll?: number }

/** Whether the page whose history state is `state` took over from a timeline a
 *  finger brought in. */
export const takenFromPeek = (state: unknown) => !!(state as Arrival | null)?.resume?.startsWith('peek:')

/**
 * The entry whose posts and position the page at `location` starts from, if
 * any. A timeline left at its top is not taken up: there it is its newest
 * posts one comes back for, so it loads as any other visit does. One a finger
 * brought in has just done so, and goes on from there.
 */
export function resumedEntry(location: Location, type: NavigationType): string | null {
  if (type === NavigationType.Pop) return location.key
  const resume = (location.state as Arrival | null)?.resume
  return resume && (resume.startsWith('peek:') || positionOf(resume) > 0) ? resume : null
}

/** How far down the page at `location` starts. */
export function arrivalPosition(location: Location, type: NavigationType): number {
  const scroll = type === NavigationType.Pop ? undefined : (location.state as Arrival | null)?.scroll
  return scroll ?? positionOf(resumedEntry(location, type))
}
