// The pictures of a profile, and whether an account has set its own.
export function hasCustomHeader(header: string | null | undefined) {
  return !!header && !header.includes('/headers/original/missing')
}

export function hasCustomAvatar(avatar: string | null | undefined) {
  return !!avatar && !avatar.includes('/avatars/original/missing')
}

export type ImageKind = 'avatar' | 'header'
