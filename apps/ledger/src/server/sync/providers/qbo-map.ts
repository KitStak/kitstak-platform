/**
 * Ledger to QuickBooks Online, pure (docs/ledger/SPEC.md 8.3, 8.4). Only this folder knows
 * QuickBooks' field names. Three jobs:
 *   1. `qboWrites(doc, refs)`: the QuickBooks objects for one `SyncDoc` (a main object and the ones
 *      that follow it, like the zero amount Payment that applies a write off's CreditMemo).
 *   2. `qboEffects(entity, body, lookup)`: what a QuickBooks object does to each QuickBooks account
 *      (debits positive). The sync tests prove every document type lands the same amount per account
 *      as its Ledger journal entry, and the test company works out its trial balance with it.
 *   3. `ownedFields` / `ownedHash`: the fields Ledger owns, read the same way from what Ledger sends
 *      and from what QuickBooks holds, so a change made in QuickBooks is seen as a conflict.
 *
 * Sales tax (8.4): every line goes non taxable (`TaxCodeRef NON`, `GlobalTaxCalculation
 * NotApplicable`) and tax goes as its own line per rate. `item_liability`: on an item "Sales tax:
 * <rate>" whose account is the rate's liability account. `clearing_journal`: on an item "Sales tax
 * clearing" (an income account) plus one JournalEntry per document moving it to the liabilities.
 * Both keep QuickBooks totals equal to Ledger's.
 *
 * A refund goes as a JournalEntry (Dr Accounts Receivable for the customer, Cr the bank), as the
 * 8.3 table says, because a RefundReceipt would run it through an item and an income account.
 */
import { hashOf } from '../rules';
import { mulQuantityPrice, toScaled } from '@/lib/money';
import type { DocRef, SaleLine, SyncDoc, TaxMode } from '../types';

export type QboEntity =
  | 'Invoice'
  | 'CreditMemo'
  | 'Payment'
  | 'Deposit'
  | 'Bill'
  | 'VendorCredit'
  | 'BillPayment'
  | 'Purchase'
  | 'Transfer'
  | 'JournalEntry';

export type QboBody = Record<string, unknown>;

/**
 * Fields QuickBooks requires on every update of each object, per Intuit's Accounting API reference
 * ("required for update"). A full update must carry them all; some are refused even on a sparse
 * update (a Deposit without DepositToAccountRef is fault 2020, seen on a live sandbox), so a sparse
 * edit carries them too, copied from the record as read.
 */
export const QBO_UPDATE_REQUIRED: Readonly<Record<QboEntity, readonly string[]>> = {
  Invoice: ['CustomerRef', 'Line'],
  CreditMemo: ['CustomerRef', 'Line'],
  Payment: ['CustomerRef', 'TotalAmt'],
  Deposit: ['DepositToAccountRef', 'Line'],
  Bill: ['VendorRef', 'Line'],
  VendorCredit: ['VendorRef', 'Line'],
  BillPayment: ['VendorRef', 'PayType', 'TotalAmt', 'Line'],
  Purchase: ['AccountRef', 'PaymentType', 'Line'],
  Transfer: ['FromAccountRef', 'ToAccountRef', 'Amount'],
  JournalEntry: ['Line'],
};

/** The pay type's own block a BillPayment needs with PayType. */
const PAY_TYPE_BLOCK: Readonly<Record<string, string>> = {
  Check: 'CheckPayment',
  CreditCard: 'CreditCardPayment',
};

/** The required update fields `body` lacks (BillPayment also needs the block its PayType names). */
export function missingForUpdate(entity: QboEntity, body: QboBody): string[] {
  const missing = QBO_UPDATE_REQUIRED[entity].filter(
    (field) => body[field] === undefined || body[field] === null,
  );
  const block = entity === 'BillPayment' ? PAY_TYPE_BLOCK[String(body.PayType ?? '')] : undefined;
  if (block && (body[block] === undefined || body[block] === null)) missing.push(block);
  return missing;
}

