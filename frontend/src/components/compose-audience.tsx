import { useState, type ReactNode } from 'react'
import { MoreHorizontal, Newspaper } from 'lucide-react'

import type { mastodon } from '../masto.ts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx'
import { Button } from '@/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx'
import { t } from '@/i18n.tsx'

type Visibility = mastodon.v1.StatusVisibility

// The shadcn wrapper puts a radio's indicator on the right. 5.0 leads with the
// checkmark, so it swaps sides here rather than in the shared primitive.
const leadingCheck =
  'pl-8 pr-2 [&_[data-slot=dropdown-menu-radio-item-indicator]]:left-2 [&_[data-slot=dropdown-menu-radio-item-indicator]]:right-auto'

// Handles as they are written in a post. Mastodon's own pattern, minus the
// lookahead cases that only matter inside rendered HTML.
const MENTION = /@([a-z0-9_]+(?:[.-]+[a-z0-9_]+)*(?:@[\w.-]+\w)?)/gi

/**
 * Who this post will reach, in the order the label names them.
 *
 * A reply always leads with the account replied to, and keeps leading with it
 * even after its @-mention is deleted from the text — that is the whole point
 * of the label. Mastodon 5.0 does the same: the consequence being surfaced is
 * that a mentioned account sees a followers-only post whether or not it
 * follows you, and deleting the visible mention does not change that.
 */
export function audience(
  text: string,
  replyTo: mastodon.v1.Status | null | undefined,
  meAcct: string | null,
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (acct: string) => {
    const key = acct.toLowerCase()
    if (!acct || key === meAcct?.toLowerCase() || seen.has(key)) return
    seen.add(key)
    out.push(acct)
  }
  if (replyTo) add(replyTo.account.acct)
  for (const m of text.matchAll(MENTION)) add(m[1])
  return out
}

function Trigger({
  visibility,
  people,
  replyTo,
}: {
  visibility: Visibility
  people: string[]
  replyTo: mastodon.v1.Status | null | undefined
}) {
  if (visibility === 'public') return <>{t({ id: 'privacy.public.short', defaultMessage: 'Public' })}</>
  if (visibility === 'unlisted') return <>{t({ id: 'privacy.unlisted.short', defaultMessage: 'Quiet public' })}</>

  // A reply names the account replied to by display name, because that account
  // is in hand; a handle typed into the box is only ever a handle.
  const lead =
    replyTo && people[0] === replyTo.account.acct
      ? replyTo.account.displayName || replyTo.account.username
      : people[0] && `@${people[0]}`

  if (visibility === 'private') {
    const extra = people.length
    return (
      <>
        {lead
          ? t({ id: 'eunha.compose_audience.lead_and_followers', defaultMessage: '{lead}, Your followers' }, { lead })
          : t({ id: 'eunha.compose_audience.your_followers', defaultMessage: 'Your followers' })}
        {extra > 1
          ? t({ id: 'eunha.compose_audience.and_others', defaultMessage: '{count, plural, one { + # other} other { + # others}}' }, { count: extra - 1 })
          : ''}
      </>
    )
  }
  // Direct: the people *are* the audience, so there is nothing else to name.
  if (!lead) return <>{t({ id: 'eunha.compose_audience.nobody_yet', defaultMessage: 'Nobody yet' })}</>
  const others = people.length - 1
  return (
    <>
      {lead}
      {others > 0
        ? t({ id: 'eunha.compose_audience.and_others', defaultMessage: '{count, plural, one { + # other} other { + # others}}' }, { count: others })
        : ''}
    </>
  )
}

