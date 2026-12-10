/**
 * In app URL builders. Use these instead of string literals so routes stay consistent.
 * Route list: docs/ledger/SPEC.md section 6.
 */
export const routes = {
  home: () => '/',
  invoices: (tab?: string) => (tab ? `/invoices?tab=${encodeURIComponent(tab)}` : '/invoices'),
  newInvoice: () => '/invoices/new',
  invoice: (ref: string) => `/invoices/${encodeURIComponent(ref)}`,
  recurring: () => '/invoices/recurring',
  estimates: (tab?: string) =>
    tab ? `/invoices/estimates?tab=${encodeURIComponent(tab)}` : '/invoices/estimates',
  newEstimate: (customer?: string) =>
    customer ? `/invoices/estimates/new?customer=${encodeURIComponent(customer)}` : '/invoices/estimates/new',
  estimate: (ref: string) => `/invoices/estimates/${encodeURIComponent(ref)}`,
  collections: () => '/collections',
  customers: () => '/customers',
  customer: (id: string) => `/customers/${encodeURIComponent(id)}`,
  payments: () => '/payments',
  newPayment: () => '/payments/new',
  bills: () => '/bills',
  newBill: () => '/bills/new',
  payBills: () => '/bills/pay',
  recurringBills: () => '/bills/recurring',
  recurringBill: (id: string) => `/bills/recurring/${encodeURIComponent(id)}`,
  vendors: (archived?: boolean) => (archived ? '/vendors?show=archived' : '/vendors'),
  vendor: (id: string) => `/vendors/${encodeURIComponent(id)}`,
  expenses: (tab?: string) => (tab ? `/expenses?tab=${encodeURIComponent(tab)}` : '/expenses'),
  newExpense: () => '/expenses/new',
  expense: (ref: string) => `/expenses/${encodeURIComponent(ref)}`,
  payExpenses: () => '/expenses/pay',
  bank: () => '/bank',
  bankAccount: (id: string, view?: string) =>
    view
      ? `/bank/${encodeURIComponent(id)}?view=${encodeURIComponent(view)}`
      : `/bank/${encodeURIComponent(id)}`,
  reconcile: (id: string) => `/bank/${encodeURIComponent(id)}/reconcile`,
  journal: () => '/journal',
  newJournal: () => '/journal/new',
  reports: () => '/reports',
  report: (slug: string) => `/reports/${encodeURIComponent(slug)}`,
  close: () => '/close',
  closeMonth: (month: string) => `/close/${encodeURIComponent(month)}`,
  settings: (section?: string) => (section ? `/settings/${encodeURIComponent(section)}` : '/settings'),
  importCenter: () => '/import',
  newImport: (stream?: string) =>
    stream ? `/import/new?stream=${encodeURIComponent(stream)}` : '/import/new',
  importBatch: (id: string) => `/import/${encodeURIComponent(id)}`,
  importErrors: (id: string) => `/api/v1/import/${encodeURIComponent(id)}/errors.csv`,
  exportFile: (file: string) => `/api/v1/export/${encodeURIComponent(file)}`,
  exportCenter: () => '/export',
  welcome: () => '/welcome',
  search: () => '/search',
} as const;

/** A `next=` target that stays inside this app and never loops back to sign in. */
export function safeNextPath(next: string | null | undefined, fallback = '/'): string {
  if (!next) return fallback;
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback;
  if (/^\/login(\/|\?|$)/.test(next)) return fallback;
  return next;
}
