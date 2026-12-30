/**
 * Reads around paying bills (docs/ledger/SPEC.md 6): the pay run, AP aging as of any date (4.13
 * "Bills to pay by age"), a vendor's bills and payments, Money home's bill facts and the Bills badge.
 * Money you owe needs `ap:read`; the badge and "waiting for you" count only the reader's own queue.
 * Cents leave as decimal strings.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import { agePayables, type ApBill, type ApCredit } from '@/lib/calc/ap-aging';
import { AGING_BUCKETS, type AgingBucket, type DatedAmount } from '@/lib/calc/aging';
import { approvalRuleWords, payDateOf, payRefusal } from '@/lib/calc/bills';
import { addDays, daysBetween, isIsoDate } from '@/lib/dates';
import { exportFileName, toCsv } from '@/lib/csv';
import { requireRight } from './access';
import { logActivity } from './activity';
import { accountBalanceAsOf, approverCount, billSettings } from './bill-core';
import { orgToday } from './invoices';
import { actorUserId, isUuid, type DomainContext } from './_shared';

/* ------------------------------------------------------------------ pay run */

export interface PayRunBill {
  readonly id: string;
  readonly number: string | null;
  readonly vendorId: string;
  readonly vendorName: string;
  readonly vendorRef: string | null;
  readonly billDate: string;
  readonly dueDate: string | null;
  readonly payOn: string | null;
  readonly payDate: string;
  readonly daysUntil: number;
  readonly balanceCents: string;
  readonly totalCents: string;
  /** Null when this reader may pay it; else the plain reason (approve vs pay rule). */
  readonly cannotPay: string | null;
  readonly receiptFlag: boolean;
}

export interface PayRunData {
  readonly today: string;
  readonly bills: readonly PayRunBill[];
  readonly accounts: readonly {
    readonly id: string;
    readonly label: string;
    readonly kind: 'bank' | 'card';
    readonly balanceCents: string;
  }[];
  readonly ruleWords: string;
}

export const payRunData = scoped(async function payRunData(ctx: DomainContext): Promise<PayRunData> {
  await requireRight(ctx, 'bill:pay');
  const today = await orgToday(ctx);
  const [bills, accounts, settings, approvers] = await Promise.all([
    db.execute<{
      id: string;
      number: string | null;
      vendor_id: string;
      vendor_name: string;
      vendor_ref: string | null;
      bill_date: string;
      due_date: string | null;
      pay_on: string | null;
      balance: string;
      total: string;
      created_by: string | null;
      approved_by: string | null;
      receipt_flag: boolean | null;
    }>(
      sql`select b.id, b.number, b.vendor_id, v.name as vendor_name, b.vendor_ref, b.bill_date::text, b.due_date::text, b.pay_on::text, b.balance_cents::text as balance,
                 b.total_cents::text as total, b.created_by, b.approved_by, (b.checks -> 'receipt' ->> 'flagged')::boolean as receipt_flag
            from ledger.bills b join core.vendors v on v.id = b.vendor_id
           where b.org_id = ${ctx.orgId}::uuid and b.kind = 'bill' and b.status in ('approved', 'scheduled') and b.balance_cents > 0 and b.deleted_at is null
           order by coalesce(b.pay_on, b.due_date, b.bill_date), lower(v.name), b.number`,
    ),
    db.execute<{ id: string; label: string; subtype: 'bank' | 'card' }>(
      sql`select id, number || ' ' || name as label, subtype from ledger.accounts where org_id = ${ctx.orgId}::uuid and archived_at is null and subtype in ('bank', 'card') order by subtype, number`,
    ),
    billSettings(db, ctx),
    approverCount(ctx),
  ]);
  const me = actorUserId(ctx) ?? '';
  const withBalances = await Promise.all(
    accounts.rows.map(async (row) => ({
      id: row.id,
      label: row.label,
      kind: row.subtype,
      balanceCents: (await accountBalanceAsOf(db, ctx, row.id, today)).toString(),
    })),
  );
  return {
    today,
    bills: bills.rows.map((row) => {
      const payDate = payDateOf({ payOn: row.pay_on, dueDate: row.due_date, billDate: row.bill_date });
      const refusal = payRefusal(
        {
          separateApproval: settings.separateApproval,
          approverCount: approvers,
          enteredBy: row.created_by,
          approvedBy: row.approved_by,
        },
        me,
      );
      return {
        id: row.id,
        number: row.number,
        vendorId: row.vendor_id,
        vendorName: row.vendor_name,
        vendorRef: row.vendor_ref,
        billDate: row.bill_date,
        dueDate: row.due_date,
        payOn: row.pay_on,
        payDate,
        daysUntil: daysBetween(today, payDate),
        balanceCents: row.balance,
        totalCents: row.total,
        cannotPay: refusal ? 'You approved this bill, so someone else records its payment.' : null,
        receiptFlag: row.receipt_flag === true,
      };
    }),
    accounts: withBalances,
    ruleWords: approvalRuleWords({ separateApproval: settings.separateApproval, approverCount: approvers }),
  };
});

