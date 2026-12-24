/**
 * The Phase 10 reports of docs/ledger/SPEC.md 4.13: general ledger detail, sales tax collected,
 * vendor totals for 1099, cash in and out, earned vs billed (with Pulse) and the audit log. Every
 * figure is read from `journal_lines` (or the documents behind them), so each number on a report
 * walks back to its entry and its activity row. Each has a CSV twin that writes `export.run`.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { canAccess } from '@kitstak/capabilities';
import { orgLedgerAccess } from '@/server/entitlements';
import { forbidden, invalid } from '@/server/errors';
import { addDays, isIsoDate } from '@/lib/dates';
import { exportFileName, toCsv } from '@/lib/csv';
import {
  cashByWeek,
  centsCsv,
  needs1099,
  runningBalances,
  taxByRate,
  type CashWeek,
} from '@/lib/calc/report-math';
import { ledgerAccessFor, requireRight } from './access';
import { isPayable, PAYABLE_ACTIVITY, seesPayables } from './payables-view';
import { visibleAuditTaskEvents } from './projects-tasks';
import { logActivity } from './activity';
import { orgToday } from './invoices';
import { pulseEarnedBilled } from './pulse-jobs';
import { isUuid, type DomainContext } from './_shared';

type Csv = { readonly fileName: string; readonly csv: string };

const LINE_LIMIT = 5000;

/** Writes the `export.run` activity row every report CSV leaves behind. */
export const logExport = scoped(async function logExport(
  ctx: DomainContext,
  report: string,
  meta: Record<string, unknown>,
): Promise<void> {
  await db.transaction((tx) =>
    logActivity(tx, ctx, { verb: 'export.run', entityType: 'report', meta: { report, ...meta } }),
  );
});

function yearOf(value: string | null | undefined, today: string): number {
  const fallback = Number(today.slice(0, 4));
  if (!value) return fallback;
  const year = Number(value);
  if (!Number.isInteger(year) || year < 2000 || year > 2100)
    throw invalid('Pick a year between 2000 and 2100.', { year: 'Not a year.' });
  return year;
}

function rangeOf(
  from: string | null | undefined,
  to: string | null | undefined,
  today: string,
  defaultDays: number,
): { from: string; to: string } {
  const end = to && isIsoDate(to) ? to : today;
  const start = from && isIsoDate(from) ? from : addDays(end, -defaultDays);
  if (start > end) throw invalid('The start date is after the end date.', { from: 'After the end date.' });
  return { from: start, to: end };
}

/* ------------------------------------------------------------------ general ledger detail */

export interface GeneralLedgerLine {
  readonly entryId: string;
  readonly entryNumber: string | null;
  readonly date: string;
  readonly sourceType: string;
  readonly memo: string | null;
  readonly party: string | null;
  readonly debitCents: string;
  readonly creditCents: string;
  readonly balanceCents: string;
}

export interface GeneralLedgerAccount {
  readonly accountId: string;
  readonly number: string;
  readonly name: string;
  readonly openingCents: string;
  readonly closingCents: string;
  readonly lines: readonly GeneralLedgerLine[];
}

export interface GeneralLedger {
  readonly from: string;
  readonly to: string;
  readonly accountId: string | null;
  readonly accounts: readonly GeneralLedgerAccount[];
  readonly choices: readonly { readonly id: string; readonly label: string }[];
  readonly truncated: boolean;
}

