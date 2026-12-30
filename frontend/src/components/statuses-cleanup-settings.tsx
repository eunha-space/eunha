import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'

import {
  getStatusesCleanup,
  updateStatusesCleanup,
  type StatusesCleanupPolicy,
} from '../security-api.ts'
import { useConfirm } from '@/components/confirm.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Pending } from '@/components/skeletons.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { duration } from '@/lib/duration.ts'
import { t } from '@/i18n.tsx'
import type { MessageDescriptor } from 'react-intl'
import { defineMessage } from 'react-intl'

// Mastodon's defaults, drawn until the server says what is saved.
const OFF: StatusesCleanupPolicy = {
  enabled: false,
  min_status_age: 1_209_600,
  keep_direct: true,
  keep_pinned: true,
  keep_polls: false,
  keep_media: false,
  keep_self_fav: true,
  keep_self_bookmark: true,
  min_favs: null,
  min_reblogs: null,
}

// `statuses_cleanup.min_age`, by `ALLOWED_MIN_STATUS_AGE`.
const AGES = [
  { value: 604800, get label() { return duration(1, 'week') } },
  { value: 1209600, get label() { return duration(2, 'week') } },
  { value: 2629746, get label() { return duration(1, 'month') } },
  { value: 5259492, get label() { return duration(2, 'month') } },
  { value: 7889238, get label() { return duration(3, 'month') } },
  { value: 15778476, get label() { return duration(6, 'month') } },
  { value: 31556952, get label() { return duration(1, 'year') } },
  { value: 63113904, get label() { return duration(2, 'year') } },
]

type KeepField =
  | 'keep_pinned'
  | 'keep_direct'
  | 'keep_self_fav'
  | 'keep_self_bookmark'
  | 'keep_polls'
  | 'keep_media'

const EXCEPTIONS: [KeepField, MessageDescriptor][] = [
  ['keep_pinned', defineMessage({ id: 'mastodon.statuses_cleanup.keep_pinned', defaultMessage: 'Keep pinned posts' })],
  ['keep_direct', defineMessage({ id: 'mastodon.statuses_cleanup.keep_direct', defaultMessage: 'Keep direct messages' })],
  ['keep_self_fav', defineMessage({ id: 'mastodon.statuses_cleanup.keep_self_fav', defaultMessage: 'Keep posts you liked' })],
  ['keep_self_bookmark', defineMessage({ id: 'mastodon.statuses_cleanup.keep_self_bookmark', defaultMessage: 'Keep posts you bookmarked' })],
  ['keep_polls', defineMessage({ id: 'mastodon.statuses_cleanup.keep_polls', defaultMessage: 'Keep polls' })],
  ['keep_media', defineMessage({ id: 'mastodon.statuses_cleanup.keep_media', defaultMessage: 'Keep posts with media attachments' })],
]

/**
 * Mastodon's automated post deletion page (`StatusesCleanupController`). It
 * saves as one form rather than a switch at a time, so that turning it on never
 * deletes anything by a choice not yet finished.
 */
