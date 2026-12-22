import { useEffect, useState } from 'react'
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
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { SectionSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

/**
 * X's "Protect your posts": followers are approved one by one, and only they
 * see what is posted from then on. Both ways ask first, as neither does what
 * someone coming from X might take it to: turning it on leaves earlier public
 * posts public, and turning it off accepts everyone waiting.
 */
export function ProtectedSettings({ token, onChanged }: { token: string; onChanged: () => void }) {
  const [on, setOn] = useState<boolean>()
  const [failed, setFailed] = useState(false)
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    getCurrentAccount(token)
      .then((me) => { if (active) setOn(isProtected(me)) })
      .catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [token])

  if (on === undefined) return failed ? null : <SectionSkeleton rows={1} />

  const save = async () => {
    setAsking(false)
    setSaving(true)
    try {
      setOn(isProtected(await setProtected(token, !on)))
      // The composer reads it from the cached account.
      await loadMe(token, true)
      onChanged()
    } catch {
      toast.error(t({ id: 'eunha.privacy_settings.could_not_save_the_setting', defaultMessage: 'Could not save the setting' }))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="space-y-2 rounded-lg border p-4">
      <Label className="font-semibold">
        <Switch checked={on} disabled={saving} onCheckedChange={() => setAsking(true)} />
        {t({ id: 'eunha.protected.title', defaultMessage: 'Protect your posts' })}
      </Label>
      <p className="text-muted-foreground text-xs">
        {t({ id: 'eunha.protected.hint', defaultMessage: 'Only followers you approve can see what you post from now on. A follower on another server has your posts sent there, where whoever runs it could read them.' })}
      </p>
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
                ? t({ id: 'eunha.protected.confirm_off', defaultMessage: 'New posts will be public and anyone can follow you. Everyone waiting for your approval is accepted, and followers can see what you posted for followers. Those posts stay for followers only.' })
                : t({ id: 'eunha.protected.confirm_on', defaultMessage: 'Only followers you approve will see what you post from now on. Posts that are already public stay public, and other servers may have copies. Your current followers stay, so remove anyone who should not see your posts.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void save()}>
              {on
                ? t({ id: 'eunha.protected.turn_off', defaultMessage: 'Stop protecting' })
                : t({ id: 'eunha.protected.turn_on', defaultMessage: 'Protect' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
