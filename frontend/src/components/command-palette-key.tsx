import { Suspense, useEffect, useState } from 'react'

import { fetchLater, lazyPage } from '@/lib/lazy-page.ts'
import { shortcutKey } from '@/lib/shortcut-key.ts'

const palette = () => import('@/components/command-palette.tsx')
const CommandPalette = lazyPage(() => palette().then((module) => module.CommandPalette))

// Command on Apple's systems, Control elsewhere: on a Mac, Control-K in a
// text field deletes to the end of the line.
const apple = /Mac|iPhone|iPad/.test(navigator.platform)

// Cmd K, which opens the palette and closes it. The palette itself is fetched
// apart, and by a phone not at all, as it has no such key.
export function CommandPaletteKey() {
  const [open, setOpen] = useState(false)
  const [asked, setAsked] = useState(false)

  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) fetchLater(palette)
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (shortcutKey(event).toLowerCase() !== 'k' || !(apple ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.isComposing) return
      event.preventDefault()
      setAsked(true)
      setOpen((now) => !now)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!asked) return null
  return (
    <Suspense fallback={null}>
      <CommandPalette open={open} onOpenChange={setOpen} />
    </Suspense>
  )
}