export function ComposeAudience({
  visibility,
  onVisibilityChange,
  text,
  replyTo,
  meAcct,
  defaultVisibility,
  followersOnly,
  recipients,
  disabled,
}: {
  visibility: Visibility
  onVisibilityChange: (v: Visibility) => void
  text: string
  replyTo?: mastodon.v1.Status | null
  meAcct: string | null
  defaultVisibility: Visibility
  // The account is protected, so nothing it posts goes further.
  followersOnly: boolean
  // The field that chooses whom a new message goes to. It stands where the
  // audience is named, and the menu is left with turning it into a post.
  recipients?: ReactNode
  disabled?: boolean
}) {
  const [confirmingPost, setConfirmingPost] = useState(false)
  const people = audience(text, replyTo, meAcct)
  const isMessage = visibility === 'direct'
  // Quiet public is not offered for a new post, only where it already applies:
  // answering a quiet public post, or by the account's own default.
  const offersQuiet =
    !followersOnly &&
    (visibility === 'unlisted' || replyTo?.visibility === 'unlisted' || defaultVisibility === 'unlisted')

  return (
    <>
      <span className="text-muted-foreground text-xs">
        {isMessage
          ? t({ id: 'eunha.compose_audience.to', defaultMessage: 'To:' })
          : t({ id: 'eunha.compose_audience.visible_to', defaultMessage: 'Visible to:' })}
      </span>
      {recipients}
      <DropdownMenu>
        {recipients ? (
          <DropdownMenuTrigger
            disabled={disabled}
            aria-label={t({ id: 'eunha.navigation_bar.more', defaultMessage: 'More' })}
            render={<Button type="button" variant="ghost" size="icon-sm" className="shrink-0" />}
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
        ) : (
          <DropdownMenuTrigger
            disabled={disabled}
            aria-label={t({ id: 'eunha.compose_audience.who_can_see_this', defaultMessage: 'Who can see this' })}
            className="bg-muted hover:bg-muted/70 data-[popup-open]:bg-foreground data-[popup-open]:text-background flex max-w-[16rem] items-center gap-1 rounded-full px-3 py-1 text-xs font-medium disabled:opacity-50"
          >
            <span className="truncate">
              <Trigger visibility={visibility} people={people} replyTo={replyTo} />
            </span>
          </DropdownMenuTrigger>
        )}

        <DropdownMenuContent align={recipients ? 'end' : 'start'} className="w-72">
          {recipients ? (
            <DropdownMenuItem onClick={() => setConfirmingPost(true)}>
              <Newspaper /> {t({ id: 'eunha.compose_audience.compose_a_post_instead', defaultMessage: 'Compose a post instead' })}
            </DropdownMenuItem>
          ) : isMessage ? (
            <>
              <DropdownMenuRadioGroup value="direct">
                <DropdownMenuLabel>{t({ id: 'compose.visibility.title', defaultMessage: 'Visibility' })}</DropdownMenuLabel>
                <DropdownMenuRadioItem value="direct" disabled className={leadingCheck}>
                  {t({ id: 'eunha.compose_audience.everyone_mentioned', defaultMessage: 'Everyone mentioned' })}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setConfirmingPost(true)}>
                <Newspaper /> {t({ id: 'eunha.compose_audience.compose_a_post_instead', defaultMessage: 'Compose a post instead' })}
              </DropdownMenuItem>
            </>
          ) : (
            <DropdownMenuRadioGroup
              value={visibility}
              onValueChange={(v) => onVisibilityChange(v as Visibility)}
            >
              <DropdownMenuLabel>{t({ id: 'compose.visibility.title', defaultMessage: 'Visibility' })}</DropdownMenuLabel>
              {!followersOnly && (
                <DropdownMenuRadioItem value="public" className={leadingCheck}>{t({ id: 'privacy.public.short', defaultMessage: 'Public' })}</DropdownMenuRadioItem>
              )}
              {offersQuiet && (
                <DropdownMenuRadioItem value="unlisted" className={leadingCheck}>
                  <span className="flex flex-col">
                    {t({ id: 'privacy.unlisted.short', defaultMessage: 'Quiet public' })}
                    <span className="text-muted-foreground text-xs">
                      {t({ id: 'eunha.compose_audience.quiet_public_hint', defaultMessage: 'Anyone can see it, but it stays out of public feeds and search.' })}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              )}
              <DropdownMenuRadioItem value="private" className={leadingCheck}>
                <span className="flex flex-col">
                  {t({ id: 'account.followers', defaultMessage: 'Followers' })}
                  {followersOnly && (
                    <span className="text-muted-foreground text-xs">
                      {t({ id: 'eunha.protected.only_followers', defaultMessage: 'Your posts are protected, so only your followers can see them.' })}
                    </span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Message → post is the direction that can publish something written in
          private, so it asks. There is no way back in this menu: Messages is
          where a message is written. */}
      <AlertDialog open={confirmingPost} onOpenChange={setConfirmingPost}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t({ id: 'compose.switch_modal.title', defaultMessage: 'Convert to post?' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t({ id: 'eunha.compose_audience.your_message_has_limited_visibility_if', defaultMessage: 'Your message has limited visibility. If you convert it to a post, it will switch to your default post visibility.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t({ id: 'column_back_button.label', defaultMessage: 'Back' })}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                // Upstream switches to the account's default here rather than
                // to public, which the dialog's own wording promises.
                onVisibilityChange(
                  defaultVisibility === 'direct' ? 'public' : defaultVisibility,
                )
                setConfirmingPost(false)
              }}
            >
              {t({ id: 'compose.switch_modal.continue', defaultMessage: 'Continue' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
