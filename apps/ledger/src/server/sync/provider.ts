/**
 * The provider interface (docs/ledger/SPEC.md 8.1). The worker (`domain/sync-worker.ts`) only talks
 * through it; `providers/qbo.ts` implements it for QuickBooks Online and Xero will implement it later.
 *
 * `needsOf(doc)` is provider neutral: what must exist in the remote company before a document can be
 * sent (accounts, customers, vendors, terms, items, linked documents). The worker makes each one that
 * is missing and hands the provider a `RemoteIds` resolver.
 */
import type { QboRefs } from './providers/qbo-map';
import type {
  Connection,
  DocRef,
  DocType,
  RemoteAccount,
  RemoteChange,
  RemoteParty,
  RemoteRef,
  RemoteTerm,
  RemoteTrialBalance,
  SaleLine,
  SyncDoc,
  Tokens,
} from './types';

/** Remote ids for Ledger ids, resolved by the worker. */
export type RemoteIds = QboRefs;

export interface PushRequest {
  readonly doc: SyncDoc;
  readonly ids: RemoteIds;
  /** The record already in the remote company: always an update, never a second create. */
  readonly existing: RemoteRef | null;
  /** Request id per part of the push ("main", "apply", "tax"): the same on a retry. */
  readonly requestId: (part: string) => string;
}

export interface AccountingProvider {
  readonly id: 'qbo' | 'xero';
  readonly label: string;
  authorizeUrl(state: string): string;
  exchangeCode(code: string, realmId: string): Promise<Tokens>;
  refresh(conn: Connection): Promise<Tokens>;
  revoke(conn: Connection): Promise<void>;
  companyName(conn: Connection): Promise<string>;
  listAccounts(conn: Connection): Promise<RemoteAccount[]>;
  listCustomers(conn: Connection, query?: string): Promise<RemoteParty[]>;
  listVendors(conn: Connection, query?: string): Promise<RemoteParty[]>;
  listTerms(conn: Connection): Promise<RemoteTerm[]>;
  createAccount(
    conn: Connection,
    spec: { readonly name: string; readonly number: string; readonly type: string; readonly subtype: string },
    requestId: string,
  ): Promise<string>;
  createParty(
    conn: Connection,
    kind: 'customer' | 'vendor',
    spec: { readonly displayName: string; readonly email: string | null; readonly tracks1099?: boolean },
    requestId: string,
  ): Promise<string>;
  createTerm(
    conn: Connection,
    spec: { readonly name: string; readonly days: number },
    requestId: string,
  ): Promise<string>;
  /** Finds the item by name or makes it (a service item posting to `accountId`). */
  ensureItem(
    conn: Connection,
    spec: { readonly name: string; readonly accountId: string },
    requestId: string,
  ): Promise<string>;
  push(conn: Connection, request: PushRequest): Promise<RemoteRef>;
  voidDoc(
    conn: Connection,
    localType: DocType,
    remote: RemoteRef,
    requestId: (part: string) => string,
  ): Promise<RemoteRef>;
  read(conn: Connection, remoteType: string, remoteId: string): Promise<Record<string, unknown> | null>;
  fetchChanges(conn: Connection, since: string, types: readonly string[]): Promise<RemoteChange[]>;
  trialBalance(
    conn: Connection,
    from: string,
    to: string,
    options: { readonly fiscalYearStartMonth: number },
  ): Promise<RemoteTrialBalance>;
  /** Remote id of an invoice or bill by its number (opening documents already in QuickBooks). */
  findByNumber(
    conn: Connection,
    kind: 'invoice' | 'bill',
    number: string,
  ): Promise<{ readonly id: string; readonly syncToken: string | null; readonly hash: string } | null>;
  ownedHashOf(remoteType: string, entity: Record<string, unknown>): string;
  summarize(
    remoteType: string,
    entity: Record<string, unknown>,
  ): {
    label: string;
    date: string | null;
    amountCents: bigint | null;
    partyId: string | null;
    partyName: string | null;
  };
  /** The remote type a Ledger document is sent as (Invoice, Bill, JournalEntry). */
  remoteTypeOf(doc: SyncDoc): string;
  /** Remote types that can be brought into Ledger ("Made in QuickBooks"). */
  readonly bringInTypes: readonly string[];
  /** Remote types the change feed watches. */
  readonly watchedTypes: readonly string[];
  /** How many days back the change feed answers (QuickBooks: 30). */
  readonly changeFeedDays: number;
}

