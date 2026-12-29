// The accounts of an app that signs in and switches by itself
// (docs/operating/app-web-views.md). Each has a web view of its own there, so
// this page knows of one account: the app says which others there are, and is
// told which of them was chosen.

/** One of the app's other accounts, as the app says it. */
export type HostAccount = {
  /** What the app knows it by: not an id of this server's. */
  id: string
  name: string
  /** The line under its name: its handle, or that it has no account here. */
  detail?: string
  avatar?: string
  unread?: number
}

/** The app's others, the one this page is signed in to left out, have
    changed, or what each has unread: the window event, whose `detail` they are. */
const CHANGED = 'eunha:accounts'

const parse = (given: unknown): readonly HostAccount[] =>
  Array.isArray(given)
    ? given.filter((it): it is HostAccount => typeof it?.id === 'string' && typeof it.name === 'string')
    : []

let accounts = parse(window.eunhaHost?.accounts)
const listeners = new Set<() => void>()

window.addEventListener(CHANGED, (event) => {
  accounts = parse((event as CustomEvent<unknown>).detail)
  for (const listener of listeners) listener()
})

export const hostAccounts = () => accounts

export function onHostAccounts(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
