/**
 * Overhead (docs/integration/OVERHEAD.md section 3): every company cost by category and month, how
 * much of it the hourly rates covered, time not on a job, the overhead per hour now and the one the
 * last 3 full months suggest, costs that may count twice (typed in Pulse and sent by Ledger), and
 * repeating company costs, which the tick turns into one company cost a month while KitStak Ledger
 * is not connected. When Ledger stops making them (view only, F-130), Pulse makes only the runs from
 * that day on, never a month Ledger's recurring bills covered (`pulse.settings.repeats_pulse_since`).
 *
 * The covered numbers use the rule of `getCompanyBridge` for a whole month, read from the same
 * `company_days` rollup, so this page, month close and Home agree to the cent.
 */
import 'server-only';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { recurringCosts } from '@/server/db/schema';
import { conflict, invalid, isDomainError, notFound } from '@/server/errors';
import { COMPANY_COST_CATEGORIES, isCompanyCostCategory } from '@/lib/constants';
import { isIsoDate } from '@/lib/dates';
import { HOURS_SCALE, ZERO, divRound, fromScaled, toCents, toScaled, type Cents } from '@/lib/money';
import {
  averageMonths,
  dueRuns,
  nextHandover,
  nextRunDate,
  overheadMonths,
  pulseSchedule,
  pulseSinceOn,
  takeoverMonth,
  takeoverSkips,
  repeatRef,
  repeatRefMonth,
  OVERHEAD_FULL_MONTHS,
  type RepeatHandover,
  type RepeatsMadeBy,
} from '@/lib/overhead';
import { addMonths, endOfMonth, startOfMonth } from '@/lib/profit/calendar';
import { suggestOverheadPerHour } from '@/lib/profit/rates';
import type {
  CompanyCostCategoryKey,
  OverheadCategoryDTO,
  OverheadDTO,
  OverheadDuplicateDTO,
  OverheadMonthDTO,
  OverheadSourceKind,
  RecurringCostDTO,
} from '@/lib/types';
import {
  assertVersion,
  cleanText,
  inTx,
  isoRequired,
  isUuid,
  moneyOut,
  rows,
  todayInZone,
  type DomainContext,
} from './_shared';
import { requirePulse } from './access';
import { logActivity } from './activity';
import { getSiteRow } from './catalog';
import { saveCost } from './entries';
import { closedMonths } from './recalc';
import { defaultSiteId, loadSettings } from './settings';
import { ledgerReadiness, ledgerReady } from './sync-ledger';

type RecurringRow = typeof recurringCosts.$inferSelect;

/** A repeating cost may start at most 12 months back (the months this page shows), so a mistyped year never backfills years of costs. */
const MAX_REPEAT_BACKDATE_MONTHS = 12;
const TOO_FAR_BACK =
  'The first month is too far back. Pick a month in the last 12 months or later, and type older months as company costs.';

const SOURCE_KINDS: readonly OverheadSourceKind[] = ['typed', 'imported', 'repeating', 'ledger', 'other'];
/** Sources that count as "typed in Pulse" when a month and category also has a Ledger cost. */
const TYPED_KINDS: ReadonlySet<OverheadSourceKind> = new Set(['typed', 'imported', 'repeating']);
const MAX_MONTHS = 36;

/** The words the page and the API show when a write is refused because Ledger makes repeating costs. */
export const LEDGER_MAKES_REPEATS =
  'KitStak Ledger is connected, so its recurring bills make your repeating costs. Add or change the recurring bill in Ledger.';

/**
 * The switch for Pulse's own repeating costs: true while Ledger's recurring bills make them, so
 * Pulse makes none and refuses a new one. It asks Ledger for the `write` use (full access only,
 * CR-4), never `read`: a view only Ledger makes no bills, so Pulse makes its repeating costs again.
 * The Overhead page reads the same switch, so it never says Ledger makes them when it does not.
 */
export const ledgerMakesRepeats = scoped(async function ledgerMakesRepeats(
  ctx: DomainContext,
): Promise<boolean> {
  return ledgerReady(ctx, 'write');
});

/**
 * The same switch for the tick, which saves what it finds (the hand over, F-130): `null` when the
 * check failed, so a passing error is never taken for Ledger going view only.
 */
