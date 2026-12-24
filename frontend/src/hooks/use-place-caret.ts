import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Puts a textarea's caret where a completion ends, as soon as the field holds
 * the completed text. A frame later is too late: a letter typed before it goes
 * in at the end, and the ones after it in front of that letter.
 */
export function usePlaceCaret(textareaRef: RefObject<HTMLTextAreaElement | null>) {
  const target = useRef<number | null>(null)
  // After every render, since the one that follows brings the text.
  useLayoutEffect(() => {
    const at = target.current
    if (at === null) return
    target.current = null
    const field = textareaRef.current
    if (!field) return
    field.focus()
    field.setSelectionRange(at, at)
  })
  return useCallback((at: number) => {
    target.current = at
  }, [])
}
