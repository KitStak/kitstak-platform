/** `POST /api/billing-reports/cancel { ids }` — Cancel bills (final). Ledger is told, so it removes a draft invoice or flags a sent one. */
import { defineRoute } from '@/server/api/define-route';
import { bulkIds } from '@/lib/grid-defs/organization/common';
import { cancelReports } from '@/server/repositories/billing-reports';
import { noteBillsChanged } from '@/server/ledger/bridge';

export const POST = defineRoute({
  permission: 'settings.billing_report.cancel',
  body: bulkIds,
  handler: async ({ db, auth, actor, body }) => {
    const result = await cancelReports(db, auth, actor, body.ids);
    await noteBillsChanged(db, body.ids);
    return result;
  },
});
