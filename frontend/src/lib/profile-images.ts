// The pictures of a profile, whether an account has set its own, and what
// stands for an avatar that is not there.
export function hasCustomHeader(header: string | null | undefined) {
  return !!header && !header.includes('/headers/original/missing')
}

export function hasCustomAvatar(avatar: string | null | undefined) {
  return !!avatar && !avatar.includes('/avatars/original/missing')
}

/**
 * The letter that stands for the avatar of `acct`: the first of its username,
 * past any `_`, as a capital. A digit counts as one. `null` where there is
 * none, or no one is known.
 */
export function avatarLetter(acct: string | null | undefined): string | null {
  const username = acct?.replace(/^@/, '').split('@')[0]
  return username?.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? null
}

export type ImageKind = 'avatar' | 'header'
