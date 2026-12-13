// The instance's background (`site_uploads`' `background`), drawn behind every
// page as Misskey draws its own, the way the Appearance settings say
// (lib/site-background.ts). The picture is a fixed layer of its own, so it can
// be blurred and faded without touching what stands on it; the stylesheet
// gives the frames grounds of their own while `data-site-background` is set.
// Mounted once, at the router's root.
import { useEffect, useState } from 'react'
import { getSiteBackground } from '../api.ts'
import { backgroundProperties } from '@/lib/site-background.ts'

export function SiteBackground() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    let cancelled = false
    const root = document.documentElement
    let names: string[] = []
    getSiteBackground().then((background) => {
      if (cancelled || !background) return
      const props = backgroundProperties(background.url, background.options ?? undefined)
      names = Object.keys(props)
      for (const [name, value] of Object.entries(props)) root.style.setProperty(name, value)
      root.dataset.siteBackground = ''
      root.dataset.siteBackgroundPhones = background.options?.phones ?? 'drawer'
      setShown(true)
    })
    return () => {
      cancelled = true
      for (const name of names) root.style.removeProperty(name)
      delete root.dataset.siteBackground
      delete root.dataset.siteBackgroundPhones
    }
  }, [])
  return shown ? <div className="site-background-layer" aria-hidden="true" /> : null
}
