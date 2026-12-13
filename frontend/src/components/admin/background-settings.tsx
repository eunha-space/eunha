// The Appearance settings' background: its three pictures and how they are
// drawn (the `background_*` settings), with a preview that draws them as the
// page will, through the same `.site-background-layer` (lib/site-background.ts).
import { useEffect, useMemo, useState, type MouseEvent } from 'react'

import type { AdminSettings, SiteUpload } from '../../admin-server-api.ts'
import { ChoiceSelect } from '@/components/admin/admin-common.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Slider } from '@/components/ui/slider.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { t } from '@/i18n.tsx'
import { cn } from '@/lib/utils.ts'
import { backgroundProperties, type BackgroundFit, type BackgroundOptions } from '@/lib/site-background.ts'

/** Every key this part of the form saves. */
export const BACKGROUND_KEYS = [
  'background',
  'background_dark',
  'background_portrait',
  'background_fit',
  'background_focal_point',
  'background_tile_width',
  'background_fill',
  'background_fade',
  'background_dark_fade',
  'background_blur',
  'background_phones',
] as const satisfies readonly (keyof AdminSettings)[]

export type BackgroundKey = (typeof BACKGROUND_KEYS)[number]
export const BACKGROUND_UPLOADS = ['background', 'background_dark', 'background_portrait'] as const

type Value = string | boolean | File | null | undefined

const FITS = {
  get cover() { return t({ id: 'eunha.admin.background.fit_cover', defaultMessage: 'Cover' }) },
  get contain() { return t({ id: 'eunha.admin.background.fit_contain', defaultMessage: 'Contain' }) },
  get tile() { return t({ id: 'eunha.admin.background.fit_tile', defaultMessage: 'Tile' }) },
  get stretch() { return t({ id: 'eunha.admin.background.fit_stretch', defaultMessage: 'Stretch' }) },
  get original() { return t({ id: 'eunha.admin.background.fit_original', defaultMessage: 'Original size' }) },
}

const FIT_HINTS: Record<BackgroundFit, () => string> = {
  cover: () => t({ id: 'eunha.admin.background.fit_cover_hint', defaultMessage: 'Fills the window and crops what does not fit, keeping the focal point in view. Best for photographs.' }),
  contain: () => t({ id: 'eunha.admin.background.fit_contain_hint', defaultMessage: 'The whole picture, as large as fits, with the fill colour around it.' }),
  tile: () => t({ id: 'eunha.admin.background.fit_tile_hint', defaultMessage: 'Repeats the picture across the window, starting from the focal point. For seamless patterns.' }),
  stretch: () => t({ id: 'eunha.admin.background.fit_stretch_hint', defaultMessage: 'Fills the window exactly, distorting the picture to do so. Only for art that survives it.' }),
  original: () => t({ id: 'eunha.admin.background.fit_original_hint', defaultMessage: 'At its own size, once, placed by the focal point, with the fill colour around it.' }),
}

const PHONES = {
  get drawer() { return t({ id: 'eunha.admin.background.phones_drawer', defaultMessage: 'Behind the navigation drawer' }) },
  get none() { return t({ id: 'eunha.admin.background.phones_none', defaultMessage: 'Not shown' }) },
}

/** A picture's address: the file about to be uploaded, else the saved one. */
function usePicture(value: Value, saved: SiteUpload | null): string | null {
  const file = value instanceof File ? value : null
  const objectUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }, [objectUrl])
  return objectUrl ?? saved?.url ?? null
}

const int = (value: Value, fallback: number) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(n) ? n : fallback
}

/** The draft as `/api/eunha/v1/instance` would give it once saved. */
function draftOptions(get: (key: BackgroundKey) => Value, dark: string | null, portrait: string | null): BackgroundOptions {
  const fit = (typeof get('background_fit') === 'string' ? get('background_fit') : 'cover') as BackgroundFit
  const [x, y] = String(get('background_focal_point') ?? '50,50').split(',').map((n) => int(n, 50))
  const fill = String(get('background_fill') ?? '')
  const fade = int(get('background_fade'), 0)
  return {
    fit,
    focal_point: [x ?? 50, y ?? 50],
    tile_width: int(get('background_tile_width'), 0) || null,
    fill: /^#[0-9a-f]{6}$/i.test(fill) ? fill : null,
    fade,
    dark_fade: int(get('background_dark_fade'), fade),
    blur: int(get('background_blur'), 0),
    dark,
    portrait,
    phones: get('background_phones') === 'none' ? 'none' : 'drawer',
  }
}