/** The required update fields copied from a record as QuickBooks holds it, for a sparse edit. */
export function updateCarry(entity: QboEntity, row: QboBody): QboBody {
  const block = entity === 'BillPayment' ? PAY_TYPE_BLOCK[String(row.PayType ?? '')] : undefined;
  const fields = block ? [...QBO_UPDATE_REQUIRED[entity], block] : QBO_UPDATE_REQUIRED[entity];
  return Object.fromEntries(
    fields
      .filter((field) => row[field] !== undefined && row[field] !== null)
      .map((field) => [field, row[field]]),
  );
}

export interface QboLinked {
  readonly id: string;
  /** QuickBooks TxnType: Invoice, CreditMemo, Payment, Bill, VendorCredit. */
  readonly type: string;
}

/** Remote ids the worker resolved (and made where missing) before mapping. */
export interface QboRefs {
  account(ledgerAccountId: string): string;
  customer(ledgerCustomerId: string): string;
  vendor(ledgerVendorId: string): string;
  term(ledgerTermsId: string): string | null;
  saleItem(line: SaleLine): string;
  taxItem(taxRateId: string): string;
  badDebtItem(ledgerAccountId: string): string;
  link(ref: DocRef): QboLinked;
  readonly undepositedAccount: string;
  /** For a zero amount BillPayment (a vendor credit applied to a bill), which still names a bank account. */
  readonly defaultBankAccount: string;
  readonly taxMode: TaxMode;
  /** clearing_journal only. */
  readonly clearingItem: string | null;
  readonly clearingAccount: string | null;
}

export interface QboWrite {
  readonly key: string;
  readonly entity: QboEntity;
  readonly body: QboBody;
}

export interface QboWritePlan {
  readonly main: QboWrite;
  /** Built once the main object has its id. */
  readonly followups: readonly {
    readonly key: string;
    readonly entity: QboEntity;
    readonly build: (mainId: string) => QboBody | null;
  }[];
  /** QuickBooks can void these; the rest are deleted when the Ledger record is void. */
  readonly voidable: boolean;
}

export const centsToAmount = (cents: bigint): number => Number(cents) / 100;
export const amountToCents = (amount: unknown): bigint => {
  if (typeof amount === 'number') return Number.isFinite(amount) ? toScaled(amount, 2) : BigInt(0);
  if (typeof amount !== 'string') return BigInt(0);
  const text = amount.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return toScaled(text, 2);
  const numeric = Number(text);
  return Number.isFinite(numeric) ? toScaled(numeric, 2) : BigInt(0);
};
const ZERO = BigInt(0);
const ref = (value: string) => ({ value });
const DOC_NUMBER_MAX = 21;
const docNumber = (text: string | null | undefined): string | undefined =>
  text ? text.slice(0, DOC_NUMBER_MAX) : undefined;
const note = (...parts: (string | null | undefined)[]): string | undefined => {
  const text = parts.filter((part) => part && part.trim() !== '').join(' | ');
  return text ? text.slice(0, 4000) : undefined;
};

/** A line whose quantity times price is not its amount (WMS lines) goes as 1 at the amount. */
export function saleQuantity(line: SaleLine): {
  readonly qty: number;
  readonly unitPrice: number;
  readonly extra: string | null;
} {
  if (line.quantity && line.unitPrice) {
    const qty = Number(line.quantity);
    const price = Number(line.unitPrice);
    if (
      Number.isFinite(qty) &&
      Number.isFinite(price) &&
      mulQuantityPrice(qty, price) === line.amountCents &&
      qty !== 0
    )
      return { qty, unitPrice: price, extra: null };
    return {
      qty: 1,
      unitPrice: centsToAmount(line.amountCents),
      extra: `${line.quantity} x $${Number(line.unitPrice).toFixed(4)}`,
    };
  }
  return { qty: 1, unitPrice: centsToAmount(line.amountCents), extra: null };
}

