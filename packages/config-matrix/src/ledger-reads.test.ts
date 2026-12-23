import { expect, it } from 'vitest';
import { ledgerReads, ledgerScenarios, validLedgerRead } from '../scripts/ledger-reads';

it('pins all eighteen Ledger reads for six Kitstak roles and two Northwind identities', () => {
  expect(ledgerScenarios.map(([, role]) => role)).toEqual([
    'owner',
    'submitter',
    'kitstak-owner',
    'kitstak-admin',
    'kitstak-bookkeeper',
    'kitstak-viewer',
    'kitstak-approver',
    'kitstak-submitter',
  ]);
  // The seeded invoice belongs to Kitstak. Northwind's owner gets 404
  // for both foreign and absent invoices, its submitter gets 403 for both.
  const matrix = [
    ['ledger.me', undefined, [200, 200, 200, 200, 200, 200, 200, 200]],
    ['ledger.invoices', undefined, [200, 403, 200, 200, 200, 200, 403, 403]],
    ['ledger.invoice', 'invoiceId', [404, 403, 200, 200, 200, 200, 403, 403]],
    ['ledger.invoice', 'missingInvoiceId', [404, 403, 404, 404, 404, 404, 403, 403]],
    ['ledger.expenses', undefined, [200, 200, 200, 200, 200, 200, 200, 200]],
    ['ledger.expenses-all', undefined, [200, 200, 200, 200, 200, 200, 200, 200]],
    ['ledger.expense', 'missingExpenseId', [404, 404, 404, 404, 404, 404, 404, 404]],
    ['ledger.customer-code', undefined, [200, 403, 200, 200, 200, 403, 403, 403]],
    ['ledger.trial-balance', undefined, [200, 403, 200, 200, 200, 200, 403, 403]],
    ['ledger.export-csv', undefined, [200, 403, 200, 200, 200, 200, 403, 403]],
    ['ledger.export-zip', undefined, [200, 403, 200, 200, 200, 200, 403, 403]],
    ['ledger.attachment', 'missingAttachmentId', [404, 404, 404, 404, 404, 404, 404, 404]],
    ['ledger.import-errors', 'missingImportBatchId', [404, 403, 404, 404, 404, 403, 403, 403]],
    ['ledger.statement', 'missingCustomerId', [404, 403, 404, 404, 404, 404, 403, 403]],
    ['ledger.customer-panel', 'missingCustomerId', [404, 403, 404, 404, 404, 404, 403, 403]],
    ['ledger.vendor-panel', 'missingVendorId', [404, 403, 404, 404, 404, 404, 403, 403]],
    ['ledger.invoice-pdf', 'missingInvoiceId', [404, 403, 404, 404, 404, 404, 403, 403]],
    ['ledger.estimate-pdf', 'missingEstimateId', [404, 403, 404, 404, 404, 404, 403, 403]],
  ] as const;
  const northwind = ['maya', 'lucas'];
  for (const [index, [fixture, role, ...checks]] of ledgerScenarios.entries()) {
    expect(fixture.slug).toBe(index < 2 ? 'northwind-robotics' : 'kitstak');
    expect(fixture.email).toBe(
      index < 2
        ? northwind[index] + '@northwind-robotics.example'
        : role.replace('kitstak-', 'ledger-') + '@example.test',
    );
    expect(checks).toHaveLength(matrix.length);
    for (const [route, key, status] of matrix) {
      expect(checks.filter(([r, , k]) => r === route && k === key).map(([, s]) => s)).toEqual([
        status[index],
      ]);
    }
  }
  expect(new Set(matrix.map(([route]) => route))).toEqual(new Set(Object.keys(ledgerReads)));
  expect(ledgerReads['ledger.trial-balance']).toMatchObject({
    format: 'csv',
    path: '/api/v1/reports/trial-balance.csv',
  });
});

it('allows only fixed Ledger download paths and uses absent fixture IDs for individual files', () => {
  const downloads = [
    ['ledger.export-csv', '/api/v1/export/customers.csv', 'export:run', 'csv'],
    ['ledger.export-zip', '/api/v1/export/everything.zip', 'export:run', 'zip'],
    ['ledger.attachment', '/api/v1/attachments/:id', 'role'],
    ['ledger.import-errors', '/api/v1/import/:id/errors.csv', 'import:run', 'csv'],
    ['ledger.statement', '/api/v1/customers/:id/statement', 'money:read'],
    ['ledger.invoice-pdf', '/api/v1/invoices/:id/pdf', 'money:read'],
    ['ledger.estimate-pdf', '/api/v1/estimates/:id/pdf', 'money:read'],
  ] as const;
  for (const [route, path, permission, format] of downloads) {
    expect(ledgerReads[route]).toEqual({ app: 'ledger', path, permission, ...(format ? { format } : {}) });
  }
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
