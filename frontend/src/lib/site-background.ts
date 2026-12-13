// How the instance's background is drawn: the `background_*` server
// settings, as `/api/eunha/v1/instance` gives them, turned into the custom
// properties `.site-background-layer` in styles.css reads. The page sets them
// on the root; the Appearance settings' preview sets the same on itself.

export type BackgroundFit = 'cover' | 'contain' | 'tile' | 'stretch' | 'original'

export interface BackgroundOptions {
  fit: BackgroundFit
  /** Percent from the picture's left and top edges. */
  focal_point: [number, number]
  tile_width: number | null
  fill: string | null
  fade: number
  dark_fade: number
  blur: number
  dark: string | null
  portrait: string | null
  phones: 'none' | 'drawer'
}

export const DEFAULT_BACKGROUND_OPTIONS: BackgroundOptions = {
  fit: 'cover',
  focal_point: [50, 50],
  tile_width: null,
  fill: null,
  fade: 0,
  dark_fade: 0,
  blur: 0,
  dark: null,
  portrait: null,
  phones: 'drawer',
}

const SIZE: Record<BackgroundFit, string> = {
  cover: 'cover',
  contain: 'contain',
  tile: 'auto',
  stretch: '100% 100%',
  original: 'auto',
}

const url = (src: string) => `url(${JSON.stringify(src)})`

/** The custom properties for `image` drawn as `options` say. */
export function backgroundProperties(image: string, options: Partial<BackgroundOptions> = {}): Record<string, string> {
  const o = { ...DEFAULT_BACKGROUND_OPTIONS, ...options }
  const size = o.fit === 'tile' && o.tile_width ? `${o.tile_width}px auto` : SIZE[o.fit] ?? 'cover'
  const props: Record<string, string> = {
    '--sb-image': url(image),
    '--sb-size': size,
    '--sb-drawer-size': o.fit === 'tile' ? size : 'cover',
    '--sb-position': `${o.focal_point[0]}% ${o.focal_point[1]}%`,
    '--sb-repeat': o.fit === 'tile' ? 'repeat' : 'no-repeat',
    '--sb-fade': `${o.fade}%`,
    '--sb-fade-dark': `${o.dark_fade}%`,
    '--sb-blur': `${o.blur}px`,
  }
  if (o.fill) props['--sb-fill'] = o.fill
  if (o.dark) props['--sb-image-dark'] = url(o.dark)
  if (o.portrait) props['--sb-image-portrait'] = url(o.portrait)
  return props
}
