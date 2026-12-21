import { useState } from 'react'
import { Link } from 'react-router-dom'

import { FollowSuggestions } from '@/components/follow-suggestions.tsx'
import { localFeedOpenToMembers } from '@/components/top-bar.tsx'
import { Button } from '@/components/ui/button.tsx'
import { t } from '@/i18n.tsx'

/**
 * An empty home timeline, which is what a new member's first sign-in opens
 * on: the people to follow in place of a line saying there is nothing, as
 * Mastodon's onboarding (`/start`) leads with. A member who signs up through
 * a provider never passes that step, and on a phone there is no sidebar of
 * suggestions beside the timeline, so without this the page is blank.
 *
 * Following someone does not reach the timeline by itself: the server merges
 * their posts into it without a stream event, so once a follow is made the
 * panel offers to load the timeline again.
 */
export function HomeWelcome({ token, onShowPosts }: { token: string; onShowPosts: () => void }) {
  const [followed, setFollowed] = useState(false)
  const link = 'text-primary hover:underline'
  return (
    <div className="space-y-4 py-2">
      <div className="space-y-1 px-2">
        <h2 className="text-lg font-semibold">
          {t({ id: 'onboarding.follows.title', defaultMessage: 'Follow people to get started' })}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t({ id: 'empty_column.home', defaultMessage: 'Your home timeline is empty! Follow more people to fill it up.' })}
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
      <p className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 px-2 text-sm">
        {localFeedOpenToMembers() && (
          <Link to="/local" className={link}>
            {t({ id: 'eunha.home_welcome.read_local', defaultMessage: 'Read what people here are posting' })}
          </Link>
        )}
        <Link to="/explore" className={link}>
          {t({ id: 'tabs_bar.explore', defaultMessage: 'Explore' })}
        </Link>
      </p>
    </div>
  )
}
