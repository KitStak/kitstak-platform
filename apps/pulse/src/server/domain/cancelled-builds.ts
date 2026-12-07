/**
 * Output of cancelled builds still on Pulse jobs (fix list F-73). Since #114 the shared loader
 * leaves out the output of a build whose status category is `cancelled`, and the program sync takes
 * its `pmb:` lines off the job on its next run. The sync only writes open months, so a line in a
 * closed month (or one the sync has not reached yet) still counts its units and revenue.
 *
 * A line is "affected" when it is a live `pmb:<buildId>:<date>` line of a cancelled build and still
 * carries output (units, scrap or revenue). Fixing it means what the sync does in an open month:
 * the line goes away, or, when the build day also has labor, its units and scrap become 0 and the
 * hours stay (the sync keeps a labor only line for a build day with time).
 *
 *   scanCancelledBuildLines   lists the affected lines with totals, open and closed months apart.
 *   backfillCancelledBuildLines
 *     dry run (default): the scan, nothing written.
 *     apply: runs the normal Projects sync, which fixes every affected line in an open month.
 *     apply + includeClosed: also fixes lines in months closed in Pulse, in one transaction: each
 *       month is reopened with a reason, its lines fixed, its rollups worked out again, and closed
 *       again, all logged. Months closed through KitStak Ledger are never touched here (Ledger owns
 *       that close); they are reported.
 *
 * Safe to run again: a second run finds nothing to fix.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { SyncResultDTO } from '@/features/integrations/types';
import { fromScaled, QUANTITY_SCALE, quantityToScaled, sumBy } from '@/lib/money';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict } from '@/server/errors';
import { tableExists } from '@/server/integrations/detect';
import { cancelledBuildIds } from '@/server/integrations/programs';
import { cleanText, inTx, rows, uuidArray, type DomainContext } from './_shared';
import { requirePulse } from './access';
import { logActivity } from './activity';
import { finishWrite, newTouched, restampProduction, touchDay, touchJob } from './recalc';
import { runSync } from './sync';

/** Marks every activity row this backfill writes. */
export const CANCELLED_BUILD_BACKFILL = 'cancelled_build_backfill';
export const CANCELLED_BUILD_REASON = 'Take out the output of cancelled builds (fix list F-73).';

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
  /** `remove`: no labor on the day. `zero_output`: units and scrap become 0, the hours stay. */
  readonly action: 'remove' | 'zero_output';
}

export interface CancelledBuildTotals {
  readonly lines: number;
  readonly units: string;
  readonly revenueCents: string;
}

export interface CancelledBuildScan {
  readonly lines: readonly CancelledBuildLine[];
  /** Lines on live jobs in open months. */
  readonly open: CancelledBuildTotals;
  /** Lines on live jobs in closed months. */
  readonly closed: CancelledBuildTotals;
  /** Lines on deleted jobs (not counted, listed only). */
  readonly notCounted: number;
}

export interface CancelledBuildBackfillOptions {
  /** Write. Without it nothing changes (dry run). */
  readonly apply?: boolean;
  /** Also fix lines in months closed in Pulse (reopen, fix, close again). Needs the Pulse owner. */
  readonly includeClosed?: boolean;
  /** Why the months are reopened, stored on the month and in the activity log. */
  readonly reason?: string | null;
}

