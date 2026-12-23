/**
 * What can go wrong talking to an accounting tool, as error classes the worker acts on
 * (docs/ledger/SPEC.md 8.5). Every message is plain words a shop owner can act on; the remote
 * code is kept for the log.
 */
import { cutText } from '@kitstak/contracts/cut-text';
import type { RemoteRef } from './types';

export type SyncErrorKind =
  'auth' | 'rate_limited' | 'stale' | 'refused' | 'network' | 'not_found' | 'setup' | 'duplicate';

export class SyncError extends Error {
  readonly kind: SyncErrorKind;
  readonly remoteCode: string | null;
  readonly retryAfterSeconds: number | null;
  /** Set when the main record was saved there and only a write that follows it failed. */
  landed: RemoteRef | null = null;
  constructor(
    kind: SyncErrorKind,
    message: string,
    options: { readonly remoteCode?: string | null; readonly retryAfterSeconds?: number | null } = {},
  ) {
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
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
};

/**
 * Whether a QuickBooks fault says a setup record clashes with one already there: an account number
 * another account uses (a business validation fault 6000, "Another account is already using this
 * number"), or a name already used (fault 6240, Duplicate Name Exists). Null for anything else.
 */
export function duplicateFault(code: string, message: string, detail: string): 'number' | 'name' | null {
  const text = `${message} ${detail}`.toLowerCase();
  if (text.includes('already using this number')) return 'number';
  if (
    code === '6240' ||
    text.includes('duplicate name') ||
    text.includes('already using this name') ||
    text.includes('name supplied already exists')
  )
    return 'name';
  return null;
}

/** A QuickBooks fault in plain words (codes from Intuit's error list). */
export function plainQboFault(
  code: string,
  message: string,
  detail: string,
  docDate?: string | null,
): string {
  const month = monthWords(docDate);
  const text = `${message} ${detail}`.toLowerCase();
  if (code === '6210' || text.includes('account period has closed') || text.includes('closing date'))
    return `QuickBooks says ${month ? `the ${month} books are` : 'that month is'} closed there. Ask your accountant to open it, or change the date in Ledger to an open month.`;
  if (code === '6140' || text.includes('duplicate document number'))
    return 'QuickBooks already has a record with this number. Rename the one in QuickBooks, or turn off "warn if duplicate number" there, then send it again.';
  if (text.includes('already using this number'))
    return "QuickBooks already has an account with this number. Match Ledger's account to it in Settings, Accounting, or change the number in QuickBooks.";
  if (
    code === '6240' ||
    text.includes('duplicate name') ||
    text.includes('already using this name') ||
    text.includes('name supplied already exists')
  )
    return 'QuickBooks already has a customer, vendor, employee, account or item with this name. Match it in Settings, Accounting, or rename one of them in QuickBooks, then send it again.';
  if (code === '610' || text.includes('object not found') || text.includes('deleted'))
    return 'The matching record was deleted in QuickBooks. Send it again to make a new one there, or keep QuickBooks as it is.';
  if (code === '2020' || text.includes('required param')) {
    const field = /required parameter (\w+)/i.exec(detail)?.[1];
    return `QuickBooks says a field it needs is missing${field ? ` (${field})` : ''}. Send it again, and if QuickBooks refuses it again, tell KitStak.`;
  }
  if (code === '2500' || text.includes('invalid reference id'))
    return 'Something this points to (an account, customer, vendor or item) is gone or inactive in QuickBooks. Check the matching on the Accounting tool page.';
  if (
    text.includes('select a customer') ||
    (text.includes('accounts receivable') && text.includes('customer'))
  )
    return 'QuickBooks needs a customer on every Accounts Receivable line. Add the customer to that line in Ledger and send it again.';
  if (text.includes('select a vendor') || (text.includes('accounts payable') && text.includes('vendor')))
    return 'QuickBooks needs a vendor on every Accounts Payable line. Add the vendor to that line in Ledger and send it again.';
  if (text.includes('account type') || text.includes('income account'))
    return 'QuickBooks refused the account picked for an item. Pick another account on the Accounting tool page, or switch how sales tax is sent there.';
  const shown = (detail || message || 'QuickBooks refused it.').replace(/\s+/g, ' ').trim();
  return `QuickBooks refused it: ${cutText(shown, 300)}`;
}
