import { useCallback, useLayoutEffect, useRef } from 'react'

// What the keyboard shortcuts (`KeyboardShortcuts`) do to the selected post.
// Each post card registers its own, so a shortcut does exactly what the
// card's button or menu item would, a visitor's included.
export type PostShortcuts = {
  like: () => void
  reply: () => void
  repost: () => void
  share: () => void
  bookmark: () => void
  mute: () => void
  block: () => void
  open: () => void
  media: () => void
}

const posts = new WeakMap<Element, () => Partial<PostShortcuts>>()

// A post card is marked `data-post` and takes focus (`tabIndex={-1}`): the
// selected post is the one holding focus, or holding what has it, so a post
// clicked into is selected as well as one reached with J and K.
export const POST_SELECTOR = '[data-post]'

/** The ref for a post card's root, which registers the card's shortcuts: all
 *  of them, or for a card without buttons only those that make sense there. */
export function usePostShortcuts(actions: Partial<PostShortcuts>) {
  const latest = useRef(actions)
  useLayoutEffect(() => {
    latest.current = actions
  })
  return useCallback((el: HTMLElement | null) => {
    if (!el) return
    posts.set(el, () => latest.current)
    return () => {
      posts.delete(el)
    }
  }, [])
}

export function shortcutsOf(el: Element): Partial<PostShortcuts> | null {
  return posts.get(el)?.() ?? null
}
