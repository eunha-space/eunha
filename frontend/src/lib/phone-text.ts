import { isIos } from '@/lib/install.ts'

// The size an iPhone or iPad draws its body text at until its owner chooses
// another, and how far from it the page goes along: past these it is laid out
// for no phone. index.html has the same.
const USUAL = 17
const LEAST = 0.85
const MOST = 1.35

/** How much larger the owner of this iPhone or iPad has text drawn than usual. */
function chosen(): number {
  const probe = document.createElement('span')
  probe.style.font = '-apple-system-body'
  probe.style.position = 'absolute'
  document.body.append(probe)
  const size = parseFloat(getComputedStyle(probe).fontSize)
  probe.remove()
  return Math.min(MOST, Math.max(LEAST, size / USUAL || 1))
}

/**
 * Has the page's text go with the size chosen in the settings of an iPhone or
 * iPad (`--phone-text` in styles.css), which its apps follow and a page does
 * not by itself. Android's web views and browsers enlarge a page's text on
 * their own. The settings are another app, so it is looked at as the page is
 * come back to.
 */
export function followPhoneText() {
  if (!isIos()) return
  const tell = () => document.documentElement.style.setProperty('--phone-text', String(chosen()))
  tell()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) tell()
  })
}

if (typeof window !== 'undefined') followPhoneText()
