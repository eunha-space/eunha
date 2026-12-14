import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Code, FileText, Network, Shield, Ticket } from 'lucide-react'

import { getHostingProvider, getInstance, type HostingProvider } from '../api.ts'
import { getToken } from '../auth.ts'
import type { mastodon } from '../masto.ts'
import { TopBar } from '@/components/top-bar.tsx'
import { PageHeader } from '@/components/page-header.tsx'
import { AccountRow } from '@/components/account-row.tsx'
import { TextSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { useOpenRegistrations } from '../hooks/use-open-registrations.ts'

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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1">
      <h2 className="text-muted-foreground text-sm font-semibold">{title}</h2>
      {children}
    </section>
  )
}

// What an instance says about itself when asked. Every field here is optional
// on the wire — an instance that has configured none of them still renders a
// page, rather than a stack of empty headings.
export default function About() {
  const [instance, setInstance] = useState<mastodon.v2.Instance | null>(null)
  const [host, setHost] = useState<HostingProvider | null>(null)
  const token = getToken()
  const openRegistrations = useOpenRegistrations()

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
  // `enabled` is the instance's own switch; approval is a second gate behind it.
  const signup = !registrations?.enabled
    ? t({ id: 'eunha.about.closed_new_accounts_are_by_invitation', defaultMessage: 'Closed — new accounts are by invitation only.' })
    : registrations.approvalRequired
      ? t({ id: 'eunha.about.open_and_each_new_account_is', defaultMessage: 'Open, and each new account is reviewed before it can sign in.' })
      : t({ id: 'eunha.about.open_to_anyone', defaultMessage: 'Open to anyone.' })

  return (
    <div className="page-frame">
      <TopBar title={instance.title} />
      <PageHeader title={t({ id: 'column.about', defaultMessage: 'About' })} />
      <div className="space-y-5">
        <ServerBanner instance={instance} />
        <section className="space-y-2">
          <h2 className="text-2xl font-bold">{instance.title}</h2>
          <p className="text-foreground/90">{instance.description}</p>
          <p className="text-muted-foreground text-sm">
            {instance.domain} ·{' '}
            {t({ id: 'eunha.about.running_eunha', defaultMessage: 'running eunha {commit}' }, { commit: __COMMIT_HASH__ })} ·{' '}
            {instance.version}
          </p>
          {host && (
            <p className="text-muted-foreground text-sm">
              {t({ id: 'eunha.about.hosted_by', defaultMessage: 'Hosted by' })}{' '}
              {host.url ? (
                <a href={host.url} className="text-primary" rel="noopener" target="_blank">
                  {host.name}
                </a>
              ) : (
                host.name
              )}
            </p>
          )}
        </section>

        <Section title={t({ id: 'eunha.about.signing_up', defaultMessage: 'Signing up' })}>
          <p className="text-sm">{signup}</p>
        </Section>

        {contact?.account && (
          <Section title={t({ id: 'eunha.about.run_by', defaultMessage: 'Run by' })}>
            <AccountRow account={contact.account} />
            {contact.email && (
              <a
                href={`mailto:${contact.email}`}
                className="text-primary inline-block px-2 text-sm"
              >
                {contact.email}
              </a>
            )}
          </Section>
        )}

        {!!languages?.length && (
          <Section title={t({ id: 'eunha.about.languages', defaultMessage: 'Languages' })}>
            <p className="text-sm">{languages.join(', ')}</p>
          </Section>
        )}

        {typeof activeMonth === 'number' && (
          <Section title={t({ id: 'eunha.about.people_here', defaultMessage: 'People here' })}>
            <p className="text-sm">
              {t({ id: 'eunha.about.active_month', defaultMessage: '{count, plural, one {# person has} other {# people have}} posted in the last month.' }, { count: activeMonth })}
            </p>
          </Section>
        )}

        {/* eunha serves no rules today — `get_instance_rules` returns an empty
            list — so this is here for an instance that grows some, and stays
            invisible until then. */}
        {!!rules?.length && (
          <Section title={t({ id: 'eunha.about.rules', defaultMessage: 'Rules' })}>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              {rules.map((rule) => (
                <li key={rule.id}>{rule.text}</li>
              ))}
            </ol>
          </Section>
        )}

        {/* Mastodon's about page links its policies rather than inlining them.
            There is always a privacy policy — the server falls back to
            Mastodon's own — while terms of service exist only once an
            administrator has published some, which `urls.terms_of_service`
            says. */}
        <Section title={t({ id: 'eunha.about.policies', defaultMessage: 'Policies' })}>
          <div className="flex flex-col gap-1">
            <Link
              to="/privacy-policy"
              className="text-primary inline-flex items-center gap-2 text-sm font-medium"
            >
              <Shield className="size-4" /> {t({ id: 'footer.privacy_policy', defaultMessage: 'Privacy policy' })}
            </Link>
            {termsUrl && (
              <Link
                to="/terms-of-service"
                className="text-primary inline-flex items-center gap-2 text-sm font-medium"
              >
                <FileText className="size-4" /> {t({ id: 'footer.terms_of_service', defaultMessage: 'Terms of service' })}
              </Link>
            )}
          </div>
        </Section>

        <Section title={t({ id: 'eunha.about.this_software', defaultMessage: 'This software' })}>
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary inline-flex items-center gap-2 text-sm font-medium"
          >
            <Code className="size-4" /> {t({ id: 'footer.source_code', defaultMessage: 'Source code' })}
          </a>
        </Section>

        {token && openRegistrations !== true && (
          <Section title={t({ id: 'mastodon.admin.invites.title', defaultMessage: 'Invites' })}>
            <div className="flex flex-col gap-1">
              {/* Shown to every member: not everyone may create an invite, but
                  anyone can be handed one, and this is where they read it. */}
              <Link
                to="/invites"
                className="text-primary inline-flex items-center gap-2 text-sm font-medium"
              >
                <Ticket className="size-4" /> {t({ id: 'eunha.about.your_invites', defaultMessage: 'Your invites' })}
              </Link>
              <Link
                to="/invite-tree"
                className="text-primary inline-flex items-center gap-2 text-sm font-medium"
              >
                <Network className="size-4" /> {t({ id: 'eunha.about.view_the_invite_tree', defaultMessage: 'View the invite tree' })}
              </Link>
            </div>
          </Section>
        )}
      </div>
    </div>
  )
}
