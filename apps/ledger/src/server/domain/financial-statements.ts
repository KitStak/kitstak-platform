/**
 * Financial statements (docs/ledger/SPEC.md 4.13): the trial balance, profit and loss (whole
 * months, read from `account_month_totals`) and the balance sheet (as of any date, read from
 * `journal_lines`). The builders take an executor so the close can read its own transaction (the
 * accrual it just posted) when it stores the snapshot; the pages read the same functions, so a
 * closed month's snapshot and the live reports can be compared figure for figure.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { AccountType } from '@/lib/ledger-enums';
import { exportFileName, toCsv } from '@/lib/csv';
import {
  buildBalanceSheet,
  buildProfitAndLoss,
  fiscalYearStart,
  priorPeriod,
  type AccountAmounts,
  type BalanceSheet,
  type ProfitAndLoss,
  type StatementSection,
} from '@/lib/calc/statements';
import { addMonths, isMonth } from '@/lib/calc/close';
import { monthEnd } from '@/lib/calc/accrual';
import { requireRight } from './access';
import { logActivity } from './activity';
import { orgToday } from './invoices';
import type { DomainContext } from './_shared';

export type { BalanceSheet, ProfitAndLoss, StatementSection };

/* ------------------------------------------------------------------ trial balance */

export interface TrialBalanceRow {
  readonly accountId: string;
  readonly number: string;
  readonly name: string;
  readonly type: AccountType;
  readonly debitCents: string;
  readonly creditCents: string;
}

export interface TrialBalance {
  readonly asOf: string;
  readonly rows: readonly TrialBalanceRow[];
  readonly totalDebitCents: string;
  readonly totalCreditCents: string;
  readonly balanced: boolean;
}

/** Every account with entries through `date`, its balance on its side. The caller checks the right. */
export const trialBalanceWith = scoped(async function trialBalanceWith(
  exec: Executor,
  orgId: string,
  date: string,
): Promise<TrialBalance> {
  const result = await exec.execute<{
    id: string;
    number: string;
    name: string;
    type: AccountType;
    debit: string;
    credit: string;
  }>(
    sql`select a.id, a.number, a.name, a.type, sum(l.debit_cents)::text as debit, sum(l.credit_cents)::text as credit
          from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
         where l.org_id = ${orgId}::uuid and l.entry_date <= ${date}::date
         group by a.id, a.number, a.name, a.type
        having sum(l.debit_cents) <> sum(l.credit_cents)
         order by a.number`,
  );
  let debit = BigInt(0);
  let credit = BigInt(0);
  const rows = result.rows.map((row): TrialBalanceRow => {
    const net = BigInt(row.debit) - BigInt(row.credit);
    const d = net > BigInt(0) ? net : BigInt(0);
    const c = net < BigInt(0) ? -net : BigInt(0);
    debit += d;
    credit += c;
    return {
      accountId: row.id,
      number: row.number,
      name: row.name,
      type: row.type,
      debitCents: d.toString(),
      creditCents: c.toString(),
    };
  });
  return {
    asOf: date,
    rows,
    totalDebitCents: debit.toString(),
    totalCreditCents: credit.toString(),
    balanced: debit === credit,
  };
}, 1);

/* ------------------------------------------------------------------ profit and loss */

type AmountRow = {
  id: string;
  number: string;
  name: string;
  type: AccountType;
  subtype: string;
  system_key: string | null;
  debit: string;
  credit: string;
};

const toAmounts = (rows: readonly AmountRow[]): AccountAmounts[] =>
  rows.map((row) => ({
    accountId: row.id,
    number: row.number,
    name: row.name,
    type: row.type,
    subtype: row.subtype,
    systemKey: row.system_key,
    debitCents: BigInt(row.debit),
    creditCents: BigInt(row.credit),
  }));

/** Income and costs for the whole months from `from` to `to` (YYYY-MM). The caller checks the right. */
export const profitAndLossWith = scoped(async function profitAndLossWith(
  exec: Executor,
  orgId: string,
  from: string,
  to: string,
): Promise<ProfitAndLoss> {
  const result = await exec.execute<AmountRow>(
    sql`select a.id, a.number, a.name, a.type, a.subtype, a.system_key, sum(t.debit_cents)::text as debit, sum(t.credit_cents)::text as credit
          from ledger.account_month_totals t join ledger.accounts a on a.org_id = t.org_id and a.id = t.account_id
         where t.org_id = ${orgId}::uuid and a.type in ('revenue', 'expense')
           and t.period_month between ${`${from}-01`}::date and ${`${to}-01`}::date
         group by a.id, a.number, a.name, a.type, a.subtype, a.system_key`,
  );
  return buildProfitAndLoss(`${from}-01`, monthEnd(to), toAmounts(result.rows));
}, 1);

