/**
 * `POST /api/billing-reports/export-integration { ids, force? }`: push Approved bills to the accounting integration (R2-7).
 * Answers `{ succeeded, failed, skipped }`: a bill KitStak Ledger already holds is skipped with a message naming Ledger,
 * and one whose Ledger state cannot be read fails (F-125, a bill is invoiced in one place only).
 */
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { bulkIds } from '@/lib/grid-defs/organization/common';
import { exportReportsToIntegration } from '@/server/repositories/billing-reports';

export const POST = defineRoute({
  permission: 'settings.billing_report.approve',
  body: bulkIds.extend({ force: z.boolean().optional() }),
  handler: async ({ db, auth, actor, body }) =>
    await exportReportsToIntegration(db, auth, actor, body.ids, { force: body.force }),
});
