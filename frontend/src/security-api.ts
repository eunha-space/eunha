import { t } from '@/i18n.tsx'
import { sharedRequest } from '@/lib/shared-request.ts'
// Account security: what Mastodon offers only as web forms (two-factor
// authentication, security keys, sessions, authorized apps, sign-in history),
// served by eunha under /api/eunha/v1/.

export class SecurityError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
    this.name = 'SecurityError'
  }
}

async function call<T>(
  path: string,
  token: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${window.location.origin}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) {
    let message = t({ id: 'eunha.api.request_failed', defaultMessage: 'Request failed ({status})' }, { status: res.status })
    try {
      const json = (await res.json()) as { error?: string }
      if (json.error) message = json.error
    } catch {
      // keep the status-based message
    }
    throw new SecurityError(res.status, message)
  }
  return (await res.json()) as T
}

// ── Two-factor authentication ──────────────────────────────────────────────

export interface WebauthnCredential {
  id: string
  nickname: string
  created_at: string
}

export interface TwoFactorStatus {
  otp_enabled: boolean
  webauthn_enabled: boolean
  required: boolean
  recovery_codes_remaining: number
  webauthn_credentials: WebauthnCredential[]
  available: boolean
}

export interface OtpSetup {
  secret: string
  provisioning_uri: string
  qr_code: string
}

const TFA = '/api/eunha/v1/two_factor_authentication'

export const getTwoFactor = (token: string) => call<TwoFactorStatus>(TFA, token)

export const beginOtpSetup = (token: string, password: string) =>
  call<OtpSetup>(`${TFA}/otp`, token, 'POST', { password })

/** `recovery_codes` is null when the user already had some, which stand. */
export const confirmOtpSetup = (token: string, otpAttempt: string) =>
  call<{ recovery_codes: string[] | null }>(`${TFA}/otp/confirm`, token, 'POST', {
    otp_attempt: otpAttempt,
  })

/** Remove the authenticator app, keeping any security keys. */
export const removeOtp = (token: string, password: string) =>
  call<TwoFactorStatus>(`${TFA}/otp`, token, 'DELETE', { password })

export const regenerateRecoveryCodes = (token: string, password: string) =>
  call<{ recovery_codes: string[] }>(`${TFA}/recovery_codes`, token, 'POST', { password })

export const disableTwoFactor = (token: string, password: string) =>
  call<TwoFactorStatus>(TFA, token, 'DELETE', { password })

export const removeSecurityKey = (token: string, id: string, password: string) =>
  call<TwoFactorStatus>(`${TFA}/webauthn_credentials/${id}`, token, 'DELETE', { password })

function b64urlToBuffer(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

function bufferToB64url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

interface CreationOptionsJSON {
  challenge: string
  timeout: number
  rp: { name: string; id?: string }
  user: { name: string; displayName: string; id: string }
  pubKeyCredParams: { type: 'public-key'; alg: number }[]
  excludeCredentials: { type: 'public-key'; id: string }[]
  authenticatorSelection: AuthenticatorSelectionCriteria
}

export const securityKeysSupported = () =>
  typeof window !== 'undefined' && 'PublicKeyCredential' in window

/** A registered key, with recovery codes when it brought the user's first. */
export interface AddedSecurityKey extends WebauthnCredential {
  recovery_codes?: string[]
}

/** Make a new security key with the browser and register it. */
export async function addSecurityKey(
  token: string,
  password: string,
  nickname: string,
): Promise<AddedSecurityKey> {
  const options = await call<CreationOptionsJSON>(
    `${TFA}/webauthn_credentials/options`,
    token,
    'POST',
    { password },
  )
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: b64urlToBuffer(options.challenge),
      timeout: options.timeout,
      rp: options.rp,
      user: {
        name: options.user.name,
        displayName: options.user.displayName,
        id: b64urlToBuffer(options.user.id),
      },
      pubKeyCredParams: options.pubKeyCredParams,
      excludeCredentials: options.excludeCredentials.map((c) => ({
        type: c.type,
        id: b64urlToBuffer(c.id),
      })),
      authenticatorSelection: options.authenticatorSelection,
    },
  })) as PublicKeyCredential | null
  if (!credential) throw new SecurityError(0, t({ id: 'eunha.two_factor_settings.no_security_key_created', defaultMessage: 'No security key was created' }))
  const response = credential.response as AuthenticatorAttestationResponse
  return call<AddedSecurityKey>(`${TFA}/webauthn_credentials`, token, 'POST', {
    nickname,
    credential: {
      id: credential.id,
      rawId: bufferToB64url(credential.rawId),
      type: credential.type,
      response: {
        clientDataJSON: bufferToB64url(response.clientDataJSON),
        attestationObject: bufferToB64url(response.attestationObject),
      },
    },
  })
}

