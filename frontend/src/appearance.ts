// How the page is drawn, beyond the colour scheme and palette ThemeProvider
// keeps. Two of these are Mastodon's account settings, `web.reduce_motion`
// and `web.contrast`, saved through the preferences API; text size and corner
// roundness are eunha's own and belong to the browser. The palette is
// ThemeProvider's, and the account's `web.theme_color` is handed to it here.
//
// All four are mirrored into one localStorage entry so index.html can set
// them before first paint; the account's saved values replace the mirrored
// ones when the preferences load.
import type { Preferences } from './security-api.ts'
import { PALETTE_EVENT, PALETTE_STORAGE_KEY, isPalette } from '@/components/theme-provider.tsx'

export const TEXT_SIZES = ['small', 'medium', 'large', 'larger'] as const
export type TextSize = (typeof TEXT_SIZES)[number]

export const CORNERS = ['square', 'rounded', 'round'] as const
export type Corners = (typeof CORNERS)[number]

export interface Appearance {
  reduceMotion: boolean
  highContrast: boolean
  textSize: TextSize
  corners: Corners
}

// index.html reads the same key and the same values.
const STORAGE_KEY = 'eunha-appearance'

const DEFAULT_APPEARANCE: Appearance = {
  reduceMotion: false,
  highContrast: false,
  textSize: 'medium',
  corners: 'rounded',
}

function read(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as
      | Partial<Appearance>
      | null
    if (!saved) return DEFAULT_APPEARANCE
    return {
      reduceMotion: saved.reduceMotion === true,
      highContrast: saved.highContrast === true,
      textSize: TEXT_SIZES.includes(saved.textSize as TextSize)
        ? (saved.textSize as TextSize)
        : 'medium',
      corners: CORNERS.includes(saved.corners as Corners) ? (saved.corners as Corners) : 'rounded',
    }
  } catch {
    return DEFAULT_APPEARANCE
  }
}

let current = read()

function apply(appearance: Appearance) {
  const root = document.documentElement.dataset
  if (appearance.reduceMotion) root.reduceMotion = ''
  else delete root.reduceMotion
  if (appearance.highContrast) root.contrast = 'high'
  else delete root.contrast
  root.textSize = appearance.textSize
  root.corners = appearance.corners
}

/** The appearance this browser is drawing with. */
export function getAppearance(): Appearance {
  return current
}

/** Changes some of the appearance, draws it and keeps it for the next load. */
export function setAppearance(changes: Partial<Appearance>): Appearance {
  current = { ...current, ...changes }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    // drawn for this page load only
  }
  apply(current)
  return current
}

/**
 * Takes the account's `web.reduce_motion`, `web.contrast` and, when it has
 * chosen one, its palette (`web.theme_color`).
 */
export function applyAccountAppearance(prefs: Preferences) {
  if (isPalette(prefs.theme_color)) {
    try {
      if (localStorage.getItem(PALETTE_STORAGE_KEY) !== prefs.theme_color) {
        localStorage.setItem(PALETTE_STORAGE_KEY, prefs.theme_color)
      }
    } catch {
      // drawn for this page load only
    }
    document.documentElement.dataset.palette = prefs.theme_color
    window.dispatchEvent(new CustomEvent(PALETTE_EVENT, { detail: prefs.theme_color }))
  }
  const reduceMotion = prefs.reduce_motion === true
  const highContrast = prefs.contrast === 'high'
  if (reduceMotion === current.reduceMotion && highContrast === current.highContrast) return
  setAppearance({ reduceMotion, highContrast })
}
