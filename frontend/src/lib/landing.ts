// How the timelines come to rest after a swipe on iPhone and iPad, where the
// browser scrolls them (`TimelineScroller`).

// iOS takes a row that snaps on to its place as it takes any scroll to its
// stop: each tenth of a second covers about two thirds of what is left. That is
// quick at first and then creeps, half a second for the last few pixels, and a
// page has no say in it. What the row holds can be drawn ahead of it, though:
// this is how far from its place it is drawn with `share` of the way left for
// the row to scroll. It sets off with the row, and is there after this many of
// those tenths, a quarter of a second, with the row still a twelfth of the way
// off.
const TENTHS = 2.5
const ahead = (share: number) => (share > 0 ? Math.max(0, 1 + Math.log(share) / TENTHS) ** TENTHS : 0)

// Where along the way that is worked out, straight lines between.
const SHARES = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.42, 0.34, 0.27, 0.2, 0.14, Math.exp(-TENTHS), 0]

/** With the row scrolled to `at`, it is drawn as if scrolled to `shown`. */
export type Step = { at: number; shown: number }

/**
 * The way from `at`, where it is drawn at `shown`, to `to`: in the order they
 * are on the row, whichever way it goes.
 */
export function landingSteps({ at, shown }: Step, to: number): Step[] {
  const steps = SHARES.map((share) => ({ at: to - (to - at) * share, shown: to - (to - shown) * ahead(share) }))
  return to < at ? steps.reverse() : steps
}

/** Where `steps` has it drawn with the row scrolled to `at`. */
export function shownAt(steps: Step[], at: number): number {
  const after = steps.findIndex((it) => it.at >= at)
  if (after <= 0) {
    const end = after === 0 ? steps[0] : steps.at(-1)!
    return at + end.shown - end.at
  }
  const [a, b] = [steps[after - 1], steps[after]]
  return a.shown + ((b.shown - a.shown) * (at - a.at)) / (b.at - a.at)
}