function saleLines(doc: Extract<SyncDoc, { kind: 'sale' }>, refs: QboRefs): QboBody[] {
  const lines: QboBody[] = doc.lines
    .filter((line) => line.amountCents !== ZERO)
    .map((line) => {
      const q = saleQuantity(line);
      return {
        DetailType: 'SalesItemLineDetail',
        Amount: centsToAmount(line.amountCents),
        Description: note(line.description, q.extra)?.slice(0, 4000),
        SalesItemLineDetail: {
          ItemRef: ref(refs.saleItem(line)),
          Qty: q.qty,
          UnitPrice: q.unitPrice,
          TaxCodeRef: ref('NON'),
          ...(line.serviceDate ? { ServiceDate: line.serviceDate } : {}),
        },
      };
    });
  for (const tax of doc.taxLines) {
    if (tax.amountCents === ZERO) continue;
    const item = refs.taxMode === 'clearing_journal' ? refs.clearingItem : refs.taxItem(tax.taxRateId);
    if (!item) throw new Error('The sales tax clearing item is not set up in QuickBooks yet.');
    lines.push({
      DetailType: 'SalesItemLineDetail',
      Amount: centsToAmount(tax.amountCents),
      Description: `Sales tax: ${tax.rateName}`,
      SalesItemLineDetail: {
        ItemRef: ref(item),
        Qty: 1,
        UnitPrice: centsToAmount(tax.amountCents),
        TaxCodeRef: ref('NON'),
      },
    });
  }
  return lines;
}

/** clearing_journal: one entry per document moving tax from the clearing account to each rate's liability. */
function taxClearingJournal(doc: Extract<SyncDoc, { kind: 'sale' }>, refs: QboRefs): QboBody | null {
  if (refs.taxMode !== 'clearing_journal' || !refs.clearingAccount) return null;
  const taxes = doc.taxLines.filter((tax) => tax.amountCents !== ZERO);
  if (taxes.length === 0) return null;
  const credit = doc.localType === 'credit_note';
  const total = taxes.reduce((sum, tax) => sum + tax.amountCents, ZERO);
  const lines: QboBody[] = [
    {
      DetailType: 'JournalEntryLineDetail',
      Amount: centsToAmount(total),
      Description: `Sales tax on ${doc.label}`,
      JournalEntryLineDetail: {
        PostingType: credit ? 'Credit' : 'Debit',
        AccountRef: ref(refs.clearingAccount),
      },
    },
    ...taxes.map((tax) => ({
      DetailType: 'JournalEntryLineDetail',
      Amount: centsToAmount(tax.amountCents),
      Description: `Sales tax: ${tax.rateName}`,
      JournalEntryLineDetail: {
        PostingType: credit ? 'Debit' : 'Credit',
        AccountRef: ref(refs.account(tax.accountId)),
      },
    })),
  ];
  return {
    TxnDate: doc.date,
    DocNumber: docNumber(`${doc.label}T`),
    PrivateNote: `Sales tax of ${doc.label}, sent by KitStak Ledger`,
    Line: lines,
  };
}

const linkLine = (refs: QboRefs, target: DocRef, cents: bigint) => {
  const linked = refs.link(target);
  return { Amount: centsToAmount(cents), LinkedTxn: [{ TxnId: linked.id, TxnType: linked.type }] };
};

