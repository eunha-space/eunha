import { useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'

import { ClearButton } from '@/components/search-input.tsx'
import { t } from '@/i18n.tsx'

/** A search box that hands what is typed to the search page: the right
 *  sidebar's, and Explore's where that is not shown. For members (`no-search-for-visitors`). */
export function SearchField({ className }: { className?: string }) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const q = query.trim()
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search')
  }
  return (
    <form role="search" onSubmit={submit} className={className}>
      <label className="bg-muted text-muted-foreground focus-within:ring-ring flex h-11 items-center gap-2.5 rounded-full px-4 focus-within:ring-2">
        <Search className="size-4 shrink-0" aria-hidden />
        <input
          ref={field}
          type="search"
          enterKeyHint="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t({ id: 'search.search_or_paste', defaultMessage: 'Search or paste link…' })}
          aria-label={t({ id: 'search.placeholder', defaultMessage: 'Search' })}
          className="own-clear text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-base outline-none md:text-sm"
        />
        {query && (
          <ClearButton
            className="-mr-1"
            onClick={() => {
              setQuery('')
              field.current?.focus()
            }}
          />
        )}
      </label>
    </form>
  )
}
