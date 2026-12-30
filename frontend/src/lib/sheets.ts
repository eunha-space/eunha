import { useSyncExternalStore } from 'react'

// The sheets up from the foot of a phone's screen (ui/sheet-grip.tsx), for an
// app to take its bar out of their way (components/host-state.tsx).
let count = 0
const listeners = new Set<() => void>()

/** One is up, until what this gives is run. */
export function sheetUp(): () => void {
  const add = (n: number) => {
    count += n
    for (const listener of listeners) listener()
  }
  add(1)
  return () => add(-1)
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether a sheet is up from the foot of the screen. */
export const useSheetUp = () => useSyncExternalStore(subscribe, () => count > 0)
