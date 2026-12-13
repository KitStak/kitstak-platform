// T-08: Ledger's server check goes through the central `authorize()` and agrees with the rights Ledger lists.
// The pre-migration snapshot (packages/permissions/test/golden/ledger.json) pins the rights themselves.
import { describe, expect, it } from 'vitest';
import { resolveAccess } from './access';
import { ledgerAllows, ledgerAssignments, rightsFor } from './rights';
import { LEDGER_RIGHTS, LEDGER_ROLES } from './types';

const reader = { orgId: 'org', userId: 'user' };

describe('Ledger rights through the central model', () => {
  it.each(LEDGER_ROLES.flatMap((role) => [false, true].map((swap) => [role, swap] as const)))(
    '%s (bill switch %s): authorize allows exactly the rights the role lists',
    (role, canApproveBills) => {
      const assignments = ledgerAssignments({ role, canApproveBills });
      for (const right of LEDGER_RIGHTS)
        expect(ledgerAllows(reader, assignments, right), right).toBe(
          rightsFor(role, canApproveBills).includes(right),
        );
    },
  );

  it('gives no access without a role or a switch, and no bill approval from the switch outside bookkeepers', () => {
    expect(ledgerAssignments({ role: 'none' })).toEqual([]);
    expect(rightsFor('viewer', true)).not.toContain('bill:approve');
    expect(rightsFor('bookkeeper', true)).toContain('bill:approve');
  });

  it('keeps the balance switch for a person with no Ledger role', () => {
    const access = resolveAccess({
      explicit: { role: 'none', canApproveBills: false, seesBalances: true },
      orgRole: 'member',
      defaultMemberRole: null,
    });
    expect(access).toMatchObject({ role: 'none', rights: [], seesBalances: true });
    expect(resolveAccess({ explicit: null, orgRole: 'member', defaultMemberRole: null }).seesBalances).toBe(
      false,
    );
  });
});
