/**
 * What a reader without `ap:read` sees where the books meet bills, vendors and payments out (docs/ledger/SPEC.md
 * 3.3). `money:read` opens the reports, so every amount and total stays. The document behind an amount does not:
 * its number, the vendor or store, the memo and the link are left out. Every built in role that has one right
 * has the other, so only a custom role is read this way.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { scoped } from '@/server/db/scope';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import { ledgerAccessFor, mayLedger } from './access';
import type { DomainContext } from './_shared';

/** The words for a payables record whose number and vendor are left out. */
const PLAIN_WORDS: Readonly<Record<string, string>> = {
  bill: 'Bill',
  vendor_credit: 'Vendor credit',
  bill_payment: 'Bill payment',
  expense: 'Expense',
  reimbursement: 'Reimbursement',
  reimbursement_payment: 'Reimbursement paid',
};

/** The name shown in place of a vendor's. */
export const HIDDEN_VENDOR = 'A vendor';

export const seesPayables = scoped(async function seesPayables(ctx: DomainContext): Promise<boolean> {
  return mayLedger(ctx, await ledgerAccessFor(ctx), 'ap:read');
});

/** Recurring bills are also open to people who enter bills, as on their own page. */
export const seesRecurringBills = scoped(async function seesRecurringBills(
  ctx: DomainContext,
): Promise<boolean> {
  const access: LedgerAccess = await ledgerAccessFor(ctx);
  return mayLedger(ctx, access, 'ap:read', 'bill:enter');
});

/** True for a journal source or matched record that is a bill, an expense or a payment out. */
export const isPayable = (type: string): boolean => Object.hasOwn(PLAIN_WORDS, type);

/** `label`, or the plain word for the record when this reader does not see payables. */
export const payableLabel = (sees: boolean, type: string, label: string): string =>
  sees ? label : (PLAIN_WORDS[type] ?? label);

/** Accounting tool records about vendors, bills, expenses and payments out, by their type in Ledger. */
export const isPayableSync = (localType: SQL): SQL =>
  sql`${localType} in ('vendor', 'bill', 'vendor_credit', 'vendor_credit_application', 'bill_payment', 'expense', 'reimbursement', 'reimbursement_payment')`;

/** The activity rows about bills, vendors, expenses and payments out, in and from the accounting tool. */
export const PAYABLE_ACTIVITY = sql`(a.entity_type in ('bill', 'vendor_credit', 'vendor_credit_application', 'bill_payment', 'recurring_bill', 'vendor', 'expense', 'reimbursement', 'reimbursement_payment')
  or (a.entity_type = 'remote' and coalesce(a.after->>'remoteType', '') not in ('Invoice', 'Payment')))`;
