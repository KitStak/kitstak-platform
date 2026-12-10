/**
 * Seed steps 4 to 7 for the `ledger-only` org (docs/ledger/SPEC.md 11), through the domain layer as
 * the two people who would do it: the owner and the bookkeeper. 12 typed invoices with one open
 * invoice in each aging bucket (current, 1 to 30, 31 to 60, 61 to 90, over 90 days late), 1 recurring
 * template, 10 bills from 3 vendors (2 waiting for approval, older ones paid), 6 card expenses and a
 * last month checking statement as CSV only. No WMS, CRM, Projects or Pulse rows anywhere.
 * Runs after step 1 wiped the org's `ledger` rows, so a second run ends with the same rows.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { createInvoiceDraft, orgToday, type InvoiceInput } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { saveRecurring } from '@/server/domain/recurring';
import { createBill, type BillLineInput } from '@/server/domain/bills';
import { approveBill } from '@/server/domain/bill-approval';
import { recordBillPayment } from '@/server/domain/bill-payments';
import { createExpense } from '@/server/domain/expenses';
import { approveExpense } from '@/server/domain/expense-approval';
import { importStatement } from '@/server/domain/bank-import';
import { bankOverview } from '@/server/domain/bank-reads';
import { saveBankAccountDetails } from '@/server/domain/bank-settings';
import { trialBalance } from '@/server/domain/reports';
import { rawCell, toCsv } from '@/lib/csv';
import { addDays, daysInMonth, isoOf } from '@/lib/dates';
import { centsToInput } from '@/lib/money';

/** Oldest last. Customers are on Net 30, so `daysAgo - 30` is how late each one is today. */
const INVOICES: readonly {
  readonly daysAgo: number;
  readonly customer: string;
  readonly lines: readonly (readonly [string, string, string?])[];
}[] = [
  {
    daysAgo: 160,
    customer: 'BRK',
    lines: [
      ['STOR', '22'],
      ['PICK', '140'],
    ],
  },
  { daysAgo: 130, customer: 'TDL', lines: [['KIT', '300']] },
  {
    daysAgo: 110,
    customer: 'ORC',
    lines: [
      ['STOR', '30'],
      ['RECV', '120'],
    ],
  },
  { daysAgo: 100, customer: 'JNP', lines: [['PICK', '260']] },
  { daysAgo: 95, customer: 'BRK', lines: [['VAS', '400']] },
  {
    daysAgo: 80,
    customer: 'TDL',
    lines: [
      ['STOR', '26'],
      ['PICK', '190'],
    ],
  },
  {
    daysAgo: 70,
    customer: 'JNP',
    lines: [
      ['KIT', '220'],
      ['VAS', '220'],
    ],
  },
  {
    daysAgo: 52,
    customer: 'ORC',
    lines: [
      ['STOR', '31'],
      ['PICK', '310'],
    ],
  },
  {
    daysAgo: 45,
    customer: 'BRK',
    lines: [
      ['RECV', '90'],
      ['STOR', '20'],
    ],
  },
  { daysAgo: 24, customer: 'TDL', lines: [['PICK', '205']] },
  {
    daysAgo: 18,
    customer: 'JNP',
    lines: [
      ['STOR', '28'],
      ['PICK', '240'],
    ],
  },
  {
    daysAgo: 5,
    customer: 'ORC',
    lines: [
      ['STOR', '32'],
      ['KIT', '150'],
    ],
  },
];

const SETTINGS = {
  company: 'Juniper Street Supply',
  address: { line1: '44 Juniper St', city: 'Burlington', region: 'VT', postalCode: '05401', country: 'US' },
  remit: 'Pay by ACH or check to Juniper Street Supply. Put the invoice number on your payment.',
} as const;
const FIRST_INVOICE_NUMBER = 2001;
const CHECKING_OPENING = BigInt(4_850_000);
const B = (n: number) => BigInt(n);

export interface LedgerOnlySeedResult {
  readonly invoices: number;
  readonly bills: number;
  readonly expenses: number;
  readonly statementLines: number;
  readonly buckets: Readonly<Record<string, number>>;
  readonly checks: Readonly<Record<string, boolean>>;
}

async function mapOf(query: ReturnType<typeof sql>): Promise<Map<string, string>> {
  return new Map((await db.execute<{ key: string; id: string }>(query)).rows.map((row) => [row.key, row.id]));
}

