/**
 * Ledger rights (SPEC 3.3) through KitStak's central permissions (T-08, `@kitstak/permissions`). A Ledger role is
 * the `ledger.<role>` role template; the two per person switches are the `ledger.approves_bills` and
 * `ledger.sees_balances` add-ons. Rights are what the central model holds, read back under Ledger's own names, so
 * every `access.rights` check in Ledger and its siblings answers from the one model. The pre-migration snapshot
 * (`packages/permissions/test/golden/ledger.json`) pins that nobody's rights changed. Pure and safe in client
 * components: it reads Ledger's templates only, never the whole registry. The server check is `./authorize`.
 */
import { NAMES, TEMPLATES } from '@kitstak/permissions/apps/ledger';
import { assignmentOf, effectivePermissions } from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/permissions/types';
import { LEDGER_RIGHTS, type LedgerRight, type LedgerRole } from './types';

const nameToId = (name: string): string => {
  const id = NAMES[name];
  if (!id) throw new Error('No Ledger permission for ' + name);
  return id;
};

/** Today's right name to its registry id (`invoice:write` is `ledger.invoices.write`). */
export const LEDGER_PERMISSION: Readonly<Record<LedgerRight, string>> = Object.freeze(
  Object.fromEntries(LEDGER_RIGHTS.map((right) => [right, nameToId(right)])) as Record<LedgerRight, string>,
);
export const BALANCES_PERMISSION = nameToId('seesBalances');

const template = (id: string): RoleAssignment => {
  const found = TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error('Unknown Ledger template ' + id);
  return assignmentOf(found);
};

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
  if (grants.role !== 'none') out.push(template('ledger.' + grants.role));
  if (grants.role === 'bookkeeper' && grants.canApproveBills) out.push(template('ledger.approves_bills'));
  if (grants.seesBalances) out.push(template('ledger.sees_balances'));
  return out;
}

/** The rights these assignments hold, under Ledger's names, in `LEDGER_RIGHTS` order. */
export function rightsOf(assignments: readonly RoleAssignment[]): readonly LedgerRight[] {
  const held = effectivePermissions({ assignments }, 'ledger');
  return LEDGER_RIGHTS.filter((right) => held.has(LEDGER_PERMISSION[right]));
}

/** Every right a role holds. `canApproveBills` is the bookkeeper switch for `bill:approve`. */
export function rightsFor(role: LedgerRole, canApproveBills = false): readonly LedgerRight[] {
  return rightsOf(ledgerAssignments({ role, canApproveBills }));
}

export function roleHas(role: LedgerRole, right: LedgerRight, canApproveBills = false): boolean {
  return rightsFor(role, canApproveBills).includes(right);
}

/** Roles that use one of the 5 included seats (submitters and none do not, SPEC 3.3). */
export function usesSeat(role: LedgerRole): boolean {
  return role !== 'none' && role !== 'submitter';
}

export const LEDGER_SEATS = 5;

export { isSuspendedMembership } from '@kitstak/permissions/effective';
