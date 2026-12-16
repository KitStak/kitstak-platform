/**
 * Frozen Ledger agent actions and their possible permission checks.
 * Ledger's generic role check is followed by the reader's money or payables check.
 * Guarded updates read the current row. Creating a draft reads the result.
 * Conditional on the setup stream, check, commit and discard use one write right
 * (invoices, bills or settings), selected by STREAM_WRITE_RIGHT in setup-csv.ts.
 */
export const LEDGER_TOKEN_ACTIONS = {
  'accounts.list': { level: 'read', permissions: ['ledger.money.read'] },
  'items.list': { level: 'read', permissions: ['ledger.money.read'] },
  'tax_rates.list': { level: 'read', permissions: ['ledger.money.read'] },
  'terms.list': { level: 'read', permissions: ['ledger.money.read'] },
  'customers.list': { level: 'read', permissions: ['ledger.money.read'] },
  'customers.get': { level: 'read', permissions: ['ledger.money.read'] },
  'vendors.list': { level: 'read', permissions: ['ledger.payables.read'] },
  'vendors.get': { level: 'read', permissions: ['ledger.payables.read'] },
  'invoices.list': { level: 'read', permissions: ['ledger.money.read'] },
  'invoices.get': { level: 'read', permissions: ['ledger.money.read'] },
  'journal.list': { level: 'read', permissions: ['ledger.money.read'] },
  'journal.get': { level: 'read', permissions: ['ledger.money.read'] },
  'reports.trial_balance': { level: 'read', permissions: ['ledger.money.read'] },
  'imports.template': { level: 'read', permissions: ['ledger.imports.run'] },
  'imports.get': { level: 'read', permissions: ['ledger.imports.run'] },
  'imports.rows': { level: 'read', permissions: ['ledger.imports.run'] },
  'accounts.create': { level: 'write', permissions: ['ledger.settings.manage'] },
  'accounts.update': { level: 'write', permissions: ['ledger.settings.manage', 'ledger.money.read'] },
  'items.create': { level: 'write', permissions: ['ledger.settings.manage'] },
  'items.update': { level: 'write', permissions: ['ledger.settings.manage', 'ledger.money.read'] },
  'tax_rates.create': { level: 'write', permissions: ['ledger.settings.manage'] },
  'tax_rates.update': { level: 'write', permissions: ['ledger.settings.manage', 'ledger.money.read'] },
  'terms.create': { level: 'write', permissions: ['ledger.settings.manage'] },
  'terms.update': { level: 'write', permissions: ['ledger.settings.manage', 'ledger.money.read'] },
  'customers.create': { level: 'write', permissions: ['ledger.invoices.write'] },
  'customers.update': { level: 'write', permissions: ['ledger.invoices.write', 'ledger.money.read'] },
  'customers.update_many': { level: 'write', permissions: ['ledger.invoices.write', 'ledger.money.read'] },
  'vendors.create': { level: 'write', permissions: ['ledger.bills.enter'] },
  'vendors.update': { level: 'write', permissions: ['ledger.bills.enter', 'ledger.payables.read'] },
  'invoices.create_draft': { level: 'write', permissions: ['ledger.invoices.write', 'ledger.money.read'] },
  'imports.check': {
    level: 'write',
    permissions: [
      'ledger.imports.run',
      'ledger.invoices.write',
      'ledger.bills.enter',
      'ledger.settings.manage',
    ],
  },
  'imports.commit': {
    level: 'write',
    permissions: [
      'ledger.imports.run',
      'ledger.invoices.write',
      'ledger.bills.enter',
      'ledger.settings.manage',
    ],
  },
  'imports.discard': {
    level: 'write',
    permissions: [
      'ledger.imports.run',
      'ledger.invoices.write',
      'ledger.bills.enter',
      'ledger.settings.manage',
    ],
  },
} as const;