const ledgerMakesRepeatsNow = scoped(async function ledgerMakesRepeatsNow(
  ctx: DomainContext,
): Promise<boolean | null> {
  return ledgerReadiness(ctx, 'write');
});

const zeroCounts = (): Record<OverheadSourceKind, number> => ({
  typed: 0,
  imported: 0,
  repeating: 0,
  ledger: 0,
  other: 0,
});
const hoursText = (scaled: bigint): string => fromScaled(scaled, HOURS_SCALE);
const hoursScaled = (value: string | null | undefined): bigint => toScaled(value ?? '0', HOURS_SCALE);

/* ---------------------------------------------------------------- reads */

interface CostCell {
  month: string;
  category: CompanyCostCategoryKey;
  kind: OverheadSourceKind;
  n: number;
  cents: string;
}

interface DayMonth {
  month: string;
  cost: string;
  absorbed: string;
  direct_hours: string;
  indirect_hours: string;
  indirect: string;
}

/** Company costs in the range, by month, company category (others fold into `other`) and where they came from. */
async function readCostCells(
  executor: Executor,
  orgId: string,
  from: string,
  to: string,
): Promise<CostCell[]> {
  const list = sql.join(
    COMPANY_COST_CATEGORIES.map((category) => sql`${category}`),
    sql`, `,
  );
  return rows<CostCell>(
    executor,
    sql`SELECT to_char(date_trunc('month', c.cost_date), 'YYYY-MM-DD') AS month,
               CASE WHEN c.category IN (${list}) THEN c.category ELSE 'other' END AS category,
               CASE WHEN c.source = 'manual' THEN 'typed' WHEN c.source = 'csv' THEN 'imported'
                    WHEN c.source = 'system' AND c.source_ref LIKE 'repeat:%' THEN 'repeating' WHEN c.source = 'ledger' THEN 'ledger' ELSE 'other' END AS kind,
               count(*)::int AS n, sum(c.amount_cents)::text AS cents
          FROM pulse.cost_entries c
         WHERE c.org_id = ${orgId} AND c.scope = 'company' AND c.deleted_at IS NULL AND c.cost_date BETWEEN ${from}::date AND ${to}::date
         GROUP BY 1, 2, 3`,
  );
}

/** `company_days` by calendar month: the rollup `getCompanyBridge` reads. */
async function readDayMonths(
  executor: Executor,
  orgId: string,
  from: string,
  to: string,
): Promise<DayMonth[]> {
  return rows<DayMonth>(
    executor,
    sql`SELECT to_char(date_trunc('month', work_date), 'YYYY-MM-DD') AS month,
               COALESCE(sum(company_cost_cents), 0)::text AS cost, COALESCE(sum(overhead_absorbed_cents), 0)::text AS absorbed,
               COALESCE(sum(direct_hours), 0)::text AS direct_hours, COALESCE(sum(indirect_hours), 0)::text AS indirect_hours,
               COALESCE(sum(indirect_cents), 0)::text AS indirect
          FROM pulse.company_days
         WHERE org_id = ${orgId} AND work_date BETWEEN ${from}::date AND ${to}::date
         GROUP BY 1`,
  );
}

/**
 * The bridge rule for one whole month (SPEC 4.9, `getCompanyBridge`): a month whose company costs are
 * above zero counts all of them against all the overhead the rates covered that month; a month with
 * none counts no company costs and shows no gap.
 */
export function wholeMonthBridge(day: { readonly cost: Cents; readonly absorbed: Cents }): {
  hasCompanyCosts: boolean;
  companyCost: Cents;
  absorbed: Cents;
  gap: Cents | null;
} {
  const hasCompanyCosts = day.cost > ZERO;
  return {
    hasCompanyCosts,
    companyCost: hasCompanyCosts ? day.cost : ZERO,
    absorbed: day.absorbed,
    gap: hasCompanyCosts ? day.cost - day.absorbed : null,
  };
}

/** Which months each repeating cost already made (deleted rows count, so deleting one is not undone). */
async function madeMonths(executor: Executor, orgId: string): Promise<Map<string, Set<string>>> {
  const found = await rows<{ ref: string }>(
    executor,
    sql`SELECT source_ref AS ref FROM pulse.cost_entries WHERE org_id = ${orgId} AND source = 'system' AND source_ref LIKE 'repeat:%'`,
  );
  const out = new Map<string, Set<string>>();
  for (const row of found) {
    const month = repeatRefMonth(row.ref);
    if (!month) continue;
    const id = row.ref.slice('repeat:'.length, 'repeat:'.length + 36);
    let set = out.get(id);
    if (!set) out.set(id, (set = new Set()));
    set.add(month);
  }
  return out;
}

