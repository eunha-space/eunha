// Where someone was when they went to sign up, kept until they have an
// account. The sign-up form, the code and the first steps are pages of their
// own, and a mailed link may open in another tab, so it is in `localStorage`.
const KEY = 'eunha:sign-up-from'
// As long as the confirmation mail is good for.
const KEPT_FOR = 2 * 24 * 60 * 60_000

// What is worth coming back to: a post, a profile or a hashtag. From anywhere
// else a new member is better met by their home timeline.
const worthReturning = (path: string) => /^\/(@|tags\/)[^/\\]/.test(path)

/** Goes to the server's sign-up form, remembering the page left for it. */
export function startSignUp(): void {
  const path = window.location.pathname + window.location.search
  try {
    if (worthReturning(path)) localStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() }))
    else localStorage.removeItem(KEY)
  } catch {
    // Without storage, they end up at home.
  }
  window.location.assign('/auth/signup')
}

/** The page the new member signed up from, once; null when there is none. */
export function takeSignUpOrigin(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { path?: unknown; at?: unknown } | null
    localStorage.removeItem(KEY)
    if (typeof saved?.path !== 'string' || typeof saved.at !== 'number') return null
    return worthReturning(saved.path) && Date.now() - saved.at < KEPT_FOR ? saved.path : null
  } catch {
    return null
  }
}
