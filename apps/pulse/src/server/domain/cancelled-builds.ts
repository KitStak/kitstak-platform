/**
 * Output of cancelled builds still on Pulse jobs (fix list F-73). Since #114 the shared loader
 * leaves out the output of a build whose status category is `cancelled`, and the program sync takes
 * its `pmb:` lines off the job on its next run. The sync only writes open months, so a line in a
 * closed month (or one the sync has not reached yet) still counts its units and revenue.
 *
 * A line is "affected" when it is a live `pmb:<buildId>:<date>` line of a cancelled build and still
 * carries output (units, scrap or revenue). In an open month the sync fixes it: the line goes away,
 * or, when the build day also has labor, its units and scrap become 0 and the hours stay.
 *
 * A closed month is never changed (owner decision: credit, do not reopen). Past reports stay as
 * they were, and the open month shows the correction: one revenue row of kind `credit` per job and
 * closed month, dated today in the workspace time zone, for minus the revenue of those lines. It
 * is an "Other revenue" row (`pulse.revenue_entries`, SPEC 4.8) with `source = 'system'` and
 * `source_ref = pmb-credit:<jobId>:<YYYY-MM>:<hash of the line ids>`; its `meta.entryIds` names the
 * lines it covers. Months closed through KitStak Ledger are treated the same way, since nothing in
 * them changes. Units are not credited: production rows cannot hold negative units, and units come
 * only from production rows, so the closed months keep their units.
 *
 *   scanCancelledBuildLines   lists the affected lines with totals: open months, closed months
 *     still waiting for a credit, and closed month lines already credited, plus the credits posted.
 *   backfillCancelledBuildLines
 *     dry run (default): the scan and the credits a run would post, nothing written.
 *     apply: runs the normal Projects sync, which fixes every affected line in an open month.
 *     apply + creditClosed: also posts the credits for closed month lines, in one transaction,
 *       each in the activity log. Refused when the current month is closed.
 *
 * Safe to run again: a line already covered by a live credit is not credited twice.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { SyncResultDTO } from '@/features/integrations/types';
import { fromScaled, QUANTITY_SCALE, quantityToScaled, subCents, sumBy, ZERO } from '@/lib/money';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict } from '@/server/errors';
import { tableExists } from '@/server/integrations/detect';
import { cancelledBuildIds } from '@/server/integrations/programs';
import { inTx, monthYear, rows, todayInZone, type DomainContext } from './_shared';
import { requirePulse } from './access';
import { logActivity } from './activity';
import { assertOpen, closedMonths, finishWrite, newTouched, touchJob } from './recalc';
import { loadSettings } from './settings';
import { runSync } from './sync';

/** Marks every activity row this backfill writes. */
export const CANCELLED_BUILD_BACKFILL = 'cancelled_build_backfill';
/** Every credit row this backfill posts has a `source_ref` that starts with this. */
export const CANCELLED_BUILD_CREDIT_PREFIX = 'pmb-credit:';

export interface CancelledBuildLine {
  readonly id: string;
  readonly ref: string;
  readonly buildId: string;
  readonly buildKey: string | null;
  readonly programKey: string | null;
  readonly jobId: string;
  readonly jobNumber: string;
  /** A line on a deleted job is not counted anywhere in Pulse, and is left out of the totals. */
  readonly jobLive: boolean;
  readonly siteId: string;
  readonly clientId: string;
  readonly workDate: string;
  /** `YYYY-MM`. */
  readonly month: string;
  readonly closed: boolean;
  /** Who closed the month, when it is closed. */
  readonly closedVia: 'pulse' | 'ledger' | null;
  readonly unitsGood: string;
  readonly unitsScrap: string;
  readonly hours: string;
  readonly revenueCents: string;
  /** What the sync does with it in an open month. `remove`: no labor on the day. `zero_output`: units and scrap become 0, the hours stay. */
  readonly action: 'remove' | 'zero_output';
  /** The credit that already covers this line (closed months only), else null. */
  readonly creditRef: string | null;
}

