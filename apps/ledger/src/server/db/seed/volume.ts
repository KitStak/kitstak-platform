/**
 * Seed step 6b (polish round 3): the everyday work that pays the bills. The story invoices of step 4
 * are the ones people talk about (INV-1042, the Copperline credit, the Apex payment); a real 3PL also
 * bills its clients every couple of weeks for picking, kitting and storage, and they pay on time.
 * This step adds those invoices, each paid in full by ACH into checking, so every finished month
 * since the opening shows a believable profit (about 12 to 20 percent) instead of a loss.
 *
 * It runs after bills and expenses, so it knows each month's costs, and before the bank and close
 * steps, so the bank statement and the closed months include it. The invoices are numbered after the
 * story invoices (INV-1030 to INV-1045 keep their numbers) and the payments after PMT-1003. Paid in
 * full, they change nothing in Collections, aging or reminders. A second run ends the same.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { createInvoiceDraft, orgToday } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { recordPayment } from '@/server/domain/payments';
import { addDays, daysInMonth, isoOf } from '@/lib/dates';

/** The profit each month aims for, in turn. */
const MARGINS = [0.16, 0.13, 0.19, 0.15, 0.18] as const;
/** Clients billed in turn, and the share of the month's billing on each of the three runs. */
const CLIENTS = ['APX', 'NVF', 'HRB', 'SMT', 'BLB', 'CPL', 'VLT'] as const;
const RUNS = [
  { day: 6, share: 0.4 },
  { day: 15, share: 0.35 },
  { day: 24, share: 0.25 },
] as const;
/** Below this the month is close enough already. */
const SMALLEST_CENTS = BigInt(50_000);
/**
 * The close step (close.ts) later books $3,500 of earned, not yet billed Apex kitting at the end of
 * the month before last and reverses it on the first of last month. Counted here so the months land
 * where they aim after the close, not before it.
 */
const LATER_ACCRUAL_CENTS = BigInt(350_000);

export interface VolumeSeedResult {
  readonly invoices: number;
  readonly months: Readonly<Record<string, string>>;
  readonly checks: Readonly<Record<string, boolean>>;
}

interface MonthMoney {
  readonly month: string;
  readonly revenue: bigint;
  readonly costs: bigint;
}

async function monthMoney(orgId: string, from: string, through: string): Promise<readonly MonthMoney[]> {
  const result = await db.execute<{ month: string; revenue: string; costs: string }>(
    sql`select to_char(l.period_month, 'YYYY-MM') as month,
               coalesce(sum(case when a.type = 'revenue' then l.credit_cents - l.debit_cents end), 0)::text as revenue,
               coalesce(sum(case when a.type in ('expense', 'cogs') then l.debit_cents - l.credit_cents end), 0)::text as costs
          from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
         where l.org_id = ${orgId}::uuid and l.entry_date between ${from}::date and ${through}::date
         group by 1 order by 1`,
  );
  return result.rows.map((row) => ({
    month: row.month,
    revenue: BigInt(row.revenue),
    costs: BigInt(row.costs),
  }));
}

/** Whole cents of `share` of `cents`. */
const part = (cents: bigint, share: number): bigint => BigInt(Math.round(Number(cents) * share));

