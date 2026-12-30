// The web client's small motions, and the one rule they share: something
// moves only because the reader did something or something new arrived,
// never because a page was drawn. They are the CSS in styles.css under
// "Small motions", which `web.reduce_motion` and the system's own request
// for less motion already cut to nothing. What is animated from script, with
// `Element.animate`, those rules cannot reach, so it asks `motionReduced`.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Whether the reader asked for less motion, here or in their system. */
export function motionReduced(): boolean {
  return (
    document.documentElement.hasAttribute('data-reduce-motion') ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * A number that goes up each time `on` turns true after the first render:
 * the key of whatever should play its motion again, and 0 until it has.
 */
export function useTurnedOn(on: boolean): number {
  const [count, setCount] = useState(0)
  const [last, setLast] = useState(on)
  if (on !== last) {
    setLast(on)
    if (on) setCount((n) => n + 1)
  }
  return count
}

/**
 * The ids, of those `ids` lists, that arrived at the top of a list after it
 * was first drawn, while its top was in view: a post just streamed in or just
 * replied with. Pages of older posts added at the bottom are not among them,
 * and nothing is while the reader is further down, where motion above them
 * would only distract, or while the page is about to move to them (`gliding`).
 * Nor is anything while `quiet`: a timeline a finger brings in is drawn as a
 * page is, and what was new to it is there.
 */
export function useArrivedIds(
  ids: readonly string[] | null,
  top: RefObject<HTMLElement | null>,
  gliding: RefObject<boolean>,
  quiet: () => boolean,
): ReadonlySet<string> {
  const known = useRef<Set<string> | null>(null)
  const [arrived, setArrived] = useState<ReadonlySet<string>>(() => new Set())
  const isQuiet = useRef(quiet)
  isQuiet.current = quiet

  // Before the browser paints, so a post that arrived never shows once
  // before its motion starts.
  useLayoutEffect(() => {
    if (!ids) {
      known.current = null
      return
    }
    if (!known.current) {
      known.current = new Set(ids)
      return
    }
    const seen = known.current
    const fresh: string[] = []
    for (const id of ids) {
      if (seen.has(id)) break
      fresh.push(id)
    }
    for (const id of ids) seen.add(id)
    const node = top.current
    if (!fresh.length || gliding.current || isQuiet.current() || !node || node.getBoundingClientRect().top < -40) return
    setArrived((prev) => new Set([...prev, ...fresh]))
  }, [ids, top, gliding])

  return arrived
}

/**
 * A ref for a button whose width follows its label, which glides to its new
 * width when `content` changes instead of snapping to it.
 */
export function useWidthGlide<T extends HTMLElement>(content: string): RefObject<T | null> {
  const ref = useRef<T>(null)
  const width = useRef<number | null>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const from = width.current
    const to = node.offsetWidth
    width.current = to
    if (from === null || from === to || motionReduced()) return
    node.style.overflow = 'hidden'
    const glide = node.animate([{ width: `${from}px` }, { width: `${to}px` }], {
      duration: 180,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    })
    const done = () => {
      node.style.overflow = ''
    }
    glide.onfinish = done
    glide.oncancel = done
    return () => glide.cancel()
  }, [content])
  return ref
}