/** Every line on each account between two dates, with the balance before, a running balance and the balance after. */
export const generalLedger = scoped(async function generalLedger(
  ctx: DomainContext,
  filter: { readonly from?: string | null; readonly to?: string | null; readonly account?: string | null },
): Promise<GeneralLedger> {
  await requireRight(ctx, 'money:read');
  const payables = await seesPayables(ctx);
  const today = await orgToday(ctx);
  const { from, to } = rangeOf(filter.from, filter.to, today, 30);
  const accountId = filter.account && isUuid(filter.account) ? filter.account : null;
  const accountFilter = accountId ? sql`and l.account_id = ${accountId}::uuid` : sql``;
  const [opening, lines, choices] = await Promise.all([
    db.execute<{ account_id: string; net: string }>(
      sql`select l.account_id, sum(l.debit_cents - l.credit_cents)::text as net from ledger.journal_lines l
           where l.org_id = ${ctx.orgId}::uuid and l.entry_date < ${from}::date ${accountFilter} group by l.account_id`,
    ),
    db.execute<{
      account_id: string;
      number: string;
      name: string;
      entry_id: string;
      entry_number: string | null;
      entry_date: string;
      source_type: string;
      memo: string | null;
      customer: string | null;
      vendor: string | null;
      for_vendor: boolean;
      debit: string;
      credit: string;
    }>(
      sql`select l.account_id, a.number, a.name, e.id as entry_id, e.number as entry_number, l.entry_date::text, e.source_type, coalesce(l.memo, e.memo) as memo,
                 c.name as customer, v.name as vendor, l.vendor_id is not null as for_vendor, l.debit_cents::text as debit, l.credit_cents::text as credit
            from ledger.journal_lines l
            join ledger.journal_entries e on e.org_id = l.org_id and e.id = l.entry_id
            join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
            left join core.customers c on c.id = l.customer_id
            left join core.vendors v on v.id = l.vendor_id
           where l.org_id = ${ctx.orgId}::uuid and l.entry_date between ${from}::date and ${to}::date ${accountFilter}
           order by a.number, l.entry_date, e.posted_at, l.line_no
           limit ${LINE_LIMIT + 1}`,
    ),
    db.execute<{ id: string; number: string; name: string }>(
      sql`select id, number, name from ledger.accounts where org_id = ${ctx.orgId}::uuid and archived_at is null order by number`,
    ),
  ]);
  const truncated = lines.rows.length > LINE_LIMIT;
  const kept = truncated ? lines.rows.slice(0, LINE_LIMIT) : lines.rows;
  const openings = new Map(opening.rows.map((row) => [row.account_id, BigInt(row.net)]));
  const grouped = new Map<string, { number: string; name: string; rows: typeof kept }>();
  for (const row of kept) {
    const group = grouped.get(row.account_id) ?? { number: row.number, name: row.name, rows: [] };
    group.rows.push(row);
    grouped.set(row.account_id, group);
  }
  const names = new Map(choices.rows.map((row) => [row.id, row]));
  for (const [id, net] of openings) {
    if (!grouped.has(id) && net !== BigInt(0)) {
      const account = names.get(id);
      if (account) grouped.set(id, { number: account.number, name: account.name, rows: [] });
    }
  }
  const accounts = [...grouped.entries()]
    .sort((a, b) => a[1].number.localeCompare(b[1].number, 'en', { numeric: true }))
    .map(([id, group]): GeneralLedgerAccount => {
      const start = openings.get(id) ?? BigInt(0);
      const balances = runningBalances(
        start,
        group.rows.map((row) => ({ debitCents: BigInt(row.debit), creditCents: BigInt(row.credit) })),
      );
      return {
        accountId: id,
        number: group.number,
        name: group.name,
        openingCents: start.toString(),
        closingCents: (balances.at(-1) ?? start).toString(),
        lines: group.rows.map((row, index) => ({
          entryId: row.entry_id,
          entryNumber: row.entry_number,
          date: row.entry_date,
          sourceType: row.source_type,
          memo: !payables && (row.for_vendor || isPayable(row.source_type)) ? null : row.memo,
          party: row.customer ?? (payables ? row.vendor : null),
          debitCents: row.debit,
          creditCents: row.credit,
          balanceCents: balances[index]!.toString(),
        })),
      };
    });
  return {
    from,
    to,
    accountId,
    accounts,
    choices: choices.rows.map((row) => ({ id: row.id, label: `${row.number} ${row.name}` })),
    truncated,
  };
});

export const generalLedgerCsv = scoped(async function generalLedgerCsv(
  ctx: DomainContext,
  filter: { readonly from?: string | null; readonly to?: string | null; readonly account?: string | null },
): Promise<Csv> {
  await requireRight(ctx, 'export:run');
  const report = await generalLedger(ctx, filter);
  const rows = report.accounts.flatMap((account) => [
    [
      account.number,
      account.name,
      report.from,
      '',
      'Balance before',
      '',
      '',
      '',
      centsCsv(account.openingCents),
    ],
    ...account.lines.map((line) => [
      account.number,
      account.name,
      line.date,
      line.entryNumber ?? '',
      line.memo ?? '',
      line.party ?? '',
      centsCsv(line.debitCents, true),
      centsCsv(line.creditCents, true),
      centsCsv(line.balanceCents),
    ]),
  ]);
  await logExport(ctx, 'general-ledger', { from: report.from, to: report.to });
  return {
    fileName: exportFileName('general-ledger', ctx.orgSlug, report.from, report.to),
    csv: toCsv(
      [
        'account_number',
        'account_name',
        'date',
        'entry',
        'memo',
        'customer_or_vendor',
        'debit',
        'credit',
        'balance',
      ],
      rows,
    ),
  };
});

