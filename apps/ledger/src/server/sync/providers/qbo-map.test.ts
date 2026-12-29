/**
 * SPEC 8.3, 8.4 and 14 "Sync tests": every document type is built, mapped to QuickBooks objects, and
 * the QuickBooks objects land the same amount per account as the Ledger journal entry (posting rules
 * of 4.4), after the account matching. Both sales tax approaches keep QuickBooks totals equal to
 * Ledger's. INV-1042 uses the worked example's exact numbers.
 */
import { describe, expect, it } from 'vitest';
import {
  accrualPosted,
  billApproved,
  billPaymentRecorded,
  creditNoteIssued,
  depositMade,
  expensePosted,
  invoiceSent,
  manualEntry,
  paymentReceived,
  reimbursementApproved,
  reimbursementPaid,
  refundPaid,
  transferMade,
  vendorCreditApproved,
  writeOffPosted,
  type EntryDraft,
} from '@/server/domain/posting-rules';
import type { SystemKey } from '@/lib/ledger-enums';
import type { JournalDoc, SyncDoc, TaxMode } from '../types';
import {
  missingForUpdate,
  QBO_UPDATE_REQUIRED,
  qboEffects,
  qboWrites,
  ownedHash,
  saleQuantity,
  updateCarry,
  type QboEntity,
  type QboRefs,
} from './qbo-map';

const B = (n: number | string) => BigInt(n);

/** Ledger accounts (ids) and the system keys posting uses. */
const SYS: Record<string, string> = {
  ar: 'L-1100',
  customer_credit: 'L-2150',
  ap: 'L-2000',
  undeposited: 'L-1050',
  sales_tax: 'L-2200',
  bad_debt: 'L-6800',
  default_bank: 'L-1000',
  default_card: 'L-2100',
  reimbursements: 'L-2160',
  bank_fees: 'L-6100',
  unbilled: 'L-1300',
  accrued_revenue: 'L-4900',
};
const ACC = {
  storage: 'L-4100',
  assembly: 'L-4000',
  supplies: 'L-4400',
  packaging: 'L-5200',
  rent: 'L-6200',
  savings: 'L-1010',
  fee: 'L-6100',
  bank: 'L-1000',
  card: 'L-2100',
  tax: 'L-2200',
};

/** QuickBooks account per Ledger account. Customer credits sit in Accounts Receivable there. */
const REMOTE: Record<string, string> = {
  'L-1100': 'Q-AR',
  'L-2150': 'Q-AR',
  'L-2000': 'Q-AP',
  'L-1050': 'Q-UF',
  'L-2200': 'Q-TAX',
  'L-6800': 'Q-BAD',
  'L-1000': 'Q-CHK',
  'L-1010': 'Q-SAV',
  'L-2100': 'Q-CARD',
  'L-2160': 'Q-OWED',
  'L-6100': 'Q-FEES',
  'L-1300': 'Q-UNB',
  'L-4900': 'Q-ACCR',
  'L-4100': 'Q-STOR',
  'L-4000': 'Q-ASSY',
  'L-4400': 'Q-SUPP',
  'L-5200': 'Q-PACK',
  'L-6200': 'Q-RENT',
};

const CLEARING = 'Q-CLEAR';

function refs(taxMode: TaxMode): QboRefs {
  return {
    account: (id) =>
      REMOTE[id] ??
      (() => {
        throw new Error(`unmapped ${id}`);
      })(),
    customer: (id) => `C-${id}`,
    vendor: (id) => `V-${id}`,
    term: () => 'T-30',
    saleItem: (line) => `ITEM:${REMOTE[line.accountId]}`,
    taxItem: (rate) => `TAXITEM:${rate}`,
    badDebtItem: (account) => `ITEM:${REMOTE[account]}`,
    link: (ref) => ({
      id: `R-${ref.localId}`,
      type:
        ref.localType === 'invoice'
          ? 'Invoice'
          : ref.localType === 'credit_note'
            ? 'CreditMemo'
            : ref.localType === 'payment'
              ? 'Payment'
              : ref.localType === 'bill'
                ? 'Bill'
                : 'VendorCredit',
    }),
    undepositedAccount: 'Q-UF',
    defaultBankAccount: 'Q-CHK',
    taxMode,
    clearingItem: taxMode === 'clearing_journal' ? 'ITEM:Q-CLEAR' : null,
    clearingAccount: taxMode === 'clearing_journal' ? CLEARING : null,
  };
}