/* ------------------------------------------------------------------ AP aging */

type Dated = { d: string; c: string };
const dated = (rows: readonly Dated[] | null): DatedAmount[] =>
  (rows ?? []).map((row) => ({ date: row.d, cents: BigInt(row.c) }));

/** The raw rows for AP aging as of a date, read without a right check (the callers check). */
export const apAgingInputs = scoped(async function apAgingInputs(
  ctx: DomainContext,
  asOf: string,
  vendorId: string | null = null,
): Promise<{ bills: ApBill[]; credits: ApCredit[] }> {
  const vendor = vendorId ? sql`and b.vendor_id = ${vendorId}::uuid` : sql``;
  const rows = await db.execute<{
    id: string;
    kind: 'bill' | 'vendor_credit';
    number: string | null;
    vendor_id: string;
    bill_date: string;
    due_date: string | null;
    total: string;
    reductions: Dated[] | null;
  }>(
    sql`select b.id, b.kind, b.number, b.vendor_id, b.bill_date::text, b.due_date::text, b.total_cents::text as total,
               (select json_agg(json_build_object('d', a.applied_on::text, 'c', a.amount_cents::text)) from ledger.bill_payment_applications a
                 where a.org_id = b.org_id and a.removed_at is null and a.applied_on <= ${asOf}::date
                   and ((b.kind = 'bill' and a.bill_id = b.id) or (b.kind = 'vendor_credit' and a.vendor_credit_id = b.id))) as reductions
          from ledger.bills b
         where b.org_id = ${ctx.orgId}::uuid and b.deleted_at is null and b.status not in ('draft', 'void') and b.bill_date <= ${asOf}::date ${vendor}`,
  );
  const bills: ApBill[] = [];
  const credits: ApCredit[] = [];
  for (const row of rows.rows) {
    if (row.kind === 'bill')
      bills.push({
        id: row.id,
        number: row.number,
        vendorId: row.vendor_id,
        billDate: row.bill_date,
        dueDate: row.due_date,
        totalCents: BigInt(row.total),
        reductions: dated(row.reductions),
      });
    else
      credits.push({
        id: row.id,
        number: row.number,
        vendorId: row.vendor_id,
        date: row.bill_date,
        totalCents: BigInt(row.total),
        reductions: dated(row.reductions),
      });
  }
  return { bills, credits };
});

export type BucketCents = Readonly<Record<AgingBucket, string>>;

export interface ApAgingVendor {
  readonly vendorId: string;
  readonly name: string;
  readonly buckets: BucketCents;
  readonly creditsCents: string;
  readonly totalCents: string;
  readonly pastDueCents: string;
  readonly bills: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly billDate: string;
    readonly dueDate: string | null;
    readonly daysPastDue: number;
    readonly bucket: AgingBucket;
    readonly balanceCents: string;
  }[];
  readonly credits: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly leftCents: string;
  }[];
}