export interface CancelledBuildTotals {
  readonly lines: number;
  readonly units: string;
  readonly revenueCents: string;
}

/** A credit row this backfill posted earlier. */
export interface CancelledBuildCreditRow {
  readonly id: string;
  readonly ref: string;
  readonly jobId: string;
  readonly jobNumber: string;
  readonly revenueDate: string;
  readonly amountCents: string;
  readonly entryIds: readonly string[];
  /**
   * True when a line it covers no longer holds output in a closed month (its month was reopened,
   * or the line was changed). The credit then takes the revenue off a second time; check it.
   */
  readonly stale: boolean;
}

export interface CancelledBuildScan {
  readonly lines: readonly CancelledBuildLine[];
  /** Lines on live jobs in open months. */
  readonly open: CancelledBuildTotals;
  /** Lines on live jobs in closed months with no credit yet. */
  readonly closed: CancelledBuildTotals;
  /** Lines on live jobs in closed months already covered by a credit. */
  readonly credited: CancelledBuildTotals;
  /** Lines on deleted jobs (not counted, listed only). */
  readonly notCounted: number;
  readonly credits: readonly CancelledBuildCreditRow[];
}

export interface CancelledBuildBackfillOptions {
  /** Write. Without it nothing changes (dry run). */
  readonly apply?: boolean;
  /** Also post a credit in the current month for each job and closed month with affected lines. */
  readonly creditClosed?: boolean;
}

/** One credit: a job, the closed month its lines sit in, and the amount taken off today. */
export interface CancelledBuildCredit {
  readonly ref: string;
  readonly jobId: string;
  readonly jobNumber: string;
  readonly clientId: string;
  readonly siteId: string;
  /** `YYYY-MM` of the closed month the lines sit in. */
  readonly month: string;
  readonly closedVia: 'pulse' | 'ledger' | null;
  /** The day the credit is dated: today in the workspace time zone. */
  readonly revenueDate: string;
  /** Below zero: minus the revenue of the lines. */
  readonly amountCents: string;
  readonly lines: number;
  readonly entryIds: readonly string[];
  readonly lineRefs: readonly string[];
}

export interface CancelledBuildBackfillResult {
  readonly applied: boolean;
  readonly creditClosed: boolean;
  readonly before: CancelledBuildScan;
  /** The Projects sync run for open months, when one was needed. */
  readonly sync: SyncResultDTO | null;
  /** Today in the workspace time zone, the date every credit gets. */
  readonly creditDate: string;
  /** Why no credit can be posted now (the current month is closed), else null. */
  readonly creditBlocked: string | null;
  /** The credits posted (`creditsPosted`), or the ones a run with the credit flag would post. */
  readonly credits: readonly CancelledBuildCredit[];
  readonly creditsPosted: boolean;
  /** Closed months that still hold lines with no credit, and why. */
  readonly closedLeft: readonly {
    readonly month: string;
    readonly lines: number;
    readonly revenueCents: string;
    readonly reason: string;
  }[];
  readonly after: CancelledBuildScan;
}

interface LineRaw {
  id: string;
  job_id: string;
  job_number: string;
  job_live: boolean;
  site_id: string;
  client_id: string;
  work_date: string;
  source_ref: string;
  units_good: string;
  units_scrap: string;
  hours: string;
  revenue_cents: string;
  meta: Record<string, unknown> | null;
  closed_via: 'pulse' | 'ledger' | null;
}

interface CreditRaw {
  id: string;
  source_ref: string;
  job_id: string;
  job_number: string;
  revenue_date: string;
  amount_cents: string;
  meta: Record<string, unknown> | null;
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const idsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];