const lookup = {
  itemAccount: (item: string) =>
    item.startsWith('ITEM:')
      ? item.slice(5)
      : item.startsWith('TAXITEM:')
        ? 'Q-TAX'
        : (() => {
            throw new Error(`item ${item}`);
          })(),
  arAccount: 'Q-AR',
  apAccount: 'Q-AP',
  undepositedAccount: 'Q-UF',
};

/** Ledger journal draft, netted per QuickBooks account. */
function ledgerNet(draft: EntryDraft): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const line of draft.lines) {
    const ledgerId = 'key' in line.account ? SYS[line.account.key as SystemKey]! : line.account.id;
    const remote = REMOTE[ledgerId]!;
    out.set(remote, (out.get(remote) ?? B(0)) + line.debit - line.credit);
  }
  return clean(out);
}

function clean(map: Map<string, bigint>): Map<string, bigint> {
  return new Map([...map.entries()].filter(([, v]) => v !== B(0)).sort(([a], [b]) => a.localeCompare(b)));
}

/** QuickBooks objects of a document, netted per QuickBooks account. */
function remoteNet(doc: SyncDoc, taxMode: TaxMode = 'item_liability'): Map<string, bigint> {
  const plan = qboWrites(doc, refs(taxMode));
  const out = new Map<string, bigint>();
  const add = (effects: Map<string, bigint>) => {
    for (const [account, cents] of effects) out.set(account, (out.get(account) ?? B(0)) + cents);
  };
  add(
    qboEffects(plan.main.entity, plan.main.body, {
      ...lookup,
      itemAccount: (item) => (item === 'ITEM:Q-CLEAR' ? CLEARING : lookup.itemAccount(item)),
    }),
  );
  for (const follow of plan.followups) {
    const body = follow.build('R-main');
    if (body) add(qboEffects(follow.entity, body, lookup));
  }
  return clean(out);
}

const base = { memo: null, voided: false } as const;

/* INV-1042 (SPEC 4.2): storage 7,622.00, assembly 8,250.00, labels 105.00 taxed 8.25% = 8.66. */
const inv1042: SyncDoc = {
  ...base,
  kind: 'sale',
  localType: 'invoice',
  localId: 'inv-1042',
  date: '2026-10-31',
  label: 'INV-1042',
  number: 'INV-1042',
  customerId: 'harbor',
  dueDate: '2026-11-30',
  termsId: 'net30',
  poNumber: 'PO-77',
  lines: [
    {
      itemId: null,
      accountId: ACC.storage,
      description: 'Storage, pallet months',
      quantity: '412',
      unitPrice: '18.5000',
      amountCents: B(762200),
      serviceDate: null,
    },
    {
      itemId: null,
      accountId: ACC.assembly,
      description: 'Kit assembly',
      quantity: '3000',
      unitPrice: '2.7500',
      amountCents: B(825000),
      serviceDate: null,
    },
    {
      itemId: null,
      accountId: ACC.supplies,
      description: 'Labels',
      quantity: '3000',
      unitPrice: '0.0350',
      amountCents: B(10500),
      serviceDate: null,
    },
  ],
  taxLines: [
    { taxRateId: 'rate-825', rateName: 'Port County 8.25%', accountId: ACC.tax, amountCents: B(866) },
  ],
  totalCents: B(1598566),
};
const inv1042Draft = invoiceSent({
  id: 'inv-1042',
  customerId: 'harbor',
  date: '2026-10-31',
  totalCents: B(1598566),
  lines: [
    { accountId: ACC.storage, amountCents: B(762200), taxCents: B(0) },
    { accountId: ACC.assembly, amountCents: B(825000), taxCents: B(0) },
    {
      accountId: ACC.supplies,
      amountCents: B(10500),
      taxCents: B(866),
      taxRateId: 'rate-825',
      taxAccountId: ACC.tax,
    },
  ],
});

