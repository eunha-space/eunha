import { useSyncExternalStore } from 'react'

import { deleteStatus } from '../api.ts'
import { forgetOwnPost } from './own-posts.ts'

// The posts deleted from here since the page was loaded. A post is held in
// many places at once: the feed it is in, the feeds kept for going back, its
// thread. Its cards all ask here, so that none of them draws it again.
let deleted: ReadonlySet<string> = new Set()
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
  markDeleted(id)
}

/** Takes a post off everything that shows it, once it is deleted anywhere. */
export function markDeleted(id: string) {
  forgetOwnPost(id)
  deleted = new Set([...deleted, id])
  listeners.forEach((listener) => listener())
}

/** Every post known to be deleted, for a page that has to do without them. */
export const useDeletedPosts = () => useSyncExternalStore(subscribe, () => deleted)

export const useIsDeleted = (id: string) => useSyncExternalStore(subscribe, () => deleted.has(id))