export function qboWrites(doc: SyncDoc, refs: QboRefs): QboWritePlan {
  switch (doc.kind) {
    case 'sale': {
      const entity: QboEntity = doc.localType === 'invoice' ? 'Invoice' : 'CreditMemo';
      const body: QboBody = {
        DocNumber: docNumber(doc.number),
        TxnDate: doc.date,
        ...(doc.localType === 'invoice' && doc.dueDate ? { DueDate: doc.dueDate } : {}),
        CustomerRef: ref(refs.customer(doc.customerId)),
        ...(doc.termsId && doc.localType === 'invoice' && refs.term(doc.termsId)
          ? { SalesTermRef: ref(refs.term(doc.termsId)!) }
          : {}),
        GlobalTaxCalculation: 'NotApplicable',
        PrivateNote: note(doc.memo, doc.poNumber ? `PO ${doc.poNumber}` : null, 'Sent by KitStak Ledger'),
        Line: saleLines(doc, refs),
      };
      return {
        main: { key: 'main', entity, body },
        followups: [{ key: 'tax', entity: 'JournalEntry', build: () => taxClearingJournal(doc, refs) }],
        voidable: entity === 'Invoice',
      };
    }
    case 'customer_payment': {
      if (doc.localType === 'credit_application') {
        return {
          main: {
            key: 'main',
            entity: 'Payment',
            body: {
              TxnDate: doc.date,
              CustomerRef: ref(refs.customer(doc.customerId)),
              TotalAmt: 0,
              PrivateNote: note(doc.memo, `Credit applied, ${doc.label}, sent by KitStak Ledger`),
              Line: doc.links.map((link) => linkLine(refs, link.target, link.amountCents)),
            },
          },
          followups: [],
          voidable: false,
        };
      }
      return {
        main: {
          key: 'main',
          entity: 'Payment',
          body: {
            TxnDate: doc.date,
            CustomerRef: ref(refs.customer(doc.customerId)),
            TotalAmt: centsToAmount(doc.amountCents),
            PaymentRefNum: docNumber(doc.reference ?? doc.label),
            DepositToAccountRef: ref(
              doc.depositAccountId ? refs.account(doc.depositAccountId) : refs.undepositedAccount,
            ),
            PrivateNote: note(doc.memo, `${doc.label}, sent by KitStak Ledger`),
            Line: doc.links
              .filter((link) => link.amountCents !== ZERO)
              .map((link) => linkLine(refs, link.target, link.amountCents)),
          },
        },
        followups: [],
        voidable: true,
      };
    }
    case 'write_off': {
      const invoice = refs.link(doc.invoice);
      return {
        main: {
          key: 'main',
          entity: 'CreditMemo',
          body: {
            TxnDate: doc.date,
            DocNumber: docNumber(doc.label),
            CustomerRef: ref(refs.customer(doc.customerId)),
            GlobalTaxCalculation: 'NotApplicable',
            PrivateNote: note(doc.memo, `Write off, sent by KitStak Ledger`),
            Line: [
              {
                DetailType: 'SalesItemLineDetail',
                Amount: centsToAmount(doc.amountCents),
                Description: 'Bad debt',
                SalesItemLineDetail: {
                  ItemRef: ref(refs.badDebtItem(doc.accountId)),
                  Qty: 1,
                  UnitPrice: centsToAmount(doc.amountCents),
                  TaxCodeRef: ref('NON'),
                },
              },
            ],
          },
        },
        followups: [
          {
            key: 'apply',
            entity: 'Payment',
            build: (creditMemoId) => ({
              TxnDate: doc.date,
              CustomerRef: ref(refs.customer(doc.customerId)),
              TotalAmt: 0,
              PrivateNote: `Applies write off ${doc.label}, sent by KitStak Ledger`,
              Line: [
                {
                  Amount: centsToAmount(doc.amountCents),
                  LinkedTxn: [{ TxnId: invoice.id, TxnType: invoice.type }],
                },
                {
                  Amount: centsToAmount(doc.amountCents),
                  LinkedTxn: [{ TxnId: creditMemoId, TxnType: 'CreditMemo' }],
                },
              ],
            }),
          },
        ],
        voidable: false,
      };
    }
    case 'deposit':
      return {
        main: {
          key: 'main',
          entity: 'Deposit',
          body: {
            TxnDate: doc.date,
            DepositToAccountRef: ref(refs.account(doc.bankAccountId)),
            PrivateNote: note(doc.memo, `${doc.label}, sent by KitStak Ledger`),
            Line: [
              ...doc.payments.map((link) => {
                const linked = refs.link(link.target);
                return {
                  Amount: centsToAmount(link.amountCents),
                  LinkedTxn: [{ TxnId: linked.id, TxnType: linked.type, TxnLineId: '0' }],
                };
              }),
              ...doc.fees
                .filter((fee) => fee.amountCents !== ZERO)
                .map((fee) => ({
                  Amount: -centsToAmount(fee.amountCents),
                  DetailType: 'DepositLineDetail',
                  Description: 'Fee',
                  DepositLineDetail: { AccountRef: ref(refs.account(fee.accountId)) },
                })),
            ],
          },
        },
        followups: [],
        voidable: false,
      };
    case 'vendor_doc': {
      const entity: QboEntity = doc.localType === 'bill' ? 'Bill' : 'VendorCredit';
      return {
        main: {
          key: 'main',
          entity,
          body: {
            DocNumber: docNumber(doc.number),
            TxnDate: doc.date,
            ...(entity === 'Bill' && doc.dueDate ? { DueDate: doc.dueDate } : {}),
            ...(entity === 'Bill' && doc.termsId && refs.term(doc.termsId)
              ? { SalesTermRef: ref(refs.term(doc.termsId)!) }
              : {}),
            VendorRef: ref(refs.vendor(doc.vendorId)),
            PrivateNote: note(doc.memo, `${doc.label}, sent by KitStak Ledger`),
            Line: doc.lines
              .filter((line) => line.amountCents !== ZERO)
              .map((line) => ({
                DetailType: 'AccountBasedExpenseLineDetail',
                Amount: centsToAmount(line.amountCents),
                Description: line.description?.slice(0, 4000),
                AccountBasedExpenseLineDetail: {
                  AccountRef: ref(refs.account(line.accountId)),
                  BillableStatus: 'NotBillable',
                  ...(line.customerId ? { CustomerRef: ref(refs.customer(line.customerId)) } : {}),
                },
              })),
          },
        },
        followups: [],
        voidable: false,
      };
    }
    case 'vendor_payment': {
      const card = doc.payType === 'card';
      const bank = doc.fromAccountId ? refs.account(doc.fromAccountId) : refs.defaultBankAccount;
      return {
        main: {
          key: 'main',
          entity: 'BillPayment',
          body: {
            TxnDate: doc.date,
            VendorRef: ref(refs.vendor(doc.vendorId)),
            TotalAmt: centsToAmount(doc.amountCents),
            DocNumber: docNumber(doc.reference ?? doc.label),
            PayType: card ? 'CreditCard' : 'Check',
            ...(card
              ? { CreditCardPayment: { CCAccountRef: ref(bank) } }
              : { CheckPayment: { BankAccountRef: ref(bank), PrintStatus: 'NotSet' } }),
            PrivateNote: note(doc.memo, `${doc.label}, sent by KitStak Ledger`),
            Line: doc.links
              .filter((link) => link.amountCents !== ZERO)
              .map((link) => linkLine(refs, link.target, link.amountCents)),
          },
        },
        followups: [],
        voidable: doc.localType === 'bill_payment',
      };
    }
    case 'purchase':
      return {
        main: {
          key: 'main',
          entity: 'Purchase',
          body: {
            TxnDate: doc.date,
            DocNumber: docNumber(doc.label),
            PaymentType: doc.payType === 'card' ? 'CreditCard' : 'Cash',
            AccountRef: ref(refs.account(doc.fromAccountId)),
            PrivateNote: note(doc.payee, doc.memo, 'Sent by KitStak Ledger'),
            Line: doc.lines
              .filter((line) => line.amountCents !== ZERO)
              .map((line) => ({
                DetailType: 'AccountBasedExpenseLineDetail',
                Amount: centsToAmount(line.amountCents),
                Description: line.description?.slice(0, 4000),
                AccountBasedExpenseLineDetail: {
                  AccountRef: ref(refs.account(line.accountId)),
                  BillableStatus: 'NotBillable',
                  ...(line.customerId ? { CustomerRef: ref(refs.customer(line.customerId)) } : {}),
                },
              })),
          },
        },
        followups: [],
        voidable: false,
      };
    case 'transfer':
      return {
        main: {
          key: 'main',
          entity: 'Transfer',
          body: {
            TxnDate: doc.date,
            FromAccountRef: ref(refs.account(doc.fromAccountId)),
            ToAccountRef: ref(refs.account(doc.toAccountId)),
            Amount: centsToAmount(doc.amountCents),
            PrivateNote: note(doc.memo, 'Sent by KitStak Ledger'),
          },
        },
        followups: [],
        voidable: false,
      };
    case 'journal':
      return {
        main: {
          key: 'main',
          entity: 'JournalEntry',
          body: {
            TxnDate: doc.date,
            DocNumber: docNumber(doc.label),
            PrivateNote: note(doc.memo, 'Sent by KitStak Ledger'),
            Line: doc.lines.map((line) => {
              const debit = line.debitCents > ZERO;
              const entity = line.customerId
                ? { Type: 'Customer', EntityRef: ref(refs.customer(line.customerId)) }
                : line.vendorId
                  ? { Type: 'Vendor', EntityRef: ref(refs.vendor(line.vendorId)) }
                  : null;
              return {
                DetailType: 'JournalEntryLineDetail',
                Amount: centsToAmount(debit ? line.debitCents : line.creditCents),
                Description: line.memo?.slice(0, 4000),
                JournalEntryLineDetail: {
                  PostingType: debit ? 'Debit' : 'Credit',
                  AccountRef: ref(refs.account(line.accountId)),
                  ...(entity ? { Entity: entity } : {}),
                },
              };
            }),
          },
        },
        followups: [],
        voidable: false,
      };
  }
}