// ── Sessions, authorized applications, sign-in history ─────────────────────

export interface Session {
  id: string
  ip: string | null
  user_agent: string
  browser: string
  platform: string
  description: string
  created_at: string
  updated_at: string
  current: boolean
}

export interface AuthorizedApplication {
  id: string
  name: string
  website: string | null
  scopes: string[]
  superapp: boolean
  last_used_at: string | null
  created_at: string
}

export interface LoginActivity {
  id: string
  authentication_method: string | null
  provider: string | null
  success: boolean
  failure_reason: string | null
  ip: string | null
  user_agent: string | null
  browser: string
  platform: string
  created_at: string | null
}

export const getSessions = (token: string) => call<Session[]>('/api/eunha/v1/sessions', token)

export const revokeSession = (token: string, id: string) =>
  call<object>(`/api/eunha/v1/sessions/${id}`, token, 'DELETE')

export const getAuthorizedApplications = (token: string) =>
  call<AuthorizedApplication[]>('/api/eunha/v1/authorized_applications', token)

export const revokeAuthorizedApplication = (token: string, id: string) =>
  call<object>(`/api/eunha/v1/authorized_applications/${id}`, token, 'DELETE')

/** An application the member made for themself, without its secrets. */
export interface OwnApplication {
  id: string
  name: string
  website: string | null
  scopes: string[]
  redirect_uris: string[]
  created_at: string | null
}

export interface OwnApplicationWithSecrets extends OwnApplication {
  client_id: string
  client_secret: string
  access_token: string
}

export interface OwnApplicationForm {
  name: string
  website: string
  redirect_uris: string[]
  scopes: string[]
}

const APPLICATIONS = '/api/eunha/v1/applications'

export const getOwnApplications = (token: string) => call<OwnApplication[]>(APPLICATIONS, token)

export const getOwnApplication = (token: string, id: string) =>
  call<OwnApplicationWithSecrets>(`${APPLICATIONS}/${encodeURIComponent(id)}`, token)

export const createOwnApplication = (token: string, form: OwnApplicationForm) =>
  call<OwnApplicationWithSecrets>(APPLICATIONS, token, 'POST', form)

export const updateOwnApplication = (token: string, id: string, form: OwnApplicationForm) =>
  call<OwnApplicationWithSecrets>(`${APPLICATIONS}/${encodeURIComponent(id)}`, token, 'PUT', form)

export const deleteOwnApplication = (token: string, id: string) =>
  call<object>(`${APPLICATIONS}/${encodeURIComponent(id)}`, token, 'DELETE')

export const regenerateOwnApplicationToken = (token: string, id: string) =>
  call<OwnApplicationWithSecrets>(`${APPLICATIONS}/${encodeURIComponent(id)}/regenerate`, token, 'POST')

export const getLoginActivities = (token: string, maxId?: string) =>
  call<LoginActivity[]>(
    `/api/eunha/v1/login_activities${maxId ? `?max_id=${encodeURIComponent(maxId)}` : ''}`,
    token,
  )

// ── Automated post deletion ─────────────────────────────────────────────────

