/**
 * Ledger rights (SPEC 3.3) through KitStak's central permissions (T-08, `@kitstak/permissions`). A Ledger role is
 * the `ledger.<role>` role template; the two per person switches are the `ledger.approves_bills` and
 * `ledger.sees_balances` add-ons. Rights are what the central resolver holds, read back under Ledger's own names, so
 * every `access.rights` check in Ledger and its siblings answers from the one model. The pre-migration snapshot
 * (`packages/permissions/test/golden/ledger.json`) pins that nobody's rights changed. Pure.
 */
import {
  assignTemplate,
  authorize,
  effectivePermissions,
  idFor,
  type Principal,
  type RoleAssignment,
} from '@kitstak/permissions';
import { LEDGER_RIGHTS, type LedgerRight, type LedgerRole } from './types';

/** Today's right name to its registry id (`invoice:write` is `ledger.invoices.write`). */
export const LEDGER_PERMISSION: Readonly<Record<LedgerRight, string>> = Object.freeze(
  Object.fromEntries(LEDGER_RIGHTS.map((right) => [right, idFor('ledger', right)])) as Record<
    LedgerRight,
    string
  >,
);
export const BALANCES_PERMISSION = idFor('ledger', 'seesBalances');

export interface LedgerGrants {
  readonly role: LedgerRole;
  /** The bookkeeper switch for `bill:approve`; it adds nothing to any other role. */
  readonly canApproveBills?: boolean;
  /** May see a customer's balance outside Ledger without `money:read`. */
  readonly seesBalances?: boolean;
}

/** The central role assignments of one person in Ledger. */
export function ledgerAssignments(grants: LedgerGrants): readonly RoleAssignment[] {
  const out: RoleAssignment[] = [];
  if (grants.role !== 'none') out.push(assignTemplate('ledger.' + grants.role));
  if (grants.role === 'bookkeeper' && grants.canApproveBills)
    out.push(assignTemplate('ledger.approves_bills'));
  if (grants.seesBalances) out.push(assignTemplate('ledger.sees_balances'));
  return out;
}

const principal = (assignments: readonly RoleAssignment[], orgId = '', userId = ''): Principal => ({
  kind: 'session',
  orgId,
  userId,
  assignments,
});

/** The rights these assignments hold, under Ledger's names, in `LEDGER_RIGHTS` order. */
export function rightsOf(assignments: readonly RoleAssignment[]): readonly LedgerRight[] {
  const held = effectivePermissions(principal(assignments), 'ledger');
  return LEDGER_RIGHTS.filter((right) => held.has(LEDGER_PERMISSION[right]));
}

/** Every right a role holds. `canApproveBills` is the bookkeeper switch for `bill:approve`. */
export function rightsFor(role: LedgerRole, canApproveBills = false): readonly LedgerRight[] {
  return rightsOf(ledgerAssignments({ role, canApproveBills }));
}

export function roleHas(role: LedgerRole, right: LedgerRight, canApproveBills = false): boolean {
  return rightsFor(role, canApproveBills).includes(right);
}

/**
 * The server check: does this person hold one of `rights`? Through `authorize()`, deny by default. Layer 1 is the
 * plan gate each request runs first (`assertPlanAllows`, `orgLedgerAccess`), so it is passed as gated.
 */
export function ledgerAllows(
  reader: { readonly orgId: string; readonly userId: string },
  assignments: readonly RoleAssignment[],
  ...rights: readonly LedgerRight[]
): boolean {
  const who = principal(assignments, reader.orgId, reader.userId);
  return rights.some(
    (right) =>
      authorize(who, LEDGER_PERMISSION[right], { orgId: reader.orgId }, { entitlements: 'gated' }).allow,
  );
}

/** Roles that use one of the 5 included seats (submitters and none do not, SPEC 3.3). */
export function usesSeat(role: LedgerRole): boolean {
  return role !== 'none' && role !== 'submitter';
}

export const LEDGER_SEATS = 5;
