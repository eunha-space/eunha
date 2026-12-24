import { currentLocale } from '@/i18n.tsx'

/** A length of time in the interface's language: "5 minutes", "5분". */
export const duration = (count: number, unit: 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year') =>
  new Intl.NumberFormat(currentLocale(), { style: 'unit', unit, unitDisplay: 'long' }).format(count)
