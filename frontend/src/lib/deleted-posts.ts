import { useSyncExternalStore } from 'react'

import { deleteStatus } from '../api.ts'

// The posts deleted from here since the page was loaded. A post is held in
// many places at once: the feed it is in, the feeds kept for going back, its
// thread. Its cards all ask here, so that none of them draws it again.
const deleted = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Deletes the reader's post, and takes it off everything that shows it. */
export async function deletePost(id: string, token: string): Promise<void> {
  await deleteStatus(id, token)
  deleted.add(id)
  listeners.forEach((listener) => listener())
}

export const useIsDeleted = (id: string) => useSyncExternalStore(subscribe, () => deleted.has(id))
