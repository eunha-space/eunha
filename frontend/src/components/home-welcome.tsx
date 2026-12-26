import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { getInstance } from '../api.ts'
import { getMeAccount, loadMe, type MeAccount } from '../me.ts'
import { useRightSidebar } from '@/components/right-sidebar.tsx'
import { FollowSuggestions } from '@/components/follow-suggestions.tsx'
import { StatusFeed } from '@/components/status-feed.tsx'
import { localFeedOpenToMembers } from '@/components/top-bar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { t } from '@/i18n.tsx'

// Until a member follows this many, their timeline goes on suggesting people.
const ENOUGH_FOLLOWS = 5

const followsFew = (me: MeAccount | null) =>
  me?.followingCount !== undefined && me.followingCount < ENOUGH_FOLLOWS

/**
 * A few people to follow among a new member's first posts: with one or two
 * people followed, the timeline is short and says nothing of where to find
 * more. Not beside the right sidebar, which suggests people already.
 */
export function HomeSuggestions({ token }: { token: string }) {
  const wide = useRightSidebar()
  // As last known at first: put in later, it would push the posts under it down.
  const [few, setFew] = useState(() => followsFew(getMeAccount()))
  useEffect(() => {
    let cancelled = false
    void loadMe(token).then((me) => {
      if (!cancelled) setFew(followsFew(me))
    })
    return () => {
      cancelled = true
    }
  }, [token])
  if (!few || wide) return null
  return (
    <FollowSuggestions
      token={token}
      limit={3}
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
 */
export function HomeWelcome({ token, onShowPosts }: { token: string; onShowPosts: () => void }) {
  const [followed, setFollowed] = useState(false)
  // Whether members may read the local timeline is in the instance document,
  // which may not have come yet on a first sign-in.
  const [localOpen, setLocalOpen] = useState(localFeedOpenToMembers)
  useEffect(() => {
    getInstance()
      .then(() => setLocalOpen(localFeedOpenToMembers()))
      .catch(() => {})
  }, [])
  const link = 'text-primary hover:underline'
  return (
    <div className="space-y-4 py-2">
      <div className="space-y-1 px-2">
        <h2 className="text-lg font-semibold">
          {t({ id: 'eunha.home_welcome.timeline_is_empty', defaultMessage: 'Your timeline is empty' })}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t({ id: 'eunha.home_welcome.fill_it', defaultMessage: 'Fill it with what you like.' })}
        </p>
      </div>
      {followed && (
        <div className="px-2">
          <Button onClick={onShowPosts}>
            {t({ id: 'eunha.home_welcome.show_posts', defaultMessage: 'Show posts from the people you followed' })}
          </Button>
        </div>
      )}
      <FollowSuggestions token={token} onFollow={() => setFollowed(true)} />
      {localOpen ? (
        <section className="space-y-2 pt-2">
          <h2 className="px-2 text-lg font-semibold">
            {t({ id: 'eunha.home_welcome.local_heading', defaultMessage: 'What people here are posting' })}
          </h2>
          <StatusFeed kind="local" token={token} />
        </section>
      ) : (
        <p className="px-2 text-sm">
          <Link to="/explore" className={link}>
            {t({ id: 'tabs_bar.explore', defaultMessage: 'Explore' })}
          </Link>
        </p>
      )}
    </div>
  )
}
