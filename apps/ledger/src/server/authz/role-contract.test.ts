// CFG-10 (CONFIGURATION_MATRIX.md section 4.1): the Ledger rows of the role contract, through the
// path a request takes: the membership gate of the request context, Ledger's role resolver, then the
// central check `ledgerAllows`. The rows are in `@kitstak/config-matrix/roles`.
import * as vitest from 'vitest';
import { activeOrgs } from '@kitstak/auth/request-context';
import { describeRoleContract, type RoleRow } from '@kitstak/config-matrix/roles';
import { parseOrgRole as bridgeOrgRole, resolveAccess } from '@kitstak/ledger-bridge';
import { ledgerAllows } from '@kitstak/ledger-bridge/authorize';
import { BALANCES_PERMISSION, LEDGER_PERMISSION } from '@kitstak/ledger-bridge/rights';
import { LEDGER_RIGHTS, type LedgerRight } from '@kitstak/ledger-bridge/types';
import { parseOrgRole } from '@/lib/permissions';

const reader = { orgId: 'org', userId: 'user' };
const rightOf = new Map<string, LedgerRight>(LEDGER_RIGHTS.map((right) => [LEDGER_PERMISSION[right], right]));

function check(row: RoleRow) {
  const { subject } = row;
  const membership = { id: reader.orgId, name: 'Org', slug: 'org', logo: null, role: subject.orgRole };
  // No active membership: the request has no workspace, so nothing is asked of Ledger at all.
  if (activeOrgs([membership], parseOrgRole).length === 0) return () => false;
  const on = subject.on ?? [];
  const access = resolveAccess({
    explicit: subject.appRole
      ? {
          role: subject.appRole,
          canApproveBills: on.includes('approves_bills'),
          seesBalances: on.includes('sees_balances'),
        }
      : null,
    orgRole: bridgeOrgRole(subject.orgRole),
    defaultMemberRole: subject.defaultMemberRole ?? null,
  });
  return (permission: string) => {
    // Balances are not a right: the sibling reads decide them from the resolved access.
    if (permission === BALANCES_PERMISSION) return access.seesBalances;
    const right = rightOf.get(permission);
    return Boolean(right && ledgerAllows(reader, access.assignments, right));
  };
}

describeRoleContract(vitest, { app: 'ledger', askable: [...rightOf.keys(), BALANCES_PERMISSION], check });
