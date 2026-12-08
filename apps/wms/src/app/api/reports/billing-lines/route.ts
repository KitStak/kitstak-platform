/** `GET /api/reports/billing-lines` — Billing lines report (fix list F-21): bill lines by client and period. */
import { BILLING_LINES_DEF } from '@/lib/grid-defs/reports/billing';
import { reportListRoute } from '@/server/repositories/reports-api';
import { listBillingLines } from '@/server/repositories/reports-billing';

export const GET = reportListRoute(BILLING_LINES_DEF, listBillingLines);
