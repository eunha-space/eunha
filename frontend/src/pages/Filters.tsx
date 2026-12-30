import { useState } from 'react'
import { toast } from 'sonner'
import { getToken } from '../auth.ts'
import { restClient, type mastodon } from '../masto.ts'
import { useInfinitePaginator } from '../hooks/use-infinite-paginator.ts'
import { useConfirm } from '@/components/confirm.tsx'
import { EmptyNote, SignInNote } from '@/components/page-notes.tsx'
import { ListEnd } from '@/components/infinite-scroll.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx'
import { duration } from '@/lib/duration.ts'
import { errorMessage } from '@/lib/utils.ts'
import { RowsSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

const contexts = { get home() { return t({ id: 'mastodon.filters.contexts.home', defaultMessage: 'Home and lists' }) }, get notifications() { return t({ id: 'column.notifications', defaultMessage: 'Notifications' }) }, get public() { return t({ id: 'mastodon.filters.contexts.public', defaultMessage: 'Public timelines' }) }, get thread() { return t({ id: 'eunha.filters.threads', defaultMessage: 'Threads' }) }, get account() { return t({ id: 'search_results.accounts', defaultMessage: 'Profiles' }) } }
const actions = { get warn() { return t({ id: 'eunha.filters.show_a_warning', defaultMessage: 'Show a warning' }) }, get hide() { return t({ id: 'mastodon.simple_form.labels.filters.actions.hide', defaultMessage: 'Hide completely' }) }, get blur() { return t({ id: 'eunha.compose.blur_media', defaultMessage: 'Blur media' }) } }
const expirations = { get keep() { return t({ id: 'eunha.filters.keep_current_expiry', defaultMessage: 'Keep current expiry' }) }, get '0'() { return t({ id: 'mastodon.invites.expires_in_prompt', defaultMessage: 'Never' }) }, get '1800'() { return duration(30, 'minute') }, get '3600'() { return duration(1, 'hour') }, get '86400'() { return duration(1, 'day') }, get '604800'() { return duration(7, 'day') } }
type Keyword = { id?: string; keyword: string; wholeWord: boolean }

function FilterForm({ token, filter, onSaved, onCancel }: {
  token: string
  filter?: mastodon.v2.Filter
  onSaved: () => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(filter?.title ?? '')
  const [context, setContext] = useState<mastodon.v2.FilterContext[]>(filter?.context ?? ['home'])
  const [action, setAction] = useState<mastodon.v2.FilterAction>(filter?.filterAction ?? 'warn')
  const [expiry, setExpiry] = useState(filter ? 'keep' : '0')
  const [keywords, setKeywords] = useState<Keyword[]>(filter?.keywords ?? [{ keyword: '', wholeWord: true }])
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    try {
      const expiresIn = expiry === 'keep' && filter?.expiresAt
        ? Math.ceil((Date.parse(filter.expiresAt) - Date.now()) / 1000)
        : Number(expiry) || undefined
      const present = keywords.filter((entry) => entry.keyword.trim())
      const entries = present.map((entry) => ({ ...entry, keyword: entry.keyword.trim() }))
      const resource = restClient(token).v2.filters
      const data = { title: title.trim(), context, filterAction: action, expiresIn }
      if (filter) {
        const removed = filter.keywords.filter(({ id }) => !present.some((entry) => entry.id === id))
        await resource.$select(filter.id).update({
          ...data,
          keywordsAttributes: [...entries, ...removed.map(({ id }) => ({ id, _destroy: true }))],
        })
      } else {
        await resource.create({ ...data, keywordsAttributes: entries })
      }
      onSaved()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="space-y-3 rounded-md border p-3" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <h2 className="font-semibold">{filter ? t({ id: 'mastodon.filters.edit.title', defaultMessage: 'Edit filter' }) : t({ id: 'eunha.filters.new_filter', defaultMessage: 'New filter' })}</h2>
      <Input aria-label={t({ id: 'eunha.filters.filter_name', defaultMessage: 'Filter name' })} placeholder={t({ id: 'eunha.filters.filter_name', defaultMessage: 'Filter name' })} value={title} maxLength={256}
        onChange={(event) => setTitle(event.target.value)} />
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t({ id: 'eunha.filters.apply_to', defaultMessage: 'Apply to' })}</legend>
        {(Object.keys(contexts) as (keyof typeof contexts)[]).map((value) => (
          <Label key={value} className="font-normal">
            <Switch checked={context.includes(value)} onCheckedChange={(checked) =>
              setContext(checked ? [...context, value] : context.filter((entry) => entry !== value))} />
            {contexts[value]}
          </Label>
        ))}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Select items={actions} value={action} onValueChange={(value) => { if (value) setAction(value) }}>
          <SelectTrigger aria-label={t({ id: 'mastodon.simple_form.labels.defaults.filter_action', defaultMessage: 'Filter action' })}><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{Object.entries(actions).map(([value, label]) => (
            <SelectItem key={value} value={value}>{label}</SelectItem>
          ))}</SelectGroup></SelectContent>
        </Select>
        <Select items={expirations} value={expiry} onValueChange={(value) => { if (value) setExpiry(value) }}>
          <SelectTrigger aria-label={t({ id: 'eunha.filters.filter_expiration', defaultMessage: 'Filter expiration' })}><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{Object.entries(expirations).filter(([value]) => filter || value !== 'keep').map(([value, label]) => (
            <SelectItem key={value} value={value}>{label}</SelectItem>
          ))}</SelectGroup></SelectContent>
        </Select>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t({ id: 'mastodon.filters.edit.keywords', defaultMessage: 'Keywords' })}</legend>
        {keywords.map((entry, index) => {
          const replace = (next: Keyword) => setKeywords(keywords.map((item, i) => i === index ? next : item))
          return (
            <div key={entry.id ?? index} className="space-y-1">
              <div className="flex gap-2">
                <Input aria-label={t({ id: 'eunha.filters.keyword_number', defaultMessage: 'Keyword {number}' }, { number: index + 1 })} value={entry.keyword}
                  onChange={(event) => replace({ ...entry, keyword: event.target.value })} />
                <Button type="button" variant="ghost" onClick={() => setKeywords(keywords.filter((_, i) => i !== index))}>
                  {t({ id: 'tag.remove', defaultMessage: 'Remove' })}
                </Button>
              </div>
              <Label className="font-normal">
                <Switch checked={entry.wholeWord} onCheckedChange={(wholeWord) => replace({ ...entry, wholeWord })} />
                {t({ id: 'mastodon.simple_form.labels.defaults.whole_word', defaultMessage: 'Whole word' })}
              </Label>
            </div>
          )
        })}
        <Button type="button" size="sm" variant="outline"
          onClick={() => setKeywords([...keywords, { keyword: '', wholeWord: true }])}>{t({ id: 'mastodon.filters.edit.add_keyword', defaultMessage: 'Add keyword' })}</Button>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !title.trim() || context.length === 0}>{t({ id: 'eunha.filters.save_filter', defaultMessage: 'Save filter' })}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</Button>
      </div>
    </form>
  )
}

