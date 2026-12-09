/**
 * The provider neutral shapes of the accounting sync (docs/ledger/SPEC.md 8.1). A `SyncDoc` is built
 * from Ledger rows by `docs.ts`; each provider (`providers/qbo.ts` now, Xero later) maps it to its own
 * objects. Nothing outside `providers/*` knows a provider's field names.
 *
 * Amounts are whole cents in `bigint`. Accounts, customers, vendors, terms, items and tax rates are
 * Ledger ids; the worker resolves them to remote refs before a provider maps the document.
 */

export type ProviderId = 'qbo' | 'xero';

/** Every Ledger record that is sent, by the name the outbox and `sync_objects` use. */
export const DOC_TYPES = [
  'invoice',
  'credit_note',
  'payment',
  'refund',
  'credit_application',
  'deposit',
  'write_off',
  'bill',
  'vendor_credit',
  'bill_payment',
  'vendor_credit_application',
  'expense',
  'reimbursement',
  'reimbursement_payment',
  'transfer',
  'accrual',
  'accrual_reversal',
  'manual',
  'payroll',
] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** Records the worker makes in the remote company on the way (setup, not documents). */
export const SETUP_TYPES = [
  'account',
  'customer',
  'vendor',
  'term',
  'item',
  'account_item',
  'tax_item',
  'bad_debt_item',
  'clearing_item',
] as const;
export type SetupType = (typeof SETUP_TYPES)[number];

export type LocalType = DocType | SetupType;

export const isDocType = (value: string): value is DocType =>
  (DOC_TYPES as readonly string[]).includes(value);

/** Dependency order of the outbox (SPEC 8.5): documents by date first, then payments, then what links them. */
export function docRank(type: DocType): number {
  if (type === 'payment' || type === 'refund' || type === 'bill_payment' || type === 'reimbursement_payment')
    return 2;
  if (
    type === 'deposit' ||
    type === 'credit_application' ||
    type === 'vendor_credit_application' ||
    type === 'write_off'
  )
    return 3;
  return 1;
}

export interface DocRef {
  readonly localType: DocType;
  readonly localId: string;
}

/** How Ledger sends sales tax (SPEC 8.4). */
export type TaxMode = 'item_liability' | 'clearing_journal';
export const TAX_MODES: readonly TaxMode[] = ['item_liability', 'clearing_journal'];

interface DocBase {
  readonly localType: DocType;
  readonly localId: string;
  readonly date: string;
  /** What people call it: INV-1042, BP-1003, JE-2210. */
  readonly label: string;
  readonly memo: string | null;
  readonly voided: boolean;
}

export interface SaleLine {
  readonly itemId: string | null;
  readonly accountId: string;
  readonly description: string | null;
  readonly quantity: string | null;
  readonly unitPrice: string | null;
  readonly amountCents: bigint;
  readonly serviceDate: string | null;
}

export interface TaxLine {
  readonly taxRateId: string;
  readonly rateName: string;
  /** The rate's liability account. */
  readonly accountId: string;
  readonly amountCents: bigint;
}

export interface SaleDoc extends DocBase {
  readonly kind: 'sale';
  readonly localType: 'invoice' | 'credit_note';
  readonly number: string;
  readonly customerId: string;
  readonly dueDate: string | null;
  readonly termsId: string | null;
  readonly poNumber: string | null;
  readonly lines: readonly SaleLine[];
  readonly taxLines: readonly TaxLine[];
  readonly totalCents: bigint;
}

export interface Link {
  readonly target: DocRef;
  readonly amountCents: bigint;
}

/** A payment received, or the zero amount payment that applies a credit note to an invoice. */
export interface CustomerPaymentDoc extends DocBase {
  readonly kind: 'customer_payment';
  readonly localType: 'payment' | 'credit_application';
  readonly customerId: string;
  readonly amountCents: bigint;
  /** null: payments not deposited yet (Undeposited Funds). */
  readonly depositAccountId: string | null;
  readonly reference: string | null;
  readonly links: readonly Link[];
}

export interface WriteOffDoc extends DocBase {
  readonly kind: 'write_off';
  readonly localType: 'write_off';
  readonly customerId: string;
  readonly accountId: string;
  readonly amountCents: bigint;
  readonly invoice: DocRef;
}

export interface DepositDoc extends DocBase {
  readonly kind: 'deposit';
  readonly localType: 'deposit';
  readonly bankAccountId: string;
  readonly payments: readonly Link[];
  readonly fees: readonly { readonly accountId: string; readonly amountCents: bigint }[];
}

