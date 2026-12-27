import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ChevronRight, Copy, Eye, EyeOff, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { FormattedMessage } from 'react-intl'

import {
  createOwnApplication,
  deleteOwnApplication,
  getOwnApplication,
  getOwnApplications,
  regenerateOwnApplicationToken,
  SecurityError,
  updateOwnApplication,
  type OwnApplication,
  type OwnApplicationForm,
  type OwnApplicationWithSecrets,
} from '../security-api.ts'
import { useConfirm } from '@/components/confirm.tsx'
import { SettingsLayout } from '@/components/settings-layout.tsx'
import { SectionSkeleton } from '@/components/skeletons.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Checkbox } from '@/components/ui/checkbox.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Label } from '@/components/ui/label.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { SCOPE_GROUPS, SCOPE_LABELS } from '@/lib/oauth-scopes.ts'
import { t } from '@/i18n.tsx'

const PATH = '/settings/applications'
/** Doorkeeper's `native_redirect_uri`: the code is shown, to be copied. */
const NATIVE_REDIRECT_URI = 'urn:ietf:wg:oauth:2.0:oob'

const failure = (error: unknown) =>
  toast.error(
    error instanceof SecurityError
      ? error.message
      : t({ id: 'eunha.applications.something_went_wrong', defaultMessage: 'Something went wrong. Please try again.' }),
  )