export interface CancelledBuildBackfillResult {
  readonly applied: boolean;
  readonly includeClosed: boolean;
  readonly before: CancelledBuildScan;
  /** The Projects sync run for open months, when one was needed. */
  readonly sync: SyncResultDTO | null;
  /** Months closed in Pulse that were reopened, fixed and closed again. */
  readonly closedFixed: {
    readonly months: readonly string[];
    readonly lines: number;
    readonly revenueCents: string;
  };
  /** Closed months left as they are, and why. */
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

const textOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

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

/** Every live `pmb:` line of a cancelled build that still carries output, oldest first. */
export const scanCancelledBuildLines = scoped(async function scanCancelledBuildLines(
  ctx: DomainContext,
): Promise<CancelledBuildScan> {
  const empty: CancelledBuildScan = { lines: [], open: totals([]), closed: totals([]), notCounted: 0 };
  if (!(await tableExists('pm.statuses'))) return empty;
  const found = await rows<LineRaw>(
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
  );
  if (found.length === 0) return empty;
  const buildOf = (ref: string): string => ref.split(':')[1] ?? '';
  const cancelled = await cancelledBuildIds(ctx, [...new Set(found.map((row) => buildOf(row.source_ref)))]);
  const lines: CancelledBuildLine[] = found
    .filter((row) => cancelled.has(buildOf(row.source_ref)))
    .map((row) => ({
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
      closed: row.closed_via !== null,
      closedVia: row.closed_via,
      unitsGood: row.units_good,
      unitsScrap: row.units_scrap,
      hours: row.hours,
      revenueCents: row.revenue_cents,
      action: Number(row.hours) > 0 ? 'zero_output' : 'remove',
    }));
  const counted = lines.filter((line) => line.jobLive);
  return {
    lines,
    open: totals(counted.filter((line) => !line.closed)),
    closed: totals(counted.filter((line) => line.closed)),
    notCounted: lines.length - counted.length,
  };
});

/**
 * Fixes the lines of months closed in Pulse, all in one transaction: per month, reopen it (with the
 * reason, as the close board shows), take the output off, work the rollups out again, close it
 * again. A month that changed under the run (reopened, or closed through Ledger) stops it all.
 */
async function fixClosedMonths(
  ctx: DomainContext,
  lines: readonly CancelledBuildLine[],
  reason: string,
): Promise<void> {
  await inTx(async (tx) => {
    for (const [month, monthLines] of [...groupBy(lines, (line) => line.month)].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const start = `${month}-01`;
      const [period] = await rows<{ id: string }>(
        tx,
        sql`UPDATE pulse.periods SET status = 'open', reopened_at = now(), reopened_by = ${ctx.userId}, reopen_reason = ${reason}, updated_at = now()
             WHERE org_id = ${ctx.orgId} AND period_month = ${start}::date AND status = 'closed' AND closed_via = 'pulse'
             RETURNING id`,
      );
      if (!period)
        throw conflict(`${month} changed while the backfill ran. Nothing was changed. Run it again.`);
      await logActivity(tx, ctx, {
        verb: 'period.reopened',
        entityType: 'period',
        entityId: period.id,
        before: { status: 'closed' },
        after: { status: 'open', reopenReason: reason },
        meta: { periodMonth: start, via: CANCELLED_BUILD_BACKFILL },
      });

      const touched = newTouched();
      const remove = monthLines.filter((line) => line.action === 'remove').map((line) => line.id);
      const zero = monthLines.filter((line) => line.action === 'zero_output').map((line) => line.id);
      if (remove.length > 0) {
        await tx.execute(
          sql`UPDATE pulse.production_entries SET deleted_at = now(), version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
               WHERE org_id = ${ctx.orgId} AND id = ANY(${uuidArray(remove)}) AND deleted_at IS NULL`,
        );
      }
      if (zero.length > 0) {
        await tx.execute(
          sql`UPDATE pulse.production_entries SET units_good = 0, units_scrap = 0, version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
               WHERE org_id = ${ctx.orgId} AND id = ANY(${uuidArray(zero)}) AND deleted_at IS NULL`,
        );
        await restampProduction(tx, ctx.orgId, sql`src.id = ANY(${uuidArray(zero)})`);
      }
      for (const line of monthLines) {
        touchDay(touched, line.siteId, line.workDate);
        touchJob(touched, line.jobId, line.clientId);
      }
      await finishWrite(tx, ctx, touched);
      await logActivity(
        tx,
        ctx,
        [...groupBy(monthLines, (line) => line.jobId)].map(([jobId, jobLines]) => ({
          verb: 'sync.updated',
          entityType: 'job',
          entityId: jobId,
          jobId,
          clientId: jobLines[0]?.clientId ?? null,
          after: {
            removed: jobLines.filter((line) => line.action === 'remove').length,
            changed: jobLines.filter((line) => line.action === 'zero_output').length,
          },
          meta: {
            via: CANCELLED_BUILD_BACKFILL,
            month,
            revenueCents: totals(jobLines).revenueCents,
            refs: jobLines.map((line) => line.ref),
          },
        })),
      );

      await tx.execute(
        sql`UPDATE pulse.periods SET status = 'closed', closed_at = now(), closed_by = ${ctx.userId}, updated_at = now() WHERE id = ${period.id}`,
      );
      const fixed = totals(monthLines.filter((line) => line.jobLive));
      await logActivity(tx, ctx, {
        verb: 'period.closed',
        entityType: 'period',
        entityId: period.id,
        before: { status: 'open' },
        after: { status: 'closed' },
        meta: {
          periodMonth: start,
          via: CANCELLED_BUILD_BACKFILL,
          lines: monthLines.length,
          units: fixed.units,
          revenueCents: fixed.revenueCents,
        },
      });
    }
  });
}

/** Closed months that still hold affected lines, per month, with why they were left. */
function closedLeftOf(scan: CancelledBuildScan): CancelledBuildBackfillResult['closedLeft'] {
  return [
    ...groupBy(
      scan.lines.filter((line) => line.closed),
      (line) => line.month,
    ),
  ]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, lines]) => ({
      month,
      lines: lines.length,
      revenueCents: totals(lines.filter((line) => line.jobLive)).revenueCents,
      reason: lines.some((line) => line.closedVia === 'ledger')
        ? 'Closed through KitStak Ledger. Reopen it in Ledger, then run again.'
        : 'Closed in Pulse. Left as it is unless the closed months flag is given.',
    }));
}