export type SaleItemNeed =
  | { readonly kind: 'item'; readonly itemId: string; readonly accountId: string }
  | { readonly kind: 'account_item'; readonly accountId: string };

export interface DocNeeds {
  readonly accounts: ReadonlySet<string>;
  readonly customers: ReadonlySet<string>;
  readonly vendors: ReadonlySet<string>;
  readonly terms: ReadonlySet<string>;
  readonly saleItems: readonly SaleItemNeed[];
  readonly taxRates: ReadonlySet<string>;
  readonly badDebtAccounts: ReadonlySet<string>;
  readonly links: readonly DocRef[];
  readonly usesTax: boolean;
  readonly needsDefaultBank: boolean;
}

/** A sale line goes on the Ledger item when the item posts to the line's account, else on the account's own item. */
export function saleItemNeed(line: SaleLine, itemAccounts: ReadonlyMap<string, string>): SaleItemNeed {
  if (line.itemId && itemAccounts.get(line.itemId) === line.accountId)
    return { kind: 'item', itemId: line.itemId, accountId: line.accountId };
  return { kind: 'account_item', accountId: line.accountId };
}

export function needsOf(doc: SyncDoc, itemAccounts: ReadonlyMap<string, string>): DocNeeds {
  const accounts = new Set<string>();
  const customers = new Set<string>();
  const vendors = new Set<string>();
  const terms = new Set<string>();
  const taxRates = new Set<string>();
  const badDebt = new Set<string>();
  const saleItems: SaleItemNeed[] = [];
  const links: DocRef[] = [];
  let usesTax = false;
  let needsDefaultBank = false;
  switch (doc.kind) {
    case 'sale':
      customers.add(doc.customerId);
      if (doc.termsId) terms.add(doc.termsId);
      for (const line of doc.lines) {
        accounts.add(line.accountId);
        saleItems.push(saleItemNeed(line, itemAccounts));
      }
      for (const tax of doc.taxLines) {
        accounts.add(tax.accountId);
        taxRates.add(tax.taxRateId);
        usesTax = true;
      }
      break;
    case 'customer_payment':
      customers.add(doc.customerId);
      if (doc.depositAccountId) accounts.add(doc.depositAccountId);
      for (const link of doc.links) links.push(link.target);
      break;
    case 'write_off':
      customers.add(doc.customerId);
      accounts.add(doc.accountId);
      badDebt.add(doc.accountId);
      links.push(doc.invoice);
      break;
    case 'deposit':
      accounts.add(doc.bankAccountId);
      for (const fee of doc.fees) accounts.add(fee.accountId);
      for (const link of doc.payments) links.push(link.target);
      break;
    case 'vendor_doc':
      vendors.add(doc.vendorId);
      if (doc.termsId) terms.add(doc.termsId);
      for (const line of doc.lines) {
        accounts.add(line.accountId);
        if (line.customerId) customers.add(line.customerId);
      }
      break;
    case 'vendor_payment':
      vendors.add(doc.vendorId);
      if (doc.fromAccountId) accounts.add(doc.fromAccountId);
      else needsDefaultBank = true;
      for (const link of doc.links) links.push(link.target);
      break;
    case 'purchase':
      accounts.add(doc.fromAccountId);
      for (const line of doc.lines) {
        accounts.add(line.accountId);
        if (line.customerId) customers.add(line.customerId);
      }
      break;
    case 'transfer':
      accounts.add(doc.fromAccountId);
      accounts.add(doc.toAccountId);
      break;
    case 'journal':
      for (const line of doc.lines) {
        accounts.add(line.accountId);
        if (line.customerId) customers.add(line.customerId);
        if (line.vendorId) vendors.add(line.vendorId);
      }
      break;
  }
  return {
    accounts,
    customers,
    vendors,
    terms,
    saleItems,
    taxRates,
    badDebtAccounts: badDebt,
    links,
    usesTax,
    needsDefaultBank,
  };
}
