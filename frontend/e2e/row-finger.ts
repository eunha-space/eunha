import { type Page } from '@playwright/test'

/**
 * A finger that comes down or lifts at `on`, on the timelines' row otherwise.
 * It moves nothing, as WebKit has no touches of its own here: a test scrolls
 * the row itself, and one it holds between two timelines needs a finger there,
 * or the row goes to the nearest (`TimelineScroller`).
 */
export const finger = (page: Page, type: 'touchstart' | 'touchend', identifier = 1, on = '.timeline-scroller') =>
  page.evaluate(({ type, identifier, on }) => {
    const target = document.querySelector(on)!
    const w = window as unknown as { down?: { identifier: number; target: Element; clientX: number; clientY: number }[] }
    const touch = { identifier, target, clientX: 200, clientY: 500 }
    w.down = [...(w.down ?? []).filter((it) => it.identifier !== identifier), ...(type === 'touchstart' ? [touch] : [])]
    target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: w.down, changedTouches: [touch] }))
  }, { type, identifier, on })