function need(map: Map<string, string>, key: string, what: string): string {
  const id = map.get(key);
  if (!id) throw new Error(`The ledger-only seed needs ${what} ${key}. Run the setup step first.`);
  return id;
}

async function seedReceivables(owner: DomainContext, today: string): Promise<void> {
  const orgId = owner.orgId;
  const customers = await mapOf(
    sql`select code as key, id from core.customers where org_id = ${orgId}::uuid and deleted_at is null`,
  );
  const itemRows = await db.execute<{
    code: string;
    id: string;
    name: string;
    price: string;
    account_id: string;
    tax_rate_id: string | null;
  }>(
    sql`select code, id, name, default_price::text as price, account_id, tax_rate_id from ledger.items where org_id = ${orgId}::uuid`,
  );
  const items = new Map(itemRows.rows.map((row) => [row.code, row]));
  const lineOf = ([code, quantity, price]: readonly [string, string, string?]) => {
    const item = items.get(code);
    if (!item) throw new Error(`The ledger-only seed needs item ${code}.`);
    return {
      itemId: item.id,
      description: item.name,
      quantity,
      unitPrice: price ?? item.price,
      accountId: item.account_id,
      taxRateId: item.tax_rate_id,
      serviceDate: null,
    };
  };
  for (const invoice of INVOICES) {
    const input: InvoiceInput = {
      customerId: need(customers, invoice.customer, 'customer'),
      issueDate: addDays(today, -invoice.daysAgo),
      termsId: null,
      dueDate: null,
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: invoice.lines.map(lineOf),
    };
    const id = await createInvoiceDraft(owner, 'invoice', input);
    await sendInvoice(owner, id, { email: false });
  }
  const stor = items.get('STOR')!;
  const nextMonth = addDays(
    isoOf(
      Number(today.slice(0, 4)),
      Number(today.slice(5, 7)),
      daysInMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7))),
    ),
    1,
  );
  await saveRecurring(
    owner,
    null,
    {
      cadence: 'monthly',
      weekday: null,
      monthOfQuarter: null,
      endDate: null,
      termsId: null,
      customerId: need(customers, 'JNP', 'customer'),
      name: 'Monthly storage minimum',
      dayOfMonth: 1,
      lastDay: false,
      startDate: nextMonth,
      memo: 'Storage minimum for the month.',
      lines: [
        {
          itemId: stor.id,
          description: 'Storage minimum',
          quantity: '1',
          unitPrice: '450.0000',
          accountId: stor.account_id,
          taxRateId: null,
          serviceDate: null,
        },
      ],
    },
    null,
  );
}

interface PaidBill {
  readonly vendor: string;
  readonly paidOn: string;
  readonly cents: bigint;
}

