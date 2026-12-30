/**
 * Aging as of any date (docs/ledger/SPEC.md 4.6.1) and the Collections page (6): the rows behind
 * every sent invoice, credit note and payment, aged by `src/lib/calc/aging.ts`, with each
 * customer's last reminder, pending promise and collections owner. Every read needs `money:read`.
 * Cents leave as decimal strings.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import {
  ageReceivables,
  AGING_BUCKETS,
  type AgingBucket,
  type AgingCredit,
  type AgingInvoice,
  type AgingResult,
  type DatedAmount,
} from '@/lib/calc/aging';
import { isIsoDate } from '@/lib/dates';
import { exportFileName, toCsv } from '@/lib/csv';
import { requireRight } from './access';
import { logActivity } from './activity';
import { orgToday } from './invoices';
import { isUuid, type DomainContext } from './_shared';

type Dated = { d: string; c: string };
const dated = (rows: readonly Dated[] | null): DatedAmount[] =>
  (rows ?? []).map((row) => ({ date: row.d, cents: BigInt(row.c) }));

/**
 * The raw rows for aging, read without a right check (the callers check). Only documents with
 * something left as of the date come back (a settled one ages to nothing), so a year of paid
 * invoices costs one grouped sum, not a row each (SPEC 14: aging under 500 ms on the load fixture).
 */
