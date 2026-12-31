import { isIos } from '@/lib/install.ts'

// The size an iPhone or iPad draws its body text at until its owner chooses
// another, and how far from it the page goes along: past these it is laid out
// for no phone. index.html has the same.
const USUAL = 17
const LEAST = 0.85
const MOST = 1.35

/**
 * Has the page's text go with the size chosen in the settings of an iPhone or
 * iPad (`--phone-text` in styles.css), which its apps follow and a page does
 * not by itself. Android's web views and browsers enlarge a page's text on
 * their own. It may be changed with the page still there, from the Control
 * Center or beside it on an iPad, so a letter's width in the phone's own text
 * is watched, out of sight.
 */
export function followPhoneText() {
  if (!isIos()) return
  const probe = document.createElement('span')
  probe.ariaHidden = 'true'
  probe.dataset.phoneText = ''
  // A browser that does not know the phone's text has the usual size: that of
  // the page around it would go with every change made here.
  probe.style.cssText = `font-size: ${USUAL}px; font: -apple-system-body; position: fixed; top: 0; left: 0; width: 1em; height: 1em; visibility: hidden; pointer-events: none` // i18n-ignore: CSS
  document.body.append(probe)
  const tell = () => {
    const size = parseFloat(getComputedStyle(probe).fontSize)
    const larger = Math.min(MOST, Math.max(LEAST, size / USUAL || 1))
    document.documentElement.style.setProperty('--phone-text', String(larger))
  }
  tell()
  new ResizeObserver(tell).observe(probe)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) tell()
  })
}

if (typeof window !== 'undefined') followPhoneText()
