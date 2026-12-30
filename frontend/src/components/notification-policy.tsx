import { useState } from 'react'
import { toast } from 'sonner'

import { restClient, type mastodon } from '../masto.ts'
import { Pending } from '@/components/skeletons.tsx'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx'
import { useSectionData } from '@/hooks/use-section-data.ts'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

const choices = { get accept() { return t({ id: 'notification_requests.accept', defaultMessage: 'Accept' }) }, get filter() { return t({ id: 'eunha.notification_requests.send_to_requests', defaultMessage: 'Send to requests' }) }, get drop() { return t({ id: 'notifications.policy.drop', defaultMessage: 'Ignore' }) } }
const rules = {
  get forNotFollowing() { return t({ id: 'eunha.notification_requests.accounts_you_don_t_follow', defaultMessage: 'Accounts you don’t follow' }) },
  get forNotFollowers() { return t({ id: 'eunha.notification_requests.accounts_that_don_t_follow_you', defaultMessage: 'Accounts that don’t follow you' }) },
  get forNewAccounts() { return t({ id: 'notifications.policy.filter_new_accounts_title', defaultMessage: 'New accounts' }) },
  get forPrivateMentions() { return t({ id: 'tabs_bar.messages', defaultMessage: 'Messages' }) },
  get forLimitedAccounts() { return t({ id: 'eunha.notification_requests.moderation_limited_accounts', defaultMessage: 'Moderation-limited accounts' }) },
  get forBots() { return t({ id: 'notifications.policy.filter_bots_title', defaultMessage: 'Bots' }) },
}
type Rule = keyof typeof rules
type Policy = Record<Rule, mastodon.v2.NotificationPolicyType>

// Mastodon's own, drawn until the reader's is in.
const UNSET: Policy = {
  forNotFollowing: 'accept',
  forNotFollowers: 'accept',
  forNewAccounts: 'accept',
  forPrivateMentions: 'filter',
  forLimitedAccounts: 'filter',
  forBots: 'accept',
}

/** Whose notifications come in, wait as requests or are left out. */
export function NotificationPolicy({ token }: { token: string }) {
  const { value, setValue: setPolicy, waiting, missing } = useSectionData<Policy>('notification-policy', async () => ({
    forBots: 'accept',
    ...(await restClient(token).v2.notifications.policy.fetch()),
  }))
  const policy = value ?? UNSET
  const [saving, setSaving] = useState(false)

  const change = async (rule: Rule, value: mastodon.v2.NotificationPolicyType) => {
    setSaving(true)
    try {
      const updated = await restClient(token).v2.notifications.policy.update({ [rule]: value })
      setPolicy({ forBots: 'accept', ...updated })
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Pending when={!value && !missing} held={waiting}>
      <section className="space-y-2 rounded-lg border p-4">
        <h2 className="font-semibold">{t({ id: 'eunha.notification_requests.notification_policy', defaultMessage: 'Notification policy' })}</h2>
        {missing && <p role="alert">{t({ id: 'eunha.notification_requests.could_not_load_your_notification_policy', defaultMessage: 'Could not load your notification policy.' })}</p>}
        {!missing && (Object.keys(rules) as Rule[]).map((rule) => (
          <div key={rule} className="flex items-center justify-between gap-2 text-sm">
            <span>{rules[rule]}</span>
            <Select items={choices} value={policy[rule]} disabled={saving}
              onValueChange={(value) => { if (value) void change(rule, value) }}>
              {/* As wide for one choice as for another. */}
              <SelectTrigger className="w-40 max-w-1/2 shrink-0" aria-label={rules[rule]}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {Object.entries(choices).map(([value, label]) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        ))}
      </section>
    </Pending>
  )
}
