import type { mastodon } from '../masto.ts'
import { DisplayName } from '@/components/emoji.tsx'
import { cn } from '@/lib/utils.ts'

/**
 * A handle as it is drawn: `@alice` for someone on this server and
 * `@carol@remote.example`, the server in full, for anyone else
 * (`remote-handles`, and see `lib/handle.ts`). It is never cut short: one too
 * long for its line goes on to the next, first before the server's `@` and,
 * failing that, anywhere. So it says it wraps itself, and does in a heading or
 * a row that keeps the rest of its text to one line.
 */
export function Handle({ acct, className }: { acct: string | null | undefined; className?: string }) {
  const [username, domain] = (acct ?? '').split('@')
  return (
    <span className={cn('min-w-0 whitespace-normal wrap-anywhere', className)}>
      @{username}
      {domain && (
        <>
          <wbr />@{domain}
        </>
      )}
    </span>
  )
}

/**
 * A name and its handle on one line where both fit, and the handle under the
 * name where they do not. The name is what gives way, to an ellipsis, and only
 * once it has a line of its own.
 */
export function NameAndHandle({
  account,
  className,
  nameClassName,
  handleClassName,
}: {
  account: mastodon.v1.Account
  className?: string
  nameClassName?: string
  handleClassName?: string
}) {
  return (
    <span className={cn('flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2', className)}>
      <DisplayName account={account} className={cn('max-w-full truncate font-medium', nameClassName)} />
      <Handle acct={account.acct} className={cn('text-muted-foreground max-w-full', handleClassName)} />
    </span>
  )
}