export async function seedVolume(owner: DomainContext): Promise<VolumeSeedResult> {
  return withOrg(owner.orgId, async (): Promise<VolumeSeedResult> => {
    const orgId = owner.orgId;
    const today = await orgToday(owner);
    const opening =
      (
        await db.execute<{ d: string | null }>(
          sql`select opening_date::text as d from ledger.settings where org_id = ${orgId}::uuid`,
        )
      ).rows[0]?.d ?? addDays(today, -120);
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    const lastMonthEnd = addDays(isoOf(year, month, 1), -1);
    const firstDay = addDays(opening, 1);

    const customers = new Map(
      (
        await db.execute<{ code: string; id: string }>(
          sql`select code, id from core.customers where org_id = ${orgId}::uuid and deleted_at is null`,
        )
      ).rows.map((row) => [row.code, row.id]),
    );
    const items = new Map(
      (
        await db.execute<{ code: string; id: string; name: string; price: string; account_id: string }>(
          sql`select code, id, name, default_price::text as price, account_id from ledger.items where org_id = ${orgId}::uuid`,
        )
      ).rows.map((row) => [row.code, row]),
    );
    const checking =
      (
        await db.execute<{ id: string }>(
          sql`select id from ledger.accounts where org_id = ${orgId}::uuid and number = '1000'`,
        )
      ).rows[0]?.id ?? null;
    const pick = items.get('PICK');
    const kit = items.get('KIT');
    const stor = items.get('STOR');
    if (!pick || !kit || !stor || !checking)
      return { invoices: 0, months: {}, checks: { skippedWithoutItems: true } };

    /** Lines that come to about `cents`: picking, kitting, and storage for what is left. */
    const linesFor = (cents: bigint) => {
      const priced = (item: typeof pick, amount: bigint) => {
        const price = Math.round(Number(item.price) * 100);
        const quantity = Math.max(1, Math.round(Number(amount) / price));
        return {
          itemId: item.id,
          description: item.name,
          quantity: String(quantity),
          unitPrice: item.price,
          accountId: item.account_id,
          taxRateId: null,
          serviceDate: null,
        };
      };
      return [
        priced(pick, part(cents, 0.5)),
        priced(kit, part(cents, 0.35)),
        priced(stor, part(cents, 0.15)),
      ];
    };

    let made = 0;
    let turn = 0;
    const months: Record<string, string> = {};
    const lastMonth = lastMonthEnd.slice(0, 7);
    const accrualMonth = addDays(isoOf(year, month, 1), -32).slice(0, 7);
    const later = (row: MonthMoney): MonthMoney =>
      row.month === accrualMonth
        ? { ...row, revenue: row.revenue + LATER_ACCRUAL_CENTS }
        : row.month === lastMonth
          ? { ...row, revenue: row.revenue - LATER_ACCRUAL_CENTS }
          : row;
    const before = (await monthMoney(orgId, opening, lastMonthEnd)).map(later);
    for (const [index, row] of before.entries()) {
      const margin = MARGINS[index % MARGINS.length]!;
      const target = BigInt(Math.ceil(Number(row.costs) / (1 - margin)));
      const need = target - row.revenue;
      if (need < SMALLEST_CENTS) continue;
      const [y, m] = [Number(row.month.slice(0, 4)), Number(row.month.slice(5, 7))];
      const monthEnd = isoOf(y, m, daysInMonth(y, m));
      for (const run of RUNS) {
        const issueDate = isoOf(y, m, run.day);
        if (issueDate < firstDay || issueDate > lastMonthEnd) continue;
        const code = CLIENTS[turn % CLIENTS.length]!;
        turn += 1;
        const customerId = customers.get(code);
        if (!customerId) continue;
        const id = await createInvoiceDraft(owner, 'invoice', {
          customerId,
          issueDate,
          termsId: null,
          dueDate: null,
          poNumber: null,
          memo: `Fulfillment for ${new Date(`${issueDate}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })}.`,
          internalNote: null,
          lines: linesFor(part(need, run.share)),
        });
        const { number } = await sendInvoice(owner, id, { email: false });
        const total = BigInt((await readInvoiceDocument(owner, id)).totalCents);
        const paidOn = [addDays(issueDate, 11), monthEnd].sort()[0]!;
        await recordPayment(owner, {
          customerId,
          receivedOn: paidOn,
          method: 'ach',
          reference: `ACH ${number}`,
          amountCents: total,
          depositToAccountId: checking,
          memo: null,
          applications: [{ invoiceId: id, amountCents: total }],
        });
        made += 1;
      }
    }

    const after = (await monthMoney(orgId, opening, lastMonthEnd)).map(later);
    for (const row of after) {
      months[row.month] =
        row.revenue > BigInt(0)
          ? `${Math.round((Number(row.revenue - row.costs) / Number(row.revenue)) * 100)}%`
          : 'no income';
    }
    const open = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from ledger.invoices where org_id = ${orgId}::uuid and memo like 'Fulfillment for %' and status <> 'paid'`,
    );
    return {
      invoices: made,
      months,
      checks: {
        everyMonthProfitable: after.every((row) => row.revenue > row.costs),
        marginsBetween10And25: after.every(
          (row) =>
            row.revenue > BigInt(0) &&
            Number(row.revenue - row.costs) * 100 >= Number(row.revenue) * 10 &&
            Number(row.revenue - row.costs) * 100 <= Number(row.revenue) * 25,
        ),
        allPaidInFull: open.rows[0]!.n === 0,
      },
    };
  });
}