/* ------------------------------------------------------------------ balance sheet */

async function fiscalStartMonth(exec: Executor, orgId: string): Promise<number> {
  const result = await exec.execute<{ month: number }>(
    sql`select fiscal_year_start_month as month from ledger.settings where org_id = ${orgId}::uuid`,
  );
  return Number(result.rows[0]?.month ?? 1);
}

/** What you own and owe as of `asOf`, with the year's profit in equity. The caller checks the right. */
export const balanceSheetWith = scoped(async function balanceSheetWith(
  exec: Executor,
  orgId: string,
  asOf: string,
): Promise<BalanceSheet> {
  const yearStart = fiscalYearStart(asOf, await fiscalStartMonth(exec, orgId));
  const [accounts, earnings] = await Promise.all([
    exec.execute<AmountRow>(
      sql`select a.id, a.number, a.name, a.type, a.subtype, a.system_key, sum(l.debit_cents)::text as debit, sum(l.credit_cents)::text as credit
            from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
           where l.org_id = ${orgId}::uuid and l.entry_date <= ${asOf}::date and a.type in ('asset', 'liability', 'equity')
           group by a.id, a.number, a.name, a.type, a.subtype, a.system_key`,
    ),
    exec.execute<{ prior: string; current: string }>(
      sql`select coalesce(sum(case when l.entry_date < ${yearStart}::date then l.credit_cents - l.debit_cents else 0 end), 0)::text as prior,
                 coalesce(sum(case when l.entry_date >= ${yearStart}::date then l.credit_cents - l.debit_cents else 0 end), 0)::text as current
            from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
           where l.org_id = ${orgId}::uuid and l.entry_date <= ${asOf}::date and a.type in ('revenue', 'expense')`,
    ),
  ]);
  const row = earnings.rows[0];
  return buildBalanceSheet(asOf, toAmounts(accounts.rows), {
    priorCents: BigInt(row?.prior ?? '0'),
    currentCents: BigInt(row?.current ?? '0'),
  });
}, 1);

/* ------------------------------------------------------------------ the pages */

export type PlPeriod = 'month' | 'quarter' | 'year' | 'range';

export interface ProfitAndLossView {
  readonly period: PlPeriod;
  readonly fromMonth: string;
  readonly toMonth: string;
  readonly report: ProfitAndLoss;
  readonly compare: ProfitAndLoss | null;
}

/** The months a period covers: a month, its quarter, its calendar year, or a typed range. */
export function periodMonths(
  period: PlPeriod,
  month: string,
  toMonth?: string | null,
): { readonly from: string; readonly to: string } {
  if (period === 'quarter') {
    const index = Math.floor((Number(month.slice(5, 7)) - 1) / 3) * 3 + 1;
    const from = `${month.slice(0, 4)}-${String(index).padStart(2, '0')}`;
    return { from, to: addMonths(from, 2) };
  }
  if (period === 'year') return { from: `${month.slice(0, 4)}-01`, to: `${month.slice(0, 4)}-12` };
  if (
    period === 'range' &&
    toMonth &&
    isMonth(toMonth) &&
    toMonth >= month &&
    addMonths(month, 60) >= toMonth
  )
    return { from: month, to: toMonth };
  return { from: month, to: month };
}

export const profitAndLoss = scoped(async function profitAndLoss(
  ctx: DomainContext,
  input: {
    readonly period?: string | null;
    readonly month?: string | null;
    readonly to?: string | null;
    readonly compare?: boolean;
  } = {},
): Promise<ProfitAndLossView> {
  await requireRight(ctx, 'money:read');
  const today = await orgToday(ctx);
  const period: PlPeriod =
    input.period === 'quarter' || input.period === 'year' || input.period === 'range'
      ? input.period
      : 'month';
  const month = input.month && isMonth(input.month) ? input.month : today.slice(0, 7);
  const span = periodMonths(period, month, input.to);
  const report = await profitAndLossWith(db, ctx.orgId, span.from, span.to);
  let compare: ProfitAndLoss | null = null;
  if (input.compare) {
    const prior = priorPeriod(`${span.from}-01`, monthEnd(span.to));
    compare = await profitAndLossWith(db, ctx.orgId, prior.from.slice(0, 7), prior.to.slice(0, 7));
  }
  return { period, fromMonth: span.from, toMonth: span.to, report, compare };
});