function totals(lines: readonly CancelledBuildLine[]): CancelledBuildTotals {
  const units = lines.reduce((sum, line) => sum + quantityToScaled(line.unitsGood), BigInt(0));
  return {
    lines: lines.length,
    units: fromScaled(units, QUANTITY_SCALE),
    revenueCents: sumBy(lines, (line) => line.revenueCents).toString(),
  };
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return out;
}

/** The credits posted earlier, live ones only. A deleted credit no longer covers its lines. */
async function readCredits(ctx: DomainContext): Promise<CreditRaw[]> {
  return rows<CreditRaw>(
    db,
    sql`SELECT r.id, r.source_ref, r.job_id, j.number AS job_number, to_char(r.revenue_date, 'YYYY-MM-DD') AS revenue_date,
               r.amount_cents::text AS amount_cents, r.meta
          FROM pulse.revenue_entries r
          JOIN pulse.jobs j ON j.id = r.job_id
         WHERE r.org_id = ${ctx.orgId} AND r.source = 'system' AND r.deleted_at IS NULL
           AND r.source_ref LIKE ${`${CANCELLED_BUILD_CREDIT_PREFIX}%`}
         ORDER BY r.source_ref`,
  );
}

/** Every live `pmb:` line of a cancelled build that still carries output, oldest first, and the credits posted. */
export const scanCancelledBuildLines = scoped(async function scanCancelledBuildLines(
  ctx: DomainContext,
): Promise<CancelledBuildScan> {
  const empty: CancelledBuildScan = {
    lines: [],
    open: totals([]),
    closed: totals([]),
    credited: totals([]),
    notCounted: 0,
    credits: [],
  };
  if (!(await tableExists('pm.statuses'))) return empty;
  const [found, creditRows] = await Promise.all([
    rows<LineRaw>(
      db,
      sql`SELECT e.id, e.job_id, j.number AS job_number, (j.deleted_at IS NULL) AS job_live, e.site_id, j.client_id,
                 to_char(e.work_date, 'YYYY-MM-DD') AS work_date, e.source_ref, e.units_good::text AS units_good, e.units_scrap::text AS units_scrap,
                 e.hours::text AS hours, e.base_revenue_cents::text AS revenue_cents, e.meta, p.closed_via
            FROM pulse.production_entries e
            JOIN pulse.jobs j ON j.id = e.job_id
            LEFT JOIN pulse.periods p ON p.org_id = e.org_id AND p.period_month = date_trunc('month', e.work_date)::date AND p.status = 'closed'
           WHERE e.org_id = ${ctx.orgId} AND e.source = 'projects' AND e.deleted_at IS NULL AND e.source_ref LIKE 'pmb:%'
             AND (e.units_good <> 0 OR e.units_scrap <> 0 OR e.base_revenue_cents <> 0)
           ORDER BY e.work_date, j.number, e.source_ref`,
    ),
    readCredits(ctx),
  ]);
  const creditOf = new Map<string, string>();
  for (const credit of creditRows)
    for (const id of idsOf(credit.meta?.entryIds)) creditOf.set(id, credit.source_ref);

  const buildOf = (ref: string): string => ref.split(':')[1] ?? '';
  const cancelled =
    found.length > 0
      ? await cancelledBuildIds(ctx, [...new Set(found.map((row) => buildOf(row.source_ref)))])
      : new Set<string>();
  const lines: CancelledBuildLine[] = found
    .filter((row) => cancelled.has(buildOf(row.source_ref)))
    .map((row) => {
      const closed = row.closed_via !== null;
      return {
        id: row.id,
        ref: row.source_ref,
        buildId: buildOf(row.source_ref),
        buildKey: textOf(row.meta?.buildKey),
        programKey: textOf(row.meta?.programKey),
        jobId: row.job_id,
        jobNumber: row.job_number,
        jobLive: Boolean(row.job_live),
        siteId: row.site_id,
        clientId: row.client_id,
        workDate: row.work_date,
        month: row.work_date.slice(0, 7),
        closed,
        closedVia: row.closed_via,
        unitsGood: row.units_good,
        unitsScrap: row.units_scrap,
        hours: row.hours,
        revenueCents: row.revenue_cents,
        action: Number(row.hours) > 0 ? 'zero_output' : 'remove',
        creditRef: closed ? (creditOf.get(row.id) ?? null) : null,
      };
    });
  const closedIds = new Set(lines.filter((line) => line.closed).map((line) => line.id));
  const counted = lines.filter((line) => line.jobLive);
  return {
    lines,
    open: totals(counted.filter((line) => !line.closed)),
    closed: totals(counted.filter((line) => line.closed && line.creditRef === null)),
    credited: totals(counted.filter((line) => line.closed && line.creditRef !== null)),
    notCounted: lines.length - counted.length,
    credits: creditRows.map((credit) => {
      const entryIds = idsOf(credit.meta?.entryIds);
      return {
        id: credit.id,
        ref: credit.source_ref,
        jobId: credit.job_id,
        jobNumber: credit.job_number,
        revenueDate: credit.revenue_date,
        amountCents: credit.amount_cents,
        entryIds,
        stale: entryIds.some((id) => !closedIds.has(id)),
      };
    }),
  };
});