export interface CostLineDoc {
  readonly accountId: string;
  readonly amountCents: bigint;
  readonly description: string | null;
  readonly customerId: string | null;
}

export interface PurchaseDocBill extends DocBase {
  readonly kind: 'vendor_doc';
  readonly localType: 'bill' | 'vendor_credit';
  readonly vendorId: string;
  /** The vendor's own number (Ledger's when they gave none). */
  readonly number: string;
  readonly dueDate: string | null;
  readonly termsId: string | null;
  readonly lines: readonly CostLineDoc[];
  readonly totalCents: bigint;
}

export interface VendorPaymentDoc extends DocBase {
  readonly kind: 'vendor_payment';
  readonly localType: 'bill_payment' | 'vendor_credit_application';
  readonly vendorId: string;
  /** null for a vendor credit applied to a bill (zero amount). */
  readonly fromAccountId: string | null;
  readonly payType: 'check' | 'card';
  readonly amountCents: bigint;
  readonly reference: string | null;
  readonly links: readonly Link[];
}

export interface PurchaseDoc extends DocBase {
  readonly kind: 'purchase';
  readonly localType: 'expense';
  readonly fromAccountId: string;
  readonly payType: 'card' | 'cash';
  readonly payee: string | null;
  readonly lines: readonly CostLineDoc[];
  readonly totalCents: bigint;
}

export interface TransferDoc extends DocBase {
  readonly kind: 'transfer';
  readonly localType: 'transfer';
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly amountCents: bigint;
}

export interface JournalLineDoc {
  readonly accountId: string;
  readonly debitCents: bigint;
  readonly creditCents: bigint;
  readonly customerId: string | null;
  readonly vendorId: string | null;
  readonly memo: string | null;
}

export interface JournalDoc extends DocBase {
  readonly kind: 'journal';
  readonly lines: readonly JournalLineDoc[];
}

export type SyncDoc =
  | SaleDoc
  | CustomerPaymentDoc
  | WriteOffDoc
  | DepositDoc
  | PurchaseDocBill
  | VendorPaymentDoc
  | PurchaseDoc
  | TransferDoc
  | JournalDoc;

/* ------------------------------------------------------------------ remote side */

export interface Tokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** ISO times. */
  readonly accessExpiresAt: string;
  readonly refreshExpiresAt: string;
}

/** What the provider needs to talk to one company. Tokens are plain here, only in memory. */
export interface Connection {
  readonly realmId: string;
  readonly tokens: Tokens;
}

export interface RemoteRef {
  readonly remoteType: string;
  readonly remoteId: string;
  readonly syncToken: string | null;
  /** Other remote records made with it (the zero payment of a write off, the tax journal). */
  readonly extra: Readonly<
    Record<
      string,
      { readonly remoteType: string; readonly remoteId: string; readonly syncToken: string | null }
    >
  >;
  /** Hash of the fields Ledger owns, as the remote company now holds them. */
  readonly ownedHash: string;
}

export interface RemoteAccount {
  readonly id: string;
  readonly name: string;
  readonly number: string | null;
  readonly type: string;
  readonly subtype: string | null;
  readonly active: boolean;
}

export interface RemoteParty {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly active: boolean;
}

export interface RemoteTerm {
  readonly id: string;
  readonly name: string;
  readonly days: number | null;
}

/** A record made, changed or deleted in the remote company (webhook or change feed). */
export interface RemoteChange {
  readonly remoteType: string;
  readonly remoteId: string;
  readonly operation: 'Create' | 'Update' | 'Delete' | 'Void' | 'Merge' | 'Emailed';
  readonly changedAt: string | null;
  /** The whole record when the feed carries it (change data capture does; a webhook does not). */
  readonly entity: Record<string, unknown> | null;
}

/** Net movement per remote account in a period, debits positive, in cents. */
export interface RemoteTrialBalance {
  readonly from: string;
  readonly to: string;
  readonly accounts: readonly { readonly id: string; readonly name: string; readonly netCents: bigint }[];
}

/** A remote document turned into what Ledger needs to make its own copy ("Bring into Ledger"). */
export interface RemoteDocSummary {
  readonly remoteType: string;
  readonly remoteId: string;
  readonly syncToken: string | null;
  readonly kind: 'invoice' | 'bill' | 'payment' | 'expense' | 'other';
  readonly label: string;
  readonly date: string | null;
  readonly amountCents: bigint | null;
  readonly partyRemoteId: string | null;
  readonly partyName: string | null;
}
