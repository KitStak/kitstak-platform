/**
 * What can go wrong talking to an accounting tool, as error classes the worker acts on
 * (docs/ledger/SPEC.md 8.5). Every message is plain words a shop owner can act on; the remote
 * code is kept for the log.
 */
export type SyncErrorKind = 'auth' | 'rate_limited' | 'stale' | 'refused' | 'network' | 'not_found' | 'setup';

export class SyncError extends Error {
  readonly kind: SyncErrorKind;
  readonly remoteCode: string | null;
  readonly retryAfterSeconds: number | null;
  constructor(kind: SyncErrorKind, message: string, options: { readonly remoteCode?: string | null; readonly retryAfterSeconds?: number | null } = {}) {
    super(message);
    this.name = 'SyncError';
    this.kind = kind;
    this.remoteCode = options.remoteCode ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
  }
}

export const isSyncError = (error: unknown): error is SyncError => error instanceof SyncError;

const monthWords = (date: string | null | undefined): string | null => {
  if (!date || !/^\d{4}-\d{2}/.test(date)) return null;
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

/** A QuickBooks fault in plain words (codes from Intuit's error list). */
export function plainQboFault(code: string, message: string, detail: string, docDate?: string | null): string {
  const month = monthWords(docDate);
  const text = `${message} ${detail}`.toLowerCase();
  if (code === '6210' || text.includes('account period has closed') || text.includes('closing date'))
    return `QuickBooks says ${month ? `the ${month} books are` : 'that month is'} closed there. Ask your accountant to open it, or change the date in Ledger to an open month.`;
  if (code === '6140' || text.includes('duplicate document number')) return 'QuickBooks already has a record with this number. Rename the one in QuickBooks, or turn off "warn if duplicate number" there, then send it again.';
  if (code === '6240' || text.includes('duplicate name')) return 'QuickBooks already has a customer, vendor or employee with this name. Match it on the Accounting tool page, then send it again.';
  if (code === '610' || text.includes('object not found') || text.includes('deleted')) return 'The matching record was deleted in QuickBooks. Send it again to make a new one there, or keep QuickBooks as it is.';
  if (code === '2020' || text.includes('required param')) {
    const field = /required parameter (\w+)/i.exec(detail)?.[1];
    return `QuickBooks says a field it needs is missing${field ? ` (${field})` : ''}. Send it again, and if QuickBooks refuses it again, tell KitStak.`;
  }
  if (code === '2500' || text.includes('invalid reference id')) return 'Something this points to (an account, customer, vendor or item) is gone or inactive in QuickBooks. Check the matching on the Accounting tool page.';
  if (text.includes('select a customer') || text.includes('accounts receivable') && text.includes('customer')) return 'QuickBooks needs a customer on every Accounts Receivable line. Add the customer to that line in Ledger and send it again.';
  if (text.includes('select a vendor') || text.includes('accounts payable') && text.includes('vendor')) return 'QuickBooks needs a vendor on every Accounts Payable line. Add the vendor to that line in Ledger and send it again.';
  if (text.includes('account type') || text.includes('income account')) return 'QuickBooks refused the account picked for an item. Pick another account on the Accounting tool page, or switch how sales tax is sent there.';
  const shown = (detail || message || 'QuickBooks refused it.').replace(/\s+/g, ' ').trim();
  return `QuickBooks refused it: ${shown.slice(0, 300)}`;
}