describe('INV-1042 to a QuickBooks Invoice (SPEC 4.2, 8.3)', () => {
  it('sends the worked example lines non taxable with tax as its own line, totalling $15,985.66', () => {
    const plan = qboWrites(inv1042, refs('item_liability'));
    expect(plan.main.entity).toBe('Invoice');
    const body = plan.main.body as {
      DocNumber: string;
      GlobalTaxCalculation: string;
      SalesTermRef: { value: string };
      Line: {
        Amount: number;
        Description?: string;
        SalesItemLineDetail: {
          Qty: number;
          UnitPrice: number;
          TaxCodeRef: { value: string };
          ItemRef: { value: string };
        };
      }[];
    };
    expect(body.DocNumber).toBe('INV-1042');
    expect(body.GlobalTaxCalculation).toBe('NotApplicable');
    expect(body.SalesTermRef.value).toBe('T-30');
    expect(body.Line.map((line) => line.Amount)).toEqual([7622, 8250, 105, 8.66]);
    expect(body.Line.every((line) => line.SalesItemLineDetail.TaxCodeRef.value === 'NON')).toBe(true);
    expect(body.Line[0]!.SalesItemLineDetail).toMatchObject({ Qty: 412, UnitPrice: 18.5 });
    expect(body.Line[3]).toMatchObject({
      Description: 'Sales tax: Port County 8.25%',
      SalesItemLineDetail: { ItemRef: { value: 'TAXITEM:rate-825' } },
    });
    const total = body.Line.reduce((sum, line) => sum + BigInt(Math.round(line.Amount * 100)), B(0));
    expect(total).toBe(B(1598566));
  });

  it('lands Dr 1100 1598566; Cr 4100 762200, 4000 825000, 4400 10500, 2200 866 in both tax approaches', () => {
    const expected = ledgerNet(inv1042Draft);
    expect(expected).toEqual(
      clean(
        new Map([
          ['Q-AR', B(1598566)],
          ['Q-STOR', B(-762200)],
          ['Q-ASSY', B(-825000)],
          ['Q-SUPP', B(-10500)],
          ['Q-TAX', B(-866)],
        ]),
      ),
    );
    expect(remoteNet(inv1042, 'item_liability')).toEqual(expected);
    // Clearing: tax lands on the clearing income account, and the journal moves it to the liability.
    const clearing = remoteNet(inv1042, 'clearing_journal');
    expect(clearing).toEqual(expected);
    const plan = qboWrites(inv1042, refs('clearing_journal'));
    expect(plan.followups[0]!.build('R-main')).toMatchObject({
      Line: [
        { Amount: 8.66, JournalEntryLineDetail: { PostingType: 'Debit', AccountRef: { value: CLEARING } } },
        { Amount: 8.66, JournalEntryLineDetail: { PostingType: 'Credit', AccountRef: { value: 'Q-TAX' } } },
      ],
    });
    expect(qboWrites(inv1042, refs('item_liability')).followups[0]!.build('R-main')).toBeNull();
  });

  it('keeps the price of a line that ends on half a cent, rounded the way the invoice rounds (F-240)', () => {
    const line = {
      itemId: null,
      accountId: ACC.storage,
      description: 'Labels',
      quantity: '1',
      unitPrice: '0.145',
      amountCents: B(15),
      serviceDate: null,
    };
    expect(saleQuantity(line)).toMatchObject({ qty: 1, unitPrice: 0.145, extra: null });
  });

  it('sends a WMS line whose quantity times price is not its amount as 1 at the amount, with "412 x $18.5000"', () => {
    const line = {
      itemId: null,
      accountId: ACC.storage,
      description: 'Storage',
      quantity: '412',
      unitPrice: '18.5000',
      amountCents: B(760000),
      serviceDate: null,
    };
    expect(saleQuantity(line)).toEqual({ qty: 1, unitPrice: 7600, extra: '412 x $18.5000' });
    const plan = qboWrites(
      { ...inv1042, lines: [line], taxLines: [], totalCents: B(760000) },
      refs('item_liability'),
    );
    expect((plan.main.body.Line as { Description: string }[])[0]!.Description).toBe(
      'Storage | 412 x $18.5000',
    );
  });
});

