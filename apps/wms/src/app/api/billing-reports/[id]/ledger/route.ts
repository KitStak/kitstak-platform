/**
 * `GET /api/billing-reports/[id]/ledger` — the Ledger invoice this bill is on, if any.
 * `POST /api/billing-reports/[id]/ledger` — "Send to Ledger": Ledger drafts an invoice from this approved bill.
 */
import { defineRoute } from '@/server/api/define-route';
import { idParamsSchema } from '@/server/repositories/platform-common';
import { billLedgerStatus, sendBillToLedger } from '@/server/ledger/bridge';

export const GET = defineRoute({
  permission: ['settings.billing_report.view', 'settings.billing.view'],
  params: idParamsSchema,
  handler: async ({ db, auth, params }) => await billLedgerStatus(db, auth, params.id),
});

export const POST = defineRoute({
  permission: 'settings.billing_report.approve',
  params: idParamsSchema,
  handler: async ({ db, auth, params }) => await sendBillToLedger(db, auth, params.id),
});
