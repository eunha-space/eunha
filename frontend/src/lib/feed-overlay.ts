import { createContext } from 'react'

/**
 * Where a feed puts what stays on screen as the page scrolls. `undefined`: in
 * the feed itself. Inside a row that scrolls sideways (`TimelineScroller`)
 * nothing sticks to the window, so there it is an element outside the row,
 * `null` until it has been drawn.
 */
export const FeedOverlayContext = createContext<HTMLElement | null | undefined>(undefined)