interface HandoverRow {
  made_by: string | null;
  pulse_since: string | null;
}

const toHandover = (row: HandoverRow | undefined): RepeatHandover => ({
  madeBy: row?.made_by === 'ledger' || row?.made_by === 'pulse' ? (row.made_by as RepeatsMadeBy) : null,
  pulseSince: row?.pulse_since ?? null,
});

/**
 * Who made the workspace's repeating costs at the last run, and since when Pulse makes them (F-130).
 * Null when the columns are not there yet (Pulse deployed before migration 0023 ran): then Pulse
 * works as before the hand over existed, and nothing is written. The row is read as JSON, so a
 * missing column reads as absent instead of failing with undefined_column (42703), which would also
 * abort any transaction the read runs in.
 */
async function readHandover(executor: Executor, orgId: string): Promise<RepeatHandover | null> {
  const [row] = await rows<HandoverRow & { present: boolean }>(
    executor,
    sql`SELECT to_jsonb(s) ->> 'repeats_made_by' AS made_by, to_jsonb(s) ->> 'repeats_pulse_since' AS pulse_since,
               to_jsonb(s) ? 'repeats_pulse_since' AS present
          FROM pulse.settings s WHERE s.org_id = ${orgId}`,
  );
  if (row && !row.present) return null;
  return toHandover(row);
}

/** The day the page and the tick count Pulse's runs from; null with no hand over (or before 0023). */
const sinceOn = (handover: RepeatHandover | null, today: string): string | null =>
  handover ? pulseSinceOn(handover, today) : null;

/**
 * The company cost categories a live Ledger cost counts in, in the takeover month only (F-130): the
 * month the hand over day falls in. Empty with no hand over day.
 */
async function ledgerCategoriesIn(
  executor: Executor,
  orgId: string,
  pulseSince: string | null,
): Promise<ReadonlySet<string>> {
  const month = takeoverMonth(pulseSince);
  if (!month) return new Set();
  const found = await rows<{ category: string }>(
    executor,
    sql`SELECT DISTINCT category FROM pulse.cost_entries
         WHERE org_id = ${orgId} AND source = 'ledger' AND scope = 'company' AND deleted_at IS NULL
           AND cost_date >= ${month}::date AND cost_date < (${month}::date + interval '1 month')`,
  );
  return new Set(found.map((row) => row.category));
}

/**
 * Records who makes the repeating costs after a run found Ledger making them or not. Writes only
 * when the maker changes, and only once when two runs race (the update holds only while the maker
 * is still the one read), so the day Pulse took them back is set once and never moves on a rerun.
 */
async function recordHandover(
  orgId: string,
  ledgerMakes: boolean,
  today: string,
): Promise<RepeatHandover | null> {
  await loadSettings(orgId); // the settings row the hand over lives on (made on first use)
  const current = await readHandover(db, orgId);
  if (!current) return null; // before migration 0023: nothing to record, Pulse works as before
  const next = nextHandover(current, ledgerMakes, today);
  if (!next) return current;
  const [saved] = await rows<HandoverRow>(
    db,
    sql`UPDATE pulse.settings SET repeats_made_by = ${next.madeBy}, repeats_pulse_since = ${next.pulseSince}::date, updated_at = now()
         WHERE org_id = ${orgId} AND repeats_made_by IS NOT DISTINCT FROM ${current.madeBy}::text
        RETURNING repeats_made_by AS made_by, repeats_pulse_since::text AS pulse_since`,
  );
  return saved ? toHandover(saved) : readHandover(db, orgId);
}

