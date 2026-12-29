import { useSyncExternalStore } from 'react'

import { hostAccounts, onHostAccounts } from '@/lib/host-accounts.ts'

/** The other accounts of the app that shows the page; none in a browser. */
export const useHostAccounts = () => useSyncExternalStore(onHostAccounts, hostAccounts)
