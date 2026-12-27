import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import {
  createAd,
  getAdminAd,
  removeAdImage,
  setAdImage,
  updateAd,
  type Ad,
  type AdminAd,
  type AdParams,
  type AdPlacement,
  type AdTimeline,
} from '../../ads-api.ts'
import { getToken } from '../../auth.ts'
import { errorMessage } from '@/lib/utils.ts'
import { AdminError, AdminLayout } from '@/components/admin/admin-layout.tsx'
import { AdCard } from '@/components/ad-card.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { RowsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

const TIMELINES: { id: AdTimeline; label: () => string }[] = [
  { id: 'home', label: () => t({ id: 'eunha.admin.ads.timeline_home', defaultMessage: 'Following (home)' }) },
  { id: 'local', label: () => t({ id: 'eunha.admin.ads.timeline_local', defaultMessage: 'This server' }) },
  { id: 'public', label: () => t({ id: 'eunha.admin.ads.timeline_public', defaultMessage: 'Other servers' }) },
]

/** An ISO time as a `date` value, in the browser's zone. */
function toDateInput(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A `date` value as the start of that day in the browser's zone, or blank. */
function fromDateInput(value: string): string {
  if (!value) return ''
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function initialParams(ad: AdminAd | null): AdParams {
  return {
    advertiser: ad?.advertiser ?? '',
    text: ad?.text ?? '',
    link_url: ad?.link.url ?? '',
    link_title: ad?.link.title ?? '',
    link_description: ad?.link.description ?? '',
    image_description: ad?.image?.description ?? '',
    placement: ad?.placement ?? 'timeline',
    // A sidebar ad has none; these are what it starts with if it is moved.
    timelines: ad?.timelines.length ? ad.timelines : ['home', 'local'],
    language: ad?.language ?? '',
    signed_out: ad?.signed_out ?? false,
    starts_at: toDateInput(ad?.starts_at ?? null),
    ends_at: toDateInput(ad?.ends_at ?? null),
    daily_per_member: ad?.daily_per_member ?? 2,
    max_impressions: ad?.max_impressions != null ? String(ad.max_impressions) : '',
    hideable: ad?.hideable ?? true,
    in_timelines: ad?.in_timelines ?? false,
  }
}

function AdForm({ initial, onSaved }: { initial: AdminAd | null; onSaved: (ad: AdminAd) => void }) {
  const token = getToken() ?? ''
  const navigate = useNavigate()
  const [params, setParams] = useState<AdParams>(() => initialParams(initial))
  // Only for a sidebar ad, which starts without a limit unless it had one.
  const [noDailyLimit, setNoDailyLimit] = useState(initial ? initial.daily_per_member === null : true)
  const [file, setFile] = useState<File | null>(null)
  const [dropImage, setDropImage] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dark, setDark] = useState(false)
  const [phone, setPhone] = useState(false)

  const set = <K extends keyof AdParams>(key: K, value: AdParams[K]) => setParams((p) => ({ ...p, [key]: value }))

  // A chosen picture is shown as it is; the server cuts it to 1.91:1, as
  // the preview's frame does.
  const fileUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => {
    if (fileUrl) URL.revokeObjectURL(fileUrl)
  }, [fileUrl])

  const inSidebar = params.placement === 'sidebar'
  const unlimited = inSidebar && noDailyLimit
  // Only a link drawn as a preview, as in a timeline, needs a title.
  const titleOptional = inSidebar && !params.in_timelines
  const preview: Ad = {
    id: initial?.id ?? 'preview',
    placement: params.placement,
    advertiser: params.advertiser || t({ id: 'eunha.admin.ads.advertiser_placeholder', defaultMessage: 'Advertiser' }),
    domain: hostOf(params.link_url),
    text: params.text,
    link: { url: params.link_url, title: params.link_title || (titleOptional ? '' : t({ id: 'eunha.admin.ads.link_title_placeholder', defaultMessage: 'Link title' })), description: params.link_description },
    image: fileUrl
      ? { url: fileUrl, blurhash: null, description: params.image_description }
      : initial?.image && !dropImage
        ? { ...initial.image, description: params.image_description }
        : null,
    daily_per_member: unlimited ? null : Number(params.daily_per_member),
    hideable: params.hideable,
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    const body: AdParams = {
      ...params,
      starts_at: fromDateInput(params.starts_at),
      ends_at: fromDateInput(params.ends_at),
      daily_per_member: unlimited ? '' : params.daily_per_member,
    }
    try {
      let saved = initial ? await updateAd(token, initial.id, body) : await createAd(token, body)
      if (file) saved = await setAdImage(token, saved.id, file)
      else if (dropImage && saved.image) saved = await removeAdImage(token, saved.id)
      toast.success(
        initial
          ? t({ id: 'eunha.admin.ads.saved', defaultMessage: 'Ad saved.' })
          : t({ id: 'eunha.admin.ads.created', defaultMessage: 'Ad created.' }),
      )
      if (!initial) {
        navigate('/admin/ads')
        return
      }
      // The form stays, for the next change. The picture is the ad's now, so
      // saving again must not send or remove it again.
      onSaved(saved)
      setFile(null)
      setDropImage(false)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-wrap items-start gap-6">
      <form onSubmit={submit} className="min-w-0 flex-[999_1_28rem] space-y-5">
        <section className="space-y-3 rounded-xl border p-4">
          <h2 className="font-semibold">{t({ id: 'eunha.admin.ads.what_it_says', defaultMessage: 'What it says' })}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ad-advertiser">{t({ id: 'eunha.admin.ads.advertiser', defaultMessage: 'Advertiser' })}</Label>
              <Input id="ad-advertiser" required maxLength={60} value={params.advertiser} onChange={(e) => set('advertiser', e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ad-link-url">{t({ id: 'eunha.admin.ads.link', defaultMessage: 'Link' })}</Label>
              <Input id="ad-link-url" type="url" required placeholder="https://" value={params.link_url} onChange={(e) => set('link_url', e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ad-text">{t({ id: 'eunha.admin.ads.text', defaultMessage: 'Text' })}</Label>
            <Textarea id="ad-text" rows={3} maxLength={280} value={params.text} onChange={(e) => set('text', e.target.value)} />
            <p className="text-muted-foreground text-xs">
              {t({ id: 'eunha.admin.ads.text_hint', defaultMessage: 'Up to 280 characters, as plain text.' })}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ad-link-title">{t({ id: 'eunha.admin.ads.link_title', defaultMessage: 'Link title' })}</Label>
              <Input id="ad-link-title" required={!titleOptional} placeholder={titleOptional ? t({ id: 'eunha.admin.ads.optional', defaultMessage: 'Optional' }) : undefined} maxLength={100} value={params.link_title} onChange={(e) => set('link_title', e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ad-link-description">{t({ id: 'eunha.admin.ads.link_description', defaultMessage: 'Link description' })}</Label>
              <Input id="ad-link-description" maxLength={200} value={params.link_description} onChange={(e) => set('link_description', e.target.value)} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ad-image">{t({ id: 'eunha.admin.ads.image', defaultMessage: 'Picture' })}</Label>
              <Input
                // Emptied once its file is the ad's picture.
                key={initial?.image?.url}
                id="ad-image"
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null)
                  setDropImage(false)
                }}
              />
              <p className="text-muted-foreground text-xs">
                {t({ id: 'eunha.admin.ads.image_hint', defaultMessage: 'Cut to 1.91:1 (1200 by 628), as a link preview is.' })}
              </p>
              {initial?.image && !file && (
                <Label className="text-xs font-normal">
                  <Checkbox checked={dropImage} onCheckedChange={(on) => setDropImage(on === true)} />
                  {t({ id: 'eunha.admin.ads.remove_image', defaultMessage: 'Remove the picture' })}
                </Label>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="ad-image-description">{t({ id: 'eunha.admin.ads.image_description', defaultMessage: 'Picture description' })}</Label>
              <Input id="ad-image-description" maxLength={200} value={params.image_description} onChange={(e) => set('image_description', e.target.value)} />
            </div>
          </div>
        </section>

        <section className="space-y-3 rounded-xl border p-4">
          <h2 className="font-semibold">{t({ id: 'eunha.admin.ads.where_and_when', defaultMessage: 'Where and when' })}</h2>
          <div className="space-y-1.5">
            <p id="ad-placement" className="text-sm font-medium">{t({ id: 'eunha.admin.ads.placement', defaultMessage: 'Placement' })}</p>
            <RadioGroup
              aria-labelledby="ad-placement"
              value={params.placement}
              onValueChange={(value) => set('placement', value as AdPlacement)}
              className="flex flex-wrap gap-x-5 gap-y-1.5"
            >
              <Label className="text-sm font-normal">
                <RadioGroupItem value="timeline" />
                {t({ id: 'eunha.admin.ads.placement_timeline', defaultMessage: 'Timeline' })}
              </Label>
              <Label className="text-sm font-normal">
                <RadioGroupItem value="sidebar" />
                {t({ id: 'eunha.admin.ads.placement_sidebar', defaultMessage: 'Sidebar' })}
              </Label>
            </RadioGroup>
            {inSidebar && (
              <p className="text-muted-foreground text-xs">
                {t({
                  id: 'eunha.admin.ads.placement_sidebar_hint',
                  defaultMessage: 'On every page with a right sidebar. Phones and narrow windows have none.',
                })}
              </p>
            )}
          </div>
          {inSidebar && (
            <div className="space-y-1">
              <Label className="text-sm font-normal">
                <Checkbox checked={params.in_timelines} onCheckedChange={(on) => set('in_timelines', on === true)} />
                {t({ id: 'eunha.admin.ads.in_timelines', defaultMessage: 'Also show in timelines where there’s no sidebar' })}
              </Label>
              <p className="text-muted-foreground text-xs">
                {t({
                  id: 'eunha.admin.ads.in_timelines_hint',
                  defaultMessage: 'On phones and in narrow windows, between posts, until the reader hides it or it reaches its daily limit. It shows even while timeline ads are off.',
                })}
              </p>
            </div>
          )}
          {!inSidebar && <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-sm font-medium">{t({ id: 'eunha.admin.ads.timelines', defaultMessage: 'Timelines' })}</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-1.5">
              {TIMELINES.map((tl) => (
                <Label key={tl.id} className="text-sm font-normal">
                  <Checkbox
                    checked={params.timelines.includes(tl.id)}
                    onCheckedChange={(on) =>
                      set('timelines', on === true ? [...params.timelines, tl.id] : params.timelines.filter((x) => x !== tl.id))
                    }
                  />
                  {tl.label()}
                </Label>
              ))}
            </div>
          </fieldset>}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="ad-language">{t({ id: 'eunha.admin.ads.language', defaultMessage: 'Interface language' })}</Label>
              <Input id="ad-language" placeholder={t({ id: 'eunha.admin.ads.any_language', defaultMessage: 'Any, or a code such as ko' })} maxLength={3} value={params.language} onChange={(e) => set('language', e.target.value.toLowerCase())} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ad-starts">{t({ id: 'eunha.admin.ads.starts', defaultMessage: 'Starts' })}</Label>
              <Input id="ad-starts" type="date" value={params.starts_at} onChange={(e) => set('starts_at', e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ad-ends">{t({ id: 'eunha.admin.ads.ends', defaultMessage: 'Ends' })}</Label>
              <Input id="ad-ends" type="date" value={params.ends_at} onChange={(e) => set('ends_at', e.target.value)} />
            </div>
          </div>
          <Label className="text-sm font-normal">
            <Switch checked={params.signed_out} onCheckedChange={(on) => set('signed_out', on)} />
            {t({ id: 'eunha.admin.ads.signed_out', defaultMessage: 'Also show to visitors who are not signed in' })}
          </Label>
        </section>

        <section className="space-y-3 rounded-xl border p-4">
          <h2 className="font-semibold">{t({ id: 'eunha.admin.ads.limits', defaultMessage: 'Limits' })}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ad-daily">{t({ id: 'eunha.admin.ads.daily_per_member', defaultMessage: 'Times one person sees it a day' })}</Label>
              <Input
                id="ad-daily"
                type="number"
                min={1}
                max={20}
                disabled={unlimited}
                placeholder={t({ id: 'eunha.admin.ads.no_limit', defaultMessage: 'No limit' })}
                value={unlimited ? '' : params.daily_per_member}
                onChange={(e) => set('daily_per_member', Number(e.target.value))}
              />
              {inSidebar && (
                <>
                  <Label className="text-sm font-normal">
                    <Checkbox checked={noDailyLimit} onCheckedChange={(on) => setNoDailyLimit(on === true)} />
                    {t({ id: 'eunha.admin.ads.no_daily_limit', defaultMessage: 'No daily limit' })}
                  </Label>
                  <p className="text-muted-foreground text-xs">
                    {t({
                      id: 'eunha.admin.ads.no_daily_limit_hint',
                      defaultMessage: 'It stays up all day, taking turns with any other sidebar ads. While it is up, it counts as shown about every five minutes.',
                    })}
                  </p>
                </>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="ad-max">{t({ id: 'eunha.admin.ads.max_impressions', defaultMessage: 'Times shown in all' })}</Label>
              <Input id="ad-max" type="number" min={1} placeholder={t({ id: 'eunha.admin.ads.no_limit', defaultMessage: 'No limit' })} value={params.max_impressions} onChange={(e) => set('max_impressions', e.target.value)} />
              <p className="text-muted-foreground text-xs">
                {t({ id: 'eunha.admin.ads.max_impressions_hint', defaultMessage: 'The ad stops once it has been shown this many times.' })}
              </p>
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-sm font-normal">
              <Switch checked={params.hideable} onCheckedChange={(on) => set('hideable', on)} />
              {t({ id: 'eunha.admin.ads.hideable', defaultMessage: 'Let people hide this ad' })}
            </Label>
            {!params.hideable && (
              <p className="text-muted-foreground text-xs">
                {t({
                  id: 'eunha.admin.ads.unhideable_hint',
                  defaultMessage: 'Its menu has no Hide, and people who hid it before see it again. Members can still report it.',
                })}
              </p>
            )}
          </div>
        </section>

        <div className="flex gap-2">
          <Button type="submit" disabled={saving || (!inSidebar && params.timelines.length === 0)}>
            {initial
              ? t({ id: 'eunha.admin.ads.save_changes', defaultMessage: 'Save changes' })
              : t({ id: 'eunha.admin.ads.create', defaultMessage: 'Create ad' })}
          </Button>
          <Button type="button" variant="outline" onClick={() => navigate('/admin/ads')}>
            {t({ id: 'eunha.admin.ads.cancel', defaultMessage: 'Cancel' })}
          </Button>
        </div>
      </form>

      <aside className="min-w-0 flex-[1_1_20rem] space-y-2 md:sticky md:top-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-muted-foreground text-sm font-medium">{t({ id: 'eunha.admin.ads.preview', defaultMessage: 'Preview' })}</span>
          <Label className="text-xs font-normal">
            <Switch checked={dark} onCheckedChange={setDark} />
            {t({ id: 'eunha.admin.ads.preview_dark', defaultMessage: 'Dark' })}
          </Label>
          {!inSidebar && (
            <Label className="text-xs font-normal">
              <Switch checked={phone} onCheckedChange={setPhone} />
              {t({ id: 'eunha.admin.ads.preview_phone', defaultMessage: 'Phone width' })}
            </Label>
          )}
        </div>
        <div className={dark ? 'dark' : undefined}>
          <div className={inSidebar ? 'max-w-[18rem]' : phone ? 'max-w-[22rem]' : undefined}>
            <AdCard ad={preview} placement={params.placement} signedIn preview className="bg-background text-foreground rounded-xl border" />
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          {t({
            id: 'eunha.admin.ads.label_note',
            defaultMessage: 'The Ad label always comes first, in each reader’s language, and can’t be turned off.',
          })}
        </p>
      </aside>
    </div>
  )
}

/** New ad, and editing one. */
export default function AdEdit() {
  const { id } = useParams()
  const token = getToken() ?? ''
  const [ad, setAd] = useState<AdminAd | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!id || !token) return
    getAdminAd(token, id)
      .then(setAd)
      .catch((e) => setError(errorMessage(e)))
  }, [id, token])

  return (
    <AdminLayout
      title={id ? t({ id: 'eunha.admin.ads.edit_title', defaultMessage: 'Edit ad' }) : t({ id: 'eunha.admin.ads.new', defaultMessage: 'New ad' })}
      permission="manage_settings"
    >
      <AdminError error={error} />
      {id && !ad && !error && <RowsSkeleton />}
      {(!id || ad) && <AdForm key={ad?.id ?? 'new'} initial={ad} onSaved={setAd} />}
    </AdminLayout>
  )
}