/* ------------------------------------------------------------------ sales tax collected */

export interface SalesTaxRow {
  readonly rateId: string;
  readonly name: string;
  readonly ratePct: string;
  readonly agency: string | null;
  readonly months: readonly {
    readonly month: string;
    readonly collectedCents: string;
    readonly taxableCents: string;
  }[];
  readonly collectedCents: string;
  readonly taxableCents: string;
}

export interface SalesTaxReport {
  readonly year: number;
  readonly months: readonly string[];
  readonly rows: readonly SalesTaxRow[];
  readonly totalCents: string;
}

/** Tax collected per rate and month: credits less debits on lines stamped with the rate, so a credit note or void takes tax back in its own month. */
export const salesTax = scoped(async function salesTax(
  ctx: DomainContext,
  input: { readonly year?: string | null },
): Promise<SalesTaxReport> {
  await requireRight(ctx, 'money:read');
  const year = yearOf(input.year, await orgToday(ctx));
  const result = await db.execute<{ rate_id: string; month: string; collected: string; taxable: string }>(
    sql`select l.tax_rate_id as rate_id, to_char(l.period_month, 'YYYY-MM') as month,
               sum(case when l.account_id = r.account_id then l.credit_cents - l.debit_cents else 0 end)::text as collected,
               sum(case when l.account_id <> r.account_id then l.credit_cents - l.debit_cents else 0 end)::text as taxable
          from ledger.journal_lines l join ledger.tax_rates r on r.org_id = l.org_id and r.id = l.tax_rate_id
         where l.org_id = ${ctx.orgId}::uuid and l.tax_rate_id is not null
           and l.entry_date >= ${`${year}-01-01`}::date and l.entry_date <= ${`${year}-12-31`}::date
         group by 1, 2`,
  );
  const rates = await db.execute<{
    id: string;
    name: string;
    rate_millionths: number;
    agency: string | null;
  }>(sql`select id, name, rate_millionths, agency from ledger.tax_rates where org_id = ${ctx.orgId}::uuid`);
  const byId = new Map(rates.rows.map((row) => [row.id, row]));
  const rolled = taxByRate(
    result.rows.map((row) => ({
      rateId: row.rate_id,
      month: row.month,
      collectedCents: BigInt(row.collected),
      taxableCents: BigInt(row.taxable),
    })),
  );
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
  let total = BigInt(0);
  const rows = rolled
    .map((row): SalesTaxRow => {
      const rate = byId.get(row.rateId);
      total += row.collectedCents;
      return {
        rateId: row.rateId,
        name: rate?.name ?? 'Rate',
        ratePct: rate ? (rate.rate_millionths / 10000).toFixed(4).replace(/\.?0+$/, '') : '',
        agency: rate?.agency ?? null,
        months: months.map((month) => {
          const cell = row.months.get(month);
          return {
            month,
            collectedCents: (cell?.collectedCents ?? BigInt(0)).toString(),
            taxableCents: (cell?.taxableCents ?? BigInt(0)).toString(),
          };
        }),
        collectedCents: row.collectedCents.toString(),
        taxableCents: row.taxableCents.toString(),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { year, months, rows, totalCents: total.toString() };
});

export const salesTaxCsv = scoped(async function salesTaxCsv(
  ctx: DomainContext,
  input: { readonly year?: string | null },
): Promise<Csv> {
  await requireRight(ctx, 'export:run');
  const report = await salesTax(ctx, input);
  const rows = report.rows.flatMap((row) =>
    row.months
      .filter((cell) => cell.collectedCents !== '0' || cell.taxableCents !== '0')
      .map((cell) => [
        row.name,
        row.ratePct,
        row.agency ?? '',
        cell.month,
        centsCsv(cell.taxableCents),
        centsCsv(cell.collectedCents),
      ]),
  );
  await logExport(ctx, 'sales-tax', { year: report.year });
  return {
    fileName: exportFileName('sales-tax', ctx.orgSlug, `${report.year}-01-01`, `${report.year}-12-31`),
    csv: toCsv(['tax_rate', 'rate_pct', 'agency', 'month', 'taxable_sales', 'tax_collected'], rows),
  };
});

/* ------------------------------------------------------------------ vendor totals for 1099 */

export interface Vendor1099Row {
  readonly vendorId: string;
  readonly name: string;
  readonly w9OnFile: boolean;
  readonly paidCents: string;
  readonly payments: number;
  readonly needsForm: boolean;
}

export const vendor1099Access = scoped(async function vendor1099Access(ctx: DomainContext) {
  const capability = 'ledger.reports.vendor1099';
  const [access, plan, setting] = await Promise.all([
    ledgerAccessFor(ctx),
    orgLedgerAccess({ id: ctx.orgId }),
    db.execute<{ enabled: boolean }>(
      sql`select enabled from core.capability_settings where org_id=${ctx.orgId}::uuid and capability=${capability}`,
    ),
  ]);
  const decision = canAccess(
    {
      orgId: ctx.orgId,
      entitlements: { ledger: plan === 'read_only' ? 'view_only' : plan },
      settings: { [capability]: setting.rows[0]?.enabled ?? true },
    },
    {
      principal: { kind: 'session', userId: ctx.userId, orgId: ctx.orgId, assignments: access.assignments },
      apps: access.rights.length === 0 ? [] : ['ledger'],
    },
    { capability, permission: 'ledger.payables.read' },
    { orgId: ctx.orgId },
  );
  return decision;
});

/** Vendors marked "Tracks 1099": what was paid to each in a calendar year (bill payments not voided). */
export const vendor1099 = scoped(async function vendor1099(
  ctx: DomainContext,
  input: { readonly year?: string | null },
): Promise<{
  readonly year: number;
  readonly threshold: string;
  readonly source: string;
  readonly confirmed: boolean;
  readonly rows: readonly Vendor1099Row[];
}> {
  const decision = await vendor1099Access(ctx);
  if (!decision.allow) throw forbidden('Vendor reporting is unavailable for this workspace.');
  const year = yearOf(input.year, await orgToday(ctx));
  const rule = (
    await db.execute<{ threshold: string; source: string; confirmed: boolean }>(sql`
    select t.threshold_cents::text as threshold,t.source,t.confirmed from core.tax_thresholds t
    join ledger.settings s on s.org_id=${ctx.orgId}::uuid and s.currency='USD'
    where t.tax_year=${year} and t.jurisdiction='US-federal' and t.form_type='1099-NEC'`)
  ).rows[0];
  if (!rule) throw invalid('This report requires a USD workspace and a reporting threshold for that year.');
  const threshold = BigInt(rule.threshold);
  const result = await db.execute<{
    vendor_id: string;
    name: string;
    w9: boolean;
    paid: string;
    payments: number;
  }>(
    sql`select v.id as vendor_id, v.name, p.w9_on_file as w9, coalesce(sum(bp.amount_cents), 0)::text as paid, count(bp.id)::int as payments
          from ledger.vendor_profiles p join core.vendors v on v.id = p.vendor_id
          left join ledger.bill_payments bp on bp.org_id = p.org_id and bp.vendor_id = p.vendor_id and bp.voided_at is null
               and bp.paid_on >= ${`${year}-01-01`}::date and bp.paid_on <= ${`${year}-12-31`}::date
         where p.org_id = ${ctx.orgId}::uuid and p.tracks_1099
         group by v.id, v.name, p.w9_on_file
         order by v.name`,
  );
  return {
    year,
    ...rule,
    rows: result.rows.map((row) => ({
      vendorId: row.vendor_id,
      name: row.name,
      w9OnFile: row.w9,
      paidCents: row.paid,
      payments: row.payments,
      needsForm: needs1099(BigInt(row.paid), threshold),
    })),
  };
});

export const vendor1099Csv = scoped(async function vendor1099Csv(
  ctx: DomainContext,
  input: { readonly year?: string | null },
): Promise<Csv> {
  await requireRight(ctx, 'export:run');
  const report = await vendor1099(ctx, input);
  await logExport(ctx, 'vendor-1099', { year: report.year });
  return {
    fileName: exportFileName('vendor-1099', ctx.orgSlug, `${report.year}-01-01`, `${report.year}-12-31`),
    csv: toCsv(
      [
        'vendor',
        'w9_on_file',
        'payments',
        'paid',
        'needs_1099',
        'tax_year',
        'US_federal_1099_NEC_threshold_USD',
        'confirmation',
        'source',
      ],
      report.rows.map((row) => [
        row.name,
        row.w9OnFile ? 'yes' : 'no',
        row.payments,
        centsCsv(row.paidCents),
        row.needsForm ? 'yes' : 'no',
        report.year,
        centsCsv(report.threshold),
        report.confirmed ? 'confirmed' : 'unconfirmed',
        report.source,
      ]),
    ),
  };
});

/* ------------------------------------------------------------------ cash in and out */

export interface CashReport {
  readonly from: string;
  readonly to: string;
  readonly weeks: readonly {
    readonly weekOf: string;
    readonly inCents: string;
    readonly outCents: string;
    readonly netCents: string;
  }[];
  readonly inCents: string;
  readonly outCents: string;
}

const wire = (week: CashWeek) => ({
  weekOf: week.weekOf,
  inCents: week.inCents.toString(),
  outCents: week.outCents.toString(),
  netCents: week.netCents.toString(),
});

/** Money in and out of the bank and card accounts by week. Transfers between your own accounts are left out. */
export const cashInOut = scoped(async function cashInOut(
  ctx: DomainContext,
  input: { readonly from?: string | null; readonly to?: string | null },
): Promise<CashReport> {
  await requireRight(ctx, 'money:read');
  const { from, to } = rangeOf(input.from, input.to, await orgToday(ctx), 7 * 12 - 1);
  const result = await db.execute<{ day: string; money_in: string; money_out: string }>(
    sql`select l.entry_date::text as day, sum(l.debit_cents)::text as money_in, sum(l.credit_cents)::text as money_out
          from ledger.journal_lines l
          join ledger.journal_entries e on e.org_id = l.org_id and e.id = l.entry_id
          join ledger.bank_accounts b on b.org_id = l.org_id and b.account_id = l.account_id
         where l.org_id = ${ctx.orgId}::uuid and l.entry_date between ${from}::date and ${to}::date and e.source_type <> 'transfer'
         group by l.entry_date`,
  );
  const weeks = cashByWeek(
    from,
    to,
    result.rows.map((row) => ({
      date: row.day,
      inCents: BigInt(row.money_in),
      outCents: BigInt(row.money_out),
    })),
  );
  const sum = (pick: (week: CashWeek) => bigint) =>
    weeks.reduce((total, week) => total + pick(week), BigInt(0)).toString();
  return {
    from,
    to,
    weeks: weeks.map(wire),
    inCents: sum((week) => week.inCents),
    outCents: sum((week) => week.outCents),
  };
});

export const cashInOutCsv = scoped(async function cashInOutCsv(
  ctx: DomainContext,
  input: { readonly from?: string | null; readonly to?: string | null },
): Promise<Csv> {
  await requireRight(ctx, 'export:run');
  const report = await cashInOut(ctx, input);
  await logExport(ctx, 'cash', { from: report.from, to: report.to });
  return {
    fileName: exportFileName('cash-in-and-out', ctx.orgSlug, report.from, report.to),
    csv: toCsv(
      ['week_of', 'money_in', 'money_out', 'net'],
      report.weeks.map((week) => [
        week.weekOf,
        centsCsv(week.inCents),
        centsCsv(week.outCents),
        centsCsv(week.netCents),
      ]),
    ),
  };
});

/* ------------------------------------------------------------------ earned vs billed */

export interface EarnedBilledRow {
  readonly jobId: string;
  readonly jobNumber: string;
  readonly customer: string | null;
  readonly earnedCents: string;
  readonly billedCents: string;
  readonly gapCents: string;
}

/** Pulse's work done against what was invoiced, per job, through a date. `pulse` is false when the workspace has no Pulse. */
export const earnedVsBilled = scoped(async function earnedVsBilled(
  ctx: DomainContext,
  input: { readonly through?: string | null },
): Promise<{
  readonly through: string;
  readonly pulse: boolean;
  readonly rows: readonly EarnedBilledRow[];
  readonly gapCents: string;
}> {
  await requireRight(ctx, 'money:read');
  const through = input.through && isIsoDate(input.through) ? input.through : await orgToday(ctx);
  const rows = await pulseEarnedBilled(ctx, through);
  if (rows === null) return { through, pulse: false, rows: [], gapCents: '0' };
  const ids = [...new Set(rows.map((row) => row.coreCustomerId).filter((id): id is string => id !== null))];
  const names =
    ids.length === 0
      ? new Map<string, string>()
      : new Map(
          (
            await db.execute<{ id: string; name: string }>(
              sql`select id, name from core.customers where org_id = ${ctx.orgId}::uuid and id = any(${`{${ids.join(',')}}`}::uuid[])`,
            )
          ).rows.map((row) => [row.id, row.name]),
        );
  let gap = BigInt(0);
  const out = rows
    .map((row) => {
      const diff = BigInt(row.earnedCents) - BigInt(row.billedCents);
      gap += diff;
      return {
        jobId: row.jobId,
        jobNumber: row.jobNumber,
        customer: row.coreCustomerId ? (names.get(row.coreCustomerId) ?? null) : null,
        earnedCents: row.earnedCents,
        billedCents: row.billedCents,
        gapCents: diff.toString(),
      };
    })
    .sort((a, b) =>
      BigInt(b.gapCents) > BigInt(a.gapCents)
        ? 1
        : BigInt(b.gapCents) < BigInt(a.gapCents)
          ? -1
          : a.jobNumber.localeCompare(b.jobNumber),
    );
  return { through, pulse: true, rows: out, gapCents: gap.toString() };
});

export const earnedVsBilledCsv = scoped(async function earnedVsBilledCsv(
  ctx: DomainContext,
  input: { readonly through?: string | null },
): Promise<Csv> {
  await requireRight(ctx, 'export:run');
  const report = await earnedVsBilled(ctx, input);
  await logExport(ctx, 'earned-vs-billed', { through: report.through });
  return {
    fileName: exportFileName('earned-vs-billed', ctx.orgSlug, null, report.through),
    csv: toCsv(
      ['job', 'customer', 'earned', 'billed', 'not_billed_yet'],
      report.rows.map((row) => [
        row.jobNumber,
        row.customer ?? '',
        centsCsv(row.earnedCents),
        centsCsv(row.billedCents),
        centsCsv(row.gapCents),
      ]),
    ),
  };
});

/* ------------------------------------------------------------------ audit log */

export const AUDIT_AREAS = [
  'invoice',
  'credit_note',
  'payment',
  'writeoff',
  'dispute',
  'promise',
  'reminder',
  'bill',
  'expense',
  'bank',
  'reconcile',
  'journal',
  'period',
  'sync',
  'import',
  'export',
  'role',
  'settings',
  'data',
  'sample',
  'opening',
  'payroll',
] as const;

export interface AuditRow {
  readonly id: string;
  readonly at: string;
  readonly actor: string | null;
  readonly actorKind: string;
  readonly verb: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly before: unknown;
  readonly after: unknown;
  readonly meta: unknown;
}

export interface AuditFilter {
  readonly from?: string | null;
  readonly to?: string | null;
  readonly area?: string | null;
  readonly person?: string | null;
  readonly before?: string | null;
}

export interface AuditPage {
  readonly from: string;
  readonly to: string;
  readonly area: string | null;
  readonly person: string | null;
  readonly rows: readonly AuditRow[];
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** The `before` cursor for the next page, or null at the end. */
  readonly next: string | null;
}

const AUDIT_PAGE = 100;

/** The activity rows (SPEC 4.12), newest first, 100 at a time, by date, area (the verb before the dot) and person. */
export const auditLog = scoped(async function auditLog(
  ctx: DomainContext,
  filter: AuditFilter,
  limit = AUDIT_PAGE,
): Promise<AuditPage> {
  await requireRight(ctx, 'money:read');
  const payables = (await seesPayables(ctx)) ? sql`` : sql`and not ${PAYABLE_ACTIVITY}`;
  const { from, to } = rangeOf(filter.from, filter.to, await orgToday(ctx), 30);
  const area = filter.area && (AUDIT_AREAS as readonly string[]).includes(filter.area) ? filter.area : null;
  const person = filter.person && isUuid(filter.person) ? filter.person : null;
  const before = filter.before && !Number.isNaN(Date.parse(filter.before)) ? filter.before : null;
  // The days are the workspace's own (orgToday above), so their bounds are midnights in its zone, not UTC.
  const zone = sql`coalesce((select timezone from ledger.settings where org_id = ${ctx.orgId}::uuid), 'UTC')`;
  const result = await db.execute<{
    id: string;
    at: string;
    actor: string | null;
    actor_kind: string;
    verb: string;
    entity_type: string;
    entity_id: string | null;
    before: unknown;
    after: unknown;
    meta: unknown;
  }>(
    sql`select a.id, a.created_at::text as at, u.name as actor, a.actor_kind, a.verb, a.entity_type, a.entity_id, a.before, a.after, a.meta
          from ledger.activity a left join core."user" u on u.id = a.actor_id
         where a.org_id = ${ctx.orgId}::uuid
           and a.created_at >= (${from}::date::timestamp at time zone ${zone})
           and a.created_at < ((${to}::date + 1)::timestamp at time zone ${zone})
           ${area ? sql`and split_part(a.verb, '.', 1) = ${area}` : sql``}
           ${person ? sql`and a.actor_id = ${person}::uuid` : sql``}
           ${before ? sql`and a.created_at < ${before}::timestamptz` : sql``}
           ${payables}
         order by a.created_at desc, a.id
         limit ${limit + 1}`,
  );
  const people = await db.execute<{ id: string; name: string }>(
    sql`select distinct u.id, u.name from ledger.activity a join core."user" u on u.id = a.actor_id where a.org_id = ${ctx.orgId}::uuid ${payables} order by u.name limit 200`,
  );
  const more = result.rows.length > limit;
  const page = more ? result.rows.slice(0, limit) : result.rows;
  // Preserve the append-only activity record. The report and its CSV share this projection.
  const events = page.flatMap((row) => {
    const target =
      row.verb === 'close.task_in_projects'
        ? 'ledger_close_task'
        : row.verb === 'collections.task_made'
          ? 'ledger_invoice'
          : null;
    if (
      !target ||
      !row.meta ||
      typeof row.meta !== 'object' ||
      !('task' in row.meta) ||
      typeof row.meta.task !== 'string'
    )
      return [];
    return [{ id: row.id, target, entity: row.entity_id ?? '', key: row.meta.task }];
  });
  const visible = await visibleAuditTaskEvents(ctx, events);
  const hidden = new Set(events.filter((e) => !visible.has(e.id)).map((e) => e.id));
  const details = (row: (typeof page)[number]) => {
    if (!hidden.has(row.id)) return row.meta;
    const copy = { ...(row.meta as Record<string, unknown>) };
    delete copy.task;
    return copy;
  };
  const rows = page.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.actor,
    actorKind: row.actor_kind,
    verb: row.verb,
    entityType: row.entity_type,
    entityId: row.entity_id,
    before: row.before,
    after: row.after,
    meta: details(row),
  }));
  return { from, to, area, person, rows, people: people.rows, next: more ? (rows.at(-1)?.at ?? null) : null };
});

export const auditLogCsv = scoped(async function auditLogCsv(
  ctx: DomainContext,
  filter: AuditFilter,
): Promise<Csv> {
  await requireRight(ctx, 'export:run');
  const page = await auditLog(ctx, { ...filter, before: null }, 50000);
  await logExport(ctx, 'audit-log', { from: page.from, to: page.to, area: page.area });
  const json = (value: unknown) => (value === null || value === undefined ? '' : JSON.stringify(value));
  return {
    fileName: exportFileName('audit-log', ctx.orgSlug, page.from, page.to),
    csv: toCsv(
      ['when', 'person', 'kind', 'what', 'record_type', 'record_id', 'before', 'after', 'details'],
      page.rows.map((row) => [
        row.at,
        row.actor ?? '',
        row.actorKind,
        row.verb,
        row.entityType,
        row.entityId ?? '',
        json(row.before),
        json(row.after),
        json(row.meta),
      ]),
    ),
  };
});
