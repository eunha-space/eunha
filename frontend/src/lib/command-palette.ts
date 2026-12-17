// Opens the Cmd K palette (`CommandPalette`) from anywhere: the phone
// header's search button, which has no key to press.
const EVENT = 'eunha:open-command-palette'

export function openCommandPalette(): void {
  window.dispatchEvent(new Event(EVENT))
}

export function onOpenCommandPalette(listener: () => void): () => void {
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}
