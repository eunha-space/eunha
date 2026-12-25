import { useEffect, useReducer } from 'react'

import { ACCOUNTS_CHANGED, getSavedAccounts, type SavedAccount } from '../auth.ts'

/** The accounts in the switcher, drawn again when one's name or picture changes. */
export function useSavedAccounts(): SavedAccount[] {
  const [, drawAgain] = useReducer((times: number) => times + 1, 0)
  useEffect(() => {
    window.addEventListener(ACCOUNTS_CHANGED, drawAgain)
    return () => window.removeEventListener(ACCOUNTS_CHANGED, drawAgain)
  }, [])
  return getSavedAccounts()
}
