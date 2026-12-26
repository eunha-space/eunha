import { useCallback, useState, useSyncExternalStore } from 'react'

import { getToken } from '../auth.ts'

// What the reader opened, folded or asked for, since the page was loaded. A
// post is drawn anew on every page one goes to and comes back to: were it
// only the card's own state, it would fold again behind the reader's back,
// and what is under it move.
const values = new Map<string, unknown>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * `useState` that outlasts the component, by `name` and the account signed
 * in, and is shared by all that ask for the same name. Without a name it is
 * the component's own. `undefined` stands for nothing kept.
 */
export function useKeptState<T>(name: string | null, initial: T): [T, (next: T | ((before: T) => T)) => void] {
  const key = name === null ? null : JSON.stringify([getToken(), name])
  const [own, setOwn] = useState(initial)
  const [first] = useState(initial)
  const held = useSyncExternalStore(subscribe, () =>
    key === null ? undefined : (values.get(key) as T | undefined),
  )
  const set = useCallback(
    (next: T | ((before: T) => T)) => {
      if (key === null) return setOwn(next)
      const before = (values.get(key) as T | undefined) ?? first
      values.set(key, typeof next === 'function' ? (next as (before: T) => T)(before) : next)
      listeners.forEach((listener) => listener())
    },
    [key, first],
  )
  return [key === null ? own : (held ?? first), set]
}
