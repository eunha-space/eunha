import { useLayoutEffect, useRef } from 'react'

/** `value` while `open`, and from then on what it last was: what something on
 *  its way out goes on showing. */
export function useKept<T>(value: T, open: boolean): T {
  const kept = useRef(value)
  useLayoutEffect(() => {
    if (open) kept.current = value
  })
  return open ? value : kept.current
}
