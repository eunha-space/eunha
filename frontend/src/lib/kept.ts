import { getToken } from '../auth.ts'

/**
 * What was last known of up to `most` things, by id and by the account signed
 * in, until the page is reloaded: for a page to start from while it asks
 * again, in place of a placeholder.
 */
export function kept<T>(most: number) {
  const all = new Map<string, T>()
  const keyOf = (id: string) => JSON.stringify([getToken(), id])
  return {
    get: (id: string): T | undefined => all.get(keyOf(id)),
    set(id: string, value: T) {
      const key = keyOf(id)
      // As the newest, for the oldest to make room.
      all.delete(key)
      all.set(key, value)
      if (all.size > most) all.delete(all.keys().next().value!)
    },
  }
}
