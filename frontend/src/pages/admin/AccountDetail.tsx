import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import {
  can,
  createAccountNote,
  deleteAccount,
  deleteAccountNote,
  listAccountNotes,
  getAccount,
  getAccountDetails,
  rejectAccount,
  setAccountTrendable,
  setFollowRecommendationsSuppressed,
  undoAccount,
  type AccountUndo,
  type AdminAccount,
  type AdminAccountDetails,
} from '../../admin-api.ts'
import { getToken } from '../../auth.ts'
import { errorMessage } from '@/lib/utils.ts'
import { AdminError, AdminLayout, useRolePermissions } from '@/components/admin/admin-layout.tsx'
import { Handle } from '@/components/handle.tsx'
import {
  AccountStateBadges,
  AdminAvatar,
  ConfirmButton,
  formatDate,
} from '@/components/admin/admin-common.tsx'
import { AccountActionDialog } from '@/components/admin/account-action-dialog.tsx'
import { ModerationNotes } from '@/components/admin/moderation-notes.tsx'
import { UserManagement } from '@/components/admin/user-management.tsx'
import { Button } from '@/components/ui/button.tsx'
import { DetailSkeleton } from '@/components/skeletons.tsx'
import { t } from '@/i18n.tsx'
import { handle } from '@/lib/handle.ts'

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-muted-foreground text-xs font-medium">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  )
}

// What each lifting call is called on the button, and what the toast says.
const UNDO: Record<AccountUndo, { label: string; done: string }> = {
  approve: { get label() { return t({ id: 'mastodon.admin.accounts.approve', defaultMessage: 'Approve' }) }, get done() { return t({ id: 'eunha.common.approved', defaultMessage: 'Approved.' }) } },
  enable: { get label() { return t({ id: 'mastodon.admin.accounts.enable', defaultMessage: 'Unfreeze' }) }, get done() { return t({ id: 'eunha.common.unfrozen', defaultMessage: 'Unfrozen.' }) } },
  unsilence: { get label() { return t({ id: 'mastodon.admin.accounts.undo_silenced', defaultMessage: 'Undo limit' }) }, get done() { return t({ id: 'eunha.admin.account_detail.limit_lifted', defaultMessage: 'Limit lifted.' }) } },
  unsuspend: { get label() { return t({ id: 'mastodon.admin.accounts.undo_suspension', defaultMessage: 'Undo suspension' }) }, get done() { return t({ id: 'eunha.admin.account_detail.suspension_lifted', defaultMessage: 'Suspension lifted.' }) } },
  unsensitive: { get label() { return t({ id: 'mastodon.admin.accounts.undo_sensitized', defaultMessage: 'Undo force-sensitive' }) }, get done() { return t({ id: 'eunha.admin.account_detail.no_longer_force_sensitive', defaultMessage: 'No longer force-sensitive.' }) } },
}

/**
 * One account as a moderator sees it — Mastodon's admin account page on the
 * admin account API: the sign-in details only staff see, what has been done to
 * the account, and the actions that apply to it in its current state.
 */
