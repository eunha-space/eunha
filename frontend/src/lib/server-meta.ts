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
 * Whether the local profile directory has anyone in it, so Explore's People
 * tab has a Directory (`people-for-visitors`). Signed out, it is whether the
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