/* ------------------------------------------------------------------ effects per account */

export interface EffectLookup {
  /** The account an item posts to. */
  itemAccount(itemId: string): string;
  readonly arAccount: string;
  readonly apAccount: string;
  readonly undepositedAccount: string;
}

type Lines = readonly Record<string, unknown>[];
const linesOf = (body: QboBody): Lines => (Array.isArray(body.Line) ? (body.Line as Lines) : []);
const refValue = (value: unknown): string => String((value as { value?: unknown } | undefined)?.value ?? '');
const detail = (line: Record<string, unknown>, name: string): Record<string, unknown> =>
  (line[name] as Record<string, unknown> | undefined) ?? {};

/** What one QuickBooks object does to each QuickBooks account, debits positive, in cents. */
export function qboEffects(
  entity: QboEntity | string,
  body: QboBody,
  lookup: EffectLookup,
): Map<string, bigint> {
  const out = new Map<string, bigint>();
  const add = (account: string, cents: bigint) => {
    if (cents === ZERO) return;
    out.set(account, (out.get(account) ?? ZERO) + cents);
  };
  const lines = linesOf(body);
  const sumItems = (sign: bigint) => {
    let total = ZERO;
    for (const line of lines) {
      if (line.DetailType !== 'SalesItemLineDetail') continue;
      const cents = amountToCents(line.Amount);
      total += cents;
      add(lookup.itemAccount(refValue(detail(line, 'SalesItemLineDetail').ItemRef)), -sign * cents);
    }
    return total;
  };
  const costLines = (sign: bigint) => {
    let total = ZERO;
    for (const line of lines) {
      if (line.DetailType !== 'AccountBasedExpenseLineDetail') continue;
      const cents = amountToCents(line.Amount);
      total += cents;
      add(refValue(detail(line, 'AccountBasedExpenseLineDetail').AccountRef), sign * cents);
    }
    return total;
  };
  switch (entity) {
    case 'Invoice':
      add(lookup.arAccount, sumItems(BigInt(1)));
      break;
    case 'CreditMemo':
      add(lookup.arAccount, -sumItems(BigInt(-1)));
      break;
    case 'Payment': {
      const total = amountToCents(body.TotalAmt);
      add(body.DepositToAccountRef ? refValue(body.DepositToAccountRef) : lookup.undepositedAccount, total);
      add(lookup.arAccount, -total);
      break;
    }
    case 'Deposit': {
      let total = ZERO;
      for (const line of lines) {
        const cents = amountToCents(line.Amount);
        total += cents;
        if (Array.isArray(line.LinkedTxn) && line.LinkedTxn.length > 0)
          add(lookup.undepositedAccount, -cents);
        else add(refValue(detail(line, 'DepositLineDetail').AccountRef), -cents);
      }
      add(refValue(body.DepositToAccountRef), total);
      break;
    }
    case 'Bill':
      add(lookup.apAccount, -costLines(BigInt(1)));
      break;
    case 'VendorCredit':
      add(lookup.apAccount, costLines(BigInt(-1)));
      break;
    case 'BillPayment': {
      const total = amountToCents(body.TotalAmt);
      const from =
        body.PayType === 'CreditCard'
          ? refValue(detail(body, 'CreditCardPayment').CCAccountRef)
          : refValue(detail(body, 'CheckPayment').BankAccountRef);
      add(lookup.apAccount, total);
      add(from, -total);
      break;
    }
    case 'Purchase':
      add(refValue(body.AccountRef), -costLines(BigInt(1)));
      break;
    case 'Transfer': {
      const cents = amountToCents(body.Amount);
      add(refValue(body.ToAccountRef), cents);
      add(refValue(body.FromAccountRef), -cents);
      break;
    }
    case 'JournalEntry':
      for (const line of lines) {
        const d = detail(line, 'JournalEntryLineDetail');
        const cents = amountToCents(line.Amount);
        add(refValue(d.AccountRef), d.PostingType === 'Debit' ? cents : -cents);
      }
      break;
    default:
      break;
  }
  return out;
}