/** What the page's own rules pick for the layer by theme and window shape,
 *  picked here for the preview's. */
function previewLayer(options: BackgroundOptions, dark: boolean, shape: 'wide' | 'portrait'): Record<string, string> {
  const fade = dark ? options.dark_fade : options.fade
  const chain = [dark && '--sb-image-dark', shape === 'portrait' && '--sb-image-portrait', '--sb-image'].filter(Boolean) as string[]
  // i18n-ignore: CSS
  const current = chain.reduceRight((rest, name) => (rest ? `var(${name}, ${rest})` : `var(${name})`), '')
  return {
    '--sb-veil': `linear-gradient(color-mix(in oklab, var(--background) ${fade}%, transparent) 0 0)`,
    '--sb-current': current,
  }
}

function Segmented<T extends string>({ label, value, items, onChange }: { label: string; value: T; items: Record<T, string>; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {(Object.keys(items) as T[]).map((key) => (
        <Button key={key} type="button" size="sm" variant={value === key ? 'default' : 'outline'} aria-pressed={value === key} onClick={() => onChange(key)}>
          {items[key]}
        </Button>
      ))}
    </div>
  )
}

function Percent({ id, label, hint, value, max, unit = '%', blank, onChange }: {
  id: string
  label: string
  hint?: string
  value: number
  max: number
  unit?: string
  /** What a blank value stands for, when it may be left blank. */
  blank?: { label: string; on: boolean; onToggle: (on: boolean) => void }
  onChange: (n: number) => void
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <Label id={id}>{label}</Label>
        {!blank?.on && <span className="text-muted-foreground text-sm tabular-nums">{`${value}${unit}`}</span>}
      </div>
      {blank && (
        <Label className="text-muted-foreground text-xs font-normal">
          <Switch checked={blank.on} onCheckedChange={blank.onToggle} />
          {blank.label}
        </Label>
      )}
      {!blank?.on && (
        <Slider aria-labelledby={id} min={0} max={max} step={1} value={[value]} onValueChange={(v) => onChange(Array.isArray(v) ? v[0] : v)} />
      )}
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  )
}