/**
 * The credits for the closed month lines with no credit yet, on live jobs: one per job and closed
 * month (and site, when one job's lines sit at more than one site). Lines with no revenue have
 * nothing to credit and are left out.
 */
function planCredits(scan: CancelledBuildScan, revenueDate: string): CancelledBuildCredit[] {
  const waiting = scan.lines.filter((line) => line.closed && line.jobLive && line.creditRef === null);
  return [...groupBy(waiting, (line) => `${line.month}|${line.jobNumber}|${line.jobId}|${line.siteId}`)]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, lines]) => {
      const first = lines[0]!;
      const entryIds = lines.map((line) => line.id).sort();
      const hash = createHash('sha256').update(entryIds.join(',')).digest('hex').slice(0, 16);
      return {
        ref: `${CANCELLED_BUILD_CREDIT_PREFIX}${first.jobId}:${first.month}:${hash}`,
        jobId: first.jobId,
        jobNumber: first.jobNumber,
        clientId: first.clientId,
        siteId: first.siteId,
        month: first.month,
        closedVia: first.closedVia,
        revenueDate,
        amountCents: subCents(
          ZERO,
          sumBy(lines, (line) => line.revenueCents),
        ).toString(),
        lines: lines.length,
        entryIds,
        lineRefs: lines.map((line) => line.ref),
      };
    })
    .filter((credit) => credit.amountCents !== '0');
}

/** Posts the credits in one transaction, each logged, then works out the open month rollups. */
async function postCredits(
  ctx: DomainContext,
  credits: readonly CancelledBuildCredit[],
): Promise<CancelledBuildCredit[]> {
  return inTx(async (tx) => {
    await assertOpen(
      tx,
      ctx.orgId,
      credits.map((credit) => credit.revenueDate),
    );
    const touched = newTouched();
    const posted: CancelledBuildCredit[] = [];
    for (const credit of credits) {
      const description = `Credit: output of cancelled builds counted in ${monthYear(credit.month)}, a closed month (fix list F-73)`;
      const meta = {
        via: CANCELLED_BUILD_BACKFILL,
        month: credit.month,
        closedVia: credit.closedVia,
        entryIds: credit.entryIds,
        refs: credit.lineRefs,
      };
      const [row] = await rows<{ id: string }>(
        tx,
        sql`INSERT INTO pulse.revenue_entries (org_id, site_id, job_id, client_id, revenue_date, kind, description, amount_cents, approved, source, source_ref, meta, created_by, updated_by)
            VALUES (${ctx.orgId}, ${credit.siteId}, ${credit.jobId}, ${credit.clientId}, ${credit.revenueDate}::date, 'credit', ${description},
                    ${credit.amountCents}::bigint, true, 'system', ${credit.ref}, ${JSON.stringify(meta)}::jsonb, ${ctx.userId}, ${ctx.userId})
            ON CONFLICT (org_id, source, source_ref) WHERE source_ref IS NOT NULL AND deleted_at IS NULL DO NOTHING
            RETURNING id`,
      );
      // Another run posted the same credit first.
      if (!row) continue;
      await logActivity(tx, ctx, {
        verb: 'revenue.logged',
        entityType: 'revenue',
        entityId: row.id,
        jobId: credit.jobId,
        clientId: credit.clientId,
        after: { revenueDate: credit.revenueDate, kind: 'credit', amountCents: credit.amountCents },
        meta: { ...meta, creditRef: credit.ref, lines: credit.lines },
      });
      touchJob(touched, credit.jobId, credit.clientId);
      posted.push(credit);
    }
    await finishWrite(tx, ctx, touched);
    return posted;
  });
}