function toRecurringDTO(
  row: RecurringRow,
  seesMoney: boolean,
  today: string,
  made: ReadonlySet<string>,
  closed: ReadonlySet<string>,
  pulseSince: string | null,
  ledgerCategories: ReadonlySet<string>,
): RecurringCostDTO {
  const last = [...made].sort().at(-1) ?? null;
  return {
    id: row.id,
    siteId: row.siteId,
    category: row.category as CompanyCostCategoryKey,
    amountCents: moneyOut(seesMoney, row.amountCents),
    vendor: row.vendor,
    note: row.note,
    dayOfMonth: row.dayOfMonth,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    active: row.active,
    version: row.version,
    lastMadeMonth: last,
    nextRunDate: row.active
      ? nextRunDate(
          pulseSchedule(
            { startsOn: row.startsOn, endsOn: row.endsOn, dayOfMonth: row.dayOfMonth },
            pulseSince,
          ),
          today,
          takeoverSkips(made, pulseSince, row.category, ledgerCategories),
          closed,
        )
      : null,
    createdAt: isoRequired(row.createdAt),
    updatedAt: isoRequired(row.updatedAt),
    moneyHidden: !seesMoney,
  };
}

async function orgToday(orgId: string): Promise<string> {
  return todayInZone((await loadSettings(orgId)).timezone);
}

/** Every repeating company cost, active first, then by category. */
export const listRecurringCosts = scoped(async function listRecurringCosts(
  ctx: DomainContext,
  options: { readonly today?: string } = {},
): Promise<RecurringCostDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  const today = options.today && isIsoDate(options.today) ? options.today : await orgToday(ctx.orgId);
  const found = await db
    .select()
    .from(recurringCosts)
    .where(eq(recurringCosts.orgId, ctx.orgId))
    .orderBy(asc(recurringCosts.category), asc(recurringCosts.createdAt));
  const made = await madeMonths(db, ctx.orgId);
  const closed = await closedMonths(db, ctx.orgId);
  const since = sinceOn(await readHandover(db, ctx.orgId), today);
  const ledgerCategories = await ledgerCategoriesIn(db, ctx.orgId, since);
  return found
    .map((row) =>
      toRecurringDTO(
        row,
        access.seesMoney,
        today,
        made.get(row.id) ?? new Set(),
        closed,
        since,
        ledgerCategories,
      ),
    )
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        COMPANY_COST_CATEGORIES.indexOf(a.category) - COMPANY_COST_CATEGORIES.indexOf(b.category),
    );
});

/** The overhead per hour in today's rate of the default labor class at the default site. */
async function overheadNow(
  orgId: string,
  today: string,
): Promise<{ cents: number | null; className: string | null; source: 'class' | 'default' | 'none' }> {
  const siteId = await defaultSiteId(orgId);
  const [rate] = await rows<{
    found: boolean;
    source: string;
    overhead_cents: number;
    class_name: string | null;
  }>(
    db,
    sql`SELECT r.found, r.source, r.overhead_cents, lc.name AS class_name
          FROM pulse.rate_for(${orgId}::uuid, NULL::uuid, ${siteId}::uuid, ${today}::date) r
          LEFT JOIN pulse.labor_classes lc ON lc.org_id = ${orgId} AND lc.id = r.labor_class_id
         LIMIT 1`,
  );
  if (!rate || !rate.found) return { cents: null, className: rate?.class_name ?? null, source: 'none' };
  return {
    cents: Number(rate.overhead_cents ?? 0),
    className: rate.class_name,
    source: rate.source === 'class' ? 'class' : 'default',
  };
}

export interface OverheadOptions {
  /** Full months before this month (default 12, at most 36). */
  readonly months?: number;
  /** Today at the workspace (default: from its time zone). Tests pin it. */
  readonly today?: string;
}