/** 10 bills: rent and power for 3 months, 4 packaging bills. The newest power and packaging bills wait for the owner. */
async function seedPayables(
  owner: DomainContext,
  bookkeeper: DomainContext,
  today: string,
  accounts: Map<string, string>,
): Promise<{ count: number; paid: PaidBill[] }> {
  const vendors = await mapOf(
    sql`select lower(v.name) as key, v.id from core.vendors v where v.org_id = ${owner.orgId}::uuid and v.deleted_at is null`,
  );
  const rent = need(vendors, 'maple industrial properties', 'vendor');
  const power = need(vendors, 'city power and light', 'vendor');
  const boxes = need(vendors, 'ridgeway packaging', 'vendor');
  const typed = (description: string, account: string, cents: number): BillLineInput => ({
    description,
    accountId: need(accounts, account, 'account'),
    quantity: null,
    unitPrice: null,
    amountCents: B(cents),
  });
  const monthStart = (back: number) => {
    const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
    const index = y * 12 + (m - 1) - back;
    return isoOf(Math.floor(index / 12), (index % 12) + 1, 1);
  };
  const plan: { vendor: string; name: string; date: string; line: BillLineInput; approve: boolean }[] = [];
  for (const back of [3, 2, 1])
    plan.push({
      vendor: rent,
      name: 'Maple Industrial Properties',
      date: monthStart(back),
      line: typed('Warehouse rent', '6000', 420_000),
      approve: true,
    });
  for (const back of [3, 2, 1])
    plan.push({
      vendor: power,
      name: 'City Power and Light',
      date: addDays(monthStart(back), 14),
      line: typed('Electric service', '6100', 61_000 + back * 2_350),
      approve: true,
    });
  for (const daysAgo of [95, 62, 33])
    plan.push({
      vendor: boxes,
      name: 'Ridgeway Packaging',
      date: addDays(today, -daysAgo),
      line: typed('Corrugated cartons', '5200', 138_500 + daysAgo * 100),
      approve: true,
    });
  plan.push({
    vendor: boxes,
    name: 'Ridgeway Packaging',
    date: addDays(today, -3),
    line: typed('Corrugated cartons and tape', '5200', 96_400),
    approve: false,
  });
  // The newest power bill waits too: 2 bills waiting for approval.
  plan[5] = { ...plan[5]!, approve: false };

  const paid: PaidBill[] = [];
  const checking = need(accounts, '1000', 'account');
  const thisMonth = monthStart(0);
  for (const bill of plan) {
    const saved = await createBill(
      bookkeeper,
      {
        kind: 'bill',
        vendorId: bill.vendor,
        vendorRef: null,
        billDate: bill.date,
        dueDate: null,
        termsId: null,
        memo: null,
        lines: [bill.line],
      },
      { submit: { approverId: owner.userId } },
    );
    if (!bill.approve || saved.status !== 'draft') continue;
    await approveBill(owner, saved.id);
    if (bill.date >= monthStart(1) && bill.vendor !== rent) continue; // last month's power and packaging stay open
    const paidOn = addDays(bill.date, 10) < thisMonth ? addDays(bill.date, 10) : addDays(thisMonth, -1);
    await recordBillPayment(bookkeeper, {
      vendorId: bill.vendor,
      paidOn,
      accountId: checking,
      method: 'ach',
      reference: null,
      memo: null,
      applications: [{ billId: saved.id, amountCents: bill.line.amountCents! }],
    });
    paid.push({ vendor: bill.name, paidOn, cents: bill.line.amountCents! });
  }
  return { count: plan.length, paid };
}

/** 6 card expenses the bookkeeper enters on the company card and the owner approves. */
async function seedSpend(
  owner: DomainContext,
  bookkeeper: DomainContext,
  today: string,
  accounts: Map<string, string>,
): Promise<number> {
  await db.execute(
    sql`update ledger.settings set receipt_required_above_cents = 100000 where org_id = ${owner.orgId}::uuid`,
  );
  const card = need(accounts, '2100', 'account');
  const spend = [
    { daysAgo: 4, merchant: 'Shell', account: '6700', cents: 5_840, memo: 'Van fuel for deliveries.' },
    { daysAgo: 9, merchant: 'Uline', account: '5200', cents: 18_215, memo: 'Stretch wrap.' },
    { daysAgo: 15, merchant: 'Staples', account: '6950', cents: 4_399, memo: 'Printer paper.' },
    { daysAgo: 21, merchant: 'Home Depot', account: '6950', cents: 12_760, memo: 'Shelf brackets.' },
    { daysAgo: 28, merchant: 'Shell', account: '6700', cents: 6_105, memo: 'Van fuel for deliveries.' },
    { daysAgo: 36, merchant: 'Uline', account: '5200', cents: 9_930, memo: 'Packing tape.' },
  ];
  for (const row of spend) {
    const saved = await createExpense(
      bookkeeper,
      {
        kind: 'card',
        spentOn: addDays(today, -row.daysAgo),
        merchant: row.merchant,
        paidFromAccountId: card,
        amountCents: B(row.cents),
        memo: row.memo,
        lines: [{ accountId: need(accounts, row.account, 'account'), amountCents: B(row.cents) }],
        attachmentIds: [],
      },
      { submit: { approverId: owner.userId }, isSample: false },
    );
    if (saved.status !== 'approved') await approveExpense(owner, saved.id);
  }
  return spend.length;
}

