import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'

import { getHostingProvider, getInstance, type HostingProvider } from '../api.ts'
import { getToken } from '../auth.ts'
import type { mastodon } from '../masto.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { DisplayName } from '@/components/emoji.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { postLanguageName } from '@/lib/post-language.ts'
import { signUpThroughProviderOnly } from '@/lib/server-meta.ts'
import { TextSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { useInvitesAdmit } from '../hooks/use-open-registrations.ts'

// The server's banner (its thumbnail), as Mastodon's About page leads with
// it, but only one its administrators uploaded. With none, the API names
// eunha's own link-preview art, which says nothing about the server; that
// answer has no `versions`, which an uploaded thumbnail always has
// (`about-banner-only-uploaded`).
export function ServerBanner({ instance, className }: { instance: mastodon.v2.Instance; className?: string }) {
  const thumbnail = instance.thumbnail as
    | { url?: string; description?: string | null; versions?: object }
    | undefined
  if (!thumbnail?.url || !thumbnail.versions) return null
  return (
    <img
      src={thumbnail.url}
      alt={thumbnail.description ?? ''}
      className={className ?? 'aspect-[1200/630] w-full rounded-lg border object-cover'}
    />
  )
}

// One fact on the About page's list: what it is on the left, the instance's
// answer on the right, as Mastodon's about page sets its details out.
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-3 text-sm">
      <dt className="text-muted-foreground shrink-0">{label}</dt>
      <dd className="min-w-0 text-right break-words">{children}</dd>
    </div>
  )
}

// The contact account, the list's first row: who runs the server, a link to
// their profile.
function Operator({ account }: { account: mastodon.v1.Account }) {
  const name = account.displayName || account.username
  const avatar = useAnimatedImage(account.avatar, account.avatarStatic)
  return (
    <Link
      to={`/@${account.acct}`}
      className="hover:bg-muted/50 flex items-center gap-3 px-4 py-3 no-underline"
    >
      <Avatar className="size-10" {...avatar.hover}>
        <AvatarImage src={avatar.src} alt="" />
        <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <DisplayName account={account} className="block truncate font-medium" />
        <div className="text-muted-foreground truncate text-sm">
          {t({ id: 'eunha.about.run_by_acct', defaultMessage: 'Run by · @{acct}' }, { acct: account.acct })}
        </div>
      </div>
      <ChevronRight className="text-muted-foreground size-4 shrink-0" />
    </Link>
  )
}