export interface ApAgingReport {
  readonly asOf: string;
  readonly today: string;
  readonly vendors: readonly ApAgingVendor[];
  readonly totals: BucketCents;
  readonly creditsCents: string;
  readonly openCents: string;
  readonly pastDueCents: string;
  readonly totalCents: string;
  /** The Bills to pay account as of the date, from the books. Equal to `totalCents` (SPEC 13 Phase 4). */
  readonly booksCents: string;
}

const wire = (buckets: Readonly<Record<AgingBucket, bigint>>): BucketCents =>
  Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket, buckets[bucket].toString()])) as Record<
    AgingBucket,
    string
  >;

/** The Bills to pay (AP) account as of a date, credit minus debit, from the journal. */
export const apBalanceAsOf = scoped(async function apBalanceAsOf(
  ctx: DomainContext,
  asOf: string,
): Promise<bigint> {
  const result = await db.execute<{ net: string }>(
    sql`select coalesce(sum(l.credit_cents - l.debit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
         where l.org_id = ${ctx.orgId}::uuid and a.system_key = 'ap' and l.entry_date <= ${asOf}::date`,
  );
  return BigInt(result.rows[0]?.net ?? '0');
});

export const apAgingReport = scoped(async function apAgingReport(
  ctx: DomainContext,
  asOf?: string | null,
): Promise<ApAgingReport> {
  await requireRight(ctx, 'ap:read');
  return readApAging(ctx, asOf);
});

/** The same report without the reader's right: only for the month end close, which stores it. */
export const readApAging = scoped(async function readApAging(
  ctx: DomainContext,
  asOf?: string | null,
): Promise<ApAgingReport> {
  const today = await orgToday(ctx);
  const date = asOf && isIsoDate(asOf) ? asOf : today;
  if (asOf && !isIsoDate(asOf)) throw invalid('Pick the as of date again.', { asOf: 'Not a date.' });
  const { bills, credits } = await apAgingInputs(ctx, date);
  const result = agePayables(bills, credits, date);
  const ids = result.vendors.map((row) => row.vendorId);
  const names = ids.length
    ? await db.execute<{ id: string; name: string }>(
        sql`select id, name from core.vendors where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      )
    : { rows: [] };
  const nameOf = new Map(names.rows.map((row) => [row.id, row.name]));
  const books = await apBalanceAsOf(ctx, date);
  return {
    asOf: date,
    today,
    vendors: result.vendors.map((row) => ({
      vendorId: row.vendorId,
      name: nameOf.get(row.vendorId) ?? 'Vendor',
      buckets: wire(row.buckets),
      creditsCents: row.creditsCents.toString(),
      totalCents: row.totalCents.toString(),
      pastDueCents: row.pastDueCents.toString(),
      bills: row.bills.map((bill) => ({
        id: bill.id,
        number: bill.number,
        billDate: bill.billDate,
        dueDate: bill.dueDate,
        daysPastDue: bill.daysPastDue,
        bucket: bill.bucket,
        balanceCents: bill.balanceCents.toString(),
      })),
      credits: row.credits.map((credit) => ({
        id: credit.id,
        number: credit.number,
        leftCents: credit.leftCents.toString(),
      })),
    })),
    totals: wire(result.totals),
    creditsCents: result.creditsCents.toString(),
    openCents: result.openCents.toString(),
    pastDueCents: result.pastDueCents.toString(),
    totalCents: result.totalCents.toString(),
    booksCents: books.toString(),
  };
});

const dollars = (cents: string): string => {
  const value = BigInt(cents);
  const abs = value < BigInt(0) ? -value : value;
  return `${value < BigInt(0) ? '-' : ''}${(abs / BigInt(100)).toString()}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
};

/** AP aging as CSV (export:run): one row per vendor, or per bill with `detail`. Logged as `export.run`. */
export const apAgingCsv = scoped(async function apAgingCsv(
  ctx: DomainContext,
  asOf: string | null,
  detail: boolean,
): Promise<{ readonly fileName: string; readonly csv: string }> {
  await requireRight(ctx, 'export:run');
  const report = await apAgingReport(ctx, asOf);
  const csv = detail
    ? toCsv(
        ['vendor', 'bill', 'bill_date', 'due_date', 'days_past_due', 'bucket', 'open'],
        report.vendors.flatMap((row) =>
          row.bills.map((bill) => [
            row.name,
            bill.number ?? '',
            bill.billDate,
            bill.dueDate ?? '',
            String(bill.daysPastDue),
            bill.bucket,
            dollars(bill.balanceCents),
          ]),
        ),
      )
    : toCsv(
        ['vendor', 'current', 'days_1_30', 'days_31_60', 'days_61_90', 'over_90', 'credits', 'total'],
        [
          ...report.vendors.map((row) => [
            row.name,
            ...AGING_BUCKETS.map((bucket) => dollars(row.buckets[bucket])),
            dollars(row.creditsCents),
            dollars(row.totalCents),
          ]),
          [
            'Total',
            ...AGING_BUCKETS.map((bucket) => dollars(report.totals[bucket])),
            dollars(report.creditsCents),
            dollars(report.totalCents),
          ],
        ],
      );
  await db.transaction((tx) =>
    logActivity(tx, ctx, {
      verb: 'export.run',
      entityType: 'report',
      meta: { report: detail ? 'ap-aging-detail' : 'ap-aging', asOf: report.asOf },
    }),
  );
  return {
    fileName: exportFileName(detail ? 'ap-aging-detail' : 'ap-aging', ctx.orgSlug, null, report.asOf),
    csv,
  };
});

/* ------------------------------------------------------------------ a vendor's money */

export interface VendorMoney {
  readonly openCents: string;
  readonly pastDueCents: string;
  readonly creditsCents: string;
  readonly openBills: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly vendorRef: string | null;
    readonly billDate: string;
    readonly dueDate: string | null;
    readonly status: string;
    readonly balanceCents: string;
    readonly daysPastDue: number | null;
  }[];
  readonly payments: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly paidOn: string;
    readonly method: string;
    readonly reference: string | null;
    readonly amountCents: string;
    readonly voided: boolean;
    readonly bills: readonly string[];
  }[];
  readonly byYear: readonly {
    readonly year: number;
    readonly billedCents: string;
    readonly paidCents: string;
  }[];
}

