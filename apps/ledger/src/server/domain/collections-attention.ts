/**
 * What needs someone on the Collections page (docs/ledger/SPEC.md 6): write offs waiting for
 * approval, promises to pay missed in the last 30 days, and open disputes. The same rows Home counts
 * under "Needs you" (`needsYou` in home.ts), so every Home item lands on a list it can be acted on from.
 * Needs `money:read`. Cents leave as decimal strings.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { requireRight } from './access';
import type { DomainContext } from './_shared';

export interface WaitingWriteOff {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly amountCents: string;
  readonly date: string;
  readonly reason: string;
  readonly askedBy: string | null;
}

export interface MissedPromise {
  readonly id: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly promisedDate: string;
  readonly amountCents: string | null;
  readonly note: string | null;
  readonly invoiceNumbers: readonly string[];
  readonly missedOn: string;
}

export interface OpenDispute {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly lineDescription: string;
  readonly amountCents: string;
  readonly reason: string;
  readonly openedOn: string;
}

export interface CollectionsAttention {
  readonly writeOffsWaiting: readonly WaitingWriteOff[];
  readonly promisesMissed: readonly MissedPromise[];
  readonly disputesOpen: readonly OpenDispute[];
}

/** The lists behind Home's write off, missed promise and dispute items, oldest first. */
export const collectionsAttention = scoped(async function collectionsAttention(
  ctx: DomainContext,
): Promise<CollectionsAttention> {
  await requireRight(ctx, 'money:read');
  const [writeOffs, promises, disputes] = await Promise.all([
    db.execute<{
      id: string;
      number: string;
      customer_id: string;
      customer: string;
      amount: string;
      date: string;
      reason: string;
      asked_by: string | null;
    }>(
      sql`select w.id, coalesce(i.number, 'Draft') as number, i.customer_id, c.name as customer, w.amount_cents::text as amount,
                 w.write_off_date::text as date, w.reason, u.name as asked_by
            from ledger.write_offs w
            join ledger.invoices i on i.org_id = w.org_id and i.id = w.invoice_id
            join core.customers c on c.org_id = i.org_id and c.id = i.customer_id
            left join core."user" u on u.id = w.created_by
           where w.org_id = ${ctx.orgId}::uuid and w.status = 'waiting_approval'
           order by w.created_at, w.id`,
    ),
    db.execute<{
      id: string;
      customer_id: string;
      customer: string;
      promised_date: string;
      amount: string | null;
      note: string | null;
      numbers: string[] | null;
      missed_on: string;
    }>(
      sql`select p.id, p.customer_id, c.name as customer, p.promised_date::text, p.amount_cents::text as amount, p.note,
                 (select array_agg(i.number order by i.number) from ledger.invoices i
                   where i.org_id = p.org_id and i.id = any(p.invoice_ids) and i.number is not null) as numbers,
                 p.resolved_at::date::text as missed_on
            from ledger.promises p
            join core.customers c on c.org_id = p.org_id and c.id = p.customer_id
           where p.org_id = ${ctx.orgId}::uuid and p.status = 'missed' and p.resolved_at > now() - interval '30 days'
           order by p.resolved_at desc, p.id`,
    ),
    db.execute<{
      id: string;
      number: string;
      customer_id: string;
      customer: string;
      line: string;
      amount: string;
      reason: string;
      opened_on: string;
    }>(
      sql`select d.id, coalesce(i.number, 'Draft') as number, i.customer_id, c.name as customer, coalesce(l.description, 'A line') as line,
                 d.amount_cents::text as amount, d.reason, d.opened_on::text
            from ledger.disputes d
            join ledger.invoices i on i.org_id = d.org_id and i.id = d.invoice_id
            join core.customers c on c.org_id = i.org_id and c.id = i.customer_id
            left join ledger.invoice_lines l on l.org_id = d.org_id and l.id = d.invoice_line_id
           where d.org_id = ${ctx.orgId}::uuid and d.status = 'open'
           order by d.opened_on, d.id`,
    ),
  ]);
  return {
    writeOffsWaiting: writeOffs.rows.map((row) => ({
      id: row.id,
      invoiceNumber: row.number,
      customerId: row.customer_id,
      customerName: row.customer,
      amountCents: row.amount,
      date: row.date,
      reason: row.reason,
      askedBy: row.asked_by,
    })),
    promisesMissed: promises.rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      customerName: row.customer,
      promisedDate: row.promised_date,
      amountCents: row.amount,
      note: row.note,
      invoiceNumbers: row.numbers ?? [],
      missedOn: row.missed_on,
    })),
    disputesOpen: disputes.rows.map((row) => ({
      id: row.id,
      invoiceNumber: row.number,
      customerId: row.customer_id,
      customerName: row.customer,
      lineDescription: row.line,
      amountCents: row.amount,
      reason: row.reason,
      openedOn: row.opened_on,
    })),
  };
});
