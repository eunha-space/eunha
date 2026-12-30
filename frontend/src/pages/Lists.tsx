import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { lookupAccount } from '../api.ts'
import { getToken } from '../auth.ts'
import { restClient, type mastodon } from '../masto.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { useConfirm } from '@/components/confirm.tsx'
import { EmptyNote, SignInNote } from '@/components/page-notes.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { InfiniteScroll, ListEnd } from '@/components/infinite-scroll.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { Button } from '@/components/ui/button.tsx'
import { LoadMoreButton } from '@/components/load-more-button.tsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx'
import { kept } from '@/lib/kept.ts'
import { errorMessage } from '@/lib/utils.ts'
import { FeedSkeleton, RowsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

const replies = { get list() { return t({ id: 'eunha.lists.list_members', defaultMessage: 'List members' }) }, get followed() { return t({ id: 'eunha.lists.anyone_i_follow', defaultMessage: 'Anyone I follow' }) }, get none() { return t({ id: 'eunha.lists.no_replies', defaultMessage: 'No replies' }) } }

function ListIndex({ token }: { token: string }) {
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const feed = useInfinitePaginator(() => restClient(token).v1.lists.list(), [token], 'lists')

  const create = async () => {
    if (!title.trim()) return
    setBusy(true)
    try {
      const list = await restClient(token).v1.lists.create({ title: title.trim() })
      navigate(`/lists/${list.id}`)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader title={t({ id: 'column.lists', defaultMessage: 'Lists' })} phoneBack="/settings">
        <Button variant="outline" size="sm" onClick={() => setCreating(true)}>{t({ id: 'eunha.lists.new_list', defaultMessage: 'New list' })}</Button>
      </PageHeader>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t({ id: 'eunha.lists.new_list', defaultMessage: 'New list' })}</DialogTitle>
          </DialogHeader>
          <form className="flex gap-2 max-md:flex-col max-md:gap-3" onSubmit={(event) => { event.preventDefault(); void create() }}>
            <Input value={title} aria-label={t({ id: 'eunha.lists.list_name', defaultMessage: 'List name' })} placeholder={t({ id: 'eunha.lists.list_name', defaultMessage: 'List name' })} maxLength={100} className="max-md:h-11"
              onChange={(event) => setTitle(event.target.value)} />
            <Button type="submit" className="max-md:h-11 max-md:text-base" disabled={busy || !title.trim()}>{t({ id: 'lists.create_list', defaultMessage: 'Create list' })}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <PageBody className="space-y-3">
        {feed.error && <p role="alert">{feed.error}</p>}
        {!feed.items && !feed.error && <RowsSkeleton count={3} />}
        {feed.items?.length === 0 && <EmptyNote>{t({ id: 'eunha.lists.you_haven_t_created_any_lists', defaultMessage: 'You haven’t created any lists.' })}</EmptyNote>}
        {feed.items?.map((list) => (
          <Link key={list.id} to={`/lists/${list.id}`} className="block rounded-md border p-3">{list.title}</Link>
        ))}
        {/* The server sends every list at once. */}
        {!!feed.items?.length && <ListEnd />}
      </PageBody>
    </>
  )
}

const lists = kept<mastodon.v1.List>(50)

function ListDetail({ id, token }: { id: string; token: string }) {
  const navigate = useNavigate()
  const client = restClient(token).v1
  const resource = client.lists.$select(id)
  const [list, setList] = useState(() => lists.get(id))
  const [error, setError] = useState(false)
  const [manage, setManage] = useState(false)
  const [busy, setBusy] = useState(false)
  const confirm = useConfirm()
  const [acct, setAcct] = useState('')
  const [revision, setRevision] = useState(0)
  const members = useInfinitePaginator(() => resource.accounts.list({ limit: 40 }), [id, token, revision])
  const posts = useInfinitePaginator(() => client.timelines.list.$select(id).list({ limit: 40 }), [id, token, revision], 'list')

  useEffect(() => {
    let active = true
    restClient(token).v1.lists.$select(id).fetch()
      .then((value) => {
        lists.set(id, value)
        if (active) setList(value)
      })
      .catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [id, token])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try { await action() } catch (error) { toast.error(errorMessage(error)) }
    finally { setBusy(false) }
  }

  const add = () => run(async () => {
    const account = await lookupAccount(acct.trim().replace(/^@/, ''), token)
    await resource.accounts.create({ accountIds: [account.id] })
    setAcct('')
    setRevision((value) => value + 1)
  })

  // The header is there from the start, with the list's own name once known,
  // so the refresh bar and what is under it have somewhere to sit meanwhile.
  if (!list) return <>
    <PageHeader title={t({ id: 'column.lists', defaultMessage: 'Lists' })} back="/lists" />
    {error ? <PageBody><p role="alert">{t({ id: 'eunha.lists.could_not_load_this_list', defaultMessage: 'Could not load this list.' })}</p></PageBody> : <FeedSkeleton />}
  </>
  return (
    <>
      <PageHeader title={list.title} back="/lists">
        <Button variant="outline" size="sm" onClick={() => setManage(!manage)}>{manage ? t({ id: 'eunha.lists.view_timeline', defaultMessage: 'View timeline' }) : t({ id: 'eunha.lists.manage_list', defaultMessage: 'Manage list' })}</Button>
      </PageHeader>
      {manage ? (
        <PageBody className="space-y-3">
          <form className="space-y-2 rounded-md border p-3" onSubmit={(event) => {
            event.preventDefault()
            void run(async () => {
              const { title, exclusive, repliesPolicy } = list
              const changes = { title: title.trim(), exclusive, repliesPolicy }
              setList(await resource.update(changes))
              setRevision((value) => value + 1)
            })
          }}>
            <Input aria-label={t({ id: 'eunha.lists.list_name', defaultMessage: 'List name' })} value={list.title} maxLength={100}
              onChange={(event) => setList({ ...list, title: event.target.value })} />
            <Select items={replies} value={list.repliesPolicy} onValueChange={(value) => {
              if (value) setList({ ...list, repliesPolicy: value })
            }}>
              <SelectTrigger aria-label={t({ id: 'eunha.lists.show_replies_to', defaultMessage: 'Show replies to' })}><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>{Object.entries(replies).map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}</SelectGroup></SelectContent>
            </Select>
            <Label><Switch checked={list.exclusive} onCheckedChange={(exclusive) => setList({ ...list, exclusive })} />
              {t({ id: 'eunha.lists.hide_list_members_from_home', defaultMessage: 'Hide list members from Home' })}
            </Label>
            <Button type="submit" disabled={busy || !list.title.trim()}>{t({ id: 'eunha.lists.save_list', defaultMessage: 'Save list' })}</Button>
          </form>
          <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void add() }}>
            <Input aria-label={t({ id: 'eunha.lists.account_handle', defaultMessage: 'Account handle' })} placeholder="@someone@example.social" value={acct}
              onChange={(event) => setAcct(event.target.value)} />
            <Button type="submit" disabled={busy || !acct.trim()}>{t({ id: 'eunha.lists.add_member', defaultMessage: 'Add member' })}</Button>
          </form>
          {members.error && <p role="alert">{members.error}</p>}
          {members.items?.map((account) => (
            <AccountRow key={account.id} account={account} action={
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                await resource.accounts.remove({ accountIds: [account.id] })
                setRevision((value) => value + 1)
              })}>{t({ id: 'tag.remove', defaultMessage: 'Remove' })}</Button>
            } />
          ))}
          {members.items && !members.done && !members.error && (
            <LoadMoreButton disabled={members.loadingMore} onClick={() => void members.loadMore().then((loaded) => {
              if (loaded === false) toast.error(t({ id: 'eunha.infinite_scroll.failed', defaultMessage: 'Could not load more.' }))
            })}>{t({ id: 'eunha.lists.load_more_members', defaultMessage: 'Load more members' })}</LoadMoreButton>
          )}
          {members.done && !!members.items?.length && <ListEnd />}
          <Button variant="outline" disabled={busy} onClick={async () => {
            const sure = await confirm({
              title: t({ id: 'eunha.lists.delete_this_list', defaultMessage: 'Delete this list?' }),
              confirm: t({ id: 'lists.delete', defaultMessage: 'Delete list' }),
              destructive: true,
            })
            if (sure) void run(async () => {
              await resource.remove()
              navigate('/lists')
            })
          }}>{t({ id: 'lists.delete', defaultMessage: 'Delete list' })}</Button>
        </PageBody>
      ) : (
        <>
          {posts.error && <PageBody><p role="alert">{posts.error}</p></PageBody>}
          {!posts.items && !posts.error && <FeedSkeleton />}
          {posts.items?.length === 0 && <EmptyNote>{t({ id: 'eunha.lists.no_posts_in_this_list_yet', defaultMessage: 'No posts in this list yet.' })}</EmptyNote>}
          {!!posts.items?.length && (
            <TimelineStack>
              {posts.items.map((post) => (
                <StatusCard key={post.id} status={post.reblog ?? post} token={token}
                  boostedBy={post.reblog ? post.account : undefined} filterContext="home" />
              ))}
            </TimelineStack>
          )}
          {posts.items && (
            <InfiniteScroll onLoadMore={posts.loadMore} loading={posts.loadingMore}
              done={posts.done} hasItems={posts.items.length > 0} />
          )}
        </>
      )}
    </>
  )
}

export default function Lists() {
  const token = getToken()
  const { id } = useParams()
  return (
    <div className="page-frame">
      <TopBar />
      {token ? id ? <ListDetail key={id} id={id} token={token} /> : <ListIndex token={token} />
        : <SignInNote />}
    </div>
  )
}
