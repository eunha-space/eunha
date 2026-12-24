import { currentLocale } from '@/i18n.tsx'

// How a date is written wherever it is not "3 minutes ago" (`RelativeTime`):
// "Dec 24, 2026, 8:35 PM", with no seconds, which nobody plans by.

/** A moment: its day and time of day. */
export function dateTime(value: string | number | Date): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return typeof value === 'string' ? value : ''
  return new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

/** A day. */
export function calendarDay(value: string | number | Date): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return typeof value === 'string' ? value : ''
  return new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium' }).format(date)
}