/** The Overhead page: company costs by category and month, what the hourly rates covered, and repeating costs. */
export const getOverhead = scoped(async function getOverhead(
  ctx: DomainContext,
  options: OverheadOptions = {},
): Promise<OverheadDTO> {
  const access = await requirePulse(ctx, 'pulse:read');
  const money = access.seesMoney;
  const today = options.today && isIsoDate(options.today) ? options.today : await orgToday(ctx.orgId);
  const fullMonths = Math.max(1, Math.min(Math.trunc(options.months ?? OVERHEAD_FULL_MONTHS), MAX_MONTHS));
  const monthList = overheadMonths(today, fullMonths);
  const from = monthList[monthList.length - 1]!;
  const to = endOfMonth(today);
  const [cells, days, closed, ledgerConnected, recurring, rate] = await Promise.all([
    readCostCells(db, ctx.orgId, from, to),
    readDayMonths(db, ctx.orgId, from, to),
    closedMonths(db, ctx.orgId),
    ledgerMakesRepeats(ctx),
    listRecurringCosts(ctx, { today }),
    overheadNow(ctx.orgId, today),
  ]);

  // cents and rows by month, category and source
  const byMonth = new Map<
    string,
    Map<
      CompanyCostCategoryKey,
      { cents: Cents; rows: number; kinds: Record<OverheadSourceKind, { cents: Cents; rows: number }> }
    >
  >();
  for (const cell of cells) {
    let month = byMonth.get(cell.month);
    if (!month) byMonth.set(cell.month, (month = new Map()));
    let entry = month.get(cell.category);
    if (!entry) {
      entry = {
        cents: ZERO,
        rows: 0,
        kinds: Object.fromEntries(SOURCE_KINDS.map((kind) => [kind, { cents: ZERO, rows: 0 }])) as Record<
          OverheadSourceKind,
          { cents: Cents; rows: number }
        >,
      };
      month.set(cell.category, entry);
    }
    const cents = toCents(cell.cents);
    entry.cents += cents;
    entry.rows += cell.n;
    entry.kinds[cell.kind].cents += cents;
    entry.kinds[cell.kind].rows += cell.n;
  }
  const dayByMonth = new Map(days.map((row) => [row.month, row]));
  const current = startOfMonth(today);

  const months: OverheadMonthDTO[] = monthList.map((month) => {
    const entries = byMonth.get(month);
    const sources = zeroCounts();
    let total = ZERO;
    const cellsOut = Object.fromEntries(
      COMPANY_COST_CATEGORIES.map((category) => {
        const entry = entries?.get(category);
        if (entry) {
          total += entry.cents;
          for (const kind of SOURCE_KINDS) sources[kind] += entry.kinds[kind].rows;
        }
        return [category, { cents: moneyOut(money, entry?.cents ?? ZERO), rows: entry?.rows ?? 0 }];
      }),
    ) as OverheadMonthDTO['cells'];
    const day = dayByMonth.get(month);
    const bridge = wholeMonthBridge({ cost: toCents(day?.cost ?? 0), absorbed: toCents(day?.absorbed ?? 0) });
    return {
      month,
      from: month,
      to: endOfMonth(month),
      isCurrent: month === current,
      locked: closed.has(month),
      cells: cellsOut,
      totalCents: moneyOut(money, total),
      sources,
      hasCompanyCosts: bridge.hasCompanyCosts,
      companyCostCents: moneyOut(money, bridge.companyCost),
      overheadAbsorbedCents: moneyOut(money, bridge.absorbed),
      overheadGapCents: bridge.gap === null ? null : moneyOut(money, bridge.gap),
      directHours: hoursText(hoursScaled(day?.direct_hours)),
      indirectHours: hoursText(hoursScaled(day?.indirect_hours)),
      indirectCents: moneyOut(money, day?.indirect ?? 0),
    };
  });

  const avgMonths = averageMonths(today);
  const avgCount = BigInt(avgMonths.length);
  const categoryCents = (month: string, category: CompanyCostCategoryKey): Cents =>
    byMonth.get(month)?.get(category)?.cents ?? ZERO;
  const categories: OverheadCategoryDTO[] = COMPANY_COST_CATEGORIES.map((category) => {
    const sources = zeroCounts();
    let total = ZERO;
    for (const month of monthList) {
      const entry = byMonth.get(month)?.get(category);
      if (!entry) continue;
      total += entry.cents;
      for (const kind of SOURCE_KINDS) sources[kind] += entry.kinds[kind].rows;
    }
    const avgSum = avgMonths.reduce((sum, month) => sum + categoryCents(month, category), ZERO);
    return {
      category,
      totalCents: moneyOut(money, total),
      averageCents: moneyOut(money, divRound(avgSum, avgCount)),
      sources,
    };
  });
  const allTotal = monthList.reduce(
    (sum, month) =>
      COMPANY_COST_CATEGORIES.reduce((inner, category) => inner + categoryCents(month, category), sum),
    ZERO,
  );
  const avgTotal = avgMonths.reduce(
    (sum, month) =>
      COMPANY_COST_CATEGORIES.reduce((inner, category) => inner + categoryCents(month, category), sum),
    ZERO,
  );

  // Suggested overhead per hour: company costs of the last 3 full months over their direct hours (the Rates tab helper).
  let basisCost = ZERO;
  let basisHours = BigInt(0);
  let basisHasCosts = false;
  for (const month of avgMonths) {
    const day = dayByMonth.get(month);
    const bridge = wholeMonthBridge({ cost: toCents(day?.cost ?? 0), absorbed: toCents(day?.absorbed ?? 0) });
    basisCost += bridge.companyCost;
    basisHasCosts ||= bridge.hasCompanyCosts;
    basisHours += hoursScaled(day?.direct_hours);
  }
  const suggested = basisHasCosts ? suggestOverheadPerHour(basisCost, hoursText(basisHours)) : null;

  const duplicates: OverheadDuplicateDTO[] = [];
  for (const month of monthList) {
    for (const category of COMPANY_COST_CATEGORIES) {
      const entry = byMonth.get(month)?.get(category);
      if (!entry || entry.kinds.ledger.rows === 0) continue;
      const typed = SOURCE_KINDS.filter((kind) => TYPED_KINDS.has(kind)).map((kind) => entry.kinds[kind]);
      const typedRows = typed.reduce((sum, part) => sum + part.rows, 0);
      if (typedRows === 0) continue;
      duplicates.push({
        month,
        category,
        typedCents: moneyOut(
          money,
          typed.reduce((sum, part) => sum + part.cents, ZERO),
        ),
        ledgerCents: moneyOut(money, entry.kinds.ledger.cents),
        typedRows,
        ledgerRows: entry.kinds.ledger.rows,
      });
    }
  }

  return {
    today,
    months,
    averageMonths: avgMonths,
    categories,
    totalCents: moneyOut(money, allTotal),
    averageCents: moneyOut(money, divRound(avgTotal, avgCount)),
    hasCompanyCosts: cells.length > 0,
    overheadPerHour: {
      currentCents: moneyOut(money, rate.cents),
      className: rate.className,
      source: rate.source,
      suggestedCents: suggested === null ? null : moneyOut(money, suggested),
      basisCompanyCostCents: moneyOut(money, basisCost),
      basisDirectHours: hoursText(basisHours),
    },
    duplicates,
    ledgerConnected,
    repeatsPulseSince: sinceOn(await readHandover(db, ctx.orgId), today),
    recurring,
    moneyHidden: !money,
  };
});

