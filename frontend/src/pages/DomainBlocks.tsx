import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { getToken } from '../auth.ts'
import { restClient } from '../masto.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { EmptyNote, SignInNote } from '@/components/page-notes.tsx'
import { Button } from '@/components/ui/button.tsx'
import { InfiniteScroll } from '@/components/infinite-scroll.tsx'
import { Input } from '@/components/ui/input.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { errorMessage } from '@/lib/utils.ts'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { RowsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

function ManageDomainBlocks({ token }: { token: string }) {
  const [domain, setDomain] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0)
  const client = restClient(token).v1.domainBlocks
  const feed = useInfinitePaginator(() => client.list({ limit: 40 }), [token, revision])

  const change = async (target: string, block: boolean) => {
    setBusy(true)
    try {
      if (block) {
        await client.create({ domain: target })
        setDomain('')
        refresh((value) => value + 1)
      } else {
        await client.remove({ domain: target })
        feed.mutate((items) => items.filter((item) => item !== target))
      }
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <form className="flex gap-2" onSubmit={(event) => {
        event.preventDefault()
        if (domain.trim()) setConfirm(true)
      }}>
        <Input aria-label={t({ id: 'mastodon.admin.domain_blocks.domain', defaultMessage: 'Domain' })} placeholder="example.social" value={domain}
          onChange={(event) => setDomain(event.target.value)} />
        <Button type="submit" disabled={busy || !domain.trim()}>{t({ id: 'eunha.domain_blocks.block_domain', defaultMessage: 'Block domain' })}</Button>
      </form>
      {feed.error && <p role="alert" className="text-destructive">{feed.error}</p>}
      {!feed.items && !feed.error && <RowsSkeleton action />}
      {feed.items?.length === 0 && <EmptyNote>{t({ id: 'eunha.domain_blocks.no_blocked_domains', defaultMessage: 'No blocked domains.' })}</EmptyNote>}
      {feed.items?.map((item) => (
        <div key={item} className="flex items-center justify-between gap-2 rounded-md border p-3">
          <span className="break-all">{item}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void change(item, false)}>
            {t({ id: 'account.unblock_short', defaultMessage: 'Unblock' })}
          </Button>
        </div>
      ))}
      {feed.items && !feed.error && (
        <InfiniteScroll onLoadMore={feed.loadMore} loading={feed.loadingMore}
          done={feed.done} hasItems={feed.items.length > 0} />
      )}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t({ id: 'eunha.domain_blocks.block_title', defaultMessage: 'Block {domain}?' }, { domain: domain.trim() })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'eunha.domain_blocks.posts_and_notifications_from_this_domain', defaultMessage: 'Posts and notifications from this domain will be hidden and followers from it will be removed.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void change(domain.trim(), true)}>{t({ id: 'eunha.domain_blocks.block_domain', defaultMessage: 'Block domain' })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

export default function DomainBlocks() {
  const token = getToken()
  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'column.domain_blocks', defaultMessage: 'Blocked domains' })} phoneBack="/settings/privacy">
        <Button variant="outline" size="sm" render={<Link to="/blocked" />}>{t({ id: 'column.blocked_accounts', defaultMessage: 'Blocked accounts' })}</Button>
      </PageHeader>
      <PageBody className="space-y-3">
        {token ? <ManageDomainBlocks token={token} /> : <SignInNote />}
      </PageBody>
    </div>
  )
}
