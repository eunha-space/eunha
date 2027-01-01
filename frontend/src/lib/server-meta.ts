// What the server writes into the page about the instance, read where the
// rail and Explore decide what to offer. Neither changes while the page is
// open; a reload reads them again.

const meta = (name: string) =>
  document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content

/**
 * Mastodon's `trendsEnabled`, from the `Setting.trends` the server writes into
 * the page, which the server also writes as off while nothing is allowed to
 * trend. A page without it (the dev server's) counts as on.
 */
export function trendsEnabled(): boolean {
  return meta('trends-enabled') !== 'false'
}

/**
 * The `trends` setting itself, on even while nothing is allowed to trend yet,
 * which is when a moderator has something to allow. A page without it (the dev
 * server's) counts as on.
 */
export function trendsSettingOn(): boolean {
  return meta('trends-setting') !== 'false'
}

/** What a visitor's `/` can be, as `Setting.landing_page` names them. */
export type LandingPage = 'trends' | 'overview' | 'local_feed' | 'about'

/**
 * What a visitor's `/` is: the administrator's `landing_page`, or the page
 * the server puts in its place where a visitor would find nothing there. A
 * page without it (the dev server's) counts as the local timeline.
 */
export function landingPage(): LandingPage {
  const page = meta('landing-page')
  return page === 'trends' || page === 'overview' || page === 'about' ? page : 'local_feed'
}

/**
 * Whether a visitor may read the local timeline. A page that does not say
 * (the dev server's) counts as so.
 */
export function localFeedForVisitors(): boolean {
  return meta('local-feed-for-visitors') !== 'false'
}

/**
 * Whether the local timeline has any posts for a visitor. Without them it
 * shows what About says (`LandingFeed`). A page that does not say (the dev
 * server's) counts as having them.
 */
export function localFeedHasPosts(): boolean {
  return meta('local-feed-has-posts') !== 'false'
}

/** The server's name, until `/api/v2/instance` answers with it. */
export const serverName = (): string | undefined => meta('application-name')

/**
 * What to call this instance in a sentence, or as the name of its own
 * timeline: its name, where Mastodon says "this server". Read from the page
 * rather than from `/api/v2/instance`, so a label never changes once it is
 * drawn. A page without it (the dev server's) is called by its host.
 */
export const siteName = (): string => serverName() || location.hostname

/**
 * Whether the local profile directory has anyone in it, so Explore's People
 * tab has a Directory. Signed out, it is whether the
 * directory is open to visitors too, which an instance closed to them never
 * is. A page without it (the dev server's) counts as empty, since the
 * directory may well be off.
 */
export function directoryHasPeople(signedIn: boolean): boolean {
  return meta(signedIn ? 'directory-has-people' : 'directory-for-visitors') === 'true'
}

/**
 * Whether the provider is the only way in (`OMNIAUTH_ONLY`), so no one signs
 * up here, not even with an invite. A page without it (the dev server's)
 * counts as not.
 */
export function signUpThroughProviderOnly(): boolean {
  return meta('sign-up-through-provider-only') === 'true'
}

/**
 * Whether anyone may sign up, at once or with an approval, until
 * `/api/v2/instance` answers. `undefined` on a page that does not say (the dev
 * server's).
 */
export function signUpsEnabled(): boolean | undefined {
  const enabled = meta('sign-ups-enabled')
  return enabled === undefined ? undefined : enabled === 'true'
}

/**
 * Who may read the live feeds, as `timelines_access` has it, until
 * `/api/v2/instance` answers; `remote` is `limited` in limited federation
 * mode. `undefined` on a page that does not say.
 */
export function liveFeedAccessOfPage(): { local: string; remote: string } | undefined {
  const [local, remote] = meta('live-feed-access')?.split(' ') ?? []
  return local && remote ? { local, remote } : undefined
}

/** One of the administrator's links for the navigation. */
export type SiteLink = { label: string; url: string }

/**
 * The administrator's own links for the navigation (`sidebar_links`), which
 * the server checked when they were saved: each an http or https address.
 * Checked again here, so a page that carries anything else shows nothing of
 * it. A page without them (the dev server's) has none.
 */
export function sidebarLinks(): SiteLink[] {
  try {
    const parsed: unknown = JSON.parse(meta('sidebar-links') ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (link): link is SiteLink =>
        typeof link?.label === 'string' &&
        typeof link?.url === 'string' &&
        /^https?:\/\//i.test(link.url),
    )
  } catch {
    return []
  }
}
