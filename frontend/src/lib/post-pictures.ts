import type { mastodon } from '../masto.ts'
import { reactionsOf } from '../eunha-api.ts'
import { getReadingPreferences, mediaShownByDefault, type ReadingPreferences } from '../reading-preferences.ts'
import { emojiPictures, type EmojiList } from '@/components/emoji.tsx'
import type { LinkedMention } from '@/lib/content.ts'
import { mediaBox } from '@/lib/media-shape.ts'
import { notePictureLoaded, pictureLoaded } from '@/lib/loaded-pictures.ts'
import { hasCustomAvatar } from '@/lib/profile-images.ts'
import { responsiveSource } from '@/lib/responsive-source.ts'
import { aboveOf } from '@/lib/posts-above.ts'

// How long posts wait for their pictures before they are drawn without them.
const WAIT = 3000

// `key` is what the picture is known by once loaded.
type Picture = { key: string; src: string; srcSet?: string; sizes?: string }

// What a post in a timeline has beside its text and media: its sides'
// padding, and its avatar's column with the gap after it.
const BESIDE = 32 + 52
// A quoted post's padding and border.
const AROUND_QUOTE = 18

const plain = (src: string | null | undefined): Picture[] => (src ? [{ key: src, src }] : [])
// An avatar that is not set is drawn as a letter.
const face = (src: string | null | undefined): Picture[] => (hasCustomAvatar(src) ? plain(src) : [])

function emoji(emojis: EmojiList, prefs: ReadingPreferences): Picture[] {
  return emojiPictures(emojis, prefs.autoPlayGif).flatMap(plain)
}

function author(account: mastodon.v1.Account, prefs: ReadingPreferences): Picture[] {
  const { avatar, avatarStatic } = account
  return [
    ...face(prefs.autoPlayGif ? avatar || avatarStatic : avatarStatic || avatar),
    ...emoji(account.emojis, prefs),
  ]
}

// The pictures in the chips a post's mentions are drawn as. A post can mention
// hundreds, so only the first few are waited for.
const MENTION_AVATARS = 5
function mentioned(status: mastodon.v1.Status): Picture[] {
  return (status.mentions as LinkedMention[])
    .slice(0, MENTION_AVATARS)
    .flatMap((mention) => face(mention.avatarStatic))
}

function media(status: mastodon.v1.Status, width: number, prefs: ReadingPreferences): Picture[] {
  // Nothing is fetched behind a cover.
  if (!mediaShownByDefault(prefs, status.sensitive, !!status.filtered?.length)) return []
  const attachments = status.mediaAttachments
  return attachments.flatMap((m, i): Picture[] => {
    // A video is drawn as its poster until it plays.
    if (m.type === 'video' || m.type === 'gifv') return plain(m.previewUrl)
    const src = m.type === 'image' && (m.previewUrl || m.url || m.remoteUrl)
    if (!src) return []
    return [{ key: src, src, ...responsiveSource(m, mediaBox(attachments, i, width)) }]
  })
}

// A quoted post as a timeline draws it, which is less than a post of its own:
// see `CompactBody`.
function quoted(quote: mastodon.v1.Status['quote'], width: number, prefs: ReadingPreferences): Picture[] {
  const status = quote && 'quotedStatus' in quote && quote.state === 'accepted' ? quote.quotedStatus : null
  if (!status) return []
  return [
    ...author(status.account, prefs),
    ...emoji(status.emojis, prefs),
    ...(status.spoilerText ? [] : [...mentioned(status), ...media(status, width - AROUND_QUOTE, prefs)]),
  ]
}

