import { useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Info } from 'lucide-react'

import {
  publicAccount,
  type Account,
  type AdminAccount,
  type Status,
} from '../../admin-api.ts'
import { cn, errorMessage } from '@/lib/utils.ts'
import { ImageViewer } from '@/components/image-viewer.tsx'
import { RelativeTime } from '@/components/relative-time.tsx'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar.tsx'
import { useAnimatedImage } from '@/hooks/use-animated-image.ts'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select.tsx'
import { dateTime } from '@/lib/date.ts'
import { t } from '@/i18n.tsx'
import { Handle } from '@/components/handle.tsx'

/**
 * A note on a setting or a page that limited federation mode changes: why it
 * does nothing, or does less, while the instance federates only with the
 * domains on its allow list.
 */
export function LimitedFederationNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('bg-muted text-muted-foreground flex gap-2 rounded-md px-3 py-2 text-sm', className)}>
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  )
}

export function formatDate(value: string | null | undefined): string {
  return value ? dateTime(value) : ''
}

/**
 * An account's avatar in the moderation pages: the still one unless GIFs
 * auto-play or it is hovered, as everywhere else.
 */
export function AdminAvatar({
  account,
  className,
}: {
  account: Pick<Account, 'avatar' | 'avatar_static' | 'display_name' | 'username'> | null | undefined
  className?: string
}) {
  const avatar = useAnimatedImage(account?.avatar, account?.avatar_static)
  const name = account ? account.display_name || account.username : ''
  return (
    <Avatar className={className} {...avatar.hover}>
      <AvatarImage src={avatar.src} alt="" />
      <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}

/**
 * An account in a moderation list: who it is, linking to its moderation page
 * rather than its profile, since that is where a moderator goes next.
 */
export function AdminAccountLink({
  account,
  size = 'default',
}: {
  account: AdminAccount | Account
  size?: 'default' | 'sm'
}) {
  const pub = publicAccount(account)
  const name = pub.display_name || pub.username
  return (
    <Link
      to={`/admin/accounts/${pub.id}`}
      className="flex min-w-0 items-center gap-2 no-underline hover:underline"
    >
      <AdminAvatar account={pub} className={size === 'sm' ? 'size-6' : 'size-9'} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{name}</span>
        {size === 'default' && (
          <Handle acct={pub.acct} className="text-muted-foreground block text-xs" />
        )}
      </span>
    </Link>
  )
}

/** What has been done to an account, as Mastodon's account list labels it. */
export function AccountStateBadges({ account }: { account: AdminAccount }) {
  const badges: { label: string; destructive?: boolean }[] = []
  if (account.suspended) badges.push({ label: t({ id: 'about.domain_blocks.suspended.title', defaultMessage: 'Suspended' }), destructive: true })
  else if (account.account.suspended || (account.domain === null && account.approved === null)) {
    badges.push({ label: t({ id: 'mastodon.admin.accounts.deleted', defaultMessage: 'Deleted' }), destructive: true })
  }
  if (account.disabled) badges.push({ label: t({ id: 'mastodon.admin.accounts.disabled', defaultMessage: 'Frozen' }), destructive: true })
  if (account.silenced) badges.push({ label: t({ id: 'about.domain_blocks.silenced.title', defaultMessage: 'Limited' }), destructive: true })
  if (account.sensitized) badges.push({ label: t({ id: 'collections.sensitive', defaultMessage: 'Sensitive' }) })
  if (account.domain === null && account.approved === false) badges.push({ label: t({ id: 'account.pending', defaultMessage: 'Pending' }) })
  if (account.domain === null && account.confirmed === false) badges.push({ label: t({ id: 'mastodon.imports.states.unconfirmed', defaultMessage: 'Unconfirmed' }) })
  if (account.role && account.role.name && account.role.id !== '-99') {
    badges.push({ label: account.role.name })
  }
  if (badges.length === 0) return null
  return (
    <span className="flex flex-wrap gap-1">
      {badges.map((b) => (
        <Badge key={b.label} variant={b.destructive ? 'destructive' : 'secondary'}>
          {b.label}
        </Badge>
      ))}
    </span>
  )
}

/**
 * A button that asks before it acts. For the moderation calls that cannot be
 * taken back — deleting an account, lifting a block — and the toast says what
 * happened either way.
 */
export function ConfirmButton({
  title,
  description,
  confirmLabel,
  onConfirm,
  children,
  variant = 'outline',
  size = 'sm',
  destructive = true,
  disabled,
  confirmDisabled = false,
}: {
  title: string
  description: ReactNode
  confirmLabel: string
  onConfirm: () => Promise<void>
  children: ReactNode
  variant?: React.ComponentProps<typeof Button>['variant']
  size?: React.ComponentProps<typeof Button>['size']
  destructive?: boolean
  disabled?: boolean
  /** While what `description` asks for is not chosen. */
  confirmDisabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      await onConfirm()
      setOpen(false)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button variant={variant} size={size} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t({ id: 'confirmation_modal.cancel', defaultMessage: 'Cancel' })}</AlertDialogCancel>
            <AlertDialogAction
              variant={destructive ? 'destructive' : 'default'}
              disabled={busy || confirmDisabled}
              onClick={() => void run()}
            >
              {confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/**
 * A post as a moderator reads it: whose, when, what it says behind any
 * content warning, and what it carries. No buttons to favourite or boost — a
 * report is not the place to interact with what was reported.
 */
export function AdminStatus({ status }: { status: Status }) {
  const s = status.reblog ?? status
  const [selected, setSelected] = useState<number | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const images = s.media_attachments.filter(m => m.type === 'image').map(m => ({
    id: m.id, url: m.url || m.preview_url || '', description: m.description,
  })).filter(image => !!image.url)
  return (
    <article className="space-y-1.5 rounded-lg border p-3">
      <div className="flex items-center gap-2 text-xs">
        <AdminAccountLink account={s.account} size="sm" />
        <span className="text-muted-foreground ml-auto shrink-0">
          {s.visibility} ·{' '}
          {s.url ? (
            <a href={s.url} target="_blank" rel="noreferrer">
              <RelativeTime value={s.created_at} />
            </a>
          ) : (
            <RelativeTime value={s.created_at} />
          )}
        </span>
      </div>
      {s.spoiler_text && (
        <p className="text-sm font-medium">
          {t({ id: 'eunha.admin.admin_common.content_warning', defaultMessage: 'CW: {text}' }, { text: s.spoiler_text })}
        </p>
      )}
      <div
        className="rich-text text-sm [&_a]:font-medium [&_a]:text-primary [&_a]:underline"
        dangerouslySetInnerHTML={{ __html: s.content }}
      />
      {s.media_attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {s.media_attachments.map((m) =>
            m.preview_url && m.type === 'image' ? (
              <Button key={m.id} variant="ghost" className="size-20 overflow-hidden rounded p-0"
                aria-label={m.description ? t({ id: 'eunha.admin.admin_common.view_image', defaultMessage: 'View image: {description}' }, { description: m.description }) : t({ id: 'eunha.admin.admin_common.view_image_attachment', defaultMessage: 'View image attachment' })}
                onClick={event => {
                  const index = images.findIndex(image => image.id === m.id)
                  if (index < 0) return
                  returnFocus.current = event.currentTarget
                  setSelected(index)
                }}>
                <img src={m.preview_url} alt={m.description ?? ''}
                  className={`size-20 object-cover ${s.sensitive ? 'blur-sm hover:blur-none' : ''}`} />
              </Button>
            ) : m.preview_url ? (
              <a key={m.id} href={m.url ?? m.preview_url} target="_blank" rel="noreferrer">
                <img
                  src={m.preview_url}
                  alt={m.description ?? ''}
                  className={`size-20 rounded object-cover ${s.sensitive ? 'blur-sm hover:blur-none' : ''}`}
                />
              </a>
            ) : (
              <Badge key={m.id} variant="outline">
                {m.type}
              </Badge>
            ),
          )}
        </div>
      )}
      <ImageViewer images={images} selected={selected} onSelect={setSelected}
        onClose={() => setSelected(null)} returnFocus={returnFocus} />
    </article>
  )
}

/**
 * A select over a fixed set of labelled values — the shape every filter and
 * severity picker on these pages has. Base UI's Select takes `items` as value
 * → label for what the trigger shows, as on the invites page.
 */
export function ChoiceSelect<T extends string>({
  label,
  value,
  items,
  onChange,
  className,
}: {
  label: string
  value: T
  items: Record<T, string>
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <Select items={items} value={value} onValueChange={(v) => v && onChange(v as T)}>
      <SelectTrigger className={className ?? 'w-full'} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {(Object.keys(items) as T[]).map((key) => (
            <SelectItem key={key} value={key}>
              {items[key]}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