/* ---------------------------------------------------------------- writes */

export interface RecurringCostInput {
  readonly id?: string | null;
  readonly category: string;
  /** Whole cents, above zero. */
  readonly amountCents: number;
  readonly vendor?: string | null;
  readonly note?: string | null;
  /** 1 to 28, or null for the last day of the month. */
  readonly dayOfMonth?: number | null;
  readonly startsOn: string;
  readonly endsOn?: string | null;
  readonly siteId?: string | null;
  readonly version?: number | null;
}

/** Checks a repeating cost and gives the values to store. Throws VALIDATION with the field notes. */
export function checkRecurringInput(input: RecurringCostInput): {
  category: CompanyCostCategoryKey;
  amountCents: bigint;
  dayOfMonth: number | null;
  startsOn: string;
  endsOn: string | null;
} {
  const fields: Record<string, string> = {};
  if (!isCompanyCostCategory(input.category))
    fields.category =
      'Pick one of the company cost kinds: rent, utilities, equipment, salaried staff, insurance or other.';
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0)
    fields.amountCents = 'Enter an amount above zero.';
  const day = input.dayOfMonth ?? null;
  if (day !== null && (!Number.isInteger(day) || day < 1 || day > 28))
    fields.dayOfMonth = 'Pick a day from 1 to 28, or the last day of the month.';
  if (!isIsoDate(input.startsOn)) fields.startsOn = 'Pick the first month this cost counts.';
  const endsOn = input.endsOn ?? null;
  if (endsOn !== null && !isIsoDate(endsOn)) fields.endsOn = 'Pick a real date, or leave it empty.';
  else if (endsOn !== null && isIsoDate(input.startsOn) && endsOn < input.startsOn)
    fields.endsOn = 'The end must be on or after the start.';
  const keys = Object.keys(fields);
  if (keys.length > 0) throw invalid(fields[keys[0]!]!, fields);
  return {
    category: input.category as CompanyCostCategoryKey,
    amountCents: BigInt(input.amountCents),
    dayOfMonth: day,
    startsOn: input.startsOn,
    endsOn,
  };
}