export const vendorMoney = scoped(async function vendorMoney(
  ctx: DomainContext,
  vendorId: string,
): Promise<VendorMoney | null> {
  await requireRight(ctx, 'ap:read');
  if (!isUuid(vendorId)) return null;
  const today = await orgToday(ctx);
  const [open, payments, years] = await Promise.all([
    db.execute<{
      id: string;
      number: string | null;
      vendor_ref: string | null;
      bill_date: string;
      due_date: string | null;
      status: string;
      kind: string;
      balance: string;
    }>(
      sql`select id, number, vendor_ref, bill_date::text, due_date::text, status, kind, balance_cents::text as balance from ledger.bills
           where org_id = ${ctx.orgId}::uuid and vendor_id = ${vendorId}::uuid and deleted_at is null and status in ('approved', 'scheduled') and balance_cents > 0
           order by coalesce(due_date, bill_date)`,
    ),
    db.execute<{
      id: string;
      number: string | null;
      paid_on: string;
      method: string;
      reference: string | null;
      amount: string;
      voided: boolean;
      bills: string[] | null;
    }>(
      sql`select p.id, p.number, p.paid_on::text, p.method, p.reference, p.amount_cents::text as amount, p.voided_at is not null as voided,
                 (select array_agg(b.number order by b.number) from ledger.bill_payment_applications a join ledger.bills b on b.org_id = a.org_id and b.id = a.bill_id
                   where a.org_id = p.org_id and a.bill_payment_id = p.id) as bills
            from ledger.bill_payments p where p.org_id = ${ctx.orgId}::uuid and p.vendor_id = ${vendorId}::uuid order by p.paid_on desc, p.created_at desc limit 50`,
    ),
    db.execute<{ year: number; billed: string; paid: string }>(
      sql`with billed as (select extract(year from bill_date)::int as year, sum(case when kind = 'bill' then total_cents else -total_cents end) as cents from ledger.bills
                           where org_id = ${ctx.orgId}::uuid and vendor_id = ${vendorId}::uuid and deleted_at is null and status not in ('draft', 'void') group by 1),
               paid as (select extract(year from paid_on)::int as year, sum(amount_cents) as cents from ledger.bill_payments
                         where org_id = ${ctx.orgId}::uuid and vendor_id = ${vendorId}::uuid and voided_at is null group by 1)
          select coalesce(b.year, p.year) as year, coalesce(b.cents, 0)::text as billed, coalesce(p.cents, 0)::text as paid
            from billed b full outer join paid p on p.year = b.year order by 1 desc`,
    ),
  ]);
  const bills = open.rows.filter((row) => row.kind === 'bill');
  const credits = open.rows.filter((row) => row.kind === 'vendor_credit');
  const sum = (rows: readonly { balance: string }[]) =>
    rows.reduce((total, row) => total + BigInt(row.balance), BigInt(0));
  return {
    openCents: sum(bills).toString(),
    pastDueCents: sum(bills.filter((row) => row.due_date && row.due_date < today)).toString(),
    creditsCents: sum(credits).toString(),
    openBills: open.rows.map((row) => ({
      id: row.id,
      number: row.number,
      vendorRef: row.vendor_ref,
      billDate: row.bill_date,
      dueDate: row.due_date,
      status: row.kind === 'vendor_credit' ? 'credit' : row.status,
      balanceCents: row.balance,
      daysPastDue: row.kind === 'bill' && row.due_date ? daysBetween(row.due_date, today) : null,
    })),
    payments: payments.rows.map((row) => ({
      id: row.id,
      number: row.number,
      paidOn: row.paid_on,
      method: row.method,
      reference: row.reference,
      amountCents: row.amount,
      voided: row.voided,
      bills: (row.bills ?? []).filter((value): value is string => Boolean(value)),
    })),
    byYear: years.rows.map((row) => ({ year: row.year, billedCents: row.billed, paidCents: row.paid })),
  };
});