function Note({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground py-6 text-center text-sm">{children}</p>
}

const LoadFailed = () => (
  <Note>{t({ id: 'eunha.applications.could_not_load', defaultMessage: 'Could not load your applications.' })}</Note>
)

/** `Settings::ApplicationsController#index`. */
export function Applications() {
  return <SettingsLayout to={PATH}>{(token) => <ApplicationList token={token} />}</SettingsLayout>
}

function ApplicationList({ token }: { token: string }) {
  const [apps, setApps] = useState<OwnApplication[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    getOwnApplications(token)
      .then(setApps)
      .catch(() => setFailed(true))
  }, [token])

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t({ id: 'mastodon.doorkeeper.applications.index.title', defaultMessage: 'Your applications' })}</h2>
        <Button size="sm" render={<Link to={`${PATH}/new`} />}>
          <Plus /> {t({ id: 'mastodon.doorkeeper.applications.index.new', defaultMessage: 'New application' })}
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">
        {t({ id: 'eunha.applications.description', defaultMessage: 'Make an application to get an access token for a bot or a program of your own.' })}
      </p>
      {failed ? (
        <LoadFailed />
      ) : !apps ? (
        <SectionSkeleton rows={2} />
      ) : apps.length === 0 ? (
        <Note>{t({ id: 'mastodon.doorkeeper.applications.index.empty', defaultMessage: 'You have no applications.' })}</Note>
      ) : (
        <ul className="divide-y rounded border text-sm">
          {apps.map((app) => (
            <li key={app.id}>
              <Link to={`${PATH}/${app.id}`} className="hover:bg-muted flex items-center gap-2 p-3 text-inherit no-underline">
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block font-medium break-words">{app.name}</span>
                  <span className="text-muted-foreground block text-xs">{app.scopes.join(', ')}</span>
                </span>
                <ChevronRight className="text-muted-foreground size-4 shrink-0" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** `Settings::ApplicationsController#new`. */
export function NewApplication() {
  return (
    <SettingsLayout to={PATH} title={t({ id: 'mastodon.doorkeeper.applications.new.title', defaultMessage: 'New application' })}>
      {(token) => <Create token={token} />}
    </SettingsLayout>
  )
}

function Create({ token }: { token: string }) {
  const navigate = useNavigate()
  return (
    <ApplicationForm
      initial={{ name: '', website: '', redirect_uris: [NATIVE_REDIRECT_URI], scopes: ['profile'] }}
      submit={t({ id: 'mastodon.doorkeeper.applications.buttons.submit', defaultMessage: 'Submit' })}
      onSubmit={async (form) => {
        const app = await createOwnApplication(token, form)
        toast.success(t({ id: 'mastodon.applications.created', defaultMessage: 'Application successfully created' }))
        // Its own page, where the token it was made for is.
        await navigate(`${PATH}/${app.id}`, { replace: true })
      }}
    />
  )
}

/** `Settings::ApplicationsController#show`. */
export function EditApplication() {
  const { id = '' } = useParams()
  return (
    <SettingsLayout to={PATH} title={t({ id: 'mastodon.doorkeeper.applications.edit.title', defaultMessage: 'Edit application' })}>
      {(token) => <Edit key={id} token={token} id={id} />}
    </SettingsLayout>
  )
}

function Edit({ token, id }: { token: string; id: string }) {
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [app, setApp] = useState<OwnApplicationWithSecrets | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    getOwnApplication(token, id)
      .then(setApp)
      .catch(() => setFailed(true))
  }, [token, id])

  if (failed) return <LoadFailed />
  if (!app) return <SectionSkeleton rows={4} />

  const regenerate = async () => {
    const sure = await confirm({
      title: t({ id: 'eunha.applications.regenerate_title', defaultMessage: 'Regenerate the access token?' }),
      description: t({ id: 'eunha.applications.regenerate_description', defaultMessage: 'The token you have now stops working at once. Anything that uses it needs the new one.' }),
      confirm: t({ id: 'eunha.applications.regenerate', defaultMessage: 'Regenerate' }),
      destructive: true,
    })
    if (!sure) return
    setBusy(true)
    try {
      setApp(await regenerateOwnApplicationToken(token, id))
      toast.success(t({ id: 'mastodon.applications.token_regenerated', defaultMessage: 'Access token successfully regenerated' }))
    } catch (error) {
      failure(error)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    const sure = await confirm({
      title: t({ id: 'eunha.applications.delete_title', defaultMessage: 'Delete {name}?' }, { name: app.name }),
      description: t({ id: 'eunha.applications.delete_description', defaultMessage: 'Every access token for it stops working. This cannot be undone.' }),
      confirm: t({ id: 'mastodon.doorkeeper.applications.index.delete', defaultMessage: 'Delete' }),
      destructive: true,
    })
    if (!sure) return
    setBusy(true)
    try {
      await deleteOwnApplication(token, id)
      toast.success(t({ id: 'mastodon.applications.destroyed', defaultMessage: 'Application successfully deleted' }))
      await navigate(PATH, { replace: true })
    } catch (error) {
      failure(error)
      setBusy(false)
    }
  }

  return (
    <>
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-semibold break-words">{app.name}</h2>
        <p className="text-destructive text-sm">
          {t({ id: 'mastodon.applications.warning', defaultMessage: 'Be very careful with this data. Never share it with anyone!' })}
        </p>
        <Credential label={t({ id: 'mastodon.doorkeeper.applications.show.application_id', defaultMessage: 'Client key' })} value={app.client_id} />
        <Credential secret label={t({ id: 'mastodon.doorkeeper.applications.show.secret', defaultMessage: 'Client secret' })} value={app.client_secret} />
        <Credential secret label={t({ id: 'mastodon.applications.your_token', defaultMessage: 'Your access token' })} value={app.access_token} />
        <Button size="sm" variant="secondary" disabled={busy} onClick={regenerate}>
          <RefreshCw /> {t({ id: 'mastodon.applications.regenerate_token', defaultMessage: 'Regenerate access token' })}
        </Button>
      </section>
      <ApplicationForm
        initial={{ name: app.name, website: app.website ?? '', redirect_uris: app.redirect_uris, scopes: app.scopes }}
        submit={t({ id: 'mastodon.generic.save_changes', defaultMessage: 'Save changes' })}
        scopesNote={t({ id: 'eunha.applications.scopes_change_token', defaultMessage: 'Changing these replaces your access token with a new one.' })}
        onSubmit={async (form) => {
          const saved = await updateOwnApplication(token, id, form)
          toast.success(
            saved.access_token === app.access_token
              ? t({ id: 'mastodon.generic.changes_saved_msg', defaultMessage: 'Changes successfully saved!' })
              : t({ id: 'mastodon.applications.token_regenerated', defaultMessage: 'Access token successfully regenerated' }),
          )
          setApp(saved)
        }}
      />
      <Button variant="destructive" disabled={busy} onClick={remove}>
        <Trash2 /> {t({ id: 'eunha.applications.delete_application', defaultMessage: 'Delete application' })}
      </Button>
    </>
  )
}

/** One of an application's keys, to copy; a secret one is covered until asked for. */
function Credential({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const id = useId()
  const [shown, setShown] = useState(!secret)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(t({ id: 'eunha.applications.copied', defaultMessage: 'Copied' }))
    } catch {
      toast.error(t({ id: 'eunha.applications.could_not_copy', defaultMessage: 'Could not copy' }))
    }
  }
  const show = shown
    ? t({ id: 'eunha.applications.hide_value', defaultMessage: 'Hide: {label}' }, { label })
    : t({ id: 'eunha.applications.show_value', defaultMessage: 'Show: {label}' }, { label })
  const copyLabel = t({ id: 'eunha.applications.copy_value', defaultMessage: 'Copy: {label}' }, { label })
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-1">
        <Input
          id={id}
          readOnly
          className="font-mono"
          type={shown ? 'text' : 'password'}
          autoComplete="off"
          value={value}
          onFocus={(e) => e.target.select()}
        />
        {secret && (
          <Button variant="ghost" size="icon" aria-label={show} title={show} onClick={() => setShown(!shown)}>
            {shown ? <EyeOff /> : <Eye />}
          </Button>
        )}
        <Button variant="ghost" size="icon" aria-label={copyLabel} title={copyLabel} onClick={copy}>
          <Copy />
        </Button>
      </div>
    </div>
  )
}

/** `settings/applications/_form`. */
function ApplicationForm({
  initial,
  submit,
  scopesNote,
  onSubmit,
}: {
  initial: OwnApplicationForm
  submit: string
  scopesNote?: string
  onSubmit: (form: OwnApplicationForm) => Promise<void>
}) {
  const id = useId()
  const [name, setName] = useState(initial.name)
  const [website, setWebsite] = useState(initial.website)
  const [redirectUris, setRedirectUris] = useState(initial.redirect_uris.join('\n'))
  const [scopes, setScopes] = useState(() => new Set(initial.scopes))
  const [saving, setSaving] = useState(false)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    try {
      await onSubmit({
        name: name.trim(),
        website: website.trim(),
        redirect_uris: redirectUris.split(/\s+/).filter(Boolean),
        scopes: SCOPE_GROUPS.flat().filter((scope) => scopes.has(scope)),
      })
    } catch (error) {
      failure(error)
    } finally {
      setSaving(false)
    }
  }

  const toggle = (scope: string, on: boolean) =>
    setScopes((current) => {
      const next = new Set(current)
      if (on) next.add(scope)
      else next.delete(scope)
      return next
    })

  return (
    <form className="space-y-4 rounded-lg border p-4" onSubmit={save}>
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>
          {t({ id: 'mastodon.activerecord.attributes.doorkeeper/application.name', defaultMessage: 'Application name' })}
        </Label>
        <Input id={`${id}-name`} required maxLength={60} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-website`}>
          {t({ id: 'mastodon.activerecord.attributes.doorkeeper/application.website', defaultMessage: 'Application website' })}
        </Label>
        <Input id={`${id}-website`} type="url" maxLength={2000} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-redirect`}>
          {t({ id: 'mastodon.activerecord.attributes.doorkeeper/application.redirect_uri', defaultMessage: 'Redirect URI' })}
        </Label>
        <Textarea
          id={`${id}-redirect`}
          required
          maxLength={2000}
          className="font-mono"
          aria-describedby={`${id}-redirect-hint`}
          value={redirectUris}
          onChange={(e) => setRedirectUris(e.target.value)}
        />
        <p id={`${id}-redirect-hint`} className="text-muted-foreground text-xs">
          {t({ id: 'mastodon.doorkeeper.applications.help.redirect_uri', defaultMessage: 'Use one line per URI' })}
          {' · '}
          <FormattedMessage
            id="mastodon.doorkeeper.applications.help.native_redirect_uri"
            defaultMessage="Use {native_redirect_uri} for local tests"
            values={{ native_redirect_uri: <code>{NATIVE_REDIRECT_URI}</code> }}
          />
        </p>
      </div>
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">
          {t({ id: 'mastodon.activerecord.attributes.doorkeeper/application.scopes', defaultMessage: 'Scopes' })}
        </legend>
        <p className="text-muted-foreground text-xs">
          {t({ id: 'mastodon.simple_form.hints.defaults.scopes', defaultMessage: "Which APIs the application will be allowed to access. If you select a top-level scope, you don't need to select individual ones." })}
          {scopesNote && <> {scopesNote}</>}
        </p>
        {SCOPE_GROUPS.map((group) => (
          <ul key={group[0]} className="space-y-2 rounded border p-3">
            {group.map((scope) => (
              <li key={scope}>
                <Label className="items-start font-normal">
                  <Checkbox className="mt-0.5" checked={scopes.has(scope)} onCheckedChange={(on) => toggle(scope, on)} />
                  <span className="min-w-0">
                    <code className="text-xs font-medium">{scope}</code>
                    <span className="text-muted-foreground block text-xs">{t(SCOPE_LABELS[scope])}</span>
                  </span>
                </Label>
              </li>
            ))}
          </ul>
        ))}
      </fieldset>
      <Button type="submit" disabled={saving}>{submit}</Button>
    </form>
  )
}
