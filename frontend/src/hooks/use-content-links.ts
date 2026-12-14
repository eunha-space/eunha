import { useCallback, type MouseEvent } from 'react'
import { useNavigate } from 'react-router-dom'

import { search } from '../api.ts'
import { getToken } from '../auth.ts'

/**
 * A click handler for server HTML — a post, a bio, a profile field, an
 * announcement — that keeps its mentions and hashtags in the web client, as
 * Mastodon's `useLinks` does:
 *
 *  -  A link `localizeLinks` already pointed here (`data-local`) is followed
 *     in place.
 *  -  A hashtag, a link reading `#name` marked as a tag or a mention, opens
 *     `/tags/name`.
 *  -  Any other mention link is looked up by its address, resolving a remote
 *     account the server has not seen, and opens its profile here; if the
 *     lookup finds no one, the link is followed after all.
 *
 * Other links, and a click with a modifier key or another button, are left to
 * the browser.
 */
export function useContentLinks(): (event: MouseEvent) => void {
  const navigate = useNavigate()
  return useCallback(
    (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = (event.target as Element).closest?.('a')
      if (!link || !(event.currentTarget as Element).contains(link)) return
      const href = link.getAttribute('href')
      if (!href) return
      if (link.dataset.local !== undefined) {
        event.preventDefault()
        event.stopPropagation()
        navigate(href)
        return
      }
      const text = (link.textContent ?? '').trim()
      const tagged = link.classList.contains('hashtag') || link.relList.contains('tag')
      if (/^#[^\s#]+$/u.test(text) && (tagged || link.classList.contains('mention'))) {
        event.preventDefault()
        event.stopPropagation()
        navigate(`/tags/${encodeURIComponent(text.replace(/^#/, ''))}`)
        return
      }
      if (!link.classList.contains('mention')) return
      event.preventDefault()
      event.stopPropagation()
      void search(link.href, getToken() ?? undefined, { type: 'accounts', resolve: true })
        .then((results) => results.accounts[0] ?? null)
        .catch(() => null)
        .then((account) => {
          if (account) navigate(`/@${account.acct}`)
          else window.location.assign(link.href)
        })
    },
    [navigate],
  )
}
