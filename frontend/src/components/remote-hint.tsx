import type { mastodon } from '../masto.ts'
import { originalPage } from '@/lib/handle.ts'
import { t } from '@/i18n.tsx'

type List = 'posts' | 'followers' | 'following'

const missing = (list: List) =>
  list === 'posts'
    ? t({ id: 'hints.profiles.posts_may_be_missing', defaultMessage: 'Some posts from this profile may be missing.' })
    : list === 'followers'
      ? t({ id: 'hints.profiles.followers_may_be_missing', defaultMessage: 'Followers for this profile may be missing.' })
      : t({ id: 'hints.profiles.follows_may_be_missing', defaultMessage: 'Follows for this profile may be missing.' })

const seeMore = (list: List, domain: string) =>
  list === 'posts'
    ? t({ id: 'hints.profiles.see_more_posts', defaultMessage: 'See more posts on {domain}' }, { domain })
    : list === 'followers'
      ? t({ id: 'hints.profiles.see_more_followers', defaultMessage: 'See more followers on {domain}' }, { domain })
      : t({ id: 'hints.profiles.see_more_follows', defaultMessage: 'See more follows on {domain}' }, { domain })

/**
 * Mastodon's `TimelineHint`, at the end of a list of a remote account's: this
 * server has only what reached it, and the account's own server has the rest.
 * Nothing for a local account, whose lists are whole.
 */
export function RemoteHint({ account, list }: { account: mastodon.v1.Account; list: List }) {
  const original = originalPage(account)
  if (!original) return null
  return (
    <p className="text-muted-foreground px-3 pb-6 text-center text-sm">
      {missing(list)}{' '}
      <a href={original.href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
        {seeMore(list, original.host)}
      </a>
    </p>
  )
}
