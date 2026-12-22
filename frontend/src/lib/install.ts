import { useSyncExternalStore } from 'react'

// Installing the web app, as the drawer's and the account menu's Install app
// offers it. Chrome, Edge and Samsung Internet say a page may be installed
// with `beforeinstallprompt`, whose `prompt()` opens the browser's own install
// window; Safari on iPhone and iPad has no such event, and only the Share
// menu's Add to Home Screen installs, so the offer there explains the steps.
// Firefox installs nothing, and an app already open as installed needs no
// offer, so neither shows one.

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export type InstallKind = 'prompt' | 'ios' | null

let deferred: InstallPromptEvent | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

// The event comes once, early, often before React has drawn anything, so it
// is caught when this module loads (main.tsx imports it first).
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Kept for the Install app row, in place of Chrome's own infobar.
    event.preventDefault()
    deferred = event as InstallPromptEvent
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    notify()
  })
}

/** Whether the page is open as an installed app, not in a browser's tab. */
export function isStandalone() {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

// iPhone and iPad (iPadOS calls itself a Mac with a touch screen). Every
// browser there installs through the Share menu, as Safari does.
export function isIos() {
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

/**
 * The attributes of a link that leaves the site. A new tab does it, but for
 * the app installed on an iPhone or iPad, which has no tabs and opens one in
 * a sheet over itself; `x-safari-https:` hands the address to Safari instead.
 */
export function leavingLink(url: string): { href: string; target?: string; rel: string } {
  const rel = 'noopener noreferrer'
  if (isStandalone() && isIos()) return { href: url.replace(/^https?:/i, (scheme) => `x-safari-${scheme.toLowerCase()}`), rel }
  return { href: url, target: '_blank', rel }
}

/**
 * Runs `then` once a `leavingLink` just followed is under way. Closing an
 * overlay goes back in the history, which calls off a jump to Safari that has
 * not happened yet; so there it waits for the app to leave the screen.
 */
export function whenLeft(then: () => void) {
  if (isStandalone() && isIos()) document.addEventListener('visibilitychange', then, { once: true })
  else then()
}

function current(): InstallKind {
  if (isStandalone()) return null
  if (deferred) return 'prompt'
  return isIos() ? 'ios' : null
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** How this browser installs the app, or null where nothing is offered. */
export function useInstallKind(): InstallKind {
  return useSyncExternalStore(subscribe, current, () => null)
}

let showIosSteps: (() => void) | null = null

/** Lets the one dialog of iPhone steps be opened from anywhere. */
export function setIosStepsOpener(open: (() => void) | null) {
  showIosSteps = open
}

/** Opens the browser's install window, or on iPhone and iPad the steps. */
export async function installApp() {
  if (deferred) {
    const event = deferred
    // A prompt is good for one ask; Chrome sends another event if it may
    // ask again.
    deferred = null
    notify()
    await event.prompt()
    return
  }
  if (isIos()) showIosSteps?.()
}
