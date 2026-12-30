import { useCallback, useEffect, useRef, useState } from 'react'

import { useKeptState } from '@/lib/kept-state.ts'

/**
 * What a section of a settings page is about, for it to be drawn in a
 * `Pending`: as it was last known, or null, until the server answers. Until
 * then it is `waiting`, and not to be changed, as the answer would put it back.
 * `name` is what it is kept by.
 */
export function useSectionData<T>(name: string, load: () => Promise<T>) {
  const [value, setValue] = useKeptState<T | null>(`section:${name}`, null)
  const [state, setState] = useState<'waiting' | 'in' | 'failed'>('waiting')
  const latest = useRef(load)
  latest.current = load
  const here = useRef(true)
  const reload = useCallback(
    () =>
      latest.current().then(
        (loaded) => {
          if (!here.current) return
          setValue(loaded)
          setState('in')
        },
        () => {
          if (here.current) setState((now) => (now === 'in' ? now : 'failed'))
        },
      ),
    [setValue],
  )
  useEffect(() => {
    here.current = true
    void reload()
    return () => {
      here.current = false
    }
  }, [reload])
  return {
    value,
    setValue: setValue as (value: T) => void,
    reload,
    waiting: state === 'waiting',
    /** Nothing to draw, and nothing to come. */
    missing: state === 'failed' && value === null,
  }
}