/**
 * The backfill. Dry run unless `apply`. Open months go through the normal Projects sync; closed
 * months are only changed with `includeClosed`, and only when Pulse closed them.
 */
export const backfillCancelledBuildLines = scoped(async function backfillCancelledBuildLines(
  ctx: DomainContext,
  options: CancelledBuildBackfillOptions = {},
): Promise<CancelledBuildBackfillResult> {
  const includeClosed = Boolean(options.includeClosed);
  const before = await scanCancelledBuildLines(ctx);
  const none = { months: [], lines: 0, revenueCents: '0' };
  if (!options.apply)
    return {
      applied: false,
      includeClosed,
      before,
      sync: null,
      closedFixed: none,
      closedLeft: closedLeftOf(before),
      after: before,
    };

  await requirePulse(ctx, 'job:manage');
  const reason = cleanText(options.reason) ?? CANCELLED_BUILD_REASON;
  if (includeClosed) await requirePulse(ctx, 'period:reopen');

  // Open months: the normal Projects sync takes the output off (it reads through the shared loader).
  const sync = before.lines.some((line) => !line.closed)
    ? ((await runSync(ctx, 'projects'))[0] ?? null)
    : null;

  let closedFixed: CancelledBuildBackfillResult['closedFixed'] = none;
  if (includeClosed) {
    const now = await scanCancelledBuildLines(ctx);
    const fixable = now.lines.filter((line) => line.closed && line.closedVia === 'pulse');
    if (fixable.length > 0) {
      await fixClosedMonths(ctx, fixable, reason);
      closedFixed = {
        months: [...new Set(fixable.map((line) => line.month))].sort(),
        lines: fixable.length,
        revenueCents: totals(fixable.filter((line) => line.jobLive)).revenueCents,
      };
    }
  }
  const after = await scanCancelledBuildLines(ctx);
  return { applied: true, includeClosed, before, sync, closedFixed, closedLeft: closedLeftOf(after), after };
});
