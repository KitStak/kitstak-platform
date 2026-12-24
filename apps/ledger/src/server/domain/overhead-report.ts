/**
 * The Overhead report (docs/integration/OVERHEAD.md 4, SPEC 4.13): what it costs to keep the doors
 * open, by company cost category and month. Read from `journal_lines` on expense accounts whose
 * Pulse cost category is a company one (rent, utilities, equipment, salaried staff, insurance,
 * other), net of credits, grouped by the period month like the P&L, sample entries left out. Every
 * posted line counts: bills, expenses, journal entries and payroll runs. Under it each account and
 * the recurring bills with what they come to in a month. Reads need `money:read`; the CSV twin needs
 * `export:run` and writes `export.run`.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import { exportFileName, toCsv } from '@/lib/csv';
import { addMonths, isMonth } from '@/lib/calc/close';
import { monthEnd } from '@/lib/calc/accrual';
import { centsCsv } from '@/lib/calc/report-math';
import { cadenceWords, type Cadence } from '@/lib/calc/recurring';
import {
  averageMonths,
  monthlyCents,
  OVERHEAD_CATEGORY_WORDS,
  OVERHEAD_MONTHS,
  overheadMonths,
  overheadRows,
  overheadTotals,
  type OverheadRow,
} from '@/lib/calc/overhead';
import { requireRight } from './access';
import { seesRecurringBills } from './payables-view';
import { orgToday } from './invoices';
import { logExport } from './report-reads';
import type { DomainContext } from './_shared';

/** The company cost categories, in the order the report lists them (the same list Pulse keeps at company scope). */
export const OVERHEAD_CATEGORIES = Object.keys(OVERHEAD_CATEGORY_WORDS);

/** How far back the month picker goes. */
const THROUGH_CHOICES = 24;

export interface OverheadLine {
  readonly key: string;
  readonly label: string;
  readonly byMonth: readonly string[];
  readonly totalCents: string;
  readonly averageCents: string;
}

export interface OverheadAccount extends OverheadLine {
  readonly number: string;
  readonly category: string;
  readonly archived: boolean;
}

export interface OverheadRecurringBill {
  readonly id: string;
  readonly name: string;
  readonly vendorName: string;
  readonly cadence: string;
  readonly nextRunDate: string;
  readonly categories: readonly string[];
  readonly totalCents: string;
  readonly monthlyCents: string;
}

export interface OverheadReport {
  /** The newest month shown (YYYY-MM). */
  readonly through: string;
  /** This month in the workspace's time zone. */
  readonly currentMonth: string;
  /** The months shown, newest first. */
  readonly months: readonly string[];
  /** The full months the average covers. */
  readonly averageMonths: readonly string[];
  readonly categories: readonly OverheadLine[];
  readonly total: OverheadLine;
  readonly accounts: readonly OverheadAccount[];
  /** Null for a reader whose role does not include recurring bills. */
  readonly recurring: readonly OverheadRecurringBill[] | null;
  readonly recurringMonthlyCents: string;
  /** Months the picker offers, newest first. */
  readonly throughChoices: readonly string[];
}

const asText = (row: OverheadRow, label: string): OverheadLine => ({
  key: row.key,
  label,
  byMonth: row.byMonth.map((cents) => cents.toString()),
  totalCents: row.totalCents.toString(),
  averageCents: row.averageCents.toString(),
});

function throughOf(value: string | null | undefined, currentMonth: string): string {
  if (!value) return currentMonth;
  if (!isMonth(value) || value > currentMonth)
    throw invalid('Pick a month up to this one.', { through: 'Not a month.' });
  return value;
}

type AccountDbRow = { id: string; number: string; name: string; category: string; archived: boolean };
type AmountDbRow = { account_id: string; month: string; cents: string };
type RecurringDbRow = {
  id: string;
  name: string;
  vendor_name: string;
  cadence: Cadence;
  weekday: number | null;
  day_of_month: number | null;
  last_day: boolean;
  month_of_quarter: number | null;
  next_run_date: string;
  total: string;
  categories: string[] | null;
};

async function readOverhead(ctx: DomainContext, first: string, through: string) {
  const list = sql.join(
    OVERHEAD_CATEGORIES.map((category) => sql`${category}`),
    sql`, `,
  );
  const [accounts, amounts, recurring] = await Promise.all([
    db.execute<AccountDbRow>(
      sql`select a.id, a.number, a.name, a.pulse_cost_category as category, a.archived_at is not null as archived
            from ledger.accounts a
           where a.org_id = ${ctx.orgId}::uuid and a.type = 'expense' and a.pulse_cost_category in (${list})
           order by a.number`,
    ),
    db.execute<AmountDbRow>(
      sql`select l.account_id, to_char(l.period_month, 'YYYY-MM') as month, sum(l.debit_cents - l.credit_cents)::text as cents
            from ledger.journal_lines l
            join ledger.journal_entries e on e.org_id = l.org_id and e.id = l.entry_id
            join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
           where l.org_id = ${ctx.orgId}::uuid and not e.is_sample and a.type = 'expense' and a.pulse_cost_category in (${list})
             and l.period_month between ${`${first}-01`}::date and ${`${through}-01`}::date
           group by l.account_id, l.period_month`,
    ),
    db.execute<RecurringDbRow>(
      sql`select r.id, r.name, v.name as vendor_name, r.cadence, r.weekday, r.day_of_month, r.last_day, r.month_of_quarter,
                 r.next_run_date::text, coalesce(t.total, 0)::text as total, t.categories
            from ledger.recurring_bills r
            join core.vendors v on v.id = r.vendor_id
            left join lateral (
              select sum(rl.amount_cents) as total,
                     array_agg(distinct a.pulse_cost_category) filter (where a.pulse_cost_category in (${list})) as categories
                from ledger.recurring_bill_lines rl join ledger.accounts a on a.org_id = rl.org_id and a.id = rl.account_id
               where rl.org_id = r.org_id and rl.recurring_bill_id = r.id
            ) t on true
           where r.org_id = ${ctx.orgId}::uuid and r.active and not r.is_sample and (r.end_date is null or r.next_run_date <= r.end_date)
           order by r.next_run_date, lower(r.name)`,
    ),
  ]);
  return { accounts: accounts.rows, amounts: amounts.rows, recurring: recurring.rows };
}