export function StatusesCleanupSettings({ token }: { token: string }) {
  const { value: saved, setValue: setSaved, waiting, missing } = useSectionData('statuses-cleanup', () => getStatusesCleanup(token))
  const [policy, setPolicy] = useState(saved ?? OFF)
  const [minFavs, setMinFavs] = useState(saved?.min_favs?.toString() ?? '')
  const [minReblogs, setMinReblogs] = useState(saved?.min_reblogs?.toString() ?? '')
  const [busy, setBusy] = useState(false)
  const confirm = useConfirm()

  const load = (saved: StatusesCleanupPolicy) => {
    setPolicy(saved)
    setMinFavs(saved.min_favs?.toString() ?? '')
    setMinReblogs(saved.min_reblogs?.toString() ?? '')
  }

  // The form starts from what is saved. Nothing has been changed in it by then.
  const [filled, setFilled] = useState(false)
  if (!waiting && saved && !filled) {
    setFilled(true)
    load(saved)
  }

  if (missing) return null

  const change = (changes: Partial<StatusesCleanupPolicy>) =>
    setPolicy({ ...policy, ...changes })

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (policy.enabled) {
      const age = AGES.find(({ value }) => value === policy.min_status_age)?.label ?? ''
      const sure = await confirm({
        title: t({ id: 'eunha.statuses_cleanup_settings.confirm_title', defaultMessage: 'Delete your old posts automatically?' }),
        description: t(
          { id: 'eunha.statuses_cleanup_settings.confirm_description', defaultMessage: 'Posts older than {age} are deleted, the ones you already have included, unless an exception keeps them. Deleted posts cannot be brought back.' },
          { age },
        ),
        confirm: t({ id: 'eunha.statuses_cleanup_settings.confirm', defaultMessage: 'Delete automatically' }),
        destructive: true,
      })
      if (!sure) return
    }
    setBusy(true)
    try {
      const updated = await updateStatusesCleanup(token, {
        ...policy,
        min_favs: minFavs.trim() === '' ? null : Number(minFavs),
        min_reblogs: minReblogs.trim() === '' ? null : Number(minReblogs),
      })
      setSaved(updated)
      load(updated)
      toast.success(t({ id: 'eunha.statuses_cleanup_settings.changes_saved', defaultMessage: 'Changes saved' }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t({ id: 'eunha.statuses_cleanup_settings.could_not_save_the_changes', defaultMessage: 'Could not save the changes' }))
    } finally {
      setBusy(false)
    }
  }

  const off = !policy.enabled

  return (
    <Pending when={!saved} held={waiting}>
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-semibold">{t({ id: 'eunha.navigation_bar.automated_deletion', defaultMessage: 'Automated post deletion' })}</h2>
        <form className="space-y-4" onSubmit={(event) => void save(event)}>
          <div className="space-y-0.5">
            <Label className="text-sm font-normal">
              <Switch
                checked={policy.enabled}
                onCheckedChange={(enabled) => change({ enabled })}
              />
              {t({ id: 'mastodon.statuses_cleanup.enabled', defaultMessage: 'Automatically delete old posts' })}
            </Label>
            <p className="text-muted-foreground pl-10 text-xs">
              {t({ id: 'eunha.statuses_cleanup_settings.deletes_your_posts_once_they_reach', defaultMessage: 'Deletes your posts once they reach the age below, unless they match one of the exceptions. Deleted posts cannot be brought back. This runs at low priority, so a post may stay a while after reaching that age.' })}
            </p>
          </div>

          <div className="space-y-1">
            <Label htmlFor="cleanup-age" className="text-sm font-normal">
              {t({ id: 'mastodon.statuses_cleanup.min_age_label', defaultMessage: 'Age threshold' })}
            </Label>
            <Select
              items={AGES.map(({ value, label }) => ({ value: String(value), label }))}
              value={String(policy.min_status_age)}
              disabled={off}
              onValueChange={(value) => {
                if (typeof value === 'string') change({ min_status_age: Number(value) })
              }}
            >
              <SelectTrigger id="cleanup-age" className="w-full" aria-label={t({ id: 'mastodon.statuses_cleanup.min_age_label', defaultMessage: 'Age threshold' })}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {AGES.map(({ value, label }) => (
                    <SelectItem key={value} value={String(value)}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold">{t({ id: 'mastodon.statuses_cleanup.exceptions', defaultMessage: 'Exceptions' })}</h3>
            {EXCEPTIONS.map(([field, label]) => (
              <Label key={field} className="text-sm font-normal">
                <Switch
                  checked={policy[field]}
                  disabled={off}
                  onCheckedChange={(on) => change({ [field]: on })}
                />
                {t(label)}
              </Label>
            ))}
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold">{t({ id: 'mastodon.statuses_cleanup.interaction_exceptions', defaultMessage: 'Exceptions based on interactions' })}</h3>
            <div className="space-y-1">
              <Label htmlFor="cleanup-favs" className="text-sm font-normal">
                {t({ id: 'mastodon.statuses_cleanup.min_favs', defaultMessage: 'Keep posts liked at least' })}
              </Label>
              <Input
                id="cleanup-favs"
                type="number"
                min={1}
                placeholder={t({ id: 'mastodon.statuses_cleanup.ignore_favs', defaultMessage: 'Ignore likes' })}
                value={minFavs}
                disabled={off}
                onChange={(event) => setMinFavs(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cleanup-reblogs" className="text-sm font-normal">
                {t({ id: 'mastodon.statuses_cleanup.min_reblogs', defaultMessage: 'Keep posts reposted at least' })}
              </Label>
              <Input
                id="cleanup-reblogs"
                type="number"
                min={1}
                placeholder={t({ id: 'mastodon.statuses_cleanup.ignore_reblogs', defaultMessage: 'Ignore reposts' })}
                value={minReblogs}
                disabled={off}
                onChange={(event) => setMinReblogs(event.target.value)}
              />
            </div>
            <p className="text-muted-foreground text-xs">
              {t({ id: 'eunha.statuses_cleanup_settings.leave_blank_to_delete_posts_whatever', defaultMessage: 'Leave blank to delete posts whatever their number of likes or reposts. A post that briefly passes the number may be kept even if it later falls below.' })}
            </p>
          </div>

          <Button type="submit" size="sm" disabled={busy}>
            {t({ id: 'subscribed_languages.save', defaultMessage: 'Save changes' })}
          </Button>
        </form>
      </section>
    </Pending>
  )
}
