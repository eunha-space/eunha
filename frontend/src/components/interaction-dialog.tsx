// Mastodon's `InteractionModal`: a visitor who is not signed in and follows,
// boosts, favourites, replies to or votes on something here is asked for
// their own server, and sent to it to do it there. The lookup happens in
// `/remote_interaction_helper`, framed and hidden, whose Content-Security-
// Policy alone lets it reach any server; this dialog only talks to it.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

import { beginLogin } from '../auth.ts'
import { getCachedInstance, getInstance } from '../api.ts'
import { Button } from '@/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { t } from '@/i18n.tsx'

/** What the visitor tried to do, as the helper names it. */
export type InteractionIntent = 'follow' | 'reblog' | 'favourite' | 'reply' | 'vote' | 'quote'

export interface InteractionRequest {
  intent: InteractionIntent
  /** Whose account or post it is, as the dialog names them. */
  name: string
  /** What the visitor's server should open: a post's `uri`, an account's `url`. */
  url: string
}

type InteractionDialogContextValue = {
  openInteraction: (request: InteractionRequest) => void
}

const InteractionDialogContext = createContext<InteractionDialogContextValue | null>(null)

// Mastodon's `PERSISTENCE_KEY`: the server the visitor last went on to.
const PERSISTENCE_KEY = 'mastodon_home'
const EXAMPLE_VALUE = 'username@mastodon.social'

interface HelperMessage {
  type: 'fetchInteractionURL-failure' | 'fetchInteractionURL-success'
  uri_or_domain?: string
  template?: string
  param?: string
}

/** The server a typed handle, address or domain names. */
export const valueToDomain = (value: string): string | null => {
  if (/^https?:\/\//.test(value)) {
    try {
      return new URL(value).host
    } catch {
      return null
    }
  }
  if (value.includes('@')) {
    const [, domain, ...other] = value.replace(/^@/, '').split('@')
    if (!domain || other.length > 0) return null
    return valueToDomain(domain)
  }
  return value
}

/** Whether what is typed so far could still become a server's name. */
export const isValueValid = (value: string) => {
  if (value.startsWith('/')) return false
  let likelyAcct = false
  if (value.startsWith('@')) {
    value = value.slice(1)
    likelyAcct = true
  }
  if (value === '') return true
  const url = /^https?:\/\//.test(value) && !likelyAcct ? value : `https://${value}`
  try {
    new URL(url)
    return true
  } catch {
    return false
  }
}

const readHome = () => {
  try {
    return localStorage.getItem(PERSISTENCE_KEY) ?? ''
  } catch {
    return ''
  }
}

const saveHome = (value: string) => {
  try {
    localStorage.setItem(PERSISTENCE_KEY, value)
  } catch {
    // The visitor's browser keeps nothing; they type it again next time.
  }
}