export const balanceSheet = scoped(async function balanceSheet(
  ctx: DomainContext,
  asOf?: string | null,
): Promise<BalanceSheet> {
  await requireRight(ctx, 'money:read');
  const date = asOf ?? (await orgToday(ctx));
  if (!isIsoDate(date)) throw invalid('Pick the as of date again.', { asOf: 'Not a date.' });
  return balanceSheetWith(db, ctx.orgId, date);
});

/* ------------------------------------------------------------------ CSV */

const dollars = (cents: string): string => {
  const value = BigInt(cents);
  const sign = value < BigInt(0) ? '-' : '';
  const abs = value < BigInt(0) ? -value : value;
  return `${sign}${(abs / BigInt(100)).toString()}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
};

function sectionRows(section: StatementSection, compare?: StatementSection): string[][] {
  const prior = new Map(
    (compare?.lines ?? []).map((line) => [line.accountId ?? line.name, line.amountCents]),
  );
  const rows = section.lines.map((line) => [
    section.title,
    line.number,
    line.name,
    dollars(line.amountCents),
    ...(compare ? [dollars(prior.get(line.accountId ?? line.name) ?? '0')] : []),
  ]);
  rows.push([
    section.title,
    '',
    `Total ${section.title.toLowerCase()}`,
    dollars(section.totalCents),
    ...(compare ? [dollars(compare.totalCents)] : []),
  ]);
  return rows;
}

export const profitAndLossCsv = scoped(async function profitAndLossCsv(
  ctx: DomainContext,
  input: {
    readonly period?: string | null;
    readonly month?: string | null;
    readonly to?: string | null;
    readonly compare?: boolean;
  },
): Promise<{ readonly fileName: string; readonly csv: string }> {
  await requireRight(ctx, 'export:run');
  const view = await profitAndLoss(ctx, input);
  const r = view.report;
  const c = view.compare;
  const header = ['section', 'account_number', 'account_name', 'amount', ...(c ? ['amount_before'] : [])];
  const rows = [
    ...sectionRows(r.income, c?.income),
    ...sectionRows(r.costOfService, c?.costOfService),
    ['', '', 'Gross profit', dollars(r.grossProfitCents), ...(c ? [dollars(c.grossProfitCents)] : [])],
    ...sectionRows(r.expenses, c?.expenses),
    ['', '', 'Net profit', dollars(r.netProfitCents), ...(c ? [dollars(c.netProfitCents)] : [])],
  ];
  await db.transaction((tx) =>
    logActivity(tx, ctx, {
      verb: 'export.run',
      entityType: 'report',
      meta: { report: 'profit-and-loss', from: view.fromMonth, to: view.toMonth },
    }),
  );
  return {
    fileName: exportFileName('profit-and-loss', ctx.orgSlug, null, monthEnd(view.toMonth)),
    csv: toCsv(header, rows),
  };
});

export const balanceSheetCsv = scoped(async function balanceSheetCsv(
  ctx: DomainContext,
  asOf: string | null,
): Promise<{ readonly fileName: string; readonly csv: string }> {
  await requireRight(ctx, 'export:run');
  const report = await balanceSheet(ctx, asOf);
  const rows = [
    ...sectionRows(report.assets),
    ...sectionRows(report.liabilities),
    ...sectionRows(report.equity),
    ['', '', 'What you owe plus equity', dollars(report.liabilitiesAndEquityCents)],
  ];
  await db.transaction((tx) =>
    logActivity(tx, ctx, {
      verb: 'export.run',
      entityType: 'report',
      meta: { report: 'balance-sheet', asOf: report.asOf },
    }),
  );
  return {
    fileName: exportFileName('balance-sheet', ctx.orgSlug, null, report.asOf),
    csv: toCsv(['section', 'account_number', 'account_name', 'amount'], rows),
  };
});
