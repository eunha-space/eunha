// masto.js is our Mastodon C2S API SDK. The SPA is served same-origin by the
// eunha server, so the API base URL is just the current origin.
import {
  createOAuthAPIClient,
  createRestAPIClient,
  createStreamingAPIClient,
  type mastodon,
} from 'masto'

const url = window.location.origin
const streamingApiUrl = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`

export const restClient = (accessToken?: string, headers?: Record<string, string>) =>
  createRestAPIClient({ url, accessToken, requestInit: headers ? { headers } : undefined })

export const oauthClient = () => createOAuthAPIClient({ url })

/**
 * `onOpen` is called each time the connection opens: masto.js makes it again
 * whenever it is lost, and says nothing of it. `again` is whether an attempt
 * came before, so events may have been missed. The public streams leave out the
 * posts of people the reader follows, as the public timelines do
 * (`getPublicTimeline`).
 */
export const streamingClient = (accessToken?: string, onOpen?: (again: boolean) => void) => {
  let attempts = 0
  const implementation = class extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      const withParams = new URL(address)
      withParams.searchParams.set('exclude_following', 'true')
      super(withParams, protocols)
      const again = attempts++ > 0
      this.addEventListener('open', () => onOpen?.(again))
    }
  }
  return createStreamingAPIClient({ streamingApiUrl, accessToken, implementation })
}

export type { mastodon }