// What an instance says about itself when asked. Every field here is optional
// on the wire — an instance that has configured none of them still renders a
// page, rather than a stack of empty headings.
export default function About() {
  const [instance, setInstance] = useState<mastodon.v2.Instance | null>(null)
  const [host, setHost] = useState<HostingProvider | null>(null)
  const token = getToken()
  const invitesAdmit = useInvitesAdmit()

  useEffect(() => {
    getInstance().then(setInstance).catch(() => {})
    getHostingProvider().then(setHost).catch(() => {})
  }, [])

  if (!instance) {
    return (
      <div className="page-frame">
        <TopBar />
        <PageHeader title={t({ id: 'column.about', defaultMessage: 'About' })} />
        <TextSkeleton />
      </div>
    )
  }

  const { registrations, contact, languages, usage, rules, sourceUrl } = instance
  const activeMonth = usage?.users?.activeMonth
  // Mastodon 4.4 added `urls.terms_of_service`; masto's types predate it.
  const urls = instance.configuration?.urls as { termsOfService?: string | null } | undefined
  const termsUrl = urls?.termsOfService
  // With the provider as the only way in, no one signs up here, invited or
  // not, whatever `enabled` says. Otherwise `enabled` is the instance's own
  // switch, and approval is a second gate behind it.
  const signup = signUpThroughProviderOnly()
    ? t({ id: 'eunha.about.signup_provider_only', defaultMessage: 'Only by signing in elsewhere' })
    : !registrations?.enabled
      ? t({ id: 'eunha.about.signup_by_invitation', defaultMessage: 'By invitation only' })
      : registrations.approvalRequired
        ? t({ id: 'eunha.about.signup_reviewed', defaultMessage: 'Open, each account reviewed' })
        : t({ id: 'eunha.about.signup_open', defaultMessage: 'Open to anyone' })
  const footerLink = 'text-primary hover:underline'

  return (
    <div className="page-frame">
      <TopBar title={instance.title} />
      <PageHeader title={t({ id: 'column.about', defaultMessage: 'About' })} />
      <div className="space-y-5">
        <ServerBanner instance={instance} />
        <section className="space-y-2">
          <h2 className="text-2xl font-bold">{instance.title}</h2>
          {instance.description && <p className="text-foreground/90">{instance.description}</p>}
        </section>

        {/* The instance's details, one row each, rather than a heading over
            every line. Each is optional on the wire and left out when absent;
            sign-up always has an answer. */}
        <div className="bg-card divide-y overflow-hidden rounded-xl border">
          {contact?.account && <Operator account={contact.account} />}
          <dl className="divide-y">
            <Fact label={t({ id: 'eunha.about.signing_up', defaultMessage: 'Signing up' })}>{signup}</Fact>
            {typeof activeMonth === 'number' && (
              <Fact label={t({ id: 'eunha.about.active', defaultMessage: 'Active' })}>
                {t({ id: 'eunha.about.active_month_count', defaultMessage: '{count, plural, one {# person} other {# people}} in the last month' }, { count: activeMonth })}
              </Fact>
            )}
            {!!languages?.length && (
              <Fact label={t(
                  {
                    id: 'eunha.about.language_count',
                    defaultMessage: '{count, plural, one {Language} other {Languages}}',
                  },
                  { count: languages.length },
                )}>
                {languages.map(postLanguageName).join(', ')}
              </Fact>
            )}
            {contact?.email && (
              <Fact label={t({ id: 'eunha.about.contact', defaultMessage: 'Contact' })}>
                <a href={`mailto:${contact.email}`} className="text-primary">
                  {contact.email}
                </a>
              </Fact>
            )}
            {host && (
              <Fact label={t({ id: 'eunha.about.hosted_by', defaultMessage: 'Hosted by' })}>
                {host.url ? (
                  <a href={host.url} className="text-primary" rel="noopener" target="_blank">
                    {host.name}
                  </a>
                ) : (
                  host.name
                )}
              </Fact>
            )}
          </dl>
        </div>

        {/* eunha serves no rules today — `get_instance_rules` returns an empty
            list — so this is here for an instance that grows some, and stays
            invisible until then. */}
        {!!rules?.length && (
          <section className="space-y-1">
            <h2 className="text-muted-foreground text-sm font-semibold">
              {t({ id: 'eunha.about.rules', defaultMessage: 'Rules' })}
            </h2>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              {rules.map((rule) => (
                <li key={rule.id}>{rule.text}</li>
              ))}
            </ol>
          </section>
        )}

        {/* Mastodon's about page links its policies rather than inlining them.
            There is always a privacy policy — the server falls back to
            Mastodon's own — while terms of service exist only once an
            administrator has published some, which `urls.terms_of_service`
            says. The rest of the small print follows: the source, the
            member's invites where an invite can bring anyone in, and which
            build this is, by its commit alone. */}
        <footer className="text-muted-foreground space-y-1 px-1 text-sm">
          <nav className="flex flex-wrap gap-x-4 gap-y-1">
            <Link to="/privacy-policy" className={footerLink}>
              {t({ id: 'footer.privacy_policy', defaultMessage: 'Privacy policy' })}
            </Link>
            {termsUrl && (
              <Link to="/terms-of-service" className={footerLink}>
                {t({ id: 'footer.terms_of_service', defaultMessage: 'Terms of service' })}
              </Link>
            )}
            <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className={footerLink}>
              {t({ id: 'footer.source_code', defaultMessage: 'Source code' })}
            </a>
            {/* Shown to every member: not everyone may create an invite, but
                anyone can be handed one, and this is where they read it. */}
            {token && invitesAdmit !== false && (
              <>
                <Link to="/invites" className={footerLink}>
                  {t({ id: 'eunha.about.your_invites', defaultMessage: 'Your invites' })}
                </Link>
                <Link to="/invite-tree" className={footerLink}>
                  {t({ id: 'eunha.about.view_the_invite_tree', defaultMessage: 'View the invite tree' })}
                </Link>
              </>
            )}
          </nav>
          <p>
            {instance.domain} ·{' '}
            {t({ id: 'eunha.about.running_eunha', defaultMessage: 'running eunha {commit}' }, { commit: __COMMIT_HASH__ })}
          </p>
        </footer>
      </div>
    </div>
  )
}