/** The report through a month (YYYY-MM, default this month): 13 months, newest first. */
export const overheadReport = scoped(async function overheadReport(
  ctx: DomainContext,
  input: { readonly through?: string | null },
): Promise<OverheadReport> {
  await requireRight(ctx, 'money:read');
  const currentMonth = (await orgToday(ctx)).slice(0, 7);
  const through = throughOf(input.through, currentMonth);
  const months = overheadMonths(through, OVERHEAD_MONTHS);
  const average = averageMonths(months, currentMonth);
  const data = await readOverhead(ctx, months[months.length - 1]!, through);
  const categoryOf = new Map(data.accounts.map((row) => [row.id, row.category]));
  const byAccount = data.amounts.map((row) => ({
    key: row.account_id,
    month: row.month,
    cents: BigInt(row.cents),
  }));
  const byCategory = byAccount.map((row) => ({ ...row, key: categoryOf.get(row.key) ?? 'other' }));
  const categoryRows = overheadRows(OVERHEAD_CATEGORIES, months, average, byCategory);
  const active = new Set(byAccount.map((row) => row.key));
  const shownAccounts = data.accounts.filter((row) => !row.archived || active.has(row.id));
  const accountRows = overheadRows(
    shownAccounts.map((row) => row.id),
    months,
    average,
    byAccount,
  );
  const recurring = ((await seesRecurringBills(ctx)) ? data.recurring : null)?.map((row) => {
    const rule = {
      cadence: row.cadence,
      weekday: row.weekday,
      dayOfMonth: row.day_of_month,
      lastDay: row.last_day,
      monthOfQuarter: row.month_of_quarter,
    };
    return {
      id: row.id,
      name: row.name,
      vendorName: row.vendor_name,
      cadence: cadenceWords(rule),
      nextRunDate: row.next_run_date,
      categories: (row.categories ?? []).map((key) => OVERHEAD_CATEGORY_WORDS[key] ?? key),
      totalCents: row.total,
      monthlyCents: monthlyCents(rule, BigInt(row.total)).toString(),
    };
  });
  return {
    through,
    currentMonth,
    months,
    averageMonths: average,
    categories: categoryRows.map((row) => asText(row, OVERHEAD_CATEGORY_WORDS[row.key] ?? row.key)),
    total: asText(overheadTotals(categoryRows, months.length), 'Total'),
    accounts: accountRows.map((row, index) => {
      const account = shownAccounts[index]!;
      return {
        ...asText(row, account.name),
        number: account.number,
        category: OVERHEAD_CATEGORY_WORDS[account.category] ?? account.category,
        archived: account.archived,
      };
    }),
    recurring: recurring ?? null,
    recurringMonthlyCents: (recurring ?? [])
      .reduce((sum, row) => sum + BigInt(row.monthlyCents), BigInt(0))
      .toString(),
    throughChoices: Array.from({ length: THROUGH_CHOICES }, (_, index) => addMonths(currentMonth, -index)),
  };
});

/** `overhead.csv?through=YYYY-MM`: one row per category and per account, a column per month (oldest first), then total and average. */
export const overheadCsv = scoped(async function overheadCsv(
  ctx: DomainContext,
  input: { readonly through?: string | null },
): Promise<{ readonly fileName: string; readonly csv: string }> {
  await requireRight(ctx, 'export:run');
  const report = await overheadReport(ctx, input);
  const oldestFirst = [...report.months].reverse();
  const cells = (line: OverheadLine) => [
    ...[...line.byMonth].reverse().map((cents) => centsCsv(cents)),
    centsCsv(line.totalCents),
    centsCsv(line.averageCents),
  ];
  const rows = [
    ...report.categories.map((line) => ['category', line.label, '', ...cells(line)]),
    ['total', report.total.label, '', ...cells(report.total)],
    ...report.accounts.map((line) => [
      'account',
      `${line.number} ${line.label}`,
      line.category,
      ...cells(line),
    ]),
  ];
  await logExport(ctx, 'overhead', { through: report.through });
  const first = oldestFirst[0]!;
  return {
    fileName: exportFileName('overhead', ctx.orgSlug, `${first}-01`, monthEnd(report.through)),
    csv: toCsv(
      ['row', 'name', 'category', ...oldestFirst, 'total', `average_${report.averageMonths.length}_months`],
      rows,
    ),
  };
});
