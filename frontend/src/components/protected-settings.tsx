import { useEffect, useState, type ReactNode } from 'react'
import { FormattedMessage } from 'react-intl'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { getCurrentAccount, setProtected } from '../api.ts'
import { isProtected, loadMe } from '../me.ts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Pending } from '@/components/skeletons.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { t } from '@/i18n.tsx'
import { siteName } from '@/lib/server-meta.ts'

/**
 * X's "Protect your posts": followers are approved one by one, only they see
 * what is posted from then on, and the account is kept out of discovery and
 * search. Both ways ask first, as neither does all that someone coming from X
 * would take it to: turning it on leaves earlier public posts public, and
 * turning it off leaves protected ones protected and accepts everyone waiting.
 * Each difference is ticked before either, as a list is easily clicked past.
 *
 * An account can approve its followers without being protected, as on Mastodon.
 * It has a lock on its profile all the same, so it is told what it lacks.
 */
export function ProtectedSettings({ token, onKnown }: {
  token: string
  /** Told whether posts are protected, once that is known and as it changes. */
  onKnown: (on: boolean) => void
}) {
  const { value, setValue, waiting, missing } = useSectionData('protected', async () => {
    const me = await getCurrentAccount(token)
    return { on: isProtected(me), locked: me.locked }
  })
  const on = value?.on ?? false
  const locked = value?.locked ?? false
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  // The differences that have been ticked, by place in the list.
  const [ticked, setTicked] = useState<number[]>([])

  useEffect(() => {
    if (value) onKnown(value.on)
  }, [value, onKnown])

  if (missing) return null

  const ask = () => {
    setTicked([])
    setAsking(true)
  }

  const save = async () => {
    setAsking(false)
    setSaving(true)
    try {
      const me = await setProtected(token, !on)
      setValue({ on: isProtected(me), locked: me.locked })
      // The composer reads it from the cached account.
      await loadMe(token, true)
    } catch {
      toast.error(t({ id: 'eunha.privacy_settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    } finally {
      setSaving(false)
    }
  }

  // Only what differs from X is ticked; the summary has what is as it is there.
  const offLines: ReactNode[] = [
    t({ id: 'eunha.protected.off_posts', defaultMessage: 'What you posted, liked and reposted while protected does not become public. Only your followers can see it, including new ones.' }),
    <FormattedMessage
      id="eunha.protected.off_requests"
      defaultMessage="Everyone waiting for your approval becomes your follower. To keep someone out, reject their <a>follow request</a> first."
      values={{ a: (chunks) => <Link to="/follow-requests" className="underline underline-offset-3">{chunks}</Link> }}
    />,
  ]
  const onLines: ReactNode[] = [
    t({ id: 'eunha.protected.on_public', defaultMessage: 'Posts that are already public stay public.' }),
    t({ id: 'eunha.protected.on_likes', defaultMessage: 'What you already liked and reposted stays visible. Only new likes and reposts are kept to your followers.' }),
    t({ id: 'eunha.protected.on_sites', defaultMessage: 'If a follower is outside {name}, your posts are sent to their site. Whoever runs that site could read them, and it may show that they follow you.' }, { name: siteName() }),
  ]
  const lines = on ? offLines : onLines

  return (
    <Pending when={!value} held={waiting}>
      <section className="space-y-2 rounded-lg border p-4">
        <Label className="font-semibold">
          <Switch checked={on} disabled={saving} onCheckedChange={ask} />
          {t({ id: 'eunha.protected.title', defaultMessage: 'Protect your posts' })}
        </Label>
        <p className="text-muted-foreground text-xs">
          {t({ id: 'eunha.protected.hint', defaultMessage: 'Only followers you approve can see what you post from now on, and who you follow and who follows you. Your profile is kept out of suggestions and search engines. A follower outside {name} has your posts sent to their site, where whoever runs it could read them.' }, { name: siteName() })}
        </p>
        {locked && !on && (
          <p className="text-sm text-pretty">
            {t({ id: 'eunha.protected.only_locked', defaultMessage: 'You approve who follows you, but your posts are not protected. When you like or repost a post, its author is notified even if they don’t follow you. Turn this on to keep new likes and reposts to your followers. You can then no longer post publicly.' })}
          </p>
        )}
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {on
                  ? t({ id: 'eunha.protected.confirm_off_title', defaultMessage: 'Stop protecting your posts?' })
                  : t({ id: 'eunha.protected.confirm_on_title', defaultMessage: 'Protect your posts?' })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {on
                  ? t({ id: 'eunha.protected.off_summary', defaultMessage: 'New posts are public and show which app you used. Anyone can follow you, see your follows and followers, and find you in search.' })
                  : t({ id: 'eunha.protected.on_summary', defaultMessage: 'Only followers you approve see your new posts, who you follow and who follows you. Your current followers stay, and your profile is kept out of suggestions and search engines.' })}
                {' '}
                {t({ id: 'eunha.protected.tick_each', defaultMessage: 'Tick each one to go on.' })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="space-y-3">
              {lines.map((line, i) => (
                <Label key={i} className="items-start text-sm leading-snug font-normal">
                  <Checkbox
                    checked={ticked.includes(i)}
                    onCheckedChange={(tick) => setTicked((now) => tick ? [...now, i] : now.filter((n) => n !== i))}
                  />
                  <span className="min-w-0 text-pretty">{line}</span>
                </Label>
              ))}
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
              <AlertDialogAction disabled={ticked.length < lines.length} onClick={() => void save()}>
                {on
                  ? t({ id: 'eunha.protected.turn_off', defaultMessage: 'Stop protecting' })
                  : t({ id: 'eunha.protected.turn_on', defaultMessage: 'Protect' })}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>
    </Pending>
  )
}
