// The posts waiting to be published. Mastodon's web client has no such page;
// its API is what apps use for it.
import { getToken } from '../auth.ts'
import { SignInNote } from '@/components/page-notes.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { ManageScheduled } from '@/components/scheduled-posts.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { t } from '@/i18n.tsx'

export default function ScheduledStatuses() {
  const token = getToken()
  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'eunha.scheduled.title', defaultMessage: 'Scheduled posts' })} phoneBack="/" />
      <PageBody className="space-y-3">
        {token ? (
          <ManageScheduled token={token} />
        ) : (
          <SignInNote />
        )}
      </PageBody>
    </div>
  )
}
