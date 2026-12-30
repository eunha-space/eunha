import { expect, type Page, type WebSocketRoute } from '@playwright/test'

/**
 * The server's streaming API, standing in for it: what is sent on a stream
 * goes to every connection subscribed to it.
 *
 * Each part of a page that listens has a connection of its own. That one is
 * there says nothing of the others, so wait for `ready` rather than for a
 * first one, or what is sent next is missed by the part under test.
 */
export async function streaming(page: Page) {
  // What each open connection has subscribed to.
  const connections = new Map<WebSocketRoute, string[]>()
  await page.routeWebSocket(/\/api\/v1\/streaming/, (ws) => {
    connections.set(ws, [])
    ws.onMessage((message) => {
      const { type, stream } = JSON.parse(String(message))
      if (type === 'subscribe') connections.get(ws)?.push(stream)
    })
    ws.onClose((code, reason) => {
      connections.delete(ws)
      void ws.close({ code, reason })
    })
  })
  const listening = (stream: string) => [...connections].filter(([, streams]) => streams.includes(stream)).map(([ws]) => ws)
  return {
    /** Waits until something listens to `stream`, and every connection the
     *  page has opened so far has subscribed. */
    ready: (stream: string) =>
      expect.poll(async () => {
        // Connections are told of in the order of what the page answers, so
        // none it opened before this is still to come.
        await page.evaluate(() => {})
        return listening(stream).length > 0 && [...connections.values()].every((streams) => streams.length > 0)
      }, { message: `the page listens to ${stream}`, timeout: 15_000 }).toBe(true),
    /** `payload` as it is where it is a string, such as a deleted post's id.
     *  `names` where the server names the stream by more than what was asked
     *  for, as it does a hashtag's. */
    send: (stream: string, event: string, payload: unknown, names: string[] = [stream]) => {
      const message = JSON.stringify({ stream: names, event, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) })
      for (const ws of listening(stream)) ws.send(message)
    },
    /** Loses every connection, as when the server restarts. */
    drop: async () => {
      const lost = [...connections.keys()]
      connections.clear()
      for (const ws of lost) await ws.close({ code: 1001 })
    },
  }
}
