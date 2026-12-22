// The posts waiting to be published (`GET /api/v1/scheduled_statuses`), to
// move to another time or cancel. Mastodon's web client has no such page;
// its API is what apps use for it.
import { useState } from 'react'
import { House, Image } from 'lucide-react'
import { toast } from 'sonner'

import { beginLogin, getToken } from '../auth.ts'
import { cancelScheduledStatus, listScheduledStatuses, rescheduleStatus } from '../api.ts'
import type { mastodon } from '../masto.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { Button } from '@/components/ui/button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { Input } from '@/components/ui/input.tsx'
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
import { RowsSkeleton } from '@/components/skeletons.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import {
  MINIMUM_OFFSET_MS,
  scheduledTime,
  scheduleProblem,
  toLocalInput,
} from '@/components/compose-schedule.tsx'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

function ScheduledPost({
  token,
  scheduled,
  onChange,
  onCancelled,
}: {
  token: string
  scheduled: mastodon.v1.ScheduledStatus
  onChange: (scheduled: mastodon.v1.ScheduledStatus) => void
  onCancelled: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [when, setWhen] = useState(() => toLocalInput(new Date(scheduled.scheduledAt)))
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const problem = editing ? scheduleProblem(when) : null
  const { params } = scheduled
  const media = scheduled.mediaAttachments.length

  const save = async () => {
    if (problem) return
    setBusy(true)
    try {
      onChange(await rescheduleStatus(token, scheduled.id, new Date(when).toISOString()))
      setEditing(false)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    setBusy(true)
    try {
      await cancelScheduledStatus(token, scheduled.id)
      onCancelled()
    } catch (error) {
      toast.error(errorMessage(error))
      setBusy(false)
    }
  }

  return (
    <article className="space-y-2 rounded-md border p-3" data-testid="scheduled-post">
      <p className="text-muted-foreground text-xs">
        <time dateTime={scheduled.scheduledAt}>{scheduledTime(scheduled.scheduledAt)}</time>
      </p>
      {params.spoilerText && <p className="text-sm font-medium">{params.spoilerText}</p>}
      <p className="text-sm break-words whitespace-pre-wrap">{params.text}</p>
      {(params as { localOnly?: unknown }).localOnly === true && (
        <p className="text-muted-foreground flex items-center gap-1 text-xs">
          <House className="size-3.5" aria-hidden />
          {t({ id: 'eunha.visibility.followers_here', defaultMessage: 'Followers on this server only' })}
        </p>
      )}
      {media > 0 && (
        <p className="text-muted-foreground flex items-center gap-1 text-xs">
          <Image className="size-3.5" aria-hidden />
          {t(
            { id: 'eunha.scheduled.attachments', defaultMessage: '{count, plural, one {# attachment} other {# attachments}}' },
            { count: media },
          )}
        </p>
      )}
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <Input
            type="datetime-local"
            value={when}
            min={toLocalInput(new Date(Date.now() + MINIMUM_OFFSET_MS))}
            onChange={(event) => setWhen(event.target.value)}
            aria-label={t({ id: 'eunha.compose_schedule.post_at', defaultMessage: 'Post at' })}
            aria-invalid={!!problem}
          />
          {problem && (
            <p className="text-destructive text-xs" role="alert">
              {problem}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !!problem}>
              {t({ id: 'lists.save', defaultMessage: 'Save' })}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
            {t({ id: 'eunha.scheduled.change_time', defaultMessage: 'Change time' })}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setCancelling(true)}>
            {t({ id: 'eunha.scheduled.cancel_post', defaultMessage: 'Cancel post' })}
          </Button>
        </div>
      )}
      <AlertDialog open={cancelling} onOpenChange={setCancelling}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t({ id: 'eunha.scheduled.cancel_title', defaultMessage: 'Cancel this scheduled post?' })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t({
                id: 'eunha.scheduled.cancel_description',
                defaultMessage: 'It will not be published, and its text and media are deleted.',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t({ id: 'eunha.scheduled.keep', defaultMessage: 'Keep it' })}
            </AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void cancel()}>
              {t({ id: 'eunha.scheduled.cancel_post', defaultMessage: 'Cancel post' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  )
}

function ManageScheduled({ token }: { token: string }) {
  const feed = useInfinitePaginator(() => listScheduledStatuses(token), [token])
  return (
    <div className="space-y-3">
      {feed.error && (
        <p role="alert" className="text-destructive">
          {feed.error}
        </p>
      )}
      {!feed.items && !feed.error && <RowsSkeleton />}
      {feed.items?.length === 0 && (
        <p className="text-muted-foreground">
          {t({
            id: 'eunha.scheduled.none',
            defaultMessage: 'No posts are waiting. Schedule one with the clock in the composer.',
          })}
        </p>
      )}
      {feed.items
        ?.slice()
        .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
        .map((scheduled) => (
          <ScheduledPost
            key={scheduled.id}
            token={token}
            scheduled={scheduled}
            onChange={(changed) =>
              feed.mutate((items) => items.map((item) => (item.id === changed.id ? changed : item)))
            }
            onCancelled={() => feed.mutate((items) => items.filter((item) => item.id !== scheduled.id))}
          />
        ))}
      {feed.items && !feed.error && (
        <InfiniteScroll onLoadMore={feed.loadMore} loading={feed.loadingMore}
          done={feed.done} hasItems={feed.items.length > 0} />
      )}
    </div>
  )
}

export default function ScheduledStatuses() {
  const token = getToken()
  return (
    <div className="page-frame space-y-3">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.scheduled.title', defaultMessage: 'Scheduled posts' })} />
      {token ? (
        <ManageScheduled token={token} />
      ) : (
        <Button onClick={() => void beginLogin()}>
          {t({ id: 'mastodon.user_mailer.welcome.sign_in_action', defaultMessage: 'Sign in' })}
        </Button>
      )}
    </div>
  )
}
