import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { lookupAccount, type AccountCollection } from '../api.ts'
import { getActiveAccountId, getToken } from '../auth.ts'
import { useConfirm } from '@/components/confirm.tsx'
import { EmptyNote, SignInNote } from '@/components/page-notes.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { useKeptState } from '@/lib/kept-state.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { camelize } from '@/lib/camelize.ts'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { useListRelationships } from '../hooks/use-list-relationships.ts'
import type { mastodon } from '../masto.ts'
import { AccountListSkeleton, FollowButtonSkeleton, RowsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

type Collection = AccountCollection & {
  account_id: string
  sensitive: boolean
  local: boolean
  items: { id: string; state: string; account_id?: string }[]
}
type Detail = { collection: Collection; accounts: mastodon.v1.Account[] }

async function request<T>(path: string, token: string | null, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const problem = await response.json().catch(() => null) as { error?: string } | null
    throw new Error(problem?.error ?? t({ id: 'eunha.collections.could_not_complete_the_collection_request', defaultMessage: 'Could not complete the collection request' }))
  }
  if (method === 'DELETE') return undefined as T
  return response.json() as Promise<T>
}

function CollectionEditor({ token, collection, onSaved }: {
  token: string
  collection?: Collection
  onSaved: (id: string) => void
}) {
  const [name, setName] = useState(collection?.name ?? '')
  const [description, setDescription] = useState(collection?.description ?? '')
  const [discoverable, setDiscoverable] = useState(collection?.discoverable ?? false)
  const [sensitive, setSensitive] = useState(collection?.sensitive ?? false)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    try {
      const result = await request<{ collection: Collection }>(
        collection ? `/collections/${collection.id}` : '/collections',
        token, collection ? 'PATCH' : 'POST', { name: name.trim(), description, discoverable, sensitive },
      )
      onSaved(result.collection.id)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    // A new one's is in a window, which has its title.
    <form className={cn('space-y-2', collection && 'rounded-md border p-3')} onSubmit={(event) => { event.preventDefault(); void save() }}>
      {collection && <h2 className="font-semibold">{t({ id: 'eunha.collections.edit_collection', defaultMessage: 'Edit collection' })}</h2>}
      <Input aria-label={t({ id: 'eunha.collections.collection_name', defaultMessage: 'Collection name' })} placeholder={t({ id: 'eunha.collections.collection_name', defaultMessage: 'Collection name' })} value={name}
        onChange={(event) => setName(event.target.value)} />
      <Textarea aria-label={t({ id: 'eunha.collections.collection_description', defaultMessage: 'Collection description' })} placeholder={t({ id: 'collections.collection_description', defaultMessage: 'Description' })} value={description}
        onChange={(event) => setDescription(event.target.value)} />
      <Label><Switch checked={discoverable} onCheckedChange={setDiscoverable} /> {t({ id: 'eunha.collections.show_on_my_profile', defaultMessage: 'Show on my profile' })}</Label>
      <Label><Switch checked={sensitive} onCheckedChange={setSensitive} /> {t({ id: 'collections.mark_as_sensitive', defaultMessage: 'Mark as sensitive' })}</Label>
      <Button type="submit" className="max-md:h-11 max-md:text-base" disabled={busy || !name.trim()}>{collection ? t({ id: 'subscribed_languages.save', defaultMessage: 'Save changes' }) : t({ id: 'collections.create_collection', defaultMessage: 'Create collection' })}</Button>
    </form>
  )
}

function CollectionIndex({ token, accountId }: { token: string; accountId: string }) {
  const navigate = useNavigate()
  const [items, setItems] = useState<AccountCollection[]>()
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    request<{ collections: AccountCollection[] }>(`/accounts/${accountId}/collections`, token)
      .then(({ collections }) => { if (active) setItems(collections) })
      .catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [accountId, token])
  return (
    <>
      <PageHeader title={t({ id: 'navigation_bar.collections', defaultMessage: 'Collections' })} phoneBack="/">
        <Button variant="outline" size="sm" onClick={() => setCreating(true)}>{t({ id: 'collections.new_collection', defaultMessage: 'New collection' })}</Button>
      </PageHeader>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t({ id: 'collections.new_collection', defaultMessage: 'New collection' })}</DialogTitle>
          </DialogHeader>
          <CollectionEditor token={token} onSaved={(id) => navigate(`/collections/${id}`)} />
        </DialogContent>
      </Dialog>
      <PageBody className="space-y-3">
        {error && <p role="alert">{t({ id: 'eunha.collections.could_not_load_collections', defaultMessage: 'Could not load collections.' })}</p>}
        {!items && !error && <RowsSkeleton count={3} />}
        {items?.length === 0 && <EmptyNote>{t({ id: 'eunha.collections.none', defaultMessage: 'You haven’t made any collections.' })}</EmptyNote>}
        {items?.map((collection) => (
          <Link key={collection.id} to={`/collections/${collection.id}`} className="block rounded-md border p-3">
            {collection.name}
          </Link>
        ))}
      </PageBody>
    </>
  )
}

