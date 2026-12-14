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
 * A listed mention is the link whose address is the person's profile URL, or,
 * failing that, a `mention` link whose text is their handle. A hashtag is a
 * link reading `#name` that is one of the listed tags or is marked as a tag.
 */
export function localizeLinks(
  html: string,
  mentions?: readonly LinkedMention[],
  tags?: readonly LinkedTag[],
): string {
  if (!html.includes('<a')) return html
  const template = document.createElement('template')
  template.innerHTML = html
  let changed = false
  for (const link of template.content.querySelectorAll('a')) {
    const path = localPath(link, mentions ?? [], tags ?? [])
    if (!path) continue
    link.setAttribute('href', path)
    link.removeAttribute('target')
    if (path.startsWith('/resolve?')) link.setAttribute('rel', 'nofollow')
    link.dataset.local = ''
    changed = true
  }
  return changed ? template.innerHTML : html
}

function localPath(link: HTMLAnchorElement, mentions: readonly LinkedMention[], tags: readonly LinkedTag[]): string | null {
  const href = link.getAttribute('href') ?? ''
  const text = (link.textContent ?? '').trim()
  const tagged = link.classList.contains('hashtag') || link.relList.contains('tag')
  if (/^#[^\s#]+$/u.test(text)) {
    const name = text.slice(1)
    const tag = tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
    if (tag || tagged || link.classList.contains('mention')) {
      return `/tags/${encodeURIComponent(tag?.name ?? name)}`
    }
  }
  if (tagged) return null
  let mention = mentions.find((m) => m.url && sameUrl(m.url, href))
  if (!mention && link.classList.contains('mention') && text.startsWith('@')) {
    const handle = text.slice(1).toLowerCase()
    mention = mentions.find((m) => m.acct.toLowerCase() === handle)
    if (!mention && !handle.includes('@')) {
      const named = mentions.filter((m) => m.username.toLowerCase() === handle)
      if (named.length === 1) mention = named[0]
    }
  }
  if (mention) return `/@${mention.acct}`
  if (link.classList.contains('mention') && /^https?:\/\//i.test(href)) {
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