export const agingInputs = scoped(async function agingInputs(
  ctx: DomainContext,
  asOf: string,
  customerId: string | null = null,
): Promise<{ invoices: AgingInvoice[]; credits: AgingCredit[] }> {
  const customer = customerId ? sql`and x.customer_id = ${customerId}::uuid` : sql``;
  const invoiceRows = await db.execute<{
    id: string;
    number: string | null;
    customer_id: string;
    issue_date: string;
    due_date: string | null;
    total: string;
    reductions: Dated[] | null;
    disputes: { o: string; r: string | null; c: string }[] | null;
  }>(
    sql`with reduced as (
          select r.id, sum(r.c) as c from (
            select a.invoice_id as id, a.amount_cents as c from ledger.payment_applications a
             where a.org_id = ${ctx.orgId}::uuid and a.invoice_id is not null and a.removed_at is null and a.applied_on <= ${asOf}::date
            union all
            select w.invoice_id, w.amount_cents from ledger.write_offs w
             where w.org_id = ${ctx.orgId}::uuid and w.status = 'posted' and w.write_off_date <= ${asOf}::date) r
          group by r.id)
        select x.id, x.number, x.customer_id, x.issue_date::text, x.due_date::text, x.total_cents::text as total,
               (select json_agg(json_build_object('d', r.d, 'c', r.c)) from (
                  select a.applied_on::text as d, a.amount_cents::text as c from ledger.payment_applications a
                   where a.org_id = x.org_id and a.invoice_id = x.id and a.removed_at is null and a.applied_on <= ${asOf}::date
                  union all
                  select w.write_off_date::text, w.amount_cents::text from ledger.write_offs w
                   where w.org_id = x.org_id and w.invoice_id = x.id and w.status = 'posted' and w.write_off_date <= ${asOf}::date) r) as reductions,
               (select json_agg(json_build_object('o', d.opened_on::text, 'r', d.resolved_on::text, 'c', d.amount_cents::text)) from ledger.disputes d
                 where d.org_id = x.org_id and d.invoice_id = x.id and d.opened_on <= ${asOf}::date) as disputes
          from ledger.invoices x
          left join reduced on reduced.id = x.id
         where x.org_id = ${ctx.orgId}::uuid and x.kind = 'invoice' and x.deleted_at is null and x.status not in ('draft', 'void') and x.issue_date <= ${asOf}::date ${customer}
           and x.total_cents <> coalesce(reduced.c, 0)`,
  );
  const creditRows = await db.execute<{
    id: string;
    kind: 'credit_note' | 'payment';
    number: string | null;
    customer_id: string;
    d: string;
    amount: string;
    reductions: Dated[] | null;
  }>(
    sql`with used as (
          select r.id, sum(r.c) as c from (
            select coalesce(a.credit_note_id, a.payment_id) as id, a.amount_cents as c from ledger.payment_applications a
             where a.org_id = ${ctx.orgId}::uuid and (a.credit_note_id is not null or a.payment_id is not null) and a.removed_at is null and a.applied_on <= ${asOf}::date
            union all
            select coalesce(p.refund_of_credit_note_id, p.refund_of_payment_id), p.amount_cents from ledger.payments p
             where p.org_id = ${ctx.orgId}::uuid and p.kind = 'refund' and (p.refund_of_credit_note_id is not null or p.refund_of_payment_id is not null) and p.received_on <= ${asOf}::date) r
          group by r.id)
        select x.id, 'credit_note' as kind, x.number, x.customer_id, x.issue_date::text as d, x.total_cents::text as amount,
               (select json_agg(json_build_object('d', r.d, 'c', r.c)) from (
                  select a.applied_on::text as d, a.amount_cents::text as c from ledger.payment_applications a
                   where a.org_id = x.org_id and a.credit_note_id = x.id and a.removed_at is null and a.applied_on <= ${asOf}::date
                  union all
                  select p.received_on::text, p.amount_cents::text from ledger.payments p
                   where p.org_id = x.org_id and p.kind = 'refund' and p.refund_of_credit_note_id = x.id and p.received_on <= ${asOf}::date) r) as reductions
          from ledger.invoices x
          left join used on used.id = x.id
         where x.org_id = ${ctx.orgId}::uuid and x.kind = 'credit_note' and x.deleted_at is null and x.status not in ('draft', 'void') and x.issue_date <= ${asOf}::date ${customer}
           and x.total_cents <> coalesce(used.c, 0)
        union all
        select x.id, 'payment', x.number, x.customer_id, x.received_on::text, x.amount_cents::text,
               (select json_agg(json_build_object('d', r.d, 'c', r.c)) from (
                  select a.applied_on::text as d, a.amount_cents::text as c from ledger.payment_applications a
                   where a.org_id = x.org_id and a.payment_id = x.id and a.removed_at is null and a.applied_on <= ${asOf}::date
                  union all
                  select p.received_on::text, p.amount_cents::text from ledger.payments p
                   where p.org_id = x.org_id and p.kind = 'refund' and p.refund_of_payment_id = x.id and p.received_on <= ${asOf}::date) r)
          from ledger.payments x
          left join used on used.id = x.id
         where x.org_id = ${ctx.orgId}::uuid and x.kind = 'received' and x.voided_at is null and x.received_on <= ${asOf}::date ${customer}
           and x.amount_cents <> coalesce(used.c, 0)`,
  );
  return {
    invoices: invoiceRows.rows.map((row) => ({
      id: row.id,
      number: row.number,
      customerId: row.customer_id,
      issueDate: row.issue_date,
      dueDate: row.due_date,
      totalCents: BigInt(row.total),
      reductions: dated(row.reductions),
      disputes: (row.disputes ?? []).map((span) => ({
        openedOn: span.o,
        resolvedOn: span.r,
        cents: BigInt(span.c),
      })),
    })),
    credits: creditRows.rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      number: row.number,
      customerId: row.customer_id,
      date: row.d,
      amountCents: BigInt(row.amount),
      reductions: dated(row.reductions),
    })),
  };
});

/** Aging as of a date, without a right check (the tick, the statement and the tests read it too). */
export const agingAsOf = scoped(async function agingAsOf(
  ctx: DomainContext,
  asOf: string,
  customerId: string | null = null,
): Promise<AgingResult> {
  if (!isIsoDate(asOf)) throw invalid('Pick the as of date again.', { asOf: 'Not a date.' });
  const { invoices, credits } = await agingInputs(ctx, asOf, customerId);
  return ageReceivables(invoices, credits, asOf);
});

/* ------------------------------------------------------------------ the wire shape */

export type BucketCents = Readonly<Record<AgingBucket, string>>;

export interface AgingInvoiceRow {
  readonly id: string;
  readonly number: string | null;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly daysPastDue: number;
  readonly bucket: AgingBucket;
  readonly balanceCents: string;
  readonly disputedCents: string;
}

