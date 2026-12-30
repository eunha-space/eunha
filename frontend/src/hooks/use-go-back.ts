import { isOverlayEntry, pageNumber } from '@/hooks/use-back-dismiss.ts'
import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'

/**
 * Goes back to the page before this one, or to `fallback` from the first page
 * of a visit: React Router numbers the entries it pushes, and going back from
 * 0 would leave the site.
 */
export function useGoBack(fallback: string) {
  const navigate = useNavigate()
  return useCallback(() => {
    if (pageNumber()) navigate(-1)
    else navigate(fallback, { replace: isOverlayEntry() })
  }, [navigate, fallback])
}
