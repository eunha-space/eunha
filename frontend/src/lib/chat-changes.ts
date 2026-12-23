import { useEffect, useRef } from 'react'

import type { mastodon } from '../masto.ts'

const CHAT_CHANGED = 'eunha:chat-changed'

/**
 * Tells the page that `conversation` changed, or, with `null`, that any may
 * have. Whether the badge should ask again: not when the chat on screen took
 * the message as read.
 */
export function chatChanged(conversation: mastodon.v1.Conversation | null): boolean {
  return window.dispatchEvent(new CustomEvent(CHAT_CHANGED, { detail: conversation, cancelable: true }))
}

/** `onChange` returns true when it sees to the message being read. */
export function useChatChanges(onChange: (conversation: mastodon.v1.Conversation | null) => boolean | void) {
  const latest = useRef(onChange)
  useEffect(() => {
    latest.current = onChange
  })
  useEffect(() => {
    const listener = (e: Event) => {
      if (latest.current((e as CustomEvent<mastodon.v1.Conversation | null>).detail)) e.preventDefault()
    }
    window.addEventListener(CHAT_CHANGED, listener)
    return () => window.removeEventListener(CHAT_CHANGED, listener)
  }, [])
}
