import type { Read, Scenario } from './ci-paired';
import { reads } from './read-routes';

const expensePermission = 'expense:submit | expense:approve | ap:read';
export const ledgerReads = {
  'ledger.me': { app: 'ledger', path: '/api/v1/me', permission: 'role' },
  'ledger.invoices': { app: 'ledger', path: reads.ledger, permission: 'money:read' },
  'ledger.invoice': { app: 'ledger', path: '/api/v1/invoices/:id', permission: 'money:read' },
  'ledger.expenses': { app: 'ledger', path: '/api/v1/expenses', permission: expensePermission },
  'ledger.expenses-all': { app: 'ledger', path: '/api/v1/expenses?tab=all', permission: expensePermission },
  'ledger.expense': { app: 'ledger', path: '/api/v1/expenses/:id', permission: expensePermission },
  'ledger.customer-code': {
    app: 'ledger',
    path: '/api/v1/customers/code-suggestion?name=Fixture',
    permission: 'invoice:write',
  },
  'ledger.trial-balance': {
    app: 'ledger',
    path: '/api/v1/reports/trial-balance.csv',
    permission: 'export:run',
    format: 'csv',
  },
  'ledger.export-csv': {
    app: 'ledger',
    path: '/api/v1/export/customers.csv',
    permission: 'export:run',
    format: 'csv',
  },
  'ledger.export-zip': {
    app: 'ledger',
    path: '/api/v1/export/everything.zip',
    permission: 'export:run',
    format: 'zip',
  },
  'ledger.attachment': { app: 'ledger', path: '/api/v1/attachments/:id', permission: 'role' },
  'ledger.import-errors': {
    app: 'ledger',
    path: '/api/v1/import/:id/errors.csv',
    permission: 'import:run',
    format: 'csv',
  },
  'ledger.statement': { app: 'ledger', path: '/api/v1/customers/:id/statement', permission: 'money:read' },
  // Bridge scope: ledger.money + pulse.client.profit + projects.linked, each checked per person on the server.
  'ledger.customer-panel': { app: 'ledger', path: '/api/v1/customers/:id/panel', permission: 'money:read' },
  'ledger.vendor-panel': { app: 'ledger', path: '/api/v1/vendors/:id/panel', permission: 'ap:read' },
  'ledger.invoice-pdf': { app: 'ledger', path: '/api/v1/invoices/:id/pdf', permission: 'money:read' },
  'ledger.estimate-pdf': { app: 'ledger', path: '/api/v1/estimates/:id/pdf', permission: 'money:read' },
} as const;

// Kitstak seeds five roles. The disposable fixture adds admin to a separate
// demo membership. An unknown invoice must not disclose its absence to a
// reader without money:read.
const roles = ['owner', 'admin', 'bookkeeper', 'viewer', 'approver', 'submitter'] as const;
function scenario(role: (typeof roles)[number], northwindAlias?: string): Scenario {
  const money = role !== 'approver' && role !== 'submitter';
  const checks: Read[] = [
    ['ledger.me', 200],
    ['ledger.invoices', money ? 200 : 403],
    // The seeded invoice belongs to Kitstak. Northwind's owner cannot open it.
    ['ledger.invoice', money ? (northwindAlias ? 404 : 200) : 403, 'invoiceId'],
    ['ledger.invoice', money ? 404 : 403, 'missingInvoiceId'],
    ['ledger.expenses', 200],
    ['ledger.expenses-all', 200],
    ['ledger.expense', 404, 'missingExpenseId'],
    ['ledger.customer-code', money && role !== 'viewer' ? 200 : 403],
    ['ledger.trial-balance', money ? 200 : 403],
    ['ledger.export-csv', money ? 200 : 403],
    ['ledger.export-zip', money ? 200 : 403],
    // Individual downloads only probe confirmed missing records. A role is
    // enough to reach attachment lookup, but import errors need import:run.
    ['ledger.attachment', 404, 'missingAttachmentId'],
    ['ledger.import-errors', money && role !== 'viewer' ? 404 : 403, 'missingImportBatchId'],
    ['ledger.statement', money ? 404 : 403, 'missingCustomerId'],
    ['ledger.customer-panel', money ? 404 : 403, 'missingCustomerId'],
    ['ledger.vendor-panel', money ? 404 : 403, 'missingVendorId'],
    ['ledger.invoice-pdf', money ? 404 : 403, 'missingInvoiceId'],
    ['ledger.estimate-pdf', money ? 404 : 403, 'missingEstimateId'],
  ];
  if (northwindAlias)
    return [
      { email: northwindAlias + '@northwind-robotics.example', slug: 'northwind-robotics' },
      role,
      ...checks,
    ];
  return [{ email: 'ledger-' + role + '@example.test', slug: 'kitstak' }, 'kitstak-' + role, ...checks];
}
export const ledgerScenarios: Scenario[] = [
  scenario('owner', 'maya'),
  scenario('submitter', 'lucas'),
  ...roles.map((role) => scenario(role)),
];

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Only successful JSON reads reach this check. The runner independently checks
// download content type and the exact nested invoice identifier against the fixture.
export function validLedgerRead(route: string, role: string, value: unknown, email: string, org: string) {
  if (!object(value)) return false;
  const actual = role.replace(/^kitstak-/, '');
  switch (route) {
    case 'ledger.me':
      return (
        object(value.user) &&
        value.user.email === email &&
        object(value.org) &&
        value.org.id === org &&
        value.role === actual &&
        Array.isArray(value.rights) &&
        value.rights.every((r) => typeof r === 'string') &&
        typeof value.seesBalances === 'boolean'
      );
    case 'ledger.customer-code':
      return typeof value.code === 'string';
    case 'ledger.invoice':
      return object(value.doc) && typeof value.doc.id === 'string';
    case 'ledger.invoices':
    case 'ledger.expenses':
    case 'ledger.expenses-all': {
      if (
        !Array.isArray(value.rows) ||
        !value.rows.every((r) => object(r) && typeof r.id === 'string') ||
        !object(value.counts)
      )
        return false;
      if (route === 'ledger.invoices') return typeof value.today === 'string';
      const reach = actual === 'submitter' ? 'own' : actual === 'approver' ? 'queue' : 'all';
      return (
        value.reach === reach &&
        Array.isArray(value.tabs) &&
        value.tabs.includes('mine') &&
        value.tabs.includes('all') === (reach === 'all') &&
        (reach !== 'own' || value.rows.every((r) => r.isMine === true))
      );
    }
    default:
      return false;
  }
}
