import { expect, it } from 'vitest';
import { NO_ACCESS, projectLedgerAccess } from '@kitstak/ledger-bridge';
import { LEDGER_PERMISSION } from '@kitstak/ledger-bridge/rights';

it('unions multiple Ledger grants, applies field denies, and forgets revoked authority', () => {
  const access = projectLedgerAccess(NO_ACCESS, [
    { app: 'ledger', role: 'ledger.viewer', permissions: [LEDGER_PERMISSION['money:read']] },
    {
      app: 'ledger',
      role: 'custom:x',
      permissions: [LEDGER_PERMISSION['bill:approve']],
      denies: ['ledger.balances'],
    },
  ]);
  expect(access.role).toBe('viewer');
  expect(access.rights).toEqual(expect.arrayContaining(['money:read', 'bill:approve']));
  expect(access.seesBalances).toBe(false);
  expect(projectLedgerAccess(access, [])).toMatchObject({ role: 'none', rights: [], seesBalances: false });
});