/** Every other document type, built from the 4.4 posting rule it mirrors. */
const CASES: readonly {
  readonly name: string;
  readonly doc: SyncDoc;
  readonly draft: EntryDraft;
  readonly entity: string;
}[] = [
  {
    name: 'credit note',
    entity: 'CreditMemo',
    doc: {
      ...base,
      kind: 'sale',
      localType: 'credit_note',
      localId: 'cn-1',
      date: '2026-11-02',
      label: 'CN-1001',
      number: 'CN-1001',
      customerId: 'harbor',
      dueDate: null,
      termsId: null,
      poNumber: null,
      lines: [
        {
          itemId: null,
          accountId: ACC.supplies,
          description: 'Labels back',
          quantity: '1',
          unitPrice: '105.00',
          amountCents: B(10500),
          serviceDate: null,
        },
      ],
      taxLines: [
        { taxRateId: 'rate-825', rateName: 'Port County 8.25%', accountId: ACC.tax, amountCents: B(866) },
      ],
      totalCents: B(11366),
    },
    draft: creditNoteIssued({
      id: 'cn-1',
      customerId: 'harbor',
      date: '2026-11-02',
      totalCents: B(11366),
      lines: [
        {
          accountId: ACC.supplies,
          amountCents: B(10500),
          taxCents: B(866),
          taxRateId: 'rate-825',
          taxAccountId: ACC.tax,
        },
      ],
    }),
  },
  {
    name: 'payment received with an unapplied part',
    entity: 'Payment',
    doc: {
      ...base,
      kind: 'customer_payment',
      localType: 'payment',
      localId: 'pay-1',
      date: '2026-11-05',
      label: 'PMT-1001',
      customerId: 'harbor',
      amountCents: B(1000000),
      depositAccountId: null,
      reference: '4471',
      links: [{ target: { localType: 'invoice', localId: 'inv-1042' }, amountCents: B(900000) }],
    },
    draft: paymentReceived({
      id: 'pay-1',
      customerId: 'harbor',
      date: '2026-11-05',
      amountCents: B(1000000),
      applications: [{ invoiceId: 'inv-1042', amountCents: B(900000) }],
    }),
  },
  {
    name: 'payment deposited straight to the bank',
    entity: 'Payment',
    doc: {
      ...base,
      kind: 'customer_payment',
      localType: 'payment',
      localId: 'pay-2',
      date: '2026-11-05',
      label: 'PMT-1002',
      customerId: 'harbor',
      amountCents: B(50000),
      depositAccountId: ACC.bank,
      reference: null,
      links: [{ target: { localType: 'invoice', localId: 'inv-1042' }, amountCents: B(50000) }],
    },
    draft: paymentReceived({
      id: 'pay-2',
      customerId: 'harbor',
      date: '2026-11-05',
      amountCents: B(50000),
      applications: [{ invoiceId: 'inv-1042', amountCents: B(50000) }],
      depositTo: { id: ACC.bank },
    }),
  },
  {
    name: 'refund of a customer credit (journal entry)',
    entity: 'JournalEntry',
    doc: {
      ...base,
      kind: 'journal',
      localType: 'refund',
      localId: 'ref-1',
      date: '2026-11-08',
      label: 'PMT-1003',
      lines: [
        {
          accountId: SYS.customer_credit!,
          debitCents: B(10000),
          creditCents: B(0),
          customerId: 'harbor',
          vendorId: null,
          memo: null,
        },
        {
          accountId: ACC.bank,
          debitCents: B(0),
          creditCents: B(10000),
          customerId: null,
          vendorId: null,
          memo: null,
        },
      ],
    },
    draft: refundPaid({
      id: 'ref-1',
      customerId: 'harbor',
      date: '2026-11-08',
      amountCents: B(10000),
      bank: { id: ACC.bank },
    }),
  },
  {
    name: 'deposit with a fee',
    entity: 'Deposit',
    doc: {
      ...base,
      kind: 'deposit',
      localType: 'deposit',
      localId: 'dep-1',
      date: '2026-11-06',
      label: 'Deposit',
      bankAccountId: ACC.bank,
      payments: [{ target: { localType: 'payment', localId: 'pay-1' }, amountCents: B(1000000) }],
      fees: [{ accountId: ACC.fee, amountCents: B(2900) }],
    },
    draft: depositMade({
      id: 'dep-1',
      date: '2026-11-06',
      bank: { id: ACC.bank },
      paymentsCents: B(1000000),
      fees: [{ account: { id: ACC.fee }, cents: B(2900) }],
    }),
  },
  {
    name: 'write off (CreditMemo on a bad debt item, applied with a zero payment)',
    entity: 'CreditMemo',
    doc: {
      ...base,
      kind: 'write_off',
      localType: 'write_off',
      localId: 'wo-1',
      date: '2026-11-07',
      label: 'WO INV-1042',
      customerId: 'harbor',
      accountId: SYS.bad_debt!,
      amountCents: B(5000),
      invoice: { localType: 'invoice', localId: 'inv-1042' },
    },
    draft: writeOffPosted({
      id: 'wo-1',
      invoiceId: 'inv-1042',
      customerId: 'harbor',
      date: '2026-11-07',
      amountCents: B(5000),
    }),
  },
  {
    name: 'bill with a client tag',
    entity: 'Bill',
    doc: {
      ...base,
      kind: 'vendor_doc',
      localType: 'bill',
      localId: 'bill-1',
      date: '2026-11-03',
      label: 'BILL-1001',
      vendorId: 'ridgeway',
      number: 'R-88812',
      dueDate: '2026-12-03',
      termsId: 'net30',
      lines: [
        { accountId: ACC.packaging, amountCents: B(40000), description: 'Boxes', customerId: 'harbor' },
        { accountId: ACC.rent, amountCents: B(12500), description: 'Space', customerId: null },
      ],
      totalCents: B(52500),
    },
    draft: billApproved({
      id: 'bill-1',
      vendorId: 'ridgeway',
      date: '2026-11-03',
      totalCents: B(52500),
      lines: [
        { accountId: ACC.packaging, amountCents: B(40000), customerId: 'harbor' },
        { accountId: ACC.rent, amountCents: B(12500) },
      ],
    }),
  },
  {
    name: 'vendor credit',
    entity: 'VendorCredit',
    doc: {
      ...base,
      kind: 'vendor_doc',
      localType: 'vendor_credit',
      localId: 'vc-1',
      date: '2026-11-04',
      label: 'VC-1001',
      vendorId: 'ridgeway',
      number: 'VC-1001',
      dueDate: null,
      termsId: null,
      lines: [
        { accountId: ACC.packaging, amountCents: B(4000), description: 'Crushed boxes', customerId: null },
      ],
      totalCents: B(4000),
    },
    draft: vendorCreditApproved({
      id: 'vc-1',
      vendorId: 'ridgeway',
      date: '2026-11-04',
      totalCents: B(4000),
      lines: [{ accountId: ACC.packaging, amountCents: B(4000) }],
    }),
  },
  {
    name: 'bill payment by check',
    entity: 'BillPayment',
    doc: {
      ...base,
      kind: 'vendor_payment',
      localType: 'bill_payment',
      localId: 'bp-1',
      date: '2026-11-10',
      label: 'BP-1001',
      vendorId: 'ridgeway',
      fromAccountId: ACC.bank,
      payType: 'check',
      amountCents: B(52500),
      reference: '1188',
      links: [{ target: { localType: 'bill', localId: 'bill-1' }, amountCents: B(52500) }],
    },
    draft: billPaymentRecorded({
      id: 'bp-1',
      vendorId: 'ridgeway',
      date: '2026-11-10',
      from: { id: ACC.bank },
      bills: [{ billId: 'bill-1', amountCents: B(52500) }],
    }),
  },
  {
    name: 'bill payment on the company card',
    entity: 'BillPayment',
    doc: {
      ...base,
      kind: 'vendor_payment',
      localType: 'bill_payment',
      localId: 'bp-2',
      date: '2026-11-10',
      label: 'BP-1002',
      vendorId: 'ridgeway',
      fromAccountId: ACC.card,
      payType: 'card',
      amountCents: B(1000),
      reference: null,
      links: [{ target: { localType: 'bill', localId: 'bill-1' }, amountCents: B(1000) }],
    },
    draft: billPaymentRecorded({
      id: 'bp-2',
      vendorId: 'ridgeway',
      date: '2026-11-10',
      from: { id: ACC.card },
      bills: [{ billId: 'bill-1', amountCents: B(1000) }],
    }),
  },
  {
    name: 'card expense (Purchase)',
    entity: 'Purchase',
    doc: {
      ...base,
      kind: 'purchase',
      localType: 'expense',
      localId: 'exp-1',
      date: '2026-11-04',
      label: 'EXP-1001',
      fromAccountId: ACC.card,
      payType: 'card',
      payee: 'Uline',
      lines: [
        { accountId: ACC.packaging, amountCents: B(4599), description: 'Tape', customerId: null },
        { accountId: ACC.rent, amountCents: B(1000), description: null, customerId: null },
      ],
      totalCents: B(5599),
    },
    draft: expensePosted({
      id: 'exp-1',
      date: '2026-11-04',
      paidFrom: { id: ACC.card },
      lines: [
        { accountId: ACC.packaging, amountCents: B(4599) },
        { accountId: ACC.rent, amountCents: B(1000) },
      ],
    }),
  },
  {
    name: 'expense paid with own money (journal entry)',
    entity: 'JournalEntry',
    doc: {
      ...base,
      kind: 'journal',
      localType: 'reimbursement',
      localId: 'exp-2',
      date: '2026-11-06',
      label: 'EXP-1002',
      lines: [
        {
          accountId: ACC.packaging,
          debitCents: B(3200),
          creditCents: B(0),
          customerId: null,
          vendorId: null,
          memo: null,
        },
        {
          accountId: SYS.reimbursements!,
          debitCents: B(0),
          creditCents: B(3200),
          customerId: null,
          vendorId: null,
          memo: null,
        },
      ],
    },
    draft: reimbursementApproved({
      id: 'exp-2',
      date: '2026-11-06',
      lines: [{ accountId: ACC.packaging, amountCents: B(3200) }],
    }),
  },
  {
    name: 'paying people back (journal entry)',
    entity: 'JournalEntry',
    doc: {
      ...base,
      kind: 'journal',
      localType: 'reimbursement_payment',
      localId: 'rp-1',
      date: '2026-11-09',
      label: 'RP-1001',
      lines: [
        {
          accountId: SYS.reimbursements!,
          debitCents: B(3200),
          creditCents: B(0),
          customerId: null,
          vendorId: null,
          memo: null,
        },
        {
          accountId: ACC.bank,
          debitCents: B(0),
          creditCents: B(3200),
          customerId: null,
          vendorId: null,
          memo: null,
        },
      ],
    },
    draft: reimbursementPaid({
      id: 'rp-1',
      date: '2026-11-09',
      amountCents: B(3200),
      bank: { id: ACC.bank },
    }),
  },
  {
    name: 'transfer',
    entity: 'Transfer',
    doc: {
      ...base,
      kind: 'transfer',
      localType: 'transfer',
      localId: 'tr-1',
      date: '2026-11-11',
      label: 'Transfer',
      fromAccountId: ACC.bank,
      toAccountId: ACC.savings,
      amountCents: B(250000),
    },
    draft: transferMade({
      id: 'tr-1',
      date: '2026-11-11',
      from: { id: ACC.bank },
      to: { id: ACC.savings },
      amountCents: B(250000),
    }),
  },
  {
    name: 'accrual (the Apex 3,500.00)',
    entity: 'JournalEntry',
    doc: {
      ...base,
      kind: 'journal',
      localType: 'accrual',
      localId: 'acc-1',
      date: '2026-10-31',
      label: 'JE-2210',
      lines: [
        {
          accountId: SYS.unbilled!,
          debitCents: B(350000),
          creditCents: B(0),
          customerId: null,
          vendorId: null,
          memo: null,
        },
        {
          accountId: SYS.accrued_revenue!,
          debitCents: B(0),
          creditCents: B(350000),
          customerId: null,
          vendorId: null,
          memo: null,
        },
      ],
    },
    draft: accrualPosted({ id: 'acc-1', monthEnd: '2026-10-31', totalCents: B(350000) }),
  },
  {
    name: 'manual entry',
    entity: 'JournalEntry',
    doc: {
      ...base,
      kind: 'journal',
      localType: 'manual',
      localId: 'je-1',
      date: '2026-11-12',
      label: 'JE-2211',
      lines: [
        {
          accountId: ACC.rent,
          debitCents: B(9900),
          creditCents: B(0),
          customerId: null,
          vendorId: null,
          memo: 'Fix',
        },
        {
          accountId: ACC.bank,
          debitCents: B(0),
          creditCents: B(9900),
          customerId: null,
          vendorId: null,
          memo: null,
        },
      ],
    },
    draft: manualEntry({
      id: 'je-1',
      date: '2026-11-12',
      lines: [
        { account: { id: ACC.rent }, debitCents: B(9900), creditCents: B(0) },
        { account: { id: ACC.bank }, debitCents: B(0), creditCents: B(9900) },
      ],
    }),
  },
];