function CollectionDetail({ id, token, accountId }: { id: string; token: string | null; accountId: string | null }) {
  const navigate = useNavigate()
  const [detail, setDetail] = useState<Detail>()
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState(false)
  const [acct, setAcct] = useState('')
  const [busy, setBusy] = useState(false)
  const confirm = useConfirm()
  const { relationshipOf, setRelationship, isAsked } = useListRelationships(detail?.accounts ?? null, token)
  const [showSensitive, setShowSensitive] = useKeptState(`collection:${id}`, false)

  useEffect(() => {
    let active = true
    setError(false)
    request<{ collection: Collection; accounts: object[] }>(`/collections/${id}`, token).then(({ collection, accounts }) => {
      if (active) setDetail({ collection, accounts: camelize(accounts) as mastodon.v1.Account[] })
    }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [id, token, revision])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
      setRevision((value) => value + 1)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  // The header is there from the start, with the collection's own name once
  // known, so the refresh bar and what is under it have somewhere to sit.
  if (!detail) return <>
    <PageHeader title={t({ id: 'navigation_bar.collections', defaultMessage: 'Collections' })} back="/collections" />
    <PageBody className="space-y-3">
      {error ? <p role="alert">{t({ id: 'eunha.collections.could_not_load_this_collection', defaultMessage: 'Could not load this collection.' })}</p> : <AccountListSkeleton />}
    </PageBody>
  </>
  const { collection, accounts } = detail
  const owner = token && collection.local && accountId === collection.account_id
  return (
    <>
      <PageHeader title={collection.name} back="/collections" />
      <PageBody className="space-y-3">
        {error && <p role="alert">{t({ id: 'eunha.collections.could_not_refresh_this_collection', defaultMessage: 'Could not refresh this collection.' })}</p>}
        {accounts[0] && <Link to={`/@${accounts[0].acct}`} className="wrap-anywhere">{t({ id: 'collections.by_account', defaultMessage: 'by {account_handle}' }, { account_handle: `@${accounts[0].acct}` })}</Link>}
        {collection.sensitive && !owner && !showSensitive ? (
          <Button variant="outline" onClick={() => setShowSensitive(true)}>{t({ id: 'eunha.collections.show_sensitive_collection', defaultMessage: 'Show sensitive collection' })}</Button>
        ) : (
          <>
            {collection.description && <p className="whitespace-pre-wrap">{collection.description}</p>}
            {collection.items.map((item) => {
              const account = accounts.find(({ id: candidate }) => candidate === item.account_id)
              const state = item.state !== 'accepted' && <p className="text-muted-foreground text-xs">{item.state}</p>
              const relationship = account && relationshipOf(account.id)
              const action = owner ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() =>
                  request(`/collections/${id}/items/${item.id}`, token, 'DELETE'))}>{t({ id: 'tag.remove', defaultMessage: 'Remove' })}</Button>
              ) : account && isAsked(account.id) ? <FollowButtonSkeleton />
                : account && token && relationship
                  ? <FollowButton account={account} relationship={relationship} token={token} onChange={setRelationship} />
                  : undefined
              return account ? (
                <div key={item.id}>
                  <AccountRow account={account} action={action} />
                  {state && <div className="pl-15">{state}</div>}
                </div>
              ) : (
                <div key={item.id} className="flex items-center justify-between gap-2 p-2">
                  <div className="text-muted-foreground min-w-0">
                    {t({ id: 'eunha.collections.unavailable_account', defaultMessage: 'Unavailable account' })}
                    {state}
                  </div>
                  {action}
                </div>
              )
            })}
          </>
        )}
        {owner && token && (
          <>
            <CollectionEditor token={token} collection={collection} onSaved={() => setRevision((value) => value + 1)} />
            <form className="flex gap-2" onSubmit={(event) => {
              event.preventDefault()
              void run(async () => {
                const account = await lookupAccount(acct.trim().replace(/^@/, ''), token)
                await request(`/collections/${id}/items`, token, 'POST', { account_id: account.id })
                setAcct('')
              })
            }}>
              <Input aria-label={t({ id: 'eunha.collections.account_handle', defaultMessage: 'Account handle' })} placeholder="@someone@example.social" value={acct}
                onChange={(event) => setAcct(event.target.value)} />
              <Button type="submit" disabled={busy || !acct.trim()}>{t({ id: 'eunha.collections.add_account', defaultMessage: 'Add account' })}</Button>
            </form>
            <Button variant="outline" disabled={busy} onClick={async () => {
              const sure = await confirm({
                title: t({ id: 'eunha.collections.delete_title', defaultMessage: 'Delete the collection {name}?' }, { name: collection.name }),
                confirm: t({ id: 'collections.delete_collection', defaultMessage: 'Delete collection' }),
                destructive: true,
              })
              if (sure) void run(async () => {
                await request(`/collections/${id}`, token, 'DELETE')
                navigate('/collections')
              })
            }}>{t({ id: 'collections.delete_collection', defaultMessage: 'Delete collection' })}</Button>
          </>
        )}
      </PageBody>
    </>
  )
}

export default function Collections() {
  const token = getToken()
  const accountId = getActiveAccountId()
  const { id } = useParams()
  return (
    <div className="page-frame">
      <TopBar />
      {id ? /^\d+$/.test(id)
        ? <CollectionDetail key={id} id={id} token={token} accountId={accountId} />
        : <p>{t({ id: 'eunha.collections.collection_unavailable', defaultMessage: 'Collection unavailable.' })}</p>
        : token && accountId ? <CollectionIndex token={token} accountId={accountId} />
          : <SignInNote />}
    </div>
  )
}
