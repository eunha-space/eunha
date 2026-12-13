// The instance's background (`site_uploads`' `background`), drawn behind every
// page as Misskey draws its own: the stylesheet takes it from
// `--site-background` and gives the frames grounds of their own while
// `data-site-background` is set. Mounted once, at the router's root.
import { useEffect } from 'react'
import { getSiteBackground } from '../api.ts'

export function SiteBackground() {
  useEffect(() => {
    let cancelled = false
    const root = document.documentElement
    getSiteBackground().then((url) => {
      if (cancelled || !url) return
      root.style.setProperty('--site-background', `url(${JSON.stringify(url)})`)
      root.dataset.siteBackground = ''
    })
    return () => {
      cancelled = true
      root.style.removeProperty('--site-background')
      delete root.dataset.siteBackground
    }
  }, [])
  return null
}
