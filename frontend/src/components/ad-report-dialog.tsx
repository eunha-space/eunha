// What is wrong with an ad, for the staff who placed it: a reason, and more in
// the reader's own words. Theirs alone, apart from a report of an account
// (`report-dialog.tsx`), as an ad belongs to no account.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { reportAd, type Ad, type AdReportCategory } from '../ads-api.ts'
import { Button } from '@/components/ui/button.tsx'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import { Label } from '@/components/ui/label.tsx'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { siteName } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'
import { AD_REPORT_REASONS } from '@/lib/ad-report-reasons.ts'

// `ad_reports::COMMENT_LIMIT`, which the server enforces too.
const COMMENT_LIMIT = 1000

export function AdReportDialog({ ad, open, onOpenChange }: { ad: Ad; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [category, setCategory] = useState<AdReportCategory | null>(null)
  const [comment, setComment] = useState('')
  const [sending, setSending] = useState(false)

  // A fresh form each time, as for a report of an account.
  useEffect(() => {
    if (!open) return
    setCategory(null)
    setComment('')
  }, [open])

  // "Something else" says nothing by itself.
  const ready = category !== null && (category !== 'other' || comment.trim() !== '')

  const submit = async () => {
    if (!ready || sending) return
    setSending(true)
    try {
      await reportAd(ad.id, { category, comment: comment.trim() })
      toast.success(t({ id: 'eunha.ads.reported', defaultMessage: 'Reported to the staff of {name}.' }, { name: siteName() }))
      onOpenChange(false)
    } catch {
      toast.error(t({ id: 'eunha.ads.could_not_report', defaultMessage: 'Could not report the ad. Try again.' }))
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t({ id: 'eunha.ads.report', defaultMessage: 'Report this ad' })}</DialogTitle>
          <DialogDescription>
            {t({ id: 'eunha.ads.report_seen_by', defaultMessage: 'The staff of {name} will see your report and your name. The advertiser will not.' }, { name: siteName() })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <p id="ad-report-reason" className="text-sm font-medium">
              {t({ id: 'eunha.ads.report_reason', defaultMessage: 'What is wrong with it?' })}
            </p>
            <RadioGroup
              aria-labelledby="ad-report-reason"
              value={category}
              onValueChange={(value) => setCategory(value as AdReportCategory)}
            >
              {(Object.keys(AD_REPORT_REASONS) as AdReportCategory[]).map((key) => (
                <Label key={key} className="text-sm font-normal">
                  <RadioGroupItem value={key} />
                  {AD_REPORT_REASONS[key]}
                </Label>
              ))}
            </RadioGroup>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ad-report-comment">
              {category === 'other'
                ? t({ id: 'eunha.ads.report_say_what', defaultMessage: 'Say what it is' })
                : t({ id: 'eunha.report_dialog.anything_else_optional', defaultMessage: 'Anything else? (optional)' })}
            </Label>
            <Textarea
              id="ad-report-comment"
              value={comment}
              maxLength={COMMENT_LIMIT}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              className="resize-y"
            />
          </div>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={sending} />}>
            {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
          </DialogClose>
          <Button variant="destructive" disabled={sending || !ready} onClick={() => void submit()}>
            {sending
              ? t({ id: 'eunha.common.reporting', defaultMessage: 'Reporting…' })
              : t({ id: 'mastodon.admin.collections.batch.report', defaultMessage: 'Report' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