export interface StatusesCleanupPolicy {
  enabled: boolean
  min_status_age: number
  keep_direct: boolean
  keep_pinned: boolean
  keep_polls: boolean
  keep_media: boolean
  keep_self_fav: boolean
  keep_self_bookmark: boolean
  min_favs: number | null
  min_reblogs: number | null
}

export const getStatusesCleanup = (token: string) =>
  call<StatusesCleanupPolicy>('/api/eunha/v1/statuses_cleanup', token)

export const updateStatusesCleanup = (token: string, policy: StatusesCleanupPolicy) =>
  call<StatusesCleanupPolicy>('/api/eunha/v1/statuses_cleanup', token, 'PUT', policy)

// ── Preferences Mastodon keeps on its web settings pages ───────────────────

export interface Preferences {
  noindex: boolean
  show_application: boolean
  chosen_languages: string[] | null
  locale: string | null
  time_zone: string | null
  always_send_emails: boolean
  aggregate_reblogs: boolean
  display_own_posts: boolean
  display_own_boosts: boolean
  display_media: 'default' | 'show_all' | 'hide_all'
  expand_content_warnings: boolean
  auto_play: boolean
  show_stats_in_feed: boolean
  /** `web.show_remote_reactions`, eunha's: other servers' custom emoji reactions drawn, not only counted as likes. */
  show_remote_reactions: boolean
  reduce_motion: boolean
  contrast: 'auto' | 'high'
  /** `web.theme_color`: one of eunha's palettes, or null for the site's. */
  theme_color: string | null
  notification_emails: Record<string, boolean | string | null>
}

/** One of Rails' `ActiveSupport::TimeZone.all`, as the settings page lists it. */
export interface TimeZoneChoice {
  value: string
  label: string
}

export const getTimeZones = (token: string) =>
  call<TimeZoneChoice[]>('/api/eunha/v1/preferences/time_zones', token)

// Asked for at start-up by the interface language, the reading preferences
// and others at once; they share one request (lib/shared-request.ts).
const preferencesRequest = sharedRequest<Preferences>(5_000)

export const getPreferences = (token: string) =>
  preferencesRequest.get(token, () => call<Preferences>('/api/eunha/v1/preferences', token))

/** A relay a member may opt in to (`Settings::RelayPreferencesController`). */
export interface OptInRelay {
  id: string
  uri: string
  display_name: string
  /** The relay actor's bio, as sanitized HTML. */
  note: string
  /** Whether this member has opted in. */
  enabled: boolean
}

export const getRelayPreferences = (token: string) =>
  call<OptInRelay[]>('/api/eunha/v1/relay_preferences', token)

/** Opts in to `relayIds`, and out of every other relay. */
export const updateRelayPreferences = (token: string, relayIds: string[]) =>
  call<OptInRelay[]>('/api/eunha/v1/relay_preferences', token, 'PUT', { relay_ids: relayIds })

export const updatePreferences = (
  token: string,
  changes: Partial<Omit<Preferences, 'notification_emails'>> & {
    notification_emails?: Record<string, boolean | string>
  },
) => {
  preferencesRequest.clear()
  return call<Preferences>('/api/eunha/v1/preferences', token, 'PATCH', changes)
}

// ── The account's email address (Devise reconfirmable) ──────────────────────

export interface AccountEmail {
  email: string
  unconfirmed_email: string | null
}

export const getAccountEmail = (token: string) =>
  call<AccountEmail>('/api/eunha/v1/email', token)

export const changeAccountEmail = (token: string, email: string, currentPassword: string) =>
  call<AccountEmail>('/api/eunha/v1/email', token, 'PUT', {
    email,
    current_password: currentPassword,
  })

/** The code mailed to the address awaiting confirmation, which confirms it. */
export const confirmAccountEmail = (token: string, code: string) =>
  call<AccountEmail>('/api/eunha/v1/email/confirmation', token, 'POST', { code })
