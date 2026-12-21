import { createContext, useContext, useEffect, useState } from 'react'
import { t } from '@/i18n.tsx'

type Theme = 'dark' | 'light' | 'system'

// index.html repeats these keys to set the palette before first paint.
export const PALETTES = {
  get mint() { return t({ id: 'eunha.theme_provider.mint', defaultMessage: 'Mint' }) },
  get lilac() { return t({ id: 'eunha.theme_provider.lilac', defaultMessage: 'Lilac' }) },
  get ocean() { return t({ id: 'eunha.theme_provider.ocean', defaultMessage: 'Ocean' }) },
  get rose() { return t({ id: 'eunha.theme_provider.rose', defaultMessage: 'Rose' }) },
  get amber() { return t({ id: 'eunha.theme_provider.amber', defaultMessage: 'Amber' }) },
} as const

export type Palette = keyof typeof PALETTES

export const isPalette = (value: unknown): value is Palette =>
  typeof value === 'string' && Object.hasOwn(PALETTES, value)

/**
 * What a page may draw with: one of eunha's palettes, or `custom`, the
 * administrator's own accent (`site_look`), only while the site has one —
 * its colours come with the page, and without them it would draw nothing.
 */
export type DrawnPalette = Palette | 'custom'

export const siteHasCustomPalette = () =>
  document.documentElement.dataset.sitePalette === 'custom'

export const isDrawnPalette = (value: unknown): value is DrawnPalette =>
  isPalette(value) || (value === 'custom' && siteHasCustomPalette())

/** Where ThemeProvider keeps the browser's palette (index.html reads it too). */
export const PALETTE_STORAGE_KEY = 'eunha-theme-palette'

/** The window event that hands ThemeProvider the account's palette. */
export const PALETTE_EVENT = 'eunha:palette'

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  storageKey?: string
}

type ThemeProviderState = {
  theme: Theme
  palette: DrawnPalette
  setPalette: (palette: DrawnPalette) => void
  setTheme: (theme: Theme) => void
}

const initialState: ThemeProviderState = {
  theme: 'system',
  palette: 'mint',
  setPalette: () => null,
  setTheme: () => null,
}

const ThemeProviderContext = createContext<ThemeProviderState>(initialState)

export function ThemeProvider({
  children,
  defaultTheme = 'system',
  storageKey = 'eunha-theme',
  ...props
}: ThemeProviderProps) {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem(storageKey) as Theme) || defaultTheme,
  )

  const paletteKey = `${storageKey}-palette`
  const [palette, setPalette] = useState<DrawnPalette>(() => {
    const saved = localStorage.getItem(paletteKey)
    if (isDrawnPalette(saved)) return saved
    // The site's palette, which the server puts on <html> from its
    // `theme_color` setting.
    const site = document.documentElement.dataset.sitePalette
    return isDrawnPalette(site) ? site : 'mint'
  })

  // The account's palette arrives with its preferences (appearance.ts).
  useEffect(() => {
    const onAccountPalette = (event: Event) => {
      const chosen = (event as CustomEvent<unknown>).detail
      if (isDrawnPalette(chosen)) setPalette(chosen)
    }
    window.addEventListener(PALETTE_EVENT, onAccountPalette)
    return () => window.removeEventListener(PALETTE_EVENT, onAccountPalette)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.palette = palette
  }, [palette])

  useEffect(() => {
    const root = window.document.documentElement
    const mq = window.matchMedia('(prefers-color-scheme: dark)')

    const apply = () => {
      root.classList.remove('light', 'dark')
      const resolved =
        theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme
      root.classList.add(resolved)
    }

    apply()

    // While following the system, keep up with OS changes live.
    if (theme === 'system') {
      mq.addEventListener('change', apply)
      return () => mq.removeEventListener('change', apply)
    }
  }, [theme])

  const value = {
    theme,
    palette,
    // The site's own accent is not kept as the browser's choice: it is the
    // site's, and goes when the site changes it.
    setPalette: (palette: DrawnPalette) => {
      if (palette === 'custom') localStorage.removeItem(paletteKey)
      else localStorage.setItem(paletteKey, palette)
      setPalette(palette)
    },
    setTheme: (theme: Theme) => {
      localStorage.setItem(storageKey, theme)
      setTheme(theme)
    },
  }

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export const useTheme = () => {
  const context = useContext(ThemeProviderContext)
  if (context === undefined)
    throw new Error('useTheme must be used within a ThemeProvider')
  return context
}
