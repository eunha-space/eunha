import { useEffect, useState, type FormEvent } from 'react'
import { MastoHttpError } from 'masto'
import { toast } from 'sonner'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { Check, CircleAlert, LoaderCircle } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import {
  getRelationships,
  search,
  searchWithRefresh,
  type AsyncRefreshHeader,
} from '../api.ts'
import { ApiError } from '../eunha-api.ts'
import { followRefresh } from '@/lib/follow-refresh.ts'
import { beginLogin, getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { StatusCard } from '@/components/status-card.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { FollowSuggestions } from '@/components/follow-suggestions.tsx'
import { FollowButton } from '@/components/follow-button.tsx'
import { TimelineStack } from '@/components/timeline-stack.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { AccountListSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'

type StepState = 'running' | 'done' | 'failed'

interface Step {
  key: string
  label: string
  state: StepState
  found?: number
  error?: unknown
  /** Done, and what it waited for came from another server: its checkmark is
   *  the one a list shows once another server's posts are in. */
  fetched?: boolean
}

interface Found {
  accounts: mastodon.v1.Account[]
  hashtags: mastodon.v1.Tag[]
  statuses: mastodon.v1.Status[]
}

const nothing: Found = { accounts: [], hashtags: [], statuses: [] }

// How long to keep asking whether the discovery providers have answered.
const PROVIDER_PATIENCE_MS = 30_000

const pick = (r: mastodon.v2.Search): Found => ({
  accounts: r.accounts,
  hashtags: r.hashtags,
  statuses: r.statuses,
})

// `@user@example.com` or `user@example.com`: a handle WebFinger can look up.
const HANDLE = /^@?[\w.-]+@([\w-]+(?:\.[\w-]+)+)$/

function host(url: string) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

// This server's own people come before other servers'.
const rank = (a: mastodon.v1.Account) => (a.acct.includes('@') ? 1 : 0)

function append<T>(shown: T[], arrived: T[], key: (item: T) => string) {
  const seen = new Set(shown.map(key))
  return [...shown, ...arrived.filter((item) => !seen.has(key(item)) && !!seen.add(key(item)))]
}

/** Adds what one part of the search found below what is already listed, so
 *  that nothing moves under the reader as slower parts answer. Only the
 *  arrivals are put in order: people here first, and posts newest first. */
function addFound(all: Found, arrived: Found): Found {
  return {
    accounts: append(all.accounts, [...arrived.accounts].sort((a, b) => rank(a) - rank(b)), (a) => a.id),
    hashtags: append(all.hashtags, arrived.hashtags, (tag) => tag.name),
    statuses: append(
      all.statuses,
      [...arrived.statuses].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
      (s) => s.id,
    ),
  }
}

/** The parts of a search, each its own request, so that what this server has
 *  shows at once and a slow post search or a remote fetch shows as a step
 *  still running rather than holding everything back. */
function planSearch(
  q: string,
  signedIn: boolean,
  onRefresh: (type: 'accounts' | 'statuses', refresh: AsyncRefreshHeader) => void,
) {
  type Part = { key: string; label: string; run: (token?: string) => Promise<Found> }
  const parts: Part[] = []
  if (signedIn && /^https?:\/\//.test(q)) {
    // A URL is fetched rather than searched for.
    parts.push({
      key: 'remote',
      label: t({ id: 'eunha.search.fetching_from', defaultMessage: 'Fetching from {host}' }, { host: host(q) }),
      run: (token) => search(q, token).then(pick),
    })
    return parts
  }
  parts.push({
    key: 'accounts',
    label: t({ id: 'eunha.search.people_on_this_server', defaultMessage: 'People on this server' }),
    // Signed in, the account search also asks the instance's discovery
    // providers, and says how to follow up on what they find.
    run: (token) =>
      token
        ? searchWithRefresh('accounts', q, token).then(({ result, refresh }) => {
            // A search for `@name` finishes a refresh other than the one its
            // header names, so it would never be seen to finish.
            if (refresh && !q.startsWith('@')) onRefresh('accounts', refresh)
            return pick(result)
          })
        : search(q, token, { type: 'accounts', resolve: false }).then(pick),
  })
  const handle = signedIn ? HANDLE.exec(q) : null
  if (handle) {
    parts.push({
      key: 'remote',
      label: t({ id: 'eunha.search.looking_up', defaultMessage: 'Looking up {handle} on {host}' }, { handle: q.startsWith('@') ? q : `@${q}`, host: handle[1] }),
      run: (token) => search(q, token, { type: 'accounts', besideAccountSearch: true }).then(pick),
    })
  }
  parts.push({
    key: 'hashtags',
    label: t({ id: 'search_results.hashtags', defaultMessage: 'Hashtags' }),
    run: (token) =>
      search(q, token, { type: 'hashtags', resolve: false, besideAccountSearch: true }).then(pick),
  })
  if (signedIn) {
    parts.push({
      key: 'statuses',
      label: t({ id: 'account.posts', defaultMessage: 'Posts' }),
      run: (token) =>
        searchWithRefresh('statuses', q, token!).then(({ result, refresh }) => {
          if (refresh) onRefresh('statuses', refresh)
          return pick(result)
        }),
    })
  }
  return parts
}

function StepIcon({ state, fetched }: { state: StepState; fetched?: boolean }) {
  if (state === 'running') return <LoaderCircle className="size-3.5 animate-spin" />
  if (state === 'failed') return <CircleAlert className="text-destructive size-3.5" />
  if (fetched) {
    return (
      <span aria-hidden className="check-pop flex size-3.5 items-center justify-center text-[0.8125rem] leading-none">
        ✅
      </span>
    )
  }
  return <Check className="size-3.5" />
}

export default function Search() {
  const [params, setParams] = useSearchParams()
  const { pathname, search: queryString } = useLocation()
  const q = params.get('q') ?? ''
  const token = getToken()

  const [input, setInput] = useState(q)
  const [steps, setSteps] = useState<Step[]>([])
  const [found, setFound] = useState<Found>(nothing)
  // Relationships to the people found, by account id, so each can be followed
  // from here; an account without one yet shows no button.
  const [relationships, setRelationships] = useState<Record<string, mastodon.v1.Relationship>>({})

  useEffect(() => setInput(q), [q])

  useEffect(() => {
    setFound(nothing)
    const query = q.trim()
    if (!query) {
      setSteps([])
      return
    }
    let cancelled = false
    const update = (key: string, patch: Partial<Step>) =>
      setSteps((all) => all.map((step) => (step.key === key ? { ...step, ...patch } : step)))
    // The discovery providers answer in the background: ask after them until
    // they have, and search again for what they found, posts as they arrive.
    const followUp = async (type: 'accounts' | 'statuses', refresh: AsyncRefreshHeader) => {
      const key = type === 'accounts' ? 'elsewhere' : 'postsElsewhere'
      if (!token || cancelled) return
      setSteps((all) => [
        ...all.filter((step) => step.key !== key),
        {
          key,
          label:
            type === 'accounts'
              ? t({ id: 'eunha.search.searching_other_servers', defaultMessage: 'Searching other servers too' })
              : t({ id: 'eunha.search.searching_other_servers_posts', defaultMessage: 'Searching for posts on other servers' }),
          state: 'running',
        },
      ])
      let shown = 0
      const finished = await followRefresh(refresh, token, {
        patience: PROVIDER_PATIENCE_MS,
        cancelled: () => cancelled,
        onLook: async (count, finished) => {
          if (count <= shown || (type !== 'statuses' && !finished)) return
          const { result } = await searchWithRefresh(type, query, token, refresh.id)
          if (cancelled) return
          shown = count
          setFound((all) => addFound(all, pick(result)))
        },
      })
      if (!cancelled) update(key, { state: 'done', found: shown, fetched: finished })
    }
    const parts = planSearch(query, !!token, (type, refresh) => {
      followUp(type, refresh).catch(
        (error) =>
          !cancelled &&
          update(type === 'accounts' ? 'elsewhere' : 'postsElsewhere', { state: 'failed', error }),
      )
    })
    setSteps(parts.map(({ key, label }) => ({ key, label, state: 'running' })))
    for (const part of parts) {
      part
        .run(token ?? undefined)
        .then((r) => {
          if (cancelled) return
          setFound((all) => addFound(all, r))
          update(part.key, {
            state: 'done',
            found: r.accounts.length + r.hashtags.length + r.statuses.length,
            // A URL or a handle, looked up on its own server.
            fetched: part.key === 'remote',
          })
        })
        .catch((error) => !cancelled && update(part.key, { state: 'failed', error }))
    }
    return () => {
      cancelled = true
    }
  }, [q, token])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setParams(input.trim() ? { q: input.trim() } : {})
  }

  const errors = steps.flatMap((step) => (step.error != null ? [step.error] : []))
  const needsSignIn =
    !!token &&
    errors.some(
      (e) =>
        (e instanceof MastoHttpError && e.statusCode === 401) ||
        (e instanceof ApiError && e.status === 401),
    )
  // A section waits for this server's answer to the ones above it, so that
  // none appears above another already on the page.
  const answered = (key: string) => !steps.some((step) => step.key === key && step.state === 'running')
  const hashtagsReady = answered('accounts')
  const statusesReady = hashtagsReady && answered('hashtags')
  const results: Found = {
    accounts: found.accounts,
    hashtags: hashtagsReady ? found.hashtags : [],
    statuses: statusesReady ? found.statuses : [],
  }
  const meId = getMeId()
  // Each part of the search finds people at its own pace; ask only about the
  // ones not asked about yet.
  const unknownIds = token
    ? results.accounts.filter((a) => a.id !== meId && !(a.id in relationships)).map((a) => a.id)
    : []
  const unknownKey = unknownIds.join(',')
  useEffect(() => {
    if (!token || !unknownKey) return
    let cancelled = false
    getRelationships(unknownKey.split(','), token)
      .then((rels) => {
        if (cancelled) return
        setRelationships((all) => ({ ...all, ...Object.fromEntries(rels.map((r) => [r.id, r])) }))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [unknownKey, token])
  const setRelationship = (r: mastodon.v1.Relationship) =>
    setRelationships((all) => ({ ...all, [r.id]: r }))

  const finished = steps.length > 0 && steps.every((step) => step.state !== 'running')
  const empty =
    finished &&
    results.accounts.length === 0 &&
    results.hashtags.length === 0 &&
    results.statuses.length === 0

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader title={t({ id: 'navigation_bar.search', defaultMessage: 'Search' })} />
      <form onSubmit={submit} className="mb-4">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t({ id: 'eunha.search.search_posts_people_and_hashtags', defaultMessage: 'Search posts, people, and hashtags' })}
          autoFocus
        />
      </form>

      {needsSignIn ? (
        <div className="mb-4 space-y-2">
          <p className="text-muted-foreground text-sm">{t({ id: 'eunha.search.sign_in_again_to_search_for', defaultMessage: 'Sign in again to search for remote accounts and posts.' })}</p>
          <Button
            size="sm"
            onClick={() => beginLogin(false, pathname + queryString).catch(() => toast.error(t({ id: 'eunha.search.could_not_start_sign_in', defaultMessage: 'Could not start sign-in' })))}
          >
            {t({ id: 'eunha.search.sign_in_again', defaultMessage: 'Sign in again' })}
          </Button>
        </div>
      ) : null}
      {steps.length > 0 && (
        <ul aria-label={t({ id: 'eunha.search.search_progress', defaultMessage: 'Search progress' })} className="text-muted-foreground mb-4 space-y-1 text-sm">
          {steps.map((step) => (
            <li key={step.key} className="flex items-center gap-2">
              <StepIcon state={step.state} fetched={step.fetched} />
              <span>
                {step.label}
                {step.state === 'running' && '…'}
                {step.state === 'done' &&
                  ` · ${
                    step.found
                      ? t({ id: 'eunha.search.found', defaultMessage: '{found} found' }, { found: step.found })
                      : t({ id: 'eunha.search.nothing_found', defaultMessage: 'nothing found' })
                  }`}
                {step.state === 'failed' &&
                  !(step.error instanceof MastoHttpError && step.error.statusCode === 401) &&
                  ` · ${step.error instanceof Error ? step.error.message : t({ id: 'eunha.search.failed', defaultMessage: 'failed' })}`}
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* Before anything is searched for, people to follow: on a phone Search
          has Explore's place in the tab bar while nothing trends, and nothing
          else there leads to them. */}
      {!q.trim() && token && (
        <FollowSuggestions
          token={token}
          heading={
            <h2 className="px-2 text-lg font-semibold">
              {t({ id: 'follow_suggestions.who_to_follow', defaultMessage: 'Who to follow' })}
            </h2>
          }
        />
      )}

      <div className="space-y-4">
        {steps.length > 0 &&
          !finished &&
          results.accounts.length === 0 &&
          results.hashtags.length === 0 &&
          results.statuses.length === 0 && <AccountListSkeleton count={3} />}
        {results.accounts.length > 0 && (
          <section>
            <h2 className="text-muted-foreground mb-2 text-sm font-semibold">{t({ id: 'explore.suggested_follows', defaultMessage: 'People' })}</h2>
            <div className="space-y-1">
              {results.accounts.map((a) => (
                <AccountRow
                  key={a.id}
                  account={a}
                  action={
                    token && relationships[a.id] ? (
                      <FollowButton
                        account={a}
                        relationship={relationships[a.id]}
                        token={token}
                        onChange={setRelationship}
                      />
                    ) : undefined
                  }
                />
              ))}
            </div>
          </section>
        )}

        {results.hashtags.length > 0 && (
          <section>
            <h2 className="text-muted-foreground mb-2 text-sm font-semibold">{t({ id: 'search_results.hashtags', defaultMessage: 'Hashtags' })}</h2>
            <div className="space-y-1">
              {results.hashtags.map((t) => (
                <Link
                  key={t.name}
                  to={`/tags/${t.name}`}
                  className="hover:bg-muted/50 block rounded-lg p-2 font-medium no-underline"
                >
                  #{t.name}
                </Link>
              ))}
            </div>
          </section>
        )}

        {results.statuses.length > 0 && (
          <section>
            <h2 className="text-muted-foreground mb-2 text-sm font-semibold">{t({ id: 'account.posts', defaultMessage: 'Posts' })}</h2>
            <TimelineStack>
              {results.statuses.map((s) => (
                <StatusCard
                  key={s.id}
                  status={s.reblog ?? s}
                  token={token ?? ''}
                  boostedBy={s.reblog ? s.account : undefined}
                />
              ))}
            </TimelineStack>
          </section>
        )}

        {empty && (
          <p className="text-muted-foreground text-sm">{t({ id: 'eunha.search.no_results_for', defaultMessage: 'No results for “{q}”.' }, { q })}</p>
        )}
      </div>
    </div>
  )
}