/** Last month's checking statement as CSV: the bill payments that cleared, a customer deposit and the bank fee. */
async function seedStatement(
  bookkeeper: DomainContext,
  today: string,
  paid: readonly PaidBill[],
): Promise<number> {
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const [y, m] = month === 1 ? [year - 1, 12] : [year, month - 1];
  const start = isoOf(y, m, 1);
  const end = isoOf(y, m, daysInMonth(y, m));
  const lines = [
    ...paid
      .filter((row) => row.paidOn >= start && row.paidOn <= end)
      .map((row) => ({
        postedOn: row.paidOn,
        amountCents: -row.cents,
        description: `ACH ${row.vendor.toUpperCase()}`,
      })),
    { postedOn: isoOf(y, m, 12), amountCents: B(250_000), description: 'MOBILE DEPOSIT' },
    { postedOn: end, amountCents: B(-1_500), description: 'MONTHLY SERVICE FEE' },
  ].sort((a, b) => a.postedOn.localeCompare(b.postedOn));
  let running = CHECKING_OPENING;
  const csv = toCsv(
    ['Date', 'Description', 'Amount', 'Balance'],
    lines.map((line) => {
      running += line.amountCents;
      return [
        `${line.postedOn.slice(5, 7)}/${line.postedOn.slice(8, 10)}/${line.postedOn.slice(0, 4)}`,
        line.description,
        rawCell(centsToInput(line.amountCents)),
        rawCell(centsToInput(running)),
      ];
    }),
    { bom: false },
  );
  const checking = (await bankOverview(bookkeeper)).accounts.find((row) => row.number === '1000');
  if (!checking) throw new Error('The ledger-only seed needs the checking account 1000.');
  await saveBankAccountDetails(bookkeeper, checking.id, {
    last4: '3310',
    openingBalanceCents: CHECKING_OPENING,
    openingDate: addDays(start, -1),
  });
  const result = await importStatement(bookkeeper, {
    bankAccountId: checking.id,
    fileName: `ledger-only-checking-${start.slice(0, 7)}.csv`,
    text: csv,
  });
  if (result.fatal) throw new Error(`The ledger-only statement did not import: ${result.fatal}`);
  return result.lineCount;
}

export async function seedLedgerOnly(
  owner: DomainContext,
  bookkeeper: DomainContext,
): Promise<LedgerOnlySeedResult> {
  return withOrg(owner.orgId, async () => {
    const orgId = owner.orgId;
    await db.execute(
      sql`update ledger.settings set company_name = ${SETTINGS.company}, company_address = ${JSON.stringify(SETTINGS.address)}::jsonb, remit_text = ${SETTINGS.remit} where org_id = ${orgId}::uuid`,
    );
    await db.execute(
      sql`update ledger.number_sequences set next_value = ${FIRST_INVOICE_NUMBER} where org_id = ${orgId}::uuid and doc_type = 'invoice'`,
    );
    const today = await orgToday(owner);
    const accounts = await mapOf(
      sql`select number as key, id from ledger.accounts where org_id = ${orgId}::uuid and archived_at is null`,
    );
    await seedReceivables(owner, today);
    const { count: bills, paid } = await seedPayables(owner, bookkeeper, today, accounts);
    const expenses = await seedSpend(owner, bookkeeper, today, accounts);
    const statementLines = await seedStatement(bookkeeper, today, paid);

    const aging = await db.execute<{ bucket: string; n: number }>(
      sql`select case when due_date >= ${today}::date then 'current' when ${today}::date - due_date <= 30 then '1-30' when ${today}::date - due_date <= 60 then '31-60'
                      when ${today}::date - due_date <= 90 then '61-90' else '90+' end as bucket, count(*)::int as n
            from ledger.invoices where org_id = ${orgId}::uuid and kind = 'invoice' and deleted_at is null and status in ('sent', 'partially_paid') group by 1`,
    );
    const buckets = Object.fromEntries(aging.rows.map((row) => [row.bucket, row.n]));
    const sibling = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from ledger.invoices where org_id = ${orgId}::uuid and (source is distinct from 'manual')`,
    );
    const books = await trialBalance(owner, today);
    return {
      invoices: INVOICES.length,
      bills,
      expenses,
      statementLines,
      buckets,
      checks: {
        trialBalanceBalances: books.balanced,
        oneInEveryAgingBucket: ['current', '1-30', '31-60', '61-90', '90+'].every(
          (bucket) => (buckets[bucket] ?? 0) >= 1,
        ),
        onlyTypedInvoices: (sibling.rows[0]?.n ?? 1) === 0,
        statementImported: statementLines > 0,
      },
    };
  });
}
