import * as React from "react"

// Matches the `md` breakpoint where the desktop rail (`.sidebar-frame`,
// `md:flex`) takes over. Below it, the Sidebar renders as a drawer.
const MOBILE_BREAKPOINT = 768

// Answered on the first render rather than in an effect afterwards. The
// generated hook started `undefined` and so said "not mobile" for one paint,
// which is invisible for a drawer that is closed anyway — but the home page
// now picks its whole layout from this, and a first answer of `false` on a
// phone would mount the advanced layout, three live feeds and all, only to
// throw it away a frame later.
export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState(
    () => window.innerWidth < MOBILE_BREAKPOINT,
  )

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    onChange()
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return isMobile
}

// Where the tabs of a page are swiped between: on a phone's width, on any
// screen for fingers, as a tablet's is, and with a trackpad, which the browser
// does not tell from a mouse. styles.css lays them out by the same.
// i18n-ignore: CSS
const SWIPED = `(max-width: ${MOBILE_BREAKPOINT - 1}px), (any-pointer: coarse), (pointer: fine)`

/** Whether this is a computer, used with a trackpad or a mouse first. */
export const hasTrackpad = () => window.matchMedia("(pointer: fine)").matches

const onSwipedChange = (changed: () => void) => {
  const mql = window.matchMedia(SWIPED)
  mql.addEventListener("change", changed)
  return () => mql.removeEventListener("change", changed)
}

/** Whether going sideways across a timeline goes to the next one. */
export const useSwipesTabs = () =>
  React.useSyncExternalStore(onSwipedChange, () => window.matchMedia(SWIPED).matches)