/* ------------------------------------------------------------------ fields Ledger owns */

export function ownedFields(entity: string, body: QboBody): Record<string, unknown> {
  const lines = linesOf(body)
    .filter((line) => line.DetailType !== 'SubTotalLineDetail' && line.DetailType !== 'DiscountLineDetail')
    .map((line) => {
      const linked = Array.isArray(line.LinkedTxn)
        ? (line.LinkedTxn as Record<string, unknown>[])
            .map((txn) => `${String(txn.TxnType)}#${String(txn.TxnId)}`)
            .join('+')
        : '';
      const sales = detail(line, 'SalesItemLineDetail');
      const cost = detail(line, 'AccountBasedExpenseLineDetail');
      const journal = detail(line, 'JournalEntryLineDetail');
      const deposit = detail(line, 'DepositLineDetail');
      const target =
        refValue(sales.ItemRef) ||
        refValue(cost.AccountRef) ||
        (journal.PostingType ? `${String(journal.PostingType)}:${refValue(journal.AccountRef)}` : '') ||
        refValue(deposit.AccountRef);
      return `${target}${linked ? `@${linked}` : ''}=${amountToCents(line.Amount).toString()}`;
    })
    .sort();
  const party = refValue(body.CustomerRef) || refValue(body.VendorRef);
  const total =
    body.TotalAmt !== undefined && (entity === 'Payment' || entity === 'BillPayment')
      ? amountToCents(body.TotalAmt).toString()
      : body.Amount !== undefined
        ? amountToCents(body.Amount).toString()
        : null;
  return {
    entity,
    date: typeof body.TxnDate === 'string' ? body.TxnDate : null,
    doc: typeof body.DocNumber === 'string' ? body.DocNumber : null,
    party: party || null,
    total,
    from:
      refValue(body.FromAccountRef) ||
      refValue(body.AccountRef) ||
      refValue(body.DepositToAccountRef) ||
      null,
    to: refValue(body.ToAccountRef) || null,
    lines,
  };
}

