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
 * Whether the local profile directory has anyone in it, so a visitor's
 * Explore has a People tab (`people-for-visitors`). A page without it (the
 * dev server's) counts as empty, since the directory may well be off.
 */
export function directoryHasPeople(): boolean {
  return meta('directory-has-people') === 'true'
}
