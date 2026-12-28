import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { can } from '../admin-api.ts'
import { getInstance, limitedFederation } from '../api.ts'
import { getMeAccount, loadMe, type MeAccount } from '../me.ts'
import { AMONG_POSTS } from '@/components/account-row.tsx'
import { useRightSidebar } from '@/components/right-sidebar.tsx'
import { FollowSuggestions } from '@/components/follow-suggestions.tsx'
import { ListEnd } from '@/components/infinite-scroll.tsx'
import { StatusFeed } from '@/components/status-feed.tsx'
import { localFeedOpenToMembers } from '@/components/top-bar.tsx'
import { useComposeModal } from '@/components/compose-modal.tsx'
import { Button, buttonVariants } from '@/components/ui/button.tsx'
import { useAvailableInvites } from '@/hooks/use-available-invites.ts'
import { useMyPermissions } from '@/hooks/use-my-permissions.ts'
import { t } from '@/i18n.tsx'
import { cn } from '@/lib/utils.ts'

// Until a member follows this many, their timeline goes on suggesting people.
const ENOUGH_FOLLOWS = 5

// On the empty timeline: few enough to follow them all, and to have what people
// here are posting come soon after.
const WELCOME_SUGGESTIONS = 10

const followsFew = (me: MeAccount | null) =>
  me?.followingCount !== undefined && me.followingCount < ENOUGH_FOLLOWS

/** Whether the member follows only a few people; not asked without a token. */
function useFollowsFew(token: string | null): boolean {
  // As last known at first: put in later, what this brings in would push the
  // posts under it down.
  const [few, setFew] = useState(() => followsFew(getMeAccount()))
  useEffect(() => {
    if (!token) return
    let cancelled = false
    void loadMe(token).then((me) => {
      if (!cancelled) setFew(followsFew(me))
    })
    return () => {
      cancelled = true
    }
  }, [token])
  return !!token && few
}

/** Whether members may read the local timeline, which is in the instance
 *  document: it may not have come yet on a first sign-in. */
function useLocalFeedOpen(): boolean {
  const [open, setOpen] = useState(localFeedOpenToMembers)
  useEffect(() => {
    getInstance()
      .then(() => setOpen(localFeedOpenToMembers()))
      .catch(() => {})
  }, [])
  return open
}

/** Whether the local timeline goes on where the member's home timeline ends:
 *  `token` is null for any other timeline. */
export function useGoesOnLocally(token: string | null): boolean {
  const few = useFollowsFew(token)
  const open = useLocalFeedOpen()
  return few && open
}

const localHeading = () => t({ id: 'eunha.home_welcome.local_heading', defaultMessage: 'What people here are posting' })

/**
 * The local timeline, where the home timeline of a member who follows few
 * people ends. Without it, a new member's first post would take the place of
 * all that the empty timeline offers (`HomeWelcome`) and leave them alone with
 * it. Under a heading, as these are not by people they follow, and without
 * the posts in `shown`, which are above.
 */
export function LocalAfterHome({ token, shown }: { token: string; shown: ReadonlySet<string> }) {
  return (
    <section aria-labelledby="local-after-home" className="space-y-2">
      <StatusFeed
        kind="local"
        token={token}
        newHere={false}
        after={shown}
        heading={
          <h2 id="local-after-home" className="frame-bleed border-t px-3 pt-3 text-lg font-semibold sm:px-4">
            {localHeading()}
          </h2>
        }
        empty={<ListEnd />}
      />
    </section>
  )
}

/**
 * A few people to follow among a new member's first posts: with one or two
 * people followed, the timeline is short and says nothing of where to find
 * more. Not beside the right sidebar, which suggests people already.
 */
export function HomeSuggestions({ token }: { token: string }) {
  const wide = useRightSidebar()
  const few = useFollowsFew(token)
  if (!few || wide) return null
  return (
    <FollowSuggestions
      token={token}
      limit={3}
      className={AMONG_POSTS}
      heading={
        <div className="flex items-baseline justify-between px-2 pt-3">
          <h2 className="font-semibold">
            {t({ id: 'follow_suggestions.who_to_follow', defaultMessage: 'Who to follow' })}
          </h2>
          <Link to="/explore/suggestions" className="text-primary text-sm hover:underline">
            {t({ id: 'follow_suggestions.view_all', defaultMessage: 'View all' })}
          </Link>
        </div>
      }
    />
  )
}