describe('every document type lands the same amount per account as its journal entry', () => {
  for (const testCase of CASES) {
    it(`${testCase.name}: ${testCase.entity}`, () => {
      const plan = qboWrites(testCase.doc, refs('item_liability'));
      expect(plan.main.entity).toBe(testCase.entity);
      expect(remoteNet(testCase.doc)).toEqual(ledgerNet(testCase.draft));
    });
  }

  it('a credit note applied to an invoice is a zero amount Payment linking both', () => {
    const doc: SyncDoc = {
      ...base,
      kind: 'customer_payment',
      localType: 'credit_application',
      localId: 'app-1',
      date: '2026-11-05',
      label: 'CN-1001 applied',
      customerId: 'harbor',
      amountCents: B(0),
      depositAccountId: null,
      reference: null,
      links: [
        { target: { localType: 'invoice', localId: 'inv-1042' }, amountCents: B(11366) },
        { target: { localType: 'credit_note', localId: 'cn-1' }, amountCents: B(11366) },
      ],
    };
    const plan = qboWrites(doc, refs('item_liability'));
    expect(plan.main.body).toMatchObject({
      TotalAmt: 0,
      Line: [
        { Amount: 113.66, LinkedTxn: [{ TxnId: 'R-inv-1042', TxnType: 'Invoice' }] },
        { Amount: 113.66, LinkedTxn: [{ TxnId: 'R-cn-1', TxnType: 'CreditMemo' }] },
      ],
    });
    expect(remoteNet(doc).size).toBe(0);
  });

  it('a vendor credit applied to a bill is a zero amount BillPayment linking both', () => {
    const doc: SyncDoc = {
      ...base,
      kind: 'vendor_payment',
      localType: 'vendor_credit_application',
      localId: 'vca-1',
      date: '2026-11-05',
      label: 'VC-1001 applied',
      vendorId: 'ridgeway',
      fromAccountId: null,
      payType: 'check',
      amountCents: B(0),
      reference: null,
      links: [
        { target: { localType: 'bill', localId: 'bill-1' }, amountCents: B(4000) },
        { target: { localType: 'vendor_credit', localId: 'vc-1' }, amountCents: B(4000) },
      ],
    };
    const plan = qboWrites(doc, refs('item_liability'));
    expect(plan.main.body).toMatchObject({
      TotalAmt: 0,
      PayType: 'Check',
      CheckPayment: { BankAccountRef: { value: 'Q-CHK' } },
    });
    expect(remoteNet(doc).size).toBe(0);
  });

  it('puts the customer or vendor on Accounts Receivable and Payable journal lines', () => {
    const doc = CASES.find((testCase) => testCase.doc.localType === 'refund')!.doc as JournalDoc;
    const body = qboWrites(doc, refs('item_liability')).main.body as {
      Line: { JournalEntryLineDetail: { Entity?: { Type: string; EntityRef: { value: string } } } }[];
    };
    expect(body.Line[0]!.JournalEntryLineDetail.Entity).toEqual({
      Type: 'Customer',
      EntityRef: { value: 'C-harbor' },
    });
  });

  it('knows which types QuickBooks can void (the rest are deleted)', () => {
    expect(qboWrites(inv1042, refs('item_liability')).voidable).toBe(true);
    expect(qboWrites(CASES[1]!.doc, refs('item_liability')).voidable).toBe(true);
    expect(qboWrites(CASES[6]!.doc, refs('item_liability')).voidable).toBe(false);
  });
});