export interface AgingCustomer {
  readonly customerId: string;
  readonly name: string;
  readonly code: string;
  readonly buckets: BucketCents;
  readonly inDisputeCents: string;
  readonly creditsCents: string;
  readonly totalCents: string;
  readonly pastDueCents: string;
  readonly oldestDaysPastDue: number | null;
  readonly oldestNumber: string | null;
  readonly lastReminderOn: string | null;
  readonly promise: {
    readonly id: string;
    readonly promisedDate: string;
    readonly amountCents: string | null;
  } | null;
  readonly remindersOn: boolean;
  readonly ownerName: string | null;
  readonly billingEmails: readonly string[];
  readonly invoices: readonly AgingInvoiceRow[];
  readonly credits: readonly {
    readonly id: string;
    readonly kind: 'credit_note' | 'payment';
    readonly number: string | null;
    readonly leftCents: string;
  }[];
}

export interface AgingReport {
  readonly asOf: string;
  readonly today: string;
  readonly customers: readonly AgingCustomer[];
  readonly totals: BucketCents;
  readonly inDisputeCents: string;
  readonly creditsCents: string;
  readonly totalCents: string;
  readonly openCents: string;
  readonly pastDueCents: string;
}

const wireBuckets = (buckets: Readonly<Record<AgingBucket, bigint>>): BucketCents =>
  Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket, buckets[bucket].toString()])) as Record<
    AgingBucket,
    string
  >;

/** The Collections page and the AR aging report: every customer with money open or a credit, worst first. */
export const agingReport = scoped(async function agingReport(
  ctx: DomainContext,
  asOf?: string | null,
  customerId?: string | null,
): Promise<AgingReport> {
  await requireRight(ctx, 'money:read');
  return readAging(ctx, asOf, customerId);
});

/** The same report without the reader's right: only for the month end close, which stores it. */
export const readAging = scoped(async function readAging(
  ctx: DomainContext,
  asOf?: string | null,
  customerId?: string | null,
): Promise<AgingReport> {
  const today = await orgToday(ctx);
  const date = asOf && isIsoDate(asOf) ? asOf : today;
  const result = await agingAsOf(ctx, date, customerId && isUuid(customerId) ? customerId : null);
  const ids = result.customers.map((row) => row.customerId);
  const facts = ids.length
    ? await db.execute<{
        id: string;
        name: string;
        code: string;
        reminders: boolean | null;
        owner: string | null;
        emails: string[] | null;
        last_reminder: string | null;
        promise_id: string | null;
        promised_date: string | null;
        promise_amount: string | null;
      }>(
        sql`select c.id, c.name, c.code, p.reminders_enabled as reminders, u.name as owner, p.billing_emails as emails,
                   (select max(e.created_at)::date::text from ledger.emails e where e.org_id = c.org_id and e.kind = 'reminder' and e.entity_type = 'customer' and e.entity_id = c.id) as last_reminder,
                   pr.id as promise_id, pr.promised_date::text, pr.amount_cents::text as promise_amount
              from core.customers c
              left join ledger.customer_profiles p on p.org_id = c.org_id and p.customer_id = c.id
              left join core."user" u on u.id = p.collections_owner_id
              left join lateral (select id, promised_date, amount_cents from ledger.promises where org_id = c.org_id and customer_id = c.id and status = 'pending' order by promised_date limit 1) pr on true
             where c.org_id = ${ctx.orgId}::uuid and c.id in (${sql.join(
               ids.map((id) => sql`${id}::uuid`),
               sql`, `,
             )})`,
      )
    : { rows: [] };
  const byId = new Map(facts.rows.map((row) => [row.id, row]));
  return {
    asOf: date,
    today,
    customers: result.customers.map((row): AgingCustomer => {
      const fact = byId.get(row.customerId);
      const oldest = row.invoices.find((invoice) => invoice.daysPastDue === row.oldestDaysPastDue) ?? null;
      return {
        customerId: row.customerId,
        name: fact?.name ?? 'Customer',
        code: fact?.code ?? '',
        buckets: wireBuckets(row.buckets),
        inDisputeCents: row.inDisputeCents.toString(),
        creditsCents: row.creditsCents.toString(),
        totalCents: row.totalCents.toString(),
        pastDueCents: row.pastDueCents.toString(),
        oldestDaysPastDue: row.oldestDaysPastDue,
        oldestNumber: oldest?.number ?? null,
        lastReminderOn: fact?.last_reminder ?? null,
        promise: fact?.promise_id
          ? { id: fact.promise_id, promisedDate: fact.promised_date!, amountCents: fact.promise_amount }
          : null,
        remindersOn: fact?.reminders ?? true,
        ownerName: fact?.owner ?? null,
        billingEmails: fact?.emails ?? [],
        invoices: row.invoices.map((invoice) => ({
          id: invoice.id,
          number: invoice.number,
          issueDate: invoice.issueDate,
          dueDate: invoice.dueDate,
          daysPastDue: invoice.daysPastDue,
          bucket: invoice.bucket,
          balanceCents: invoice.balanceCents.toString(),
          disputedCents: invoice.disputedCents.toString(),
        })),
        credits: row.credits.map((credit) => ({
          id: credit.id,
          kind: credit.kind,
          number: credit.number,
          leftCents: credit.leftCents.toString(),
        })),
      };
    }),
    totals: wireBuckets(result.totals),
    inDisputeCents: result.inDisputeCents.toString(),
    creditsCents: result.creditsCents.toString(),
    totalCents: result.totalCents.toString(),
    openCents: result.openCents.toString(),
    pastDueCents: result.pastDueCents.toString(),
  };
});

