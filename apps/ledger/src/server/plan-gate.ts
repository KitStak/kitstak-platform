import 'server-only';
import { orgLedgerAccess } from '@/server/entitlements';
import { DomainError } from '@/server/errors';
import { planGate } from '@kitstak/auth/request-guards';
export { PLAN_READ_ONLY_MESSAGE, isSafeMethod as isPlanSafeMethod } from '@kitstak/auth/request-guards';

export const { PLAN_LOCKED_MESSAGE, assertPlanAllows } = planGate<{ readonly id: string | null | undefined }>(
  'Ledger',
  (org) => orgLedgerAccess(org),
  (code, message) => new DomainError(code, message),
);