describe('what QuickBooks requires on every update', () => {
  it('every object Ledger sends, main and follow up, in both tax approaches, carries it (a full update needs it all)', () => {
    const seen = new Set<string>();
    for (const testCase of [{ name: 'INV-1042', doc: inv1042 }, ...CASES]) {
      for (const mode of ['item_liability', 'clearing_journal'] as TaxMode[]) {
        const plan = qboWrites(testCase.doc, refs(mode));
        const bodies = [
          { entity: plan.main.entity, body: plan.main.body },
          ...plan.followups
            .map((follow) => ({ entity: follow.entity, body: follow.build('R-main') }))
            .filter((row) => row.body !== null),
        ];
        for (const { entity, body } of bodies) {
          expect(missingForUpdate(entity, body!), `${testCase.name} ${entity}`).toEqual([]);
          seen.add(entity);
        }
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(QBO_UPDATE_REQUIRED).sort());
  });

  it('names a Deposit without DepositToAccountRef, and a BillPayment without its pay type block', () => {
    expect(missingForUpdate('Deposit', { TxnDate: '2019-06-27', Line: [] })).toEqual(['DepositToAccountRef']);
    expect(
      missingForUpdate('BillPayment', { VendorRef: { value: '1' }, PayType: 'Check', TotalAmt: 1, Line: [] }),
    ).toEqual(['CheckPayment']);
    expect(missingForUpdate('Transfer', { TxnDate: '2019-06-27' })).toEqual([
      'FromAccountRef',
      'ToAccountRef',
      'Amount',
    ]);
  });

  it('copies those fields from a record as QuickBooks holds it, for a sparse edit', () => {
    const held = {
      Id: '165',
      SyncToken: '0',
      TxnDate: '2019-06-06',
      DepositToAccountRef: { value: '35', name: 'Checking' },
      Line: [{ Amount: 300 }],
      TotalAmt: 298.5,
      MetaData: {},
    };
    expect(updateCarry('Deposit', held)).toEqual({
      DepositToAccountRef: { value: '35', name: 'Checking' },
      Line: [{ Amount: 300 }],
    });
    const card = {
      VendorRef: { value: '7' },
      PayType: 'CreditCard',
      TotalAmt: 10,
      Line: [],
      CreditCardPayment: { CCAccountRef: { value: '41' } },
    };
    expect(missingForUpdate('BillPayment', updateCarry('BillPayment', card))).toEqual([]);
    for (const entity of Object.keys(QBO_UPDATE_REQUIRED) as QboEntity[])
      expect(updateCarry(entity, {})).toEqual({});
  });
});

describe('the fields Ledger owns', () => {
  it('hash the same from what Ledger sends and what QuickBooks answers with extra fields', () => {
    const body = qboWrites(inv1042, refs('item_liability')).main.body;
    const answer = {
      ...body,
      Id: '130',
      SyncToken: '0',
      TotalAmt: 15985.66,
      Balance: 15985.66,
      EmailStatus: 'NotSet',
      Line: [...(body.Line as object[]), { DetailType: 'SubTotalLineDetail', Amount: 15985.66 }],
      CustomerRef: { value: 'C-harbor', name: 'Harbor Roast Collective' },
      MetaData: { CreateTime: 'x' },
    };
    expect(ownedHash('Invoice', answer)).toBe(ownedHash('Invoice', body));
  });

  it('change when an amount, a date or the customer changes in QuickBooks', () => {
    const body = qboWrites(inv1042, refs('item_liability')).main.body;
    const lines = body.Line as { Amount: number }[];
    expect(
      ownedHash('Invoice', { ...body, Line: [{ ...lines[0]!, Amount: 7600 }, ...lines.slice(1)] }),
    ).not.toBe(ownedHash('Invoice', body));
    expect(ownedHash('Invoice', { ...body, TxnDate: '2026-11-01' })).not.toBe(ownedHash('Invoice', body));
    expect(ownedHash('Invoice', { ...body, CustomerRef: { value: 'C-other' } })).not.toBe(
      ownedHash('Invoice', body),
    );
    expect(ownedHash('Invoice', { ...body, PrivateNote: 'emailed', CustomerMemo: { value: 'Thanks' } })).toBe(
      ownedHash('Invoice', body),
    );
  });
});
