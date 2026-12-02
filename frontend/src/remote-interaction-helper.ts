// `/remote_interaction_helper`, as Mastodon's
// `entrypoints/remote_interaction_helper.ts`: framed, hidden, by the web
// app's interaction dialog, it looks up where a visitor's own server takes
// a follow, boost, favourite, reply or vote, by WebFinger. It runs in a page
// of its own so that only this page's Content-Security-Policy has to allow
// connecting to any HTTPS server. It talks to its parent only, by messages
// both sides check the origin of, and does nothing else.

interface JRDLink {
  rel: string
  template?: string
  href?: string
}

const isJRDLink = (link: unknown): link is JRDLink =>
  typeof link === 'object' &&
  link !== null &&
  'rel' in link &&
  typeof link.rel === 'string' &&
  (!('template' in link) || typeof link.template === 'string') &&
  (!('href' in link) || typeof link.href === 'string')

const findLink = (rel: string, data: unknown): JRDLink | undefined => {
  if (typeof data === 'object' && data !== null && 'links' in data && Array.isArray(data.links)) {
    return (data.links as unknown[]).find(
      (link): link is JRDLink => isJRDLink(link) && link.rel === rel,
    )
  }
  return undefined
}

/** The FEP-3b86 relation for an intent, and the template's parameter. */
const intentParams = (intent: string): [string, string] | null => {
  switch (intent) {
    case 'follow':
      return ['https://w3id.org/fep/3b86/Follow', 'object']
    case 'reblog':
      return ['https://w3id.org/fep/3b86/Announce', 'object']
    case 'favourite':
      return ['https://w3id.org/fep/3b86/Like', 'object']
    case 'vote':
    case 'reply':
      return ['https://w3id.org/fep/3b86/Object', 'object']
    default:
      return null
  }
}

const findTemplateLink = (data: unknown, intent: string): [string, string] | [null, null] => {
  const [needle, param] = intentParams(intent) ?? ['http://ostatus.org/schema/1.0/subscribe', 'uri']
  const match = findLink(needle, data)
  if (match?.template) return [match.template, param]

  // The intent's own handler is missing: FEP-3b86's `Object`, then OStatus.
  let fallback = findLink('https://w3id.org/fep/3b86/Object', data)
  if (fallback?.template) return [fallback.template, 'object']
  fallback = findLink('http://ostatus.org/schema/1.0/subscribe', data)
  if (fallback?.template) return [fallback.template, 'uri']
  return [null, null]
}

const succeed = (uriOrDomain: string, template: string, param: string) => {
  window.parent.postMessage(
    { type: 'fetchInteractionURL-success', uri_or_domain: uriOrDomain, template, param },
    window.origin,
  )
}

const fail = () => {
  window.parent.postMessage({ type: 'fetchInteractionURL-failure' }, window.origin)
}

const isValidDomain = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  const url = new URL('https:///path')
  url.hostname = value
  return url.hostname === value
}

const webfinger = async (domain: string, resource: string): Promise<unknown> => {
  const url = new URL(`https://${domain}/.well-known/webfinger`)
  url.searchParams.set('resource', resource)
  const response = await fetch(url, { headers: { Accept: 'application/jrd+json, application/json' } })
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}

const fallbackTemplate = (domain: string) => `https://${domain}/authorize_interaction?uri={uri}`

/** A server's own interaction template, from its domain. */
const fromDomain = async (domain: string, intent: string) => {
  try {
    const [template, param] = findTemplateLink(await webfinger(domain, `https://${domain}`), intent)
    succeed(domain, template ?? fallbackTemplate(domain), param ?? 'uri')
  } catch {
    succeed(domain, fallbackTemplate(domain), 'uri')
  }
}

/** From the address of anything on the visitor's server. */
const fromURL = async (url: string, intent: string) => {
  const domain = new URL(url).host
  try {
    const [template, param] = findTemplateLink(await webfinger(domain, url), intent)
    succeed(url, template ?? fallbackTemplate(domain), param ?? 'uri')
  } catch {
    await fromDomain(domain, intent)
  }
}

/** From the visitor's `user@domain`. */
const fromAcct = async (value: string, intent: string) => {
  const acct = value.replace(/^@/, '')
  const segments = acct.split('@')
  const domain = segments[1]
  if (segments.length !== 2 || !segments[0] || !isValidDomain(domain)) {
    fail()
    return
  }
  try {
    const [template, param] = findTemplateLink(await webfinger(domain, `acct:${acct}`), intent)
    succeed(acct, template ?? fallbackTemplate(domain), param ?? 'uri')
  } catch {
    await fromDomain(domain, intent)
  }
}

const fetchInteractionURL = (uriOrDomain: string, intent: string) => {
  if (uriOrDomain === '') {
    fail()
  } else if (/^https?:\/\//.test(uriOrDomain)) {
    fromURL(uriOrDomain, intent).catch(fail)
  } else if (uriOrDomain.includes('@')) {
    fromAcct(uriOrDomain, intent).catch(fail)
  } else if (isValidDomain(uriOrDomain)) {
    fromDomain(uriOrDomain, intent).catch(fail)
  } else {
    fail()
  }
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (!window.origin || window.parent !== event.source || event.origin !== window.origin) return
  const data = event.data
  if (
    typeof data === 'object' &&
    data !== null &&
    'type' in data &&
    data.type === 'fetchInteractionURL' &&
    'uri_or_domain' in data &&
    typeof data.uri_or_domain === 'string' &&
    'intent' in data &&
    typeof data.intent === 'string'
  ) {
    fetchInteractionURL(data.uri_or_domain, data.intent)
  }
})