export const ownedHash = (entity: string, body: QboBody): string => hashOf(ownedFields(entity, body));

/** Plain words for a QuickBooks object people see in the lists ("Invoice 1042 for $1,250.00"). */
export function remoteSummary(
  entity: string,
  body: QboBody,
): {
  label: string;
  date: string | null;
  amountCents: bigint | null;
  partyId: string | null;
  partyName: string | null;
} {
  const total = body.TotalAmt ?? body.Amount;
  const party = (body.CustomerRef ?? body.VendorRef ?? body.EntityRef) as
    { value?: string; name?: string } | undefined;
  const words: Record<string, string> = {
    Invoice: 'Invoice',
    Bill: 'Bill',
    Payment: 'Payment',
    Purchase: 'Expense',
    CreditMemo: 'Credit memo',
    VendorCredit: 'Vendor credit',
    BillPayment: 'Bill payment',
    Deposit: 'Deposit',
    JournalEntry: 'Journal entry',
    Transfer: 'Transfer',
  };
  return {
    label: `${words[entity] ?? entity}${typeof body.DocNumber === 'string' && body.DocNumber ? ` ${body.DocNumber}` : ''}`,
    date: typeof body.TxnDate === 'string' ? body.TxnDate : null,
    amountCents: total === undefined ? null : amountToCents(total),
    partyId: party?.value ?? null,
    partyName: party?.name ?? null,
  };
}
