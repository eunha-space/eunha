import { emojifyHtml, type EmojiList } from '@/components/emoji.tsx'
import { pictureLoaded } from '@/lib/loaded-pictures.ts'
import { avatarLetter, hasCustomAvatar } from '@/lib/profile-images.ts'

// A local post that quotes another carries a `<p class="quote-inline">RE: …`
// link for clients that cannot show the quote. Mastodon's web client takes it
// out of a post whose quote it shows (`stripQuoteFallback` in its status
// importer), and so does this one.
export function stripQuoteFallback(html: string): string {
  if (!html.includes('quote-inline')) return html
  const wrapper = document.createElement('div')
  wrapper.innerHTML = html
  wrapper.querySelector('.quote-inline')?.remove()
  return wrapper.innerHTML
}

/** `html`'s text on one line, for a bio shown in a list. */
export function plainText(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html.replace(/<(?=br\b|\/p\b|\/li\b|\/div\b)/gi, ' <')
  return (template.content.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * Whether `html` says anything in words, rather than only linking, mentioning
 * people, and naming hashtags and emoji. A link that has a title for its text
 * counts, as the title is words.
 */
export function hasWords(html: string): boolean {
  const template = document.createElement('template')
  // Words in separate paragraphs and lines are separate.
  template.innerHTML = stripQuoteFallback(html).replace(/<(?=br\b|\/p\b|\/li\b|\/div\b)/gi, ' <')
  return (template.content.textContent ?? '')
    .split(/\s+/)
    .some(
      (word) =>
        /\p{L}/u.test(word) &&
        !/^[@#＃]/u.test(word) &&
        !/^:\w+:$/.test(word) &&
        !/^[a-z][a-z\d+.-]*:\/\//i.test(word) &&
        // An address without its scheme, as some servers write a link.
        !/^([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(word),
    )
}

/**
 * The start of `html`, cut after `limit` characters of its text, and whether
 * anything was cut. Only that much is ever parsed: the markup is sliced
 * first, at a length no text of `limit` characters can need more than, so a
 * post of a megabyte costs what one of a few pages does. The parser closes
 * what the slice leaves open and drops a tag it cuts in two.
 */
export function truncateHtml(html: string, limit: number): { html: string; truncated: boolean } {
  if (html.length <= limit) return { html, truncated: false }
  // Markup around each character of text, generously: links, `<br>`s.
  const sliced = html.length > limit * 8 ? html.slice(0, limit * 8) : html
  const template = document.createElement('template')
  template.innerHTML = sliced
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  let left = limit
  let cut: Text | null = null
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.data.length >= left) {
      cut = node
      break
    }
    left -= node.data.length
  }
  if (!cut) return { html: template.innerHTML, truncated: sliced !== html }
  cut.data = cut.data.slice(0, left)
  // Drop everything after the cut, at every level up to the root.
  for (let node: Node | null = cut; node && node !== template.content; node = node.parentNode) {
    while (node.nextSibling) node.nextSibling.remove()
  }
  return { html: template.innerHTML, truncated: true }
}

/** The part of a status's mention a post's links are matched against. */
export interface LinkedMention {
  acct: string
  username: string
  url: string
  /** Who they are, which this server adds to a post's mentions; an
   *  announcement's come without. */
  displayName?: string
  avatarStatic?: string
  emojis?: EmojiList
}

/** The part of a status's hashtag a post's links are matched against. */
export interface LinkedTag {
  name: string
}

/**
 * `html` with its mentions and hashtags pointed here rather than at the server
 * the text came from, as Mastodon's `StatusContent` and `useLinks` take their
 * clicks: a hashtag at `/tags/name`, a person the text lists among its
 * mentions at `/@acct`, and any other mention at `/resolve?uri=…`, which
 * looks the address up and opens what it finds. The address is rewritten, not
 * only the click, so that opening one in another tab opens the same page.
 * Rewritten links lose `target="_blank"` and get `data-local`, whose clicks
 * `useContentLinks` keeps in the web client.
 *
 * A listed mention that reads as the person's handle, short or not, reads as
 * handles do everywhere (`lib/handle.ts`), since most servers write only the
 * `@name` of someone whichever server they are on. One that reads otherwise,
 * or that is not listed, whose handle is not known, is left as written.
 *
 * With `chips`, as a post's text is drawn, such a mention is a chip instead
 * (`mentionChip`) where who they are is known.
 *
 * A listed mention is the link whose address is the person's profile URL, or,
 * failing that, a `mention` link whose text is their handle. A hashtag is a
 * link reading `#name` that is one of the listed tags or is marked as a tag.
 */
export function localizeLinks(
  html: string,
  mentions?: readonly LinkedMention[],
  tags?: readonly LinkedTag[],
  chips = false,
): string {
  if (!html.includes('<a')) return html
  const template = document.createElement('template')
  template.innerHTML = html
  let changed = false
  for (const link of template.content.querySelectorAll('a')) {
    const mention = mentionOf(link, mentions ?? [], tags ?? [])
    const path = mention ? `/@${mention.acct}` : localPath(link, tags ?? [])
    if (!path) continue
    if (mention && readsAsHandle(link, mention)) {
      if (chips && mention.avatarStatic) mentionChip(link, mention)
      else link.textContent = `@${mention.acct}`
    }
    link.setAttribute('href', path)
    link.removeAttribute('target')
    if (path.startsWith('/resolve?')) link.setAttribute('rel', 'nofollow')
    link.dataset.local = ''
    changed = true
  }
  return changed ? template.innerHTML : html
}

function mentionAvatar(doc: Document, src: string, username: string): Element {
  if (!hasCustomAvatar(src)) return avatarStandIn(doc, username)
  const avatar = doc.createElement('img')
  avatar.className = 'mention-avatar'
  avatar.setAttribute('alt', '')
  avatar.setAttribute('loading', pictureLoaded(src) ? 'eager' : 'lazy')
  avatar.setAttribute('draggable', 'false')
  avatar.setAttribute('src', src)
  return avatar
}

/** What `AvatarFallback` draws, for a chip. The letter is an attribute, which
 *  CSS draws, so that the chip's text is still the handle and name alone. */
function avatarStandIn(doc: Document, handle: string): Element {
  const letter = avatarLetter(handle)
  if (!letter) return personIcon(doc)
  const standIn = doc.createElement('span')
  standIn.className = 'mention-avatar'
  standIn.dataset.letter = letter
  standIn.setAttribute('aria-hidden', 'true')
  return standIn
}

/** Lucide's `user-round`, filled. */
function personIcon(doc: Document): Element {
  const svg = 'http://www.w3.org/2000/svg'
  const icon = doc.createElementNS(svg, 'svg')
  icon.setAttribute('class', 'mention-avatar')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('aria-hidden', 'true')
  const head = doc.createElementNS(svg, 'circle')
  for (const [name, value] of [['cx', '12'], ['cy', '8'], ['r', '5']] as const) head.setAttribute(name, value)
  const body = doc.createElementNS(svg, 'path')
  body.setAttribute('d', 'M20 21a8 8 0 0 0-16 0')
  icon.append(head, body)
  return icon
}

// A chip's picture that does not load gives way to the letter. The chips
// are markup, with no component to hear of it, and an `error` does not bubble.
document.addEventListener('error', ({ target }) => {
  if (target instanceof HTMLImageElement && target.classList.contains('mention-avatar')) {
    target.replaceWith(avatarStandIn(document, target.parentElement?.textContent ?? ''))
  }
}, { capture: true })

/**
 * Makes `link` the person's picture, short handle and name, as Hackers' Pub
 * shows a mention. The whole handle, which says what server they are on, is
 * its tooltip.
 */
function mentionChip(link: HTMLAnchorElement, mention: LinkedMention) {
  const doc = link.ownerDocument
  const name = mention.displayName?.trim()
  const handle = doc.createElement('span')
  handle.className = 'mention-handle'
  handle.append(mentionAvatar(doc, mention.avatarStatic!, mention.username), `@${mention.username}`)
  link.replaceChildren(handle)
  if (name) {
    const label = doc.createElement('span')
    label.className = 'mention-name'
    label.textContent = name
    // By their server's emoji, not those of the post's author. The still
    // files: `EmojiHtml` animates these along with the post's own.
    label.innerHTML = emojifyHtml(label.innerHTML, mention.emojis, false)
    link.append(' ', label)
  }
  link.classList.add('mention-chip')
  link.setAttribute('translate', 'no')
  link.title = name ? `${name}\n@${mention.acct}` : `@${mention.acct}`
}

/** The name of the hashtag a link reads as, if it is one. */
function hashtagOf(link: HTMLAnchorElement, tags: readonly LinkedTag[]): string | null {
  const text = (link.textContent ?? '').trim()
  if (!/^#[^\s#]+$/u.test(text)) return null
  const name = text.slice(1)
  const tag = tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
  return tag || isTagLink(link) || link.classList.contains('mention') ? (tag?.name ?? name) : null
}

const isTagLink = (link: HTMLAnchorElement) => link.classList.contains('hashtag') || link.relList.contains('tag')

/** Which of the listed mentions a link is. */
function mentionOf(link: HTMLAnchorElement, mentions: readonly LinkedMention[], tags: readonly LinkedTag[]): LinkedMention | null {
  if (isTagLink(link) || hashtagOf(link, tags) !== null) return null
  const href = link.getAttribute('href') ?? ''
  const mention = mentions.find((m) => m.url && sameUrl(m.url, href))
  if (mention) return mention
  const text = (link.textContent ?? '').trim()
  if (!link.classList.contains('mention') || !text.startsWith('@')) return null
  const handle = text.slice(1).toLowerCase()
  const exact = mentions.find((m) => m.acct.toLowerCase() === handle)
  if (exact || handle.includes('@')) return exact ?? null
  const named = mentions.filter((m) => m.username.toLowerCase() === handle)
  return named.length === 1 ? named[0] : null
}

/** `@name`, or `@name@` and a server: the person's own server may be written
 *  another way than their handle has it, as the one its pages are on. */
function readsAsHandle(link: HTMLAnchorElement, mention: LinkedMention): boolean {
  const text = (link.textContent ?? '').trim().toLowerCase()
  const name = `@${mention.username.toLowerCase()}`
  return text === name || (text.startsWith(`${name}@`) && !/\s/.test(text))
}

/** Where a link that is no listed mention leads here, if anywhere. */
function localPath(link: HTMLAnchorElement, tags: readonly LinkedTag[]): string | null {
  const tag = hashtagOf(link, tags)
  if (tag !== null) return `/tags/${encodeURIComponent(tag)}`
  const href = link.getAttribute('href') ?? ''
  if (!isTagLink(link) && link.classList.contains('mention') && /^https?:\/\//i.test(href)) {
    return `/resolve?uri=${encodeURIComponent(href)}`
  }
  return null
}

function sameUrl(a: string, b: string): boolean {
  try {
    const x = new URL(a)
    const y = new URL(b)
    return x.host.toLowerCase() === y.host.toLowerCase() && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '')
  } catch {
    return a === b
  }
}
