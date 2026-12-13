/**
 * Ledger's server check through the central `authorize()` (T-08), deny by default. Server only in practice: it
 * reads the whole permission registry. Layer 1 is the plan gate each request runs first (`assertPlanAllows`,
 * `orgLedgerAccess`), so it is passed as gated.
 */
import { authorize } from '@kitstak/permissions';
import type { RoleAssignment } from '@kitstak/permissions/types';
import { LEDGER_PERMISSION } from './rights';
import type { LedgerRight } from './types';

/** Does this person hold one of `rights`? */
export function ledgerAllows(
  reader: { readonly orgId: string; readonly userId: string },
  assignments: readonly RoleAssignment[],
  ...rights: readonly LedgerRight[]
): boolean {
  const who = { kind: 'session', orgId: reader.orgId, userId: reader.userId, assignments } as const;
  return rights.some(
    (right) =>
      authorize(who, LEDGER_PERMISSION[right], { orgId: reader.orgId }, { entitlements: 'gated' }).allow,
  );
}