export default function AccountDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const token = getToken()
  const permissions = useRolePermissions() ?? 0
  const [account, setAccount] = useState<AdminAccount | null>(null)
  // They go in among the rest, which waits for them: null without them.
  const [details, setDetails] = useState<AdminAccountDetails | null>()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acting, setActing] = useState(false)

  const load = useCallback(() => {
    if (!token) return
    getAccount(token, id)
      .then((a) => {
        setAccount(a)
        setError(null)
      })
      .catch((e) => setError(errorMessage(e)))
    getAccountDetails(token, id)
      .then(setDetails)
      .catch(() => setDetails(null))
  }, [token, id])

  useEffect(() => {
    load()
  }, [load])

  const undo = async (action: AccountUndo) => {
    if (!token || busy) return
    setBusy(true)
    try {
      setAccount(await undoAccount(token, id, action))
      toast.success(UNDO[action].done)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const a = account
  const pub = a?.account
  const local = a?.domain === null
  const pending = !!a && local && a.approved === false
  // Which lifting calls apply, given what has been done. Approval and
  // unfreezing need a local user, as upstream's `require_local_account!` says.
  const undos: AccountUndo[] = a
    ? ([
        pending && 'approve',
        local && a.disabled && 'enable',
        a.silenced && 'unsilence',
        a.suspended && 'unsuspend',
        a.sensitized && 'unsensitive',
      ].filter(Boolean) as AccountUndo[])
    : []

  return (
    <AdminLayout
      wrap={!!pub}
      title={pub ? handle(pub.acct) : t({ id: 'mastodon.admin.email_subscriptions.accounts.account', defaultMessage: 'Account' })}
      permission="manage_users"
    >
      <AdminError error={error} />
      {(!a || details === undefined) && !error && <DetailSkeleton />}
      {a && details !== undefined && pub && token && (
        <div className="space-y-5">
          <section className="flex items-start gap-3">
            <AdminAvatar account={pub} className="size-14" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="truncate font-semibold">{pub.display_name || pub.username}</div>
              <Handle acct={pub.acct} className="text-muted-foreground block text-sm" />
              <AccountStateBadges account={a} />
            </div>
          </section>

          {pub.note && (
            <div
              className="rich-text text-sm [&_a]:text-primary [&_a]:underline"
              dangerouslySetInnerHTML={{ __html: pub.note }}
            />
          )}

          <section className="flex flex-wrap gap-2">
            {undos.map((u) => (
              <Button
                key={u}
                size="sm"
                variant={u === 'approve' ? 'default' : 'outline'}
                disabled={busy}
                onClick={() => void undo(u)}
              >
                {UNDO[u].label}
              </Button>
            ))}
            {pending && (
              <ConfirmButton
                title={t({ id: 'eunha.admin.account_detail.reject', defaultMessage: 'Reject @{acct}?' }, { acct: pub.acct })}
                description={t({ id: 'eunha.admin.account_detail.rejecting_a_sign_up_deletes_the', defaultMessage: 'Rejecting a sign-up deletes the account. The username and email can be used again.' })}
                confirmLabel={t({ id: 'follow_request.reject', defaultMessage: 'Reject' })}
                onConfirm={async () => {
                  await rejectAccount(token, id)
                  toast.success(t({ id: 'eunha.admin.account_detail.sign_up_rejected', defaultMessage: 'Sign-up rejected.' }))
                  navigate('/admin/accounts?status=pending')
                }}
              >
                {t({ id: 'follow_request.reject', defaultMessage: 'Reject' })}
              </ConfirmButton>
            )}
            <Button size="sm" variant="destructive" onClick={() => setActing(true)}>
              {t({ id: 'eunha.admin.account_detail.moderate', defaultMessage: 'Moderate…' })}
            </Button>
            {/* Upstream's `AccountPolicy#destroy?`: only a suspended account,
                and only for a role that may delete user data. */}
            {a.suspended && can(permissions, 'delete_user_data') && (
              <ConfirmButton
                title={t({ id: 'eunha.admin.account_detail.delete_permanently', defaultMessage: 'Delete @{acct} permanently?' }, { acct: pub.acct })}
                description={t({ id: 'eunha.admin.account_detail.everything_the_account_has_posted_and', defaultMessage: 'Everything the account has posted and stored is deleted. This cannot be undone, and the suspension can no longer be lifted.' })}
                confirmLabel={t({ id: 'eunha.admin.account_detail.delete_permanently_2', defaultMessage: 'Delete permanently' })}
                onConfirm={async () => {
                  await deleteAccount(token, id)
                  toast.success(t({ id: 'eunha.admin.account_detail.deletion_queued', defaultMessage: 'Deletion queued.' }))
                  load()
                }}
              >
                {t({ id: 'eunha.admin.account_detail.delete_permanently_2', defaultMessage: 'Delete permanently' })}
              </ConfirmButton>
            )}
          </section>

          <dl className="grid gap-4 sm:grid-cols-2">
            {local ? (
              <>
                <Field label={t({ id: 'email_subscriptions.email', defaultMessage: 'Email' })}>
                  {a.email ?? '—'}
                  {a.email && !a.confirmed && (
                    <span className="text-muted-foreground"> {t({ id: 'eunha.admin.account_detail.unconfirmed', defaultMessage: '(unconfirmed)' })}</span>
                  )}
                </Field>
                <Field label={t({ id: 'mastodon.admin.accounts.role', defaultMessage: 'Role' })}>{a.role?.name || t({ id: 'mastodon.admin.accounts.change_role.no_role', defaultMessage: 'No role' })}</Field>
                <Field label={t({ id: 'mastodon.admin.accounts.most_recent_ip', defaultMessage: 'Most recent IP' })}>{a.ip ?? '—'}</Field>
                <Field label={t({ id: 'mastodon.activerecord.attributes.user.locale', defaultMessage: 'Locale' })}>{a.locale ?? '—'}</Field>
                {a.invite_request && (
                  <Field label={t({ id: 'eunha.admin.account_detail.reason_for_joining', defaultMessage: 'Reason for joining' })}>{a.invite_request}</Field>
                )}
                {a.invited_by_account_id && (
                  <Field label={t({ id: 'mastodon.admin.accounts.invited_by', defaultMessage: 'Invited by' })}>
                    <Link to={`/admin/accounts/${a.invited_by_account_id}`}>
                      {t({ id: 'eunha.admin.account_detail.account_number', defaultMessage: 'Account {id}' }, { id: a.invited_by_account_id })}
                    </Link>
                  </Field>
                )}
              </>
            ) : (
              <Field label={t({ id: 'mastodon.admin.accounts.by_domain', defaultMessage: 'Domain' })}>{a.domain}</Field>
            )}
            {details?.registration_application && (
              <Field label={t({ id: 'mastodon.admin.accounts.registration_app', defaultMessage: 'Registration app' })}>
                {details.registration_application.name}
              </Field>
            )}
            <Field label={t({ id: 'mastodon.admin.accounts.joined', defaultMessage: 'Joined' })}>{formatDate(a.created_at)}</Field>
            <Field label={t({ id: 'eunha.admin.account_detail.profile', defaultMessage: 'Profile' })}>
              <Link to={`/@${pub.acct}`}>{t({ id: 'account.view_profile', defaultMessage: 'View profile' })}</Link>
              {pub.url && !local && (
                <>
                  {' · '}
                  <a href={pub.url} target="_blank" rel="noreferrer">
                    {t({ id: 'eunha.admin.account_detail.on_domain', defaultMessage: 'On {domain}' }, { domain: a.domain })}
                  </a>
                </>
              )}
            </Field>
            <Field label={t({ id: 'account.posts', defaultMessage: 'Posts' })}>
              {t(
                { id: 'eunha.admin.account_detail.counts', defaultMessage: '{posts} · {followers} followers · {following} following' },
                { posts: pub.statuses_count ?? 0, followers: pub.followers_count ?? 0, following: pub.following_count ?? 0 },
              )}
            </Field>
            <Field label={t({ id: 'mastodon.admin.reports.title', defaultMessage: 'Reports' })}>
              <Link to={`/admin/reports?target_account_id=${a.id}`}>{t({ id: 'eunha.admin.account_detail.about_this_account', defaultMessage: 'About this account' })}</Link>
              {' · '}
              <Link to={`/admin/reports?account_id=${a.id}`}>{t({ id: 'eunha.admin.account_detail.filed_by_this_account', defaultMessage: 'Filed by this account' })}</Link>
            </Field>
            <Field label={t({ id: 'navigation_bar.moderation', defaultMessage: 'Moderation' })}>
              <Link to={`/admin/accounts/${a.id}/statuses`}>{t({ id: 'account.posts', defaultMessage: 'Posts' })}</Link>
              {' · '}
              <Link to={`/admin/accounts/${a.id}/relationships`}>{t({ id: 'navigation_bar.relationships', defaultMessage: 'Relationships' })}</Link>
              {can(permissions, 'view_audit_log') && (
                <>
                  {' · '}
                  <Link to={`/admin/action_logs?target_account_id=${a.id}`}>{t({ id: 'mastodon.admin.action_logs.title', defaultMessage: 'Audit log' })}</Link>
                </>
              )}
            </Field>
          </dl>

          {details && (
            <DiscoveryFields
              account={a}
              details={details}
              canReview={can(permissions, 'manage_taxonomies')}
              token={token}
              onChanged={setDetails}
            />
          )}

          {local && a.ips && a.ips.length > 0 && (
            <section className="space-y-1">
              <h2 className="text-sm font-semibold">{t({ id: 'eunha.admin.account_detail.recent_ips', defaultMessage: 'Recent IPs' })}</h2>
              <ul className="text-sm">
                {a.ips.map((ip) => (
                  <li key={`${ip.ip}-${ip.used_at}`} className="flex justify-between gap-2">
                    <Link to={`/admin/accounts?ip=${encodeURIComponent(ip.ip)}`}>{ip.ip}</Link>
                    <span className="text-muted-foreground text-xs">{formatDate(ip.used_at)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {local && a.approved !== null && (
            <UserManagement
              account={a}
              permissions={permissions}
              token={token}
              onChanged={setAccount}
            />
          )}

          {can(permissions, 'manage_reports') && (
            <ModerationNotes
              key={a.id}
              load={() => listAccountNotes(token, a.id)}
              create={(content) => createAccountNote(token, a.id, content)}
              remove={(noteId) => deleteAccountNote(token, noteId)}
            />
          )}

          <AccountActionDialog
            account={a}
            token={token}
            open={acting}
            onOpenChange={setActing}
            onDone={load}
          />
        </div>
      )}
    </AdminLayout>
  )
}

/**
 * Upstream's discoverable, trends and follow recommendations rows of the
 * admin account page (Mastodon #40398): whether the account opted in to
 * discovery, and whether its posts may trend and it may be recommended, each
 * with its control for a role that manages taxonomies.
 */
function DiscoveryFields({
  account,
  details,
  canReview,
  token,
  onChanged,
}: {
  account: AdminAccount
  details: AdminAccountDetails
  canReview: boolean
  token: string
  onChanged: (details: AdminAccountDetails) => void
}) {
  const sure = t({ id: 'mastodon.admin.accounts.are_you_sure', defaultMessage: 'Are you sure?' })
  const trendsAction = details.trendable
    ? t({ id: 'mastodon.admin.accounts.trends.disallow', defaultMessage: 'Disallow' })
    : t({ id: 'mastodon.admin.accounts.trends.allow', defaultMessage: 'Allow' })
  const suppressAction = details.follow_recommendation_suppressed
    ? t({ id: 'mastodon.admin.accounts.follow_recommendations.unsuppress', defaultMessage: 'Restore any follow recommendation' })
    : t({ id: 'mastodon.admin.accounts.follow_recommendations.suppress', defaultMessage: 'Suppress any follow recommendation' })
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      <Field label={t({ id: 'mastodon.admin.accounts.discoverable.title', defaultMessage: 'Discoverable' })}>
        {account.account.discoverable
          ? t({ id: 'mastodon.admin.accounts.discoverable.enabled', defaultMessage: 'Author has opted-in to being discoverable' })
          : t({ id: 'mastodon.admin.accounts.discoverable.disabled', defaultMessage: 'Author has not opted-in to being discoverable' })}
      </Field>
      <Field label={t({ id: 'mastodon.admin.accounts.trends.title', defaultMessage: 'Trending posts' })}>
        <span className="flex flex-wrap items-center gap-2">
          <span>
            {details.trendable
              ? t({ id: 'mastodon.admin.accounts.trends.allowed', defaultMessage: 'Allowed' })
              : t({ id: 'mastodon.admin.accounts.trends.disallowed', defaultMessage: 'Disallowed' })}
          </span>
          {canReview && (
            <ConfirmButton
              title={trendsAction}
              description={sure}
              confirmLabel={trendsAction}
              destructive={details.trendable}
              onConfirm={async () => onChanged(await setAccountTrendable(token, account.id, !details.trendable))}
            >
              {trendsAction}
            </ConfirmButton>
          )}
        </span>
      </Field>
      <Field label={t({ id: 'mastodon.admin.accounts.follow_recommendations.title', defaultMessage: 'Follow recommendations' })}>
        <span className="flex flex-wrap items-center gap-2">
          <span>
            {details.follow_recommendation_suppressed
              ? t({ id: 'mastodon.admin.accounts.follow_recommendations.suppressed', defaultMessage: 'Suppressed' })
              : t({ id: 'mastodon.admin.accounts.follow_recommendations.allowed', defaultMessage: 'Allowed' })}
          </span>
          {canReview && (
            <ConfirmButton
              title={suppressAction}
              description={sure}
              confirmLabel={suppressAction}
              destructive={!details.follow_recommendation_suppressed}
              onConfirm={async () =>
                onChanged(await setFollowRecommendationsSuppressed(token, account.id, !details.follow_recommendation_suppressed))
              }
            >
              {suppressAction}
            </ConfirmButton>
          )}
        </span>
      </Field>
    </dl>
  )
}