/** Closed months that still hold lines with no credit, per month, with why they were left. */
function closedLeftOf(scan: CancelledBuildScan, why: string): CancelledBuildBackfillResult['closedLeft'] {
  return [
    ...groupBy(
      scan.lines.filter((line) => line.closed && line.jobLive && line.creditRef === null),
      (line) => line.month,
    ),
  ]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, lines]) => {
      const left = totals(lines);
      return {
        month,
        lines: left.lines,
        revenueCents: left.revenueCents,
        reason: left.revenueCents === '0' ? 'Units only, no revenue to credit.' : why,
      };
    });
}

/**
 * The backfill. Dry run unless `apply`. Open months go through the normal Projects sync; closed
 * months are never changed, and get a credit in the current month with `creditClosed`.
 */
export const backfillCancelledBuildLines = scoped(async function backfillCancelledBuildLines(
  ctx: DomainContext,
  options: CancelledBuildBackfillOptions = {},
): Promise<CancelledBuildBackfillResult> {
  const creditClosed = Boolean(options.creditClosed);
  const before = await scanCancelledBuildLines(ctx);
  const creditDate = todayInZone((await loadSettings(ctx.orgId)).timezone);
  const creditMonth = `${creditDate.slice(0, 7)}-01`;
  const creditBlocked = (await closedMonths(db, ctx.orgId)).has(creditMonth)
    ? `${monthYear(creditMonth)} is closed, so a credit has no open month to go in. Nothing was changed. Run it again once the current month is open.`
    : null;
  const leftWhy =
    creditBlocked ??
    'Closed month, left as it is. Run with the credit flag to take it off in the current month.';

  if (!options.apply) {
    const credits = planCredits(before, creditDate);
    return {
      applied: false,
      creditClosed,
      before,
      sync: null,
      creditDate,
      creditBlocked,
      credits,
      creditsPosted: false,
      closedLeft: closedLeftOf(before, leftWhy),
      after: before,
    };
  }

  await requirePulse(ctx, 'job:manage');
  if (creditClosed) {
    await requirePulse(ctx, 'revenue:manage');
    if (creditBlocked && planCredits(before, creditDate).length > 0) throw conflict(creditBlocked);
  }

  // Open months: the normal Projects sync takes the output off (it reads through the shared loader).
  const sync = before.lines.some((line) => !line.closed)
    ? ((await runSync(ctx, 'projects'))[0] ?? null)
    : null;

  let credits: CancelledBuildCredit[] = [];
  if (creditClosed) {
    const planned = planCredits(await scanCancelledBuildLines(ctx), creditDate);
    if (planned.length > 0) credits = await postCredits(ctx, planned);
  }
  const after = await scanCancelledBuildLines(ctx);
  return {
    applied: true,
    creditClosed,
    before,
    sync,
    creditDate,
    creditBlocked,
    credits: creditClosed ? credits : planCredits(after, creditDate),
    creditsPosted: creditClosed,
    closedLeft: closedLeftOf(after, leftWhy),
    after,
  };
});
