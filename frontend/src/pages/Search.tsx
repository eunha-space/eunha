import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { MastoHttpError } from 'masto'
import { toast } from 'sonner'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { Check, ChevronRight, CircleAlert, LoaderCircle } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import {
  search,
  SEARCH_PAGE,
  searchWithRefresh,
  type AsyncRefreshHeader,
} from '../api.ts'
import { ApiError } from '../eunha-api.ts'
import { EmptyNote } from '@/components/page-notes.tsx'
import { followRefresh } from '@/lib/follow-refresh.ts'
import { beginLogin, getToken } from '../auth.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { HeadingTabs } from '@/components/heading-tabs.tsx'
import { tabsFloor } from '@/components/profile-tabs.tsx'
import {
  HashtagsFound,
  hereFirst,
  PeopleFound,
  PostsFound,
  SearchTab,
  type Kind,
  type Relationships,
} from '@/components/search-results.tsx'
import { TimelinePager } from '@/components/timeline-pager.tsx'
import { FollowSuggestions } from '@/components/follow-suggestions.tsx'
import { Button, buttonVariants } from '@/components/ui/button.tsx'
import { SearchForm, SearchInput } from '@/components/search-input.tsx'
import { AccountListSkeleton } from '@/components/skeletons.tsx'
import { isIos } from '@/lib/install.ts'
import { keyboardIsOnScreen } from '@/lib/keyboard.ts'
import { cn } from '@/lib/utils.ts'
import { siteName } from '@/lib/server-meta.ts'
import { t } from '@/i18n.tsx'

type StepState = 'running' | 'done' | 'failed'

interface Step {
  key: string
  label: string
  state: StepState
  found?: number
  /** As many as one request brings, so there may be more. */
  full?: boolean
  error?: unknown
}

interface Found {
  accounts: mastodon.v1.Account[]
  hashtags: mastodon.v1.Tag[]
  statuses: mastodon.v1.Status[]
}

const nothing: Found = { accounts: [], hashtags: [], statuses: [] }

/** All that has been found, the part of it the first tab lists, and of which
 *  kinds there is more than that. */
interface Results {
  found: Found
  listed: Found
  more: Record<Kind, boolean>
}

const noResults: Results = {
  found: nothing,
  listed: nothing,
  more: { accounts: false, hashtags: false, statuses: false },
}

// How many people and hashtags the first tab lists of those that arrive
// together: what is under them should not be a long way down. Posts are the
// last there, so nothing is.
const FEW = 5

// How long to keep asking whether the discovery providers have answered.
const PROVIDER_PATIENCE_MS = 30_000

const pick = (r: mastodon.v2.Search): Found => ({
  accounts: r.accounts,
  hashtags: r.hashtags,
  statuses: r.statuses,
})

// `@user@example.com` or `user@example.com`: a handle WebFinger can look up.
const HANDLE = /^@?[\w.-]+@([\w-]+(?:\.[\w-]+)+)$/

/** Whether `q` is a URL, which is fetched rather than searched for: it names
 *  one thing at most. */
const isLookup = (q: string, signedIn: boolean) => signedIn && /^https?:\/\//.test(q)

// The page's tabs, by the `type` in their addresses, as Mastodon's web client
// has them: all of it at `/search?q=…`, and `&type=accounts` and so on.
type Tab = 'all' | Kind

const addressOf = (q: string, tab: Tab) =>
  `/search?${new URLSearchParams(tab === 'all' ? { q } : { q, type: tab })}`

function host(url: string) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Adds what one part of the search found below what is already listed, so
 *  that nothing moves under the reader as slower parts answer. Only the
 *  arrivals are put in order: people here first, and posts newest first. What
 *  a `lookup` found stays in the server's order, which has the account looked
 *  up first, so that it is always among those listed. */