function InteractionForm({ request }: { request: InteractionRequest }) {
  const [value, setValue] = useState(readHome)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(false)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const frame = useRef<HTMLIFrameElement>(null)
  const listId = useId()

  useEffect(() => {
    const onMessage = (event: MessageEvent<HelperMessage>) => {
      if (event.origin !== window.origin || event.source !== frame.current?.contentWindow) return
      const data = event.data
      if (data.type === 'fetchInteractionURL-failure') {
        setSubmitting(false)
        setError(true)
        return
      }
      if (data.type !== 'fetchInteractionURL-success') return
      if (!data.template || !/^https?:\/\//.test(data.template)) {
        setSubmitting(false)
        setError(true)
        return
      }
      try {
        const target = new URL(
          data.template.replace(`{${data.param}}`, encodeURIComponent(request.url)),
        )
        saveHome(data.uri_or_domain ?? '')
        window.location.assign(target.toString())
      } catch {
        setSubmitting(false)
        setError(true)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [request.url])

  // `GET /api/v1/peers/search`, as Mastodon suggests known servers.
  useEffect(() => {
    const domain = valueToDomain(value.trim())
    if (!domain) {
      setSuggestions([])
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      fetch(`/api/v1/peers/search?q=${encodeURIComponent(domain)}`, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((peers: unknown) => {
          setSuggestions(
            Array.isArray(peers) ? peers.filter((p): p is string => typeof p === 'string') : [],
          )
        })
        .catch(() => {})
    }, 300)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [value])

  const submit = () => {
    const typed = value.trim()
    // Mastodon's `localDomain`, and the web domain this page is on.
    const here = [getCachedInstance()?.domain, window.location.host]
      .filter((domain): domain is string => !!domain)
      .map((domain) => domain.toLowerCase())
    const domain = valueToDomain(typed)?.toLowerCase()
    if (domain && here.includes(domain)) {
      // An account here: sign in, and come back to where this started.
      void beginLogin(false, window.location.pathname + window.location.search)
      return
    }
    setSubmitting(true)
    frame.current?.contentWindow?.postMessage(
      { type: 'fetchInteractionURL', uri_or_domain: typed, intent: request.intent },
      window.origin,
    )
  }

  const prompt = t(
    { id: 'interaction_modal.username_prompt', defaultMessage: 'E.g. {example}' },
    { example: EXAMPLE_VALUE },
  )
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <iframe
        ref={frame}
        hidden
        src="/remote_interaction_helper"
        sandbox="allow-scripts allow-same-origin"
        title="remote interaction helper"
      />
      <div className="flex gap-2">
        <Input
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setError(!isValueValid(event.target.value))
          }}
          placeholder={prompt}
          aria-label={prompt}
          aria-invalid={error}
          list={listId}
          autoFocus
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          data-testid="interaction-server"
        />
        <datalist id={listId}>
          {suggestions.map((peer) => (
            <option key={peer} value={peer} />
          ))}
        </datalist>
        <Button type="submit" disabled={submitting || error || value.trim() === ''}>
          {t({ id: 'interaction_modal.go', defaultMessage: 'Go' })}
        </Button>
      </div>
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {t({
            id: 'eunha.interaction_dialog.server_not_found',
            defaultMessage: 'Could not find that server. Enter your handle, like {example}.',
          }, { example: EXAMPLE_VALUE })}
        </p>
      )}
    </form>
  )
}

export function InteractionDialogProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<InteractionRequest | null>(null)
  const [registrationsOpen, setRegistrationsOpen] = useState(
    getCachedInstance()?.registrations.enabled ?? false,
  )

  const openInteraction = useCallback((next: InteractionRequest) => {
    setRequest(next)
    getInstance()
      .then((instance) => setRegistrationsOpen(instance.registrations.enabled))
      .catch(() => {})
  }, [])
  const value = useMemo(() => ({ openInteraction }), [openInteraction])

  return (
    <InteractionDialogContext.Provider value={value}>
      {children}
      <Dialog open={request !== null} onOpenChange={(open) => !open && setRequest(null)}>
        <DialogContent data-testid="interaction-dialog">
          {request && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t({ id: 'interaction_modal.title', defaultMessage: 'Sign in to continue' })}
                </DialogTitle>
                <DialogDescription>
                  {request.intent === 'follow'
                    ? t(
                        {
                          id: 'interaction_modal.action_follow',
                          defaultMessage:
                            'To follow {name}, you need to sign into your account on whatever Mastodon server you use.',
                        },
                        { name: request.name },
                      )
                    : t(
                        {
                          id: 'interaction_modal.action',
                          defaultMessage:
                            "To interact with {name}'s post, you need to sign into your account on whatever Mastodon server you use.",
                        },
                        { name: request.name },
                      )}
                </DialogDescription>
              </DialogHeader>
              <InteractionForm key={request.url + request.intent} request={request} />
              {registrationsOpen && (
                <p className="text-muted-foreground flex items-center gap-2 text-sm">
                  {t({ id: 'interaction_modal.no_account_yet', defaultMessage: "Don't have an account yet?" })}
                  <Button size="sm" variant="outline" onClick={() => window.location.assign('/auth/signup')}>
                    {t({ id: 'sign_in_banner.create_account', defaultMessage: 'Create account' })}
                  </Button>
                </p>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </InteractionDialogContext.Provider>
  )
}

// Outside the provider there is no dialog to show: signing in here is the
// one way left to act.
const signInInstead: InteractionDialogContextValue = {
  openInteraction: () => {
    void beginLogin(false, window.location.pathname + window.location.search)
  },
}

export function useInteractionDialog() {
  return useContext(InteractionDialogContext) ?? signInInstead
}