async function recurringRow(ctx: DomainContext, executor: Executor, id: string): Promise<RecurringRow> {
  const [row] = isUuid(id)
    ? await executor
        .select()
        .from(recurringCosts)
        .where(and(eq(recurringCosts.orgId, ctx.orgId), eq(recurringCosts.id, id)))
    : [];
  if (!row) throw notFound('That repeating cost');
  return row;
}

async function toDTOAfterWrite(
  ctx: DomainContext,
  executor: Executor,
  row: RecurringRow,
  seesMoney: boolean,
): Promise<RecurringCostDTO> {
  const made = (await madeMonths(executor, ctx.orgId)).get(row.id) ?? new Set<string>();
  const today = await orgToday(ctx.orgId);
  const since = sinceOn(await readHandover(executor, ctx.orgId), today);
  return toRecurringDTO(
    row,
    seesMoney,
    today,
    made,
    await closedMonths(executor, ctx.orgId),
    since,
    await ledgerCategoriesIn(executor, ctx.orgId, since),
  );
}

/** Adds or changes a repeating company cost. Refused while Ledger is connected (its recurring bills do this). */
export const saveRecurringCost = scoped(async function saveRecurringCost(
  ctx: DomainContext,
  input: RecurringCostInput,
): Promise<RecurringCostDTO> {
  const access = await requirePulse(ctx, 'cost:manage');
  const values = checkRecurringInput(input);
  if (await ledgerMakesRepeats(ctx)) throw conflict(LEDGER_MAKES_REPEATS);
  const earliest = addMonths(startOfMonth(await orgToday(ctx.orgId)), -MAX_REPEAT_BACKDATE_MONTHS);
  return inTx(async (tx) => {
    const siteId = input.siteId ? (await getSiteRow(ctx, input.siteId, tx)).id : null;
    const next = { ...values, siteId, vendor: cleanText(input.vendor), note: cleanText(input.note) };
    let row: RecurringRow;
    if (input.id) {
      const existing = await recurringRow(ctx, tx, input.id);
      assertVersion(existing.version, input.version);
      // An old start that is kept is fine: its months are made already. Only a new start date is held to the limit.
      if (values.startsOn !== existing.startsOn && values.startsOn < earliest)
        throw invalid(TOO_FAR_BACK, { startsOn: 'Too far back.' });
      [row] = (await tx
        .update(recurringCosts)
        .set({ ...next, version: sql`version + 1`, updatedBy: ctx.userId, updatedAt: new Date() })
        .where(eq(recurringCosts.id, existing.id))
        .returning()) as [RecurringRow];
      await logActivity(tx, ctx, {
        verb: 'repeating_cost.edited',
        entityType: 'repeating_cost',
        entityId: row.id,
        before: {
          category: existing.category,
          amountCents: existing.amountCents,
          dayOfMonth: existing.dayOfMonth,
          startsOn: existing.startsOn,
          endsOn: existing.endsOn,
        },
        after: {
          category: row.category,
          amountCents: row.amountCents,
          dayOfMonth: row.dayOfMonth,
          startsOn: row.startsOn,
          endsOn: row.endsOn,
        },
      });
    } else {
      if (values.startsOn < earliest) throw invalid(TOO_FAR_BACK, { startsOn: 'Too far back.' });
      [row] = (await tx
        .insert(recurringCosts)
        .values({ orgId: ctx.orgId, ...next, createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning()) as [RecurringRow];
      await logActivity(tx, ctx, {
        verb: 'repeating_cost.created',
        entityType: 'repeating_cost',
        entityId: row.id,
        after: {
          category: row.category,
          amountCents: row.amountCents,
          dayOfMonth: row.dayOfMonth,
          startsOn: row.startsOn,
          endsOn: row.endsOn,
        },
      });
    }
    return toDTOAfterWrite(ctx, tx, row, access.seesMoney);
  });
});

/** Pauses or resumes a repeating cost. A resumed cost catches up the months it missed on the next check. */
export const setRecurringCostActive = scoped(async function setRecurringCostActive(
  ctx: DomainContext,
  input: { readonly id: string; readonly active: boolean; readonly version?: number | null },
): Promise<RecurringCostDTO> {
  const access = await requirePulse(ctx, 'cost:manage');
  return inTx(async (tx) => {
    const existing = await recurringRow(ctx, tx, input.id);
    assertVersion(existing.version, input.version);
    if (existing.active === input.active) return toDTOAfterWrite(ctx, tx, existing, access.seesMoney);
    const [row] = (await tx
      .update(recurringCosts)
      .set({ active: input.active, version: sql`version + 1`, updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(recurringCosts.id, existing.id))
      .returning()) as [RecurringRow];
    await logActivity(tx, ctx, {
      verb: input.active ? 'repeating_cost.resumed' : 'repeating_cost.paused',
      entityType: 'repeating_cost',
      entityId: row.id,
      before: { active: existing.active },
      after: { active: row.active },
    });
    return toDTOAfterWrite(ctx, tx, row, access.seesMoney);
  });
});

/* ---------------------------------------------------------------- the tick */

export interface RecurringRunTally {
  /** Company cost rows made. */
  readonly made: number;
  /** Due runs in a closed month, left alone. */
  readonly skippedClosed: number;
  /** Runs Pulse refused (counted, tried again on the next tick). */
  readonly refused: number;
  /** True when Ledger is connected and nothing was made on purpose. */
  readonly ledgerConnected: boolean;
  /** True when Ledger's access could not be checked: nothing was made or recorded, the next tick tries again. */
  readonly ledgerUnknown: boolean;
}

/**
 * Makes the company cost of every due month of every active repeating cost (source `system`,
 * `source_ref = repeat:<id>:<YYYY-MM>`, dated the run day). A month already made (even if the row
 * was deleted since) is left alone, a closed month is counted and skipped, nothing is dated after
 * `today`, at most 12 months per repeating cost per run. Does nothing at all while Ledger is connected.
 *
 * Every run first records who makes the repeating costs (F-130), with or without a repeating cost,
 * so one added later is held to it too. After Ledger made them, Pulse makes no month before the one
 * it took them back in (the takeover month), and makes the takeover month's run only when no live
 * Ledger cost of the same category counts in that month: whether Ledger covered it depends on
 * Ledger's own run day, so the month is decided by what counts in it. Months after are made as usual.
 * When Ledger's access cannot be checked (an error), it records nothing and makes nothing this tick.
 */
export const runDueRecurringCosts = scoped(async function runDueRecurringCosts(
  ctx: DomainContext,
  today?: string,
): Promise<RecurringRunTally> {
  const tally = { made: 0, skippedClosed: 0, refused: 0, ledgerConnected: false, ledgerUnknown: false };
  const templates = await db
    .select()
    .from(recurringCosts)
    .where(and(eq(recurringCosts.orgId, ctx.orgId), eq(recurringCosts.active, true)));
  const day = today && isIsoDate(today) ? today : await orgToday(ctx.orgId);
  const ledgerMakes = await ledgerMakesRepeatsNow(ctx);
  if (ledgerMakes === null) return { ...tally, ledgerUnknown: true };
  const handover = await recordHandover(ctx.orgId, ledgerMakes, day);
  if (templates.length === 0) return tally;
  if (ledgerMakes) return { ...tally, ledgerConnected: true };
  const since = handover?.pulseSince ?? null;
  const made = await madeMonths(db, ctx.orgId);
  const closed = await closedMonths(db, ctx.orgId);
  const ledgerCategories = await ledgerCategoriesIn(db, ctx.orgId, since);
  for (const template of templates) {
    const due = dueRuns(
      pulseSchedule(
        { startsOn: template.startsOn, endsOn: template.endsOn, dayOfMonth: template.dayOfMonth },
        since,
      ),
      day,
      takeoverSkips(made.get(template.id) ?? new Set(), since, template.category, ledgerCategories),
      closed,
    );
    tally.skippedClosed += due.closed.length;
    for (const run of due.runs) {
      try {
        await saveCost(ctx, {
          costDate: run.runDate,
          category: template.category as CompanyCostCategoryKey,
          amountCents: Number(template.amountCents),
          siteId: template.siteId,
          vendor: template.vendor,
          note: template.note,
          source: 'system',
          sourceRef: repeatRef(template.id, run.month),
        });
        tally.made += 1;
      } catch (error) {
        // A refusal (a month closed meanwhile, the row made by a run at the same time) waits for the next tick.
        if (!isDomainError(error)) throw error;
        tally.refused += 1;
      }
    }
  }
  return tally;
});