function addFound(all: Results, arrived: Found, lookup = false): Results {
  const add = <T,>(kind: Kind, items: T[], key: (item: T) => string, few = Infinity) => {
    const known = all.found[kind] as T[]
    const seen = new Set(known.map(key))
    const fresh = items.filter((item) => !seen.has(key(item)) && !!seen.add(key(item)))
    return {
      found: [...known, ...fresh],
      listed: [...(all.listed[kind] as T[]), ...fresh.slice(0, few)],
      more: all.more[kind] || items.length >= SEARCH_PAGE || fresh.length > few,
    }
  }
  const accounts = add('accounts', lookup ? arrived.accounts : hereFirst(arrived.accounts), (a) => a.id, FEW)
  const hashtags = add('hashtags', arrived.hashtags, (tag) => tag.name, FEW)
  const statuses = add(
    'statuses',
    [...arrived.statuses].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    (s) => s.id,
  )
  return {
    found: { accounts: accounts.found, hashtags: hashtags.found, statuses: statuses.found },
    listed: { accounts: accounts.listed, hashtags: hashtags.listed, statuses: statuses.listed },
    more: { accounts: accounts.more, hashtags: hashtags.more, statuses: statuses.more },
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
  if (isLookup(q, signedIn)) {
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
    label: t({ id: 'eunha.search.people_here', defaultMessage: 'People on {name}' }, { name: siteName() }),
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

const running = (parts: { key: string; label: string }[]): Step[] =>
  parts.map(({ key, label }) => ({ key, label, state: 'running' }))

const isUnauthorized = (e: unknown) =>
  (e instanceof MastoHttpError && e.statusCode === 401) || (e instanceof ApiError && e.status === 401)

function StepIcon({ state }: { state: StepState }) {
  if (state === 'running') return <LoaderCircle className="size-3.5 animate-spin" />
  if (state === 'failed') return <CircleAlert className="text-destructive size-3.5" />
  return <Check className="size-3.5" />
}

export default function Search() {
  const [params, setParams] = useSearchParams()
  const { pathname, search: queryString } = useLocation()
  const q = params.get('q') ?? ''
  const query = q.trim()
  const token = getToken()
  // A visitor's search finds no posts.
  const offered: Tab[] = token ? ['all', 'accounts', 'statuses', 'hashtags'] : ['all', 'accounts', 'hashtags']
  const tabbed = !!query && !isLookup(query, !!token)
  const type = params.get('type') as Tab | null
  const tab: Tab = tabbed && type && offered.includes(type) ? type : 'all'

  const [input, setInput] = useState(q)
  // The steps are there from the start, under what is found.
  const [steps, setSteps] = useState<Step[]>(() =>
    query && tab === 'all' ? running(planSearch(query, !!token, () => {})) : [],
  )
  const [results, setResults] = useState<Results>(noResults)
  // Kept for all the tabs, so that a button stays as they go from one to
  // another.
  const [relationships, setRelationships] = useState<Relationships>({})
  const learn = useCallback((more: Relationships) => setRelationships((all) => ({ ...all, ...more })), [])
  // The first tab's search is the page's own, so that it is there to come back
  // to from another tab. It starts once that tab is opened.
  const [opened, setOpened] = useState<string | null>(null)
  if (tab === 'all' && opened !== query) setOpened(query)
  const searching = opened === query

  useEffect(() => setInput(q), [q])

  useEffect(() => {
    setResults(noResults)
    if (!query || !searching) {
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
              ? t({ id: 'eunha.search.searching_other_sites', defaultMessage: 'Searching other sites too' })
              : t({ id: 'eunha.search.searching_other_sites_posts', defaultMessage: 'Searching for posts on other sites' }),
          state: 'running',
        },
      ])
      let shown = 0
      await followRefresh(refresh, token, {
        patience: PROVIDER_PATIENCE_MS,
        cancelled: () => cancelled,
        onLook: async (count, finished) => {
          if (count <= shown || (type !== 'statuses' && !finished)) return
          const { result } = await searchWithRefresh(type, query, token, refresh.id)
          if (cancelled) return
          shown = count
          setResults((all) => addFound(all, pick(result)))
        },
      })
      if (!cancelled) update(key, { state: 'done', found: shown })
    }
    const parts = planSearch(query, !!token, (type, refresh) => {
      followUp(type, refresh).catch(
        (error) =>
          !cancelled &&
          update(type === 'accounts' ? 'elsewhere' : 'postsElsewhere', { state: 'failed', error }),
      )
    })
    setSteps(running(parts))
    for (const part of parts) {
      part
        .run(token ?? undefined)
        .then((r) => {
          if (cancelled) return
          setResults((all) => addFound(all, r, part.key === 'remote'))
          update(part.key, {
            state: 'done',
            found: r.accounts.length + r.hashtags.length + r.statuses.length,
            full: [r.accounts, r.hashtags, r.statuses].some((kind) => kind.length >= SEARCH_PAGE),
          })
        })
        .catch((error) => !cancelled && update(part.key, { state: 'failed', error }))
    }
    return () => {
      cancelled = true
    }
  }, [query, token, searching])

  const submit = () => {
    setParams(input.trim() ? { q: input.trim() } : {})
  }

  const errors = steps.flatMap((step) => (step.error != null ? [step.error] : []))
  const needsSignIn = !!token && errors.some(isUnauthorized)
  // A section waits for this server's answer to the ones above it, so that
  // none appears above another already on the page.
  const answered = (key: string) => !steps.some((step) => step.key === key && step.state === 'running')
  const hashtagsReady = answered('accounts')
  const statusesReady = hashtagsReady && answered('hashtags')
  const listed: Found = {
    accounts: results.listed.accounts,
    hashtags: hashtagsReady ? results.listed.hashtags : [],
    statuses: statusesReady ? results.listed.statuses : [],
  }
  const finished = steps.length > 0 && steps.every((step) => step.state !== 'running')
  const none = listed.accounts.length === 0 && listed.hashtags.length === 0 && listed.statuses.length === 0

  const mark = useRef<HTMLDivElement>(null)
  const floor = useCallback(() => tabsFloor(mark.current), [])
  const labels: Record<Tab, string> = {
    all: t({ id: 'notifications.filter.all', defaultMessage: 'All' }),
    accounts: t({ id: 'explore.suggested_follows', defaultMessage: 'People' }),
    statuses: t({ id: 'account.posts', defaultMessage: 'Posts' }),
    hashtags: t({ id: 'search_results.hashtags', defaultMessage: 'Hashtags' }),
  }
  const section = (kind: Kind, children: ReactNode) =>
    listed[kind].length > 0 && (
      <section>
        <h2 className="text-muted-foreground mb-2 text-sm font-semibold">{labels[kind]}</h2>
        {children}
        {tabbed && results.more[kind] && (
          // Not a `Button`, which would have it announced as one.
          <Link
            to={addressOf(query, kind)}
            className={cn(buttonVariants({ variant: 'ghost' }), 'text-muted-foreground mt-1 h-10 w-full no-underline')}
          >
            {t({ id: 'follow_suggestions.view_all', defaultMessage: 'View all' })}
            <ChevronRight data-icon="inline-end" />
          </Link>
        )}
      </section>
    )

  const everything = (
    <div className={tabbed ? 'pt-3' : undefined}>
      {needsSignIn ? (
        <div className="mb-4 space-y-2">
          <p className="text-muted-foreground text-sm">{t({ id: 'eunha.search.sign_in_again_to_search_for', defaultMessage: 'Sign in again to search for accounts and posts on other sites.' })}</p>
          <Button
            size="sm"
            onClick={() => beginLogin(false, pathname + queryString).catch(() => toast.error(t({ id: 'eunha.search.could_not_start_sign_in', defaultMessage: 'Could not start sign-in' })))}
          >
            {t({ id: 'eunha.search.sign_in_again', defaultMessage: 'Sign in again' })}
          </Button>
        </div>
      ) : null}
      <div className="space-y-4">
        {!finished && none && <AccountListSkeleton count={3} />}
        {section('accounts', <PeopleFound accounts={listed.accounts} token={token} relationships={relationships} learn={learn} />)}
        {section('hashtags', <HashtagsFound hashtags={listed.hashtags} />)}
        {section('statuses', <PostsFound statuses={listed.statuses} token={token} />)}
        {finished && none && (
          <EmptyNote>{t({ id: 'eunha.search.no_results_for', defaultMessage: 'No results for “{q}”.' }, { q })}</EmptyNote>
        )}
      </div>
      {/* Under what is found, which more of it goes under too, so that nothing
          moves as it goes: once all the parts have answered, unless one failed. */}
      {steps.some((step) => step.state !== 'done') && (
        <ul aria-label={t({ id: 'eunha.search.search_progress', defaultMessage: 'Search progress' })} className="text-muted-foreground mt-4 space-y-1 text-sm">
          {steps.map((step) => (
            <li key={step.key} className="flex items-center gap-2">
              <StepIcon state={step.state} />
              <span>
                {step.label}
                {step.state === 'running' && '…'}
                {step.state === 'done' &&
                  ` · ${
                    step.found
                      ? t({ id: 'eunha.search.found', defaultMessage: '{found} found' }, { found: step.full ? `${step.found}+` : step.found })
                      : t({ id: 'eunha.search.nothing_found', defaultMessage: 'nothing found' })
                  }`}
                {step.state === 'failed' &&
                  !isUnauthorized(step.error) &&
                  ` · ${(step.error instanceof Error && step.error.message) || t({ id: 'eunha.search.failed', defaultMessage: 'failed' })}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )

  const draw = (address: string) => {
    const kind = offered.find((it) => addressOf(query, it) === address)
    if (!kind || kind === 'all') return everything
    return <SearchTab kind={kind} query={query} token={token} relationships={relationships} learn={learn} />
  }
  const paths = offered.map((it) => addressOf(query, it))
  const at = addressOf(query, tab)

  return (
    <div className="page-frame">
      <TopBar />
      {/* The tabs have the line, under the box. */}
      <PageHeader title={t({ id: 'navigation_bar.search', defaultMessage: 'Search' })} rule={false} />
      <SearchForm onSearch={submit} className={tabbed ? 'mb-1' : 'mb-4'}>
        <SearchInput
          type="text"
          value={input}
          onValueChange={setInput}
          placeholder={t({ id: 'eunha.search.search_posts_people_and_hashtags', defaultMessage: 'Search posts, people, and hashtags' })}
          // Not over results, which the keyboard it raises would cover.
          autoFocus={!query || !keyboardIsOnScreen()}
        />
      </SearchForm>

      {/* Before anything is searched for, people to follow: on a phone Search
          has Explore's place in the tab bar while Explore is empty, and nothing
          else there leads to them. */}
      {!query && token && (
        <FollowSuggestions
          token={token}
          heading={
            <h2 className="px-2 text-lg font-semibold">
              {t({ id: 'follow_suggestions.who_to_follow', defaultMessage: 'Who to follow' })}
            </h2>
          }
        />
      )}

      {query && !tabbed && everything}
      {tabbed && (
        <>
          <HeadingTabs
            mark={mark}
            at={at}
            label={t({ id: 'emoji_button.search_results', defaultMessage: 'Search results' })}
            tabs={offered.map((it) => ({ to: addressOf(query, it), label: labels[it] }))}
          />
          {/* Keyed, so that none shows another's while it loads. The row on
              iPhone and iPad does so itself. */}
          <TimelinePager key={isIos() ? query : at} paths={paths} at={at} draw={draw} floor={floor}>
            {draw(at)}
          </TimelinePager>
        </>
      )}
    </div>
  )
}
