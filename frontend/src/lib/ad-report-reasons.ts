import type { AdReportCategory } from '../ads-api.ts'
import { t } from '@/i18n.tsx'

/** Why an ad can be reported, in the order offered: the server's
 *  `ad_reports::CATEGORIES`. */
export const AD_REPORT_REASONS: Record<AdReportCategory, string> = {
  get misleading() { return t({ id: 'eunha.ads.report_misleading', defaultMessage: 'Misleading or a scam' }) },
  get inappropriate() { return t({ id: 'eunha.ads.report_inappropriate', defaultMessage: 'Offensive or inappropriate' }) },
  get legal() { return t({ id: 'report_notification.categories.legal_sentence', defaultMessage: 'Illegal content' }) },
  get other() { return t({ id: 'eunha.report_dialog.something_else', defaultMessage: 'Something else' }) },
}