export function BackgroundSettings({
  settings,
  get,
  set,
  renderUpload,
}: {
  settings: AdminSettings
  get: (key: BackgroundKey) => Value
  set: (key: BackgroundKey, value: string | File | null) => void
  /** The settings page's own upload field for one of the three pictures. */
  renderUpload: (key: (typeof BACKGROUND_UPLOADS)[number], label: string, hint: string) => React.ReactNode
}) {
  const main = usePicture(get('background'), settings.background)
  const dark = usePicture(get('background_dark'), settings.background_dark)
  const portrait = usePicture(get('background_portrait'), settings.background_portrait)
  const options = draftOptions(get, dark, portrait)
  const [previewDark, setPreviewDark] = useState(() => document.documentElement.classList.contains('dark'))
  const [previewShape, setPreviewShape] = useState<'wide' | 'portrait'>('wide')

  const focal = (e: MouseEvent<HTMLButtonElement>) => {
    // The picture's own box, inside the button's border.
    const box = (e.currentTarget.querySelector('img') ?? e.currentTarget).getBoundingClientRect()
    const x = Math.round(((e.clientX - box.left) / box.width) * 100)
    const y = Math.round(((e.clientY - box.top) / box.height) * 100)
    set('background_focal_point', `${Math.min(100, Math.max(0, x))},${Math.min(100, Math.max(0, y))}`)
  }
  const setFocalAxis = (axis: 0 | 1, n: number) => {
    const next = [...options.focal_point]
    next[axis] = Math.min(100, Math.max(0, Math.round(n || 0)))
    set('background_focal_point', next.join(','))
  }

  return (
    <div className="space-y-6">
      {renderUpload(
        'background',
        t({ id: 'eunha.admin.settings.background', defaultMessage: 'Background' }),
        t({ id: 'eunha.admin.settings.background_hint', defaultMessage: 'WEBP, PNG, GIF or JPG. Drawn behind every page, as large as the window.' }),
      )}

      {main && (
        <>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{t({ id: 'eunha.admin.background.preview', defaultMessage: 'Preview' })}</span>
              <div className="flex gap-3">
                <Segmented
                  label={t({ id: 'eunha.admin.background.preview_theme', defaultMessage: 'Preview theme' })}
                  value={previewDark ? 'dark' : 'light'}
                  items={{ light: t({ id: 'eunha.admin.background.light', defaultMessage: 'Light' }), dark: t({ id: 'eunha.admin.background.dark', defaultMessage: 'Dark' }) }}
                  onChange={(v) => setPreviewDark(v === 'dark')}
                />
                <Segmented
                  label={t({ id: 'eunha.admin.background.preview_window', defaultMessage: 'Preview window' })}
                  value={previewShape}
                  items={{ wide: t({ id: 'eunha.admin.background.wide', defaultMessage: 'Wide' }), portrait: t({ id: 'eunha.admin.background.tall', defaultMessage: 'Tall' }) }}
                  onChange={setPreviewShape}
                />
              </div>
            </div>
            <div className={cn(previewDark ? 'dark' : 'light', 'text-foreground')}>
              <div
                className={cn(
                  'bg-background relative mx-auto overflow-hidden rounded-lg border',
                  previewShape === 'wide' ? 'aspect-[16/10] w-full' : 'aspect-[10/16] w-56',
                )}
                style={backgroundProperties(main, options)}
                aria-hidden="true"
              >
                <div className="site-background-layer" data-preview="" style={previewLayer(options, previewDark, previewShape)} />
                {/* The page in outline: the rail's two cards and the reading
                    column, in proportion to a 1440px window. */}
                {previewShape === 'wide' ? (
                  <>
                    <div className="bg-sidebar/90 absolute top-[2%] left-[10%] h-[44%] w-[15.5%] rounded border backdrop-blur" />
                    <div className="bg-sidebar/90 absolute bottom-[2%] left-[10%] h-[8%] w-[15.5%] rounded border backdrop-blur" />
                    <div className="bg-background absolute inset-y-0 left-[26.7%] w-[46.6%] border-x p-[2%]">
                      <div className="bg-muted mb-[4%] h-[6%] rounded" />
                      <div className="bg-muted mb-[4%] h-[12%] rounded" />
                      <div className="bg-muted mb-[4%] h-[12%] rounded" />
                      <div className="bg-muted h-[12%] rounded" />
                    </div>
                    <div className="bg-card absolute top-[2%] left-[74.2%] h-[5%] w-[20%] rounded-full border" />
                    <div className="bg-card absolute top-[9%] left-[74.2%] h-[22%] w-[20%] rounded border" />
                  </>
                ) : (
                  <div className="bg-background absolute inset-x-[12%] inset-y-0 border-x" />
                )}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <Label>{t({ id: 'eunha.admin.background.fit', defaultMessage: 'Fit' })}</Label>
            <Segmented label={t({ id: 'eunha.admin.background.fit', defaultMessage: 'Fit' })} value={options.fit} items={FITS} onChange={(v) => set('background_fit', v)} />
            <p className="text-muted-foreground text-xs">{FIT_HINTS[options.fit]()}</p>
          </div>

          {options.fit === 'tile' && (
            <div className="space-y-1.5">
              <Label htmlFor="setting-background_tile_width">{t({ id: 'eunha.admin.background.tile_width', defaultMessage: 'Tile width' })}</Label>
              <Input
                id="setting-background_tile_width"
                type="number"
                min={16}
                max={4000}
                className="w-32"
                value={typeof get('background_tile_width') === 'string' ? (get('background_tile_width') as string) : ''}
                onChange={(e) => set('background_tile_width', e.target.value)}
              />
              <p className="text-muted-foreground text-xs">{t({ id: 'eunha.admin.background.tile_width_hint', defaultMessage: 'In pixels. Leave blank for the picture’s own width; half of it keeps a pattern sharp on high-density screens.' })}</p>
            </div>
          )}

          <div className="space-y-2">
            <span id="background-focal-label" className="text-sm font-medium">{t({ id: 'eunha.admin.background.focal_point', defaultMessage: 'Focal point' })}</span>
            <div className="flex flex-wrap items-start gap-4">
              <button
                type="button"
                aria-labelledby="background-focal-label"
                onClick={focal}
                className="relative w-48 shrink-0 cursor-crosshair overflow-hidden rounded border"
              >
                <img src={main} alt="" className="block w-full" draggable={false} />
                <span
                  className="border-background bg-primary absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow"
                  style={{ left: `${options.focal_point[0]}%`, top: `${options.focal_point[1]}%` }}
                />
              </button>
              <div className="min-w-48 flex-1 space-y-2">
                <p className="text-muted-foreground text-xs">{t({ id: 'eunha.admin.background.focal_point_hint', defaultMessage: 'Click the part of the picture to keep in view when a window crops it. Cover and Contain keep it in place; a tile starts from it.' })}</p>
                <div className="flex gap-3">
                  {([0, 1] as const).map((axis) => (
                    <Label key={axis} className="text-xs font-normal">
                      {axis === 0 ? t({ id: 'eunha.admin.background.from_left', defaultMessage: 'From the left' }) : t({ id: 'eunha.admin.background.from_top', defaultMessage: 'From the top' })}
                      <Input type="number" min={0} max={100} className="h-8 w-20" value={options.focal_point[axis]} onChange={(e) => setFocalAxis(axis, Number(e.target.value))} />
                      %
                    </Label>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="setting-background_fill">{t({ id: 'eunha.admin.background.fill', defaultMessage: 'Fill colour' })}</Label>
            <div className="flex flex-wrap items-center gap-3">
              <Label className="text-sm font-normal">
                <Switch checked={!options.fill} onCheckedChange={(on) => set('background_fill', on ? '' : '#14224a')} />
                {t({ id: 'eunha.admin.background.fill_page', defaultMessage: 'The page’s own colour' })}
              </Label>
              {options.fill && (
                <Input id="setting-background_fill" type="color" className="h-8 w-14 p-1" value={options.fill} onChange={(e) => set('background_fill', e.target.value)} />
              )}
            </div>
            <p className="text-muted-foreground text-xs">{t({ id: 'eunha.admin.background.fill_hint', defaultMessage: 'Shown around a picture that does not fill the window, and while it loads.' })}</p>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <Percent
              id="background-fade"
              label={t({ id: 'eunha.admin.background.fade', defaultMessage: 'Fade' })}
              hint={t({ id: 'eunha.admin.background.fade_hint', defaultMessage: 'Blends the picture into the page’s colour, to calm a busy one.' })}
              value={options.fade}
              max={90}
              onChange={(n) => set('background_fade', String(n))}
            />
            <Percent
              id="background-blur"
              label={t({ id: 'eunha.admin.background.blur', defaultMessage: 'Blur' })}
              value={options.blur}
              max={20}
              unit=" px"
              onChange={(n) => set('background_blur', String(n))}
            />
          </div>

          <div className="space-y-4">
            <h3 className="text-sm font-semibold">{t({ id: 'eunha.admin.background.dark_theme', defaultMessage: 'In the dark theme' })}</h3>
            {renderUpload(
              'background_dark',
              t({ id: 'eunha.admin.background.dark_picture', defaultMessage: 'Dark picture' }),
              t({ id: 'eunha.admin.background.dark_picture_hint', defaultMessage: 'Optional. Drawn instead of the background in the dark theme.' }),
            )}
            <Percent
              id="background-dark-fade"
              label={t({ id: 'eunha.admin.background.dark_fade', defaultMessage: 'Fade in the dark theme' })}
              value={options.dark_fade}
              max={90}
              blank={{
                label: t({ id: 'eunha.admin.background.same_as_light', defaultMessage: 'Same as the light theme' }),
                on: typeof get('background_dark_fade') !== 'string' || get('background_dark_fade') === '',
                onToggle: (on) => set('background_dark_fade', on ? '' : String(options.fade)),
              }}
              onChange={(n) => set('background_dark_fade', String(n))}
            />
          </div>

          <div className="space-y-4">
            <h3 className="text-sm font-semibold">{t({ id: 'eunha.admin.background.tall_windows', defaultMessage: 'Tall windows and phones' })}</h3>
            {renderUpload(
              'background_portrait',
              t({ id: 'eunha.admin.background.portrait_picture', defaultMessage: 'Portrait picture' }),
              t({ id: 'eunha.admin.background.portrait_picture_hint', defaultMessage: 'Optional. Drawn instead in a window taller than it is wide, for a picture whose subject a narrow crop would lose.' }),
            )}
            <div className="space-y-1.5">
              <Label>{t({ id: 'eunha.admin.background.phones', defaultMessage: 'On phones' })}</Label>
              <ChoiceSelect
                label={t({ id: 'eunha.admin.background.phones', defaultMessage: 'On phones' })}
                value={options.phones}
                items={PHONES}
                onChange={(v) => set('background_phones', v)}
              />
              <p className="text-muted-foreground text-xs">{t({ id: 'eunha.admin.background.phones_hint', defaultMessage: 'A phone’s reading column fills the screen and hides the background, so it can be shown behind the navigation drawer instead.' })}</p>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