/** The number of open invoices past due today, for the Collections badge. Null when the reader may not see money. */
export const overdueCount = scoped(async function overdueCount(
  ctx: DomainContext,
  canSeeMoney: boolean,
): Promise<number | null> {
  if (!canSeeMoney) return null;
  const today = await orgToday(ctx);
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ledger.invoices where org_id = ${ctx.orgId}::uuid and kind = 'invoice' and status in ('sent', 'partially_paid') and deleted_at is null and due_date < ${today}::date`,
  );
  return result.rows[0]?.n ?? 0;
});

const dollars = (cents: string): string => {
  const value = BigInt(cents);
  const sign = value < BigInt(0) ? '-' : '';
  const abs = value < BigInt(0) ? -value : value;
  return `${sign}${(abs / BigInt(100)).toString()}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
};

/** The AR aging report as CSV (export:run): one row per customer, or per invoice with `detail`. Logged as `export.run`. */
export const agingCsv = scoped(async function agingCsv(
  ctx: DomainContext,
  asOf: string | null,
  detail: boolean,
): Promise<{ readonly fileName: string; readonly csv: string }> {
  await requireRight(ctx, 'export:run');
  const report = await agingReport(ctx, asOf);
  const csv = detail
    ? toCsv(
        ['customer', 'invoice', 'issue_date', 'due_date', 'days_past_due', 'bucket', 'open', 'in_dispute'],
        report.customers.flatMap((row) =>
          row.invoices.map((invoice) => [
            row.name,
            invoice.number ?? '',
            invoice.issueDate,
            invoice.dueDate ?? '',
            String(invoice.daysPastDue),
            invoice.bucket,
            dollars(invoice.balanceCents),
            dollars(invoice.disputedCents),
          ]),
        ),
      )
    : toCsv(
        [
          'customer',
          'current',
          'days_1_30',
          'days_31_60',
          'days_61_90',
          'over_90',
          'in_dispute',
          'credits',
          'total',
        ],
        [
          ...report.customers.map((row) => [
            row.name,
            ...AGING_BUCKETS.map((bucket) => dollars(row.buckets[bucket])),
            dollars(row.inDisputeCents),
            dollars(row.creditsCents),
            dollars(row.totalCents),
          ]),
          [
            'Total',
            ...AGING_BUCKETS.map((bucket) => dollars(report.totals[bucket])),
            dollars(report.inDisputeCents),
            dollars(report.creditsCents),
            dollars(report.totalCents),
          ],
        ],
      );
  await db.transaction((tx) =>
    logActivity(tx, ctx, {
      verb: 'export.run',
      entityType: 'report',
      meta: { report: detail ? 'ar-aging-detail' : 'ar-aging', asOf: report.asOf },
    }),
  );
  return {
    fileName: exportFileName(detail ? 'ar-aging-detail' : 'ar-aging', ctx.orgSlug, null, report.asOf),
    csv,
  };
});