// The page's title comes in as `heading` so that New filter can sit in its
// header, beside it, while this component owns the editing state.
function ManageFilters({ token, heading }: { token: string; heading: string }) {
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<mastodon.v2.Filter | 'new'>()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const resource = restClient(token).v2.filters
  const feed = useInfinitePaginator(() => resource.list(), [token, revision])

  const remove = async ({ id, title }: mastodon.v2.Filter) => {
    const sure = await confirm({
      title: t({ id: 'eunha.filters.delete_title', defaultMessage: 'Delete the filter {title}?' }, { title }),
      confirm: t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' }),
      destructive: true,
    })
    if (!sure) return
    setBusy(true)
    try {
      await resource.$select(id).remove()
      feed.mutate((filters) => filters.filter((filter) => filter.id !== id))
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  if (editing) return <>
    <PageHeader title={heading} phoneBack="/settings/privacy" />
    <PageBody className="space-y-3">
      <FilterForm token={token} filter={editing === 'new' ? undefined : editing}
        onCancel={() => setEditing(undefined)} onSaved={() => {
          setEditing(undefined)
          setRevision((value) => value + 1)
        }} />
    </PageBody>
  </>

  return (
    <>
      <PageHeader title={heading} phoneBack="/settings/privacy">
        <Button variant="outline" size="sm" onClick={() => setEditing('new')}>{t({ id: 'eunha.filters.new_filter', defaultMessage: 'New filter' })}</Button>
      </PageHeader>
      <PageBody className="space-y-3">
        {feed.error && <p role="alert">{feed.error}</p>}
        {!feed.items && !feed.error && <RowsSkeleton count={3} />}
        {feed.items?.length === 0 && <EmptyNote>{t({ id: 'eunha.filters.no_filters_yet', defaultMessage: 'No filters yet.' })}</EmptyNote>}
        {feed.items?.map((filter) => (
          <div key={filter.id} className="space-y-2 rounded-md border p-3">
            <h2 className="font-medium">{filter.title}</h2>
            <p className="text-muted-foreground text-sm">{filter.keywords.map(({ keyword }) => keyword).join(', ')}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing(filter)}>{t({ id: 'status.edit', defaultMessage: 'Edit' })}</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(filter)}>{t({ id: 'confirmations.delete.confirm', defaultMessage: 'Delete' })}</Button>
            </div>
          </div>
        ))}
        {/* The server sends every filter at once. */}
        {!!feed.items?.length && <ListEnd />}
      </PageBody>
    </>
  )
}

export default function Filters() {
  const token = getToken()
  const heading = t({ id: 'mastodon.filters.index.title', defaultMessage: 'Filters' })
  return (
    <div className="page-frame">
      <TopBar />
      {token ? <ManageFilters token={token} heading={heading} /> : <><PageHeader title={heading} phoneBack="/settings/privacy" /><PageBody><SignInNote /></PageBody></>}
    </div>
  )
}