function picturesOf(outer: mastodon.v1.Status, width: number, prefs: ReadingPreferences): Picture[] {
  const status = outer.reblog ?? outer
  const pictures = [
    ...(outer.reblog ? emoji(outer.account.emojis, prefs) : []),
    ...author(status.account, prefs),
    ...emoji(status.emojis, prefs),
    ...reactionsOf(status)
      .filter((r) => prefs.showRemoteReactions || !r.name.includes('@'))
      .flatMap((r) => plain(prefs.autoPlayGif ? r.url : (r.staticUrl ?? r.url))),
    ...(aboveOf(outer)?.posts ?? []).flatMap((post) => picturesOf(post, width, prefs)),
  ]
  // The rest is folded under a content warning.
  if (status.spoilerText && !prefs.expandSpoilers) return pictures
  pictures.push(
    ...mentioned(status),
    ...emoji((status.poll as { emojis?: EmojiList } | null | undefined)?.emojis, prefs),
    ...media(status, width, prefs),
    ...quoted(status.quote, width, prefs),
  )
  const card = status.mediaAttachments.length === 0 && !status.quote ? status.card : null
  if (card && !status.sensitive && !status.filtered?.length && prefs.displayMedia !== 'hide_all') {
    pictures.push(...plain(card.image))
  }
  return pictures
}

// On their way, by `key`, so that two posts with one picture ask for it once.
const loading = new Map<string, Promise<void>>()
// Those that failed or took too long. No post waits for one again, or each by
// someone whose avatar is gone would come late.
const givenUp = new Set<string>()

function load({ key, src, srcSet, sizes }: Picture): Promise<void> {
  const under = loading.get(key)
  if (under) return under
  const asked = new Promise<void>((resolve) => {
    const image = new Image()
    image.onload = () => {
      notePictureLoaded(key, { srcSet, sizes })
      resolve()
    }
    image.onerror = () => {
      givenUp.add(key)
      resolve()
    }
    window.setTimeout(() => {
      if (!pictureLoaded(key)) givenUp.add(key)
      resolve()
    }, WAIT)
    // Before `src`, which starts the request.
    if (sizes) image.sizes = sizes
    if (srcSet) image.srcset = srcSet
    image.src = src
  }).finally(() => loading.delete(key))
  loading.set(key, asked)
  return asked
}

/**
 * Loads what `posts` are drawn with — avatars, custom emoji, media — before
 * they are put in a timeline `width` pixels wide, so that they come in whole
 * rather than take up their place and fill in after. `null` when all of it is
 * here already. It does not fail, and gives up waiting after a while.
 */
export function loadPostPictures(posts: mastodon.v1.Status[], width: number): Promise<void> | null {
  const prefs = getReadingPreferences()
  return loadAll(posts.flatMap((post) => picturesOf(post, width - BESIDE, prefs)))
}

// About as many posts as are on a phone's screen, and what they wait at most
// where they are put in the place of others, or of placeholders.
const FIRST = 5
const FIRST_WAIT = 700

/**
 * The same for the first of a list's `posts`, as the list is about to be drawn
 * with them, in a column as wide as the page's: for a moment only, as here it
 * is the posts one waits for.
 */
export function loadFirstPictures(posts: mastodon.v1.Status[]): Promise<void> | null {
  const width = document.querySelector('.page-frame')?.clientWidth || window.innerWidth
  const pictures = loadPostPictures(posts.slice(0, FIRST), width)
  return pictures && Promise.race([pictures, new Promise<void>((resolve) => window.setTimeout(resolve, FIRST_WAIT))])
}

/** The same for the avatars `NewPostsButton` shows for `posts`. */
export function loadButtonAvatars(posts: mastodon.v1.Status[]): Promise<void> | null {
  return loadAll(buttonAuthors(posts).flatMap((account) => face(account.avatarStatic)))
}

const BUTTON_AVATARS = 3

/** Who `NewPostsButton` shows for `posts`: at most three, and no one for a
 *  boost. */
export function buttonAuthors(posts: mastodon.v1.Status[]): mastodon.v1.Account[] {
  return [
    ...new Map(posts.filter((s) => !s.reblog).map((s) => [s.account.id, s.account])).values(),
  ].slice(0, BUTTON_AVATARS)
}

function loadAll(pictures: Picture[]): Promise<void> | null {
  const missing = new Map<string, Picture>()
  for (const picture of pictures) {
    if (!pictureLoaded(picture.key) && !givenUp.has(picture.key)) missing.set(picture.key, picture)
  }
  if (!missing.size) return null
  return Promise.all([...missing.values()].map(load)).then(() => undefined)
}
