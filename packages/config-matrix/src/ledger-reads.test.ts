import { expect, it } from 'vitest';
import { ledgerReads, ledgerScenarios, validLedgerRead } from '../scripts/ledger-reads';

it('replays all nine Ledger reads for five stock roles and the synthetic admin, plus Northwind lists', () => {
  const cases = ledgerScenarios.filter(([f]) => f.slug === 'kitstak');
  expect(cases.map(([, role]) => role)).toEqual([
    'kitstak-owner',
    'kitstak-admin',
    'kitstak-bookkeeper',
    'kitstak-viewer',
    'kitstak-approver',
    'kitstak-submitter',
  ]);
  expect(
    ledgerScenarios
      .filter(([f]) => f.slug === 'northwind-robotics')
      .map(([, role, ...checks]) => [role, ...checks]),
  ).toEqual([
    ['owner', ['ledger.invoices', 200]],
    ['submitter', ['ledger.invoices', 403]],
  ]);
  // Frozen status columns from the T10 paired Ledger probe, in role order above.
  const matrix = [
    ['ledger.me', undefined, [200, 200, 200, 200, 200, 200]],
    ['ledger.invoices', undefined, [200, 200, 200, 200, 403, 403]],
    ['ledger.invoice', 'invoiceId', [200, 200, 200, 200, 403, 403]],
    ['ledger.invoice', 'missingInvoiceId', [404, 404, 404, 404, 403, 403]],
    ['ledger.expenses', undefined, [200, 200, 200, 200, 200, 200]],
    ['ledger.expenses-all', undefined, [200, 200, 200, 200, 200, 200]],
    ['ledger.expense', 'missingExpenseId', [404, 404, 404, 404, 404, 404]],
    ['ledger.customer-code', undefined, [200, 200, 200, 403, 403, 403]],
    ['ledger.trial-balance', undefined, [200, 200, 200, 200, 403, 403]],
  ] as const;
  for (const [index, [fixture, role, ...checks]] of cases.entries()) {
    expect(fixture.email).toBe(role.replace('kitstak-', 'ledger-') + '@example.test');
    expect(checks).toHaveLength(matrix.length);
    for (const [route, key, status] of matrix) {
      expect(checks.filter(([r, , k]) => r === route && k === key).map(([, s]) => s)).toEqual([
        status[index],
      ]);
    }
  }
  expect(ledgerReads['ledger.trial-balance']).toMatchObject({
    format: 'csv',
    path: '/api/v1/reports/trial-balance.csv',
  });
});

it('rejects swapped Ledger identity, malformed JSON and broader submitter expense access', () => {
  const verify = (route: string, value: unknown) =>
    validLedgerRead(route, 'kitstak-submitter', value, 'person@example.test', 'org');
  const me = {
    user: { email: 'person@example.test' },
    org: { id: 'org' },
    role: 'submitter',
    rights: ['expense:submit'],
    seesBalances: false,
  };
  expect(verify('ledger.me', me)).toBe(true);
  for (const patch of [{ user: {} }, { org: {} }, { role: 'owner' }, { rights: [{}] }, { seesBalances: 1 }])
    expect(verify('ledger.me', { ...me, ...patch })).toBe(false);
  const own = { rows: [{ id: 'one', isMine: true }], counts: {}, reach: 'own', tabs: ['mine'] };
  expect(verify('ledger.expenses-all', own)).toBe(true);
  for (const patch of [
    { rows: [{ id: 'two', isMine: false }] },
    { reach: 'all' },
    { tabs: ['mine', 'all'] },
    { counts: null },
  ])
    expect(verify('ledger.expenses-all', { ...own, ...patch })).toBe(false);
  for (const route of Object.keys(ledgerReads)) expect(verify(route, {})).toBe(false);
});
