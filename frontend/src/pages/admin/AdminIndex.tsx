import { Navigate } from 'react-router-dom'

import { can } from '../../admin-api.ts'
import { getToken } from '../../auth.ts'
import { AdminLayout, useAdminSections, useRolePermissions } from '@/components/admin/admin-layout.tsx'
import Dashboard from '@/pages/admin/Dashboard.tsx'
import { t } from '@/i18n.tsx'

/**
 * `/admin`: the dashboard, as Mastodon's `/admin` is, for a role that may see
 * it; any other goes on to the first section it may open. The side of every
 * administration page lists the rest.
 */
export default function AdminIndex() {
  const permissions = useRolePermissions()
  const sections = useAdminSections()
  if (getToken() && permissions !== null && !can(permissions, 'view_dashboard') && sections?.[0]) {
    return <Navigate to={sections[0].to} replace />
  }
  if (!getToken() || permissions === null || can(permissions, 'view_dashboard')) return <Dashboard />
  // A role with no section at all: the layout says it may not see this.
  return (
    <AdminLayout title={t({ id: 'navigation_bar.administration', defaultMessage: 'Administration' })} permission="view_dashboard">
      {null}
    </AdminLayout>
  )
}
