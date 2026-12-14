import { useCallback, type MouseEvent } from 'react'
import { useNavigate } from 'react-router-dom'

/**
 * A click handler for server HTML that `localizeLinks` has rewritten — a
 * post, a bio, a profile field, an announcement — that follows its mentions
 * and hashtags (`data-local`) within the web client rather than loading the
 * page anew. A click with a modifier key or another button is the browser's,
 * so it opens the same page in another tab or window.
 */
export function useContentLinks(): (event: MouseEvent) => void {
  const navigate = useNavigate()
  return useCallback(
    (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = (event.target as Element).closest?.('a[data-local]')
      if (!link || !(event.currentTarget as Element).contains(link)) return
      const href = link.getAttribute('href')
      if (!href) return
      event.preventDefault()
      event.stopPropagation()
      navigate(href)
    },
    [navigate],
  )
}