/* ------------------------------------------------------------------ home and the badge */

export interface BillsHome {
  readonly dueSoonCents: string;
  readonly dueSoonCount: number;
  readonly pastDueCents: string;
  readonly pastDueCount: number;
  readonly waitingForMe: number;
  readonly waitingAll: number;
  readonly sentBackToMe: number;
  readonly drafts: number;
  readonly receiptFlags: number;
}

/** Money home's bill facts: due in the next 7 days, past due, and what waits for approval. */
export const billsHome = scoped(async function billsHome(ctx: DomainContext): Promise<BillsHome> {
  await requireRight(ctx, 'ap:read');
  const today = await orgToday(ctx);
  const week = addDays(today, 7);
  const me = actorUserId(ctx);
  const result = await db.execute<{
    soon: string;
    soon_n: number;
    late: string;
    late_n: number;
    mine: number;
    waiting: number;
    back: number;
    drafts: number;
    flags: number;
  }>(
    sql`select
          coalesce(sum(balance_cents) filter (where kind = 'bill' and status in ('approved', 'scheduled') and coalesce(pay_on, due_date, bill_date) between ${today}::date and ${week}::date), 0)::text as soon,
          count(*) filter (where kind = 'bill' and status in ('approved', 'scheduled') and coalesce(pay_on, due_date, bill_date) between ${today}::date and ${week}::date)::int as soon_n,
          coalesce(sum(balance_cents) filter (where kind = 'bill' and status in ('approved', 'scheduled') and due_date < ${today}::date), 0)::text as late,
          count(*) filter (where kind = 'bill' and status in ('approved', 'scheduled') and due_date < ${today}::date)::int as late_n,
          count(*) filter (where status = 'draft' and approval_requested_at is not null and approver_id = ${me}::uuid)::int as mine,
          count(*) filter (where status = 'draft' and approval_requested_at is not null)::int as waiting,
          count(*) filter (where status = 'draft' and sent_back_note is not null and created_by = ${me}::uuid)::int as back,
          count(*) filter (where status = 'draft' and approval_requested_at is null)::int as drafts,
          count(*) filter (where status = 'draft' and (checks -> 'receipt' ->> 'flagged')::boolean)::int as flags
          from ledger.bills where org_id = ${ctx.orgId}::uuid and deleted_at is null`,
  );
  const row = result.rows[0]!;
  return {
    dueSoonCents: row.soon,
    dueSoonCount: row.soon_n,
    pastDueCents: row.late,
    pastDueCount: row.late_n,
    waitingForMe: row.mine,
    waitingAll: row.waiting,
    sentBackToMe: row.back,
    drafts: row.drafts,
    receiptFlags: row.flags,
  };
});

