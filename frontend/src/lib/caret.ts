/** Where the word being typed, from `start` to the caret, is in the window. */
export function wordBox(field: HTMLTextAreaElement, start: number): DOMRect {
  const style = getComputedStyle(field)
  const mirror = document.createElement('div')
  for (const property of [
    'box-sizing', 'width', 'padding', 'border', 'font', 'letter-spacing', 'line-height', 'tab-size', 'direction',
  ]) {
    mirror.style.setProperty(property, style.getPropertyValue(property))
  }
  Object.assign(mirror.style, {
    position: 'fixed', top: '0', left: '0', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
  })
  const caret = field.selectionStart
  const word = document.createElement('span')
  // Something with no width for no word at all, which is on no line otherwise.
  word.textContent = field.value.slice(start, caret) || '\u200b'
  mirror.append(field.value.slice(0, start), word)
  document.body.append(mirror)
  // At the page's corner, so where it is there is where it is in the field.
  const at = word.getBoundingClientRect()
  mirror.remove()
  const box = field.getBoundingClientRect()
  return new DOMRect(box.left + at.left, box.top + at.top - field.scrollTop, at.width, at.height)
}

export function scrollerOf(el: Element): Element | null {
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(up).overflowY)) return up
  }
  return document.scrollingElement
}

/** Room kept between the line written on and the edge of what scrolls. */
const GAP = 8

/**
 * Scrolls `scroller`, no further than it takes, for what has the focus in it to
 * be seen: a field, and of a text field that may be taller than what is seen,
 * the line the caret is on.
 */
export function showFocused(scroller: Element): void {
  const field = document.activeElement
  if (!field || field === scroller || !scroller.contains(field)) return
  let { top, bottom } = field.getBoundingClientRect()
  if (field instanceof HTMLTextAreaElement) {
    // Text being selected is where the finger is.
    if (field.selectionStart !== field.selectionEnd) return
    // A field that scrolls by itself has the caret within its edges.
    const line = wordBox(field, field.selectionStart)
    const fieldTop = top
    top = Math.max(fieldTop, Math.min(line.top, bottom - line.height))
    bottom = Math.min(bottom, Math.max(line.bottom, fieldTop + line.height))
  }
  const seen = scroller.getBoundingClientRect()
  const under = bottom + GAP - seen.bottom
  const over = seen.top - (top - GAP)
  if (under > 0) scroller.scrollBy({ top: under, behavior: 'instant' })
  else if (over > 0) scroller.scrollBy({ top: -over, behavior: 'instant' })
}
