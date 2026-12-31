import { rowsOf } from './timeline-view.ts'

/**
 * The row of a timeline that something not a post goes after: `from`, or, if
 * it is known only once the posts are on screen, the first from there on that
 * ends below the window, for it to come in where it moves nothing the reader
 * sees. Rows are what the list has with `data-row`; one shorter than the
 * window has it at its end.
 */
export function lateRow(list: HTMLElement | null, from: number): number {
  const rows = list ? [...rowsOf(list)] : []
  if (rows.length === 0) return from
  const below = rows.findIndex((row, i) => i >= from && row.getBoundingClientRect().bottom >= window.innerHeight)
  return below < 0 ? Math.max(from, rows.length - 1) : below
}