/** The Bills badge: bills waiting for this person's approval. Null when they cannot approve bills. */
export const billsWaitingCount = scoped(async function billsWaitingCount(
  ctx: DomainContext,
  canApprove: boolean,
): Promise<number | null> {
  if (!canApprove) return null;
  const me = actorUserId(ctx);
  if (!me) return 0;
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ledger.bills where org_id = ${ctx.orgId}::uuid and deleted_at is null and status = 'draft' and approval_requested_at is not null and approver_id = ${me}::uuid`,
  );
  return result.rows[0]?.n ?? 0;
});

/* ------------------------------------------------------------------ what a bill's buttons need */

export interface BillActionData {
  readonly accounts: readonly {
    readonly id: string;
    readonly label: string;
    readonly kind: 'bank' | 'card';
    readonly balanceCents: string;
  }[];
  /** For a vendor credit: the vendor's open bills. For a bill: the vendor's credits with money left. */
  readonly partners: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly vendorRef: string | null;
    readonly billDate: string;
    readonly balanceCents: string;
  }[];
}

export const billActionData = scoped(async function billActionData(
  ctx: DomainContext,
  bill: { readonly id: string; readonly kind: 'bill' | 'vendor_credit'; readonly vendorId: string },
): Promise<BillActionData> {
  await requireRight(ctx, 'ap:read');
  const today = await orgToday(ctx);
  const [accounts, partners] = await Promise.all([
    db.execute<{ id: string; label: string; subtype: 'bank' | 'card' }>(
      sql`select id, number || ' ' || name as label, subtype from ledger.accounts where org_id = ${ctx.orgId}::uuid and archived_at is null and subtype in ('bank', 'card') order by subtype, number`,
    ),
    db.execute<{
      id: string;
      number: string | null;
      vendor_ref: string | null;
      bill_date: string;
      balance: string;
    }>(
      sql`select id, number, vendor_ref, bill_date::text, balance_cents::text as balance from ledger.bills
           where org_id = ${ctx.orgId}::uuid and vendor_id = ${bill.vendorId}::uuid and deleted_at is null and balance_cents > 0 and id <> ${bill.id}::uuid
             and ${bill.kind === 'vendor_credit' ? sql`kind = 'bill' and status in ('approved', 'scheduled')` : sql`kind = 'vendor_credit' and status = 'approved'`}
           order by coalesce(due_date, bill_date), number`,
    ),
  ]);
  return {
    accounts: await Promise.all(
      accounts.rows.map(async (row) => ({
        id: row.id,
        label: row.label,
        kind: row.subtype,
        balanceCents: (await accountBalanceAsOf(db, ctx, row.id, today)).toString(),
      })),
    ),
    partners: partners.rows.map((row) => ({
      id: row.id,
      number: row.number,
      vendorRef: row.vendor_ref,
      billDate: row.bill_date,
      balanceCents: row.balance,
    })),
  };
});
