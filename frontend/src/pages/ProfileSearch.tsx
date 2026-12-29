import { useEffect, useState, type FormEvent } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'

import { lookupAccount } from '../api.ts'
import { getToken } from '../auth.ts'
import { getMeId } from '../me.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { PageBody, PageHeader } from '@/components/page-header.tsx'
import { SignInNote } from '@/components/page-notes.tsx'
import { RemoteHint } from '@/components/remote-hint.tsx'
import { PostSearch } from '@/components/search-results.tsx'
import { FeedSkeleton } from '@/components/skeletons.tsx'
import { TopBar } from '@/components/top-bar.tsx'
import { Input } from '@/components/ui/input.tsx'
import { knownAccount } from '@/lib/known.ts'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/** Search within one account's posts, at `/@acct/search?q=…`, which its
 *  profile's header leads to, as on X. */
export default function ProfileSearch() {
  const { acct = '' } = useParams()
  const handle = acct.replace(/^@/, '')
  const [params, setParams] = useSearchParams()
  const query = (params.get('q') ?? '').trim()
  const token = getToken()

  const [input, setInput] = useState(query)
  useEffect(() => setInput(query), [query])

  const [account, setAccount] = useState(() => knownAccount(handle) ?? null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    setAccount(knownAccount(handle) ?? null)
    setError(null)
    lookupAccount(handle, token ?? undefined)
      .then((found) => !cancelled && setAccount(found))
      .catch((e) => !cancelled && setError(errorMessage(e)))
    return () => {
      cancelled = true
    }
  }, [handle, token])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const q = input.trim()
    // The first search takes the empty page's place, so that Back from it is
    // the profile.
    if (q !== query) setParams(q ? { q } : {}, { replace: !query })
  }

  // masto does not type it.
  const indexable = (account as { indexable?: boolean } | null)?.indexable
  const label = t({ id: 'eunha.profile.search_posts', defaultMessage: 'Search @{acct}’s posts' }, { acct: account?.acct ?? handle })

  return (
    <div className="page-frame">
      <TopBar />
      <PageHeader
        title={account && !account.suspended ? <DisplayName account={account} /> : `@${handle}`}
        back={`/@${handle}`}
      />
      <PageBody>
        {token ? (
          <>
            <form role="search" onSubmit={submit} className="mb-3">
              <Input
                type="search"
                enterKeyHint="search"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={label}
                aria-label={label}
                // Not over results come back to, which it would scroll away from.
                autoFocus={!query}
              />
            </form>
            {error && <p className="text-destructive text-sm">{error}</p>}
            {/* The server finds only some of the posts of someone who has not
                opted in, which would otherwise look like a search that fails. */}
            {account && indexable === false && account.id !== getMeId() && (
              <p className="text-muted-foreground mb-3 text-sm wrap-anywhere">
                {t(
                  { id: 'eunha.profile.search_not_indexable', defaultMessage: '@{acct} hasn’t opted in to post search. You’ll only find posts that mention you, posts you’ve interacted with, and posts by their hashtags.' },
                  { acct: account.acct },
                )}
              </p>
            )}
            {query && !account && !error && <FeedSkeleton />}
            {query && account && (
              // Keyed, so that none shows another search's while it loads.
              <PostSearch
                key={`${account.id} ${query}`}
                query={query}
                token={token}
                accountId={account.id}
                end={<RemoteHint account={account} list="posts" />}
              />
            )}
          </>
        ) : (
          <SignInNote />
        )}
      </PageBody>
    </div>
  )
}
