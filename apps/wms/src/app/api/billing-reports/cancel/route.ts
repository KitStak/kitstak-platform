/** `POST /api/billing-reports/cancel { ids }` — Cancel bills (final). Ledger is told in the same transaction, so it removes a draft invoice or flags a sent one. */
import { defineRoute } from '@/server/api/define-route';
import { bulkIds } from '@/lib/grid-defs/organization/common';
import { cancelReports } from '@/server/repositories/billing-reports';

export const POST = defineRoute({
  permission: 'settings.billing_report.cancel',
  body: bulkIds,
  handler: async ({ db, auth, actor, body }) => await cancelReports(db, auth, actor, body.ids),
});