/**
 * An empty home timeline, which is what a new member's first sign-in opens
 * on: the people to follow in place of a line saying there is nothing, as
 * Mastodon's onboarding (`/start`) leads with. A member who signs up through
 * a provider never passes that step, and on a phone there is no sidebar of
 * suggestions beside the timeline, so without this the page is blank.
 *
 * Under the people, the local timeline, scrolling on as the local page does,
 * where the instance lets members read it: a new member sees what people here
 * post, and can follow them from their posts, before following anyone.
 *
 * Following someone does not reach the timeline by itself: the server merges
 * their posts into it without a stream event, so once a follow is made the
 * panel offers to load the timeline again.
 *
 * On a server with nobody to suggest, as every new one is, the ways to change
 * that take the people's place (`NobodyYet`).
 */
export function HomeWelcome({ token, onShowPosts }: { token: string; onShowPosts: () => void }) {
  const localOpen = useLocalFeedOpen()
  const link = 'text-primary hover:underline'
  return (
    <div className="space-y-4 py-2">
      <div className="frame-bleed space-y-1 px-3 sm:px-4">
        <h2 className="text-lg font-semibold">
          {t({ id: 'eunha.home_welcome.timeline_is_empty', defaultMessage: 'Your timeline is empty' })}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t({ id: 'eunha.home_welcome.fill_it', defaultMessage: 'Fill it with what you like.' })}
        </p>
      </div>
      {/* Out over the frame's padding, as the posts below go. */}
      <div className={cn('frame-bleed', AMONG_POSTS)}>
        <FollowSuggestions token={token} limit={WELCOME_SUGGESTIONS} onShowPosts={onShowPosts} empty={<NobodyYet token={token} />} />
      </div>
      {localOpen ? (
        <section className="space-y-2 pt-2">
          <h2 className="frame-bleed px-3 text-lg font-semibold sm:px-4">{localHeading()}</h2>
          <StatusFeed kind="local" token={token} newHere={false} />
        </section>
      ) : (
        <p className="frame-bleed px-3 text-sm sm:px-4">
          <Link to="/explore" className={link}>
            {t({ id: 'tabs_bar.explore', defaultMessage: 'Explore' })}
          </Link>
        </p>
      )}
    </div>
  )
}

/** What to do on a server with nobody to suggest: find people on others by
 *  their handle, invite some, or be the first to post. */
function NobodyYet({ token }: { token: string }) {
  const { openCompose } = useComposeModal()
  const { hasAvailable } = useAvailableInvites(token)
  const mayInvite = can(useMyPermissions(token).permissions, 'invite_users') || hasAvailable
  return (
    <div className="space-y-3 px-2">
      <p className="text-sm">
        {limitedFederation()
          ? t({ id: 'eunha.home_welcome.nobody_here', defaultMessage: 'There is nobody to suggest here yet.' })
          : t({
              id: 'eunha.home_welcome.nobody_here_yet',
              defaultMessage: 'There is nobody to suggest here yet. If you know someone’s handle, such as {example}, search for it: you can follow people on other sites too.',
            }, { example: '@name@example.com' })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Link to="/search" className={cn(buttonVariants(), 'no-underline')}>
          {t({ id: 'eunha.home_welcome.find_people', defaultMessage: 'Find people' })}
        </Link>
        {mayInvite && (
          <Link to="/invites" className={cn(buttonVariants({ variant: 'outline' }), 'no-underline')}>
            {t({ id: 'mastodon.invites.title', defaultMessage: 'Invite people' })}
          </Link>
        )}
        <Button variant="outline" onClick={() => openCompose()}>
          {t({ id: 'eunha.home_welcome.write_first_post', defaultMessage: 'Write your first post' })}
        </Button>
      </div>
    </div>
  )
}
