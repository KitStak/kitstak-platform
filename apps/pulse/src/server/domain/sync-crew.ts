/**
 * Approved KitStak Crew hours as paid hours (docs/crew/SPEC.md 8.2, flow out 1).
 *
 * Crew approves a site week of time cards. This reader takes every approved day of the last 120 days
 * through `@kitstak/crew-bridge` (`listApprovedHours`) and keeps one time punch per person, day and
 * labor class with `source = 'crew'` and `source_ref = crew:<person_id>:<work_date>:<labor_class_id>`:
 * employee id = the Crew number, hours = regular + overtime + double time, overtime = overtime +
 * double time (Pulse has one overtime field, so double time rides inside it; listed as a follow up),
 * no job, no reason, no pay. `rollupPunches` then fills paid hours per site, day and class, so the
 * payroll check and "Paid time not on any job" work with no file.
 *
 *  - A week reopened in Crew drops out of the bridge, and its punches here are soft deleted. Approved
 *    again, they come back.
 *  - Rows in a closed Pulse month are never written or removed; they are counted as skipped.
 *  - Running it twice changes nothing (exact compare on every field).
 *  - Crew sites map to Pulse sites by the link Crew keeps (`sites.pulse_site_id`), else by the same
 *    site code. Labor classes by the Crew mirror (`pulse_labor_class_id`), else by the same code.
 *  - One run per workspace at a time (the five minute lease on `sync_state`, source `crew`).
 *
 * Crew is optional: when Crew is not in this workspace's plan, or the crew schema is not
 * in this database, the sync is skipped quietly and Pulse works as before.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { CrewSuggestedJobHours } from '@kitstak/crew-bridge';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { crewUrl } from '@/server/env';
import { crewApprovedHours, crewReady, crewSuggestedHours } from '@/server/integrations/crew';
import { logSoftFail } from '@/server/integrations/log';
import { invalid, isDomainError } from '@/server/errors';
import { inTx, monthStart, rows, type DomainContext } from './_shared';
import { requirePulse } from './access';
import { logActivity } from './activity';
import { rollupPunches } from './punches';
import { closedMonths, finishWrite, newTouched } from './recalc';

/** How far back the reader keeps Crew hours in step (the bridge allows 120 days). */
export const CREW_SYNC_DAYS = 119;
const LEASE_MINUTES = 5;
const STALE_MINUTES = 10;

export interface CrewSyncTally {
  created: number;
  updated: number;
  removed: number;
  skipped: number;
  skippedClosed: number;
  counts: Record<string, number>;
}

export interface CrewSyncResultDTO {
  readonly status: 'ok' | 'failed' | 'skipped';
  readonly created: number;
  readonly updated: number;
  readonly removed: number;
  readonly skipped: number;
  readonly skippedClosed: number;
  readonly message: string;
}

export interface CrewConnectionDTO {
  /** `connected`: Crew is here for this workspace. `not_set_up`: Crew is not installed or not open to it. */
  readonly state: 'connected' | 'not_set_up';
  readonly url: string;
  readonly lastSyncedAt: string | null;
  readonly lastStatus: string | null;
  readonly lastError: string | null;
  readonly running: boolean;
  readonly counts: Readonly<Record<string, number>>;
  /** Punches from Crew in the last 120 days that count now. */
  readonly livePunches: number;
}

export { crewReady };

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

interface Wanted {
  readonly ref: string;
  readonly siteId: string;
  readonly workDate: string;
  readonly employeeCode: string;
  readonly employeeName: string;
  readonly laborClassId: string | null;
  readonly hours: string;
  readonly overtime: string;
}

interface Held {
  readonly id: string;
  readonly source_ref: string;
  readonly site_id: string;
  readonly work_date: string;
  readonly employee_code: string;
  readonly employee_name: string | null;
  readonly labor_class_id: string | null;
  readonly hours: string;
  readonly overtime_hours: string;
}

const sameNumber = (a: string, b: string): boolean => Number(a) === Number(b);

/** The work of one run, inside one transaction. Exported for the database test. */
export const syncCrewHours = scoped(async function syncCrewHours(
  ctx: DomainContext,
  tally: CrewSyncTally,
  today: string = isoDay(new Date()),
): Promise<void> {
  const from = isoDay(new Date(Date.parse(`${today}T00:00:00Z`) - CREW_SYNC_DAYS * 86_400_000));
  const answer = await crewApprovedHours(ctx, { from, to: today });
  if (!answer.available) {
    if (answer.reason === 'not_installed') return;
    throw invalid('Crew could not be read just now. Nothing was changed. Try again in a minute.');
  }
  const sites = await rows<{ id: string; code: string }>(
    db,
    sql`SELECT id, code FROM pulse.sites WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL`,
  );
  const classes = await rows<{ id: string; code: string }>(
    db,
    sql`SELECT id, code FROM pulse.labor_classes WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL`,
  );
  const siteIds = new Set(sites.map((site) => site.id));
  const siteByCode = new Map(sites.map((site) => [site.code.toLowerCase(), site.id]));
  const classIds = new Set(classes.map((row) => row.id));
  const classByCode = new Map(classes.map((row) => [row.code.toLowerCase(), row.id]));
  const wanted = new Map<string, Wanted>();
  let unmapped = 0;
  for (const row of answer.rows) {
    const siteId =
      row.pulseSiteId && siteIds.has(row.pulseSiteId)
        ? row.pulseSiteId
        : (siteByCode.get(row.siteCode.toLowerCase()) ?? null);
    if (!siteId) {
      unmapped += 1;
      continue;
    }
    const laborClassId =
      row.pulseLaborClassId && classIds.has(row.pulseLaborClassId)
        ? row.pulseLaborClassId
        : row.laborClassCode
          ? (classByCode.get(row.laborClassCode.toLowerCase()) ?? null)
          : null;
    const ref = `crew:${row.personId}:${row.workDate}:${row.laborClassId ?? 'none'}`;
    const overtime100 =
      Math.round(Number(row.overtimeHours) * 100) + Math.round(Number(row.doubleTimeHours) * 100);
    wanted.set(ref, {
      ref,
      siteId,
      workDate: row.workDate,
      employeeCode: row.number,
      employeeName: row.name,
      laborClassId,
      hours: row.totalHours,
      overtime: (overtime100 / 100).toFixed(2),
    });
  }
  tally.skipped += unmapped;
  await inTx(async (tx: Executor) => {
    const closed = await closedMonths(tx, ctx.orgId);
    const held = await rows<Held>(
      tx,
      sql`SELECT id, source_ref, site_id, to_char(work_date, 'YYYY-MM-DD') AS work_date, employee_code, employee_name, labor_class_id, hours::text AS hours, overtime_hours::text AS overtime_hours
            FROM pulse.time_punches
           WHERE org_id = ${ctx.orgId} AND source = 'crew' AND deleted_at IS NULL AND work_date BETWEEN ${from}::date AND ${today}::date`,
    );
    const heldByRef = new Map(held.map((row) => [row.source_ref, row]));
    const days: { siteId: string; date: string }[] = [];
    for (const want of wanted.values()) {
      if (closed.has(monthStart(want.workDate))) {
        if (!heldByRef.has(want.ref) || !sameNumber(heldByRef.get(want.ref)!.hours, want.hours))
          tally.skippedClosed += 1;
        continue;
      }
      const have = heldByRef.get(want.ref);
      if (have) {
        const same =
          have.site_id === want.siteId &&
          have.employee_code === want.employeeCode &&
          (have.employee_name ?? '') === want.employeeName &&
          have.labor_class_id === want.laborClassId &&
          sameNumber(have.hours, want.hours) &&
          sameNumber(have.overtime_hours, want.overtime);
        if (same) continue;
        await tx.execute(
          sql`UPDATE pulse.time_punches SET site_id = ${want.siteId}, employee_code = ${want.employeeCode}, employee_name = ${want.employeeName}, labor_class_id = ${want.laborClassId},
                     hours = ${want.hours}::numeric, overtime_hours = ${want.overtime}::numeric, version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
               WHERE id = ${have.id}`,
        );
        days.push(
          { siteId: have.site_id, date: have.work_date },
          { siteId: want.siteId, date: want.workDate },
        );
        tally.updated += 1;
      } else {
        await tx.execute(
          sql`INSERT INTO pulse.time_punches (org_id, site_id, work_date, employee_code, employee_name, job_id, reason, labor_class_id, hours, overtime_hours, pay_cents, source, source_ref, created_by, updated_by)
              VALUES (${ctx.orgId}, ${want.siteId}, ${want.workDate}::date, ${want.employeeCode}, ${want.employeeName}, NULL, NULL, ${want.laborClassId}, ${want.hours}::numeric, ${want.overtime}::numeric, NULL, 'crew', ${want.ref}, ${ctx.userId}, ${ctx.userId})`,
        );
        days.push({ siteId: want.siteId, date: want.workDate });
        tally.created += 1;
      }
    }
    for (const have of held) {
      if (wanted.has(have.source_ref)) continue;
      if (closed.has(monthStart(have.work_date))) {
        tally.skippedClosed += 1;
        continue;
      }
      await tx.execute(
        sql`UPDATE pulse.time_punches SET deleted_at = now(), version = version + 1, updated_by = ${ctx.userId}, updated_at = now() WHERE id = ${have.id}`,
      );
      days.push({ siteId: have.site_id, date: have.work_date });
      tally.removed += 1;
    }
    if (days.length === 0) return;
    const touched = newTouched();
    await rollupPunches(tx, ctx, days, touched);
    await logActivity(tx, ctx, {
      verb: 'production.logged',
      entityType: 'time_punch',
      meta: {
        via: 'crew',
        created: tally.created,
        updated: tally.updated,
        removed: tally.removed,
        skippedClosed: tally.skippedClosed,
      },
    });
    await finishWrite(tx, ctx, touched);
  });
  tally.counts = {
    approvedWeeks: answer.weeks.filter((week) => week.status === 'approved').length,
    reopenedWeeks: answer.weeks.filter((week) => week.status === 'reopened').length,
    people: new Set(answer.rows.map((row) => row.personId)).size,
    days: wanted.size,
    unmappedSites: unmapped,
  };
});

function resultMessage(tally: CrewSyncTally): string {
  const parts: string[] = [];
  if (tally.created > 0) parts.push(`${tally.created} added`);
  if (tally.updated > 0) parts.push(`${tally.updated} updated`);
  if (tally.removed > 0) parts.push(`${tally.removed} taken out because the week was reopened`);
  if (tally.skippedClosed > 0) parts.push(`${tally.skippedClosed} left out because the month is closed`);
  if (tally.skipped > 0)
    parts.push(`${tally.skipped} skipped because their Crew site is not linked to a Pulse site`);
  return parts.length === 0
    ? 'Every approved week in Crew is already here.'
    : `Hours from Crew: ${parts.join(', ')}.`;
}

/**
 * One Crew sync with the lease. Never throws: a failure is stored on the run and on `sync_state`
 * and comes back as `status: 'failed'` with a plain sentence.
 */
export const runCrewSync = scoped(async function runCrewSync(
  ctx: DomainContext,
  trigger: 'manual' | 'page' | 'cron',
): Promise<CrewSyncResultDTO> {
  const none = { created: 0, updated: 0, removed: 0, skipped: 0, skippedClosed: 0 };
  if (!(await crewReady(ctx)))
    return { ...none, status: 'skipped', message: 'KitStak Crew is not connected for this workspace.' };
  try {
    const [lease] = await rows<{ org_id: string }>(
      db,
      sql`INSERT INTO pulse.sync_state (org_id, source, locked_until) VALUES (${ctx.orgId}, 'crew', now() + make_interval(mins => ${LEASE_MINUTES}))
          ON CONFLICT (org_id, source) DO UPDATE SET locked_until = EXCLUDED.locked_until, updated_at = now()
            WHERE pulse.sync_state.locked_until IS NULL OR pulse.sync_state.locked_until < now()
          RETURNING org_id`,
    );
    if (!lease)
      return { ...none, status: 'skipped', message: 'A sync is already running. Try again in a minute.' };
  } catch {
    return { ...none, status: 'skipped', message: 'Sync could not start. Try again in a minute.' };
  }
  const [run] = await rows<{ id: string }>(
    db,
    sql`INSERT INTO pulse.sync_runs (org_id, source, status, trigger) VALUES (${ctx.orgId}, 'crew', 'running', ${trigger}) RETURNING id`,
  );
  const tally: CrewSyncTally = { ...none, counts: {} };
  let failure: string | null = null;
  try {
    await syncCrewHours({ ...ctx, actorKind: 'integration' }, tally);
  } catch (error) {
    failure = isDomainError(error)
      ? error.message
      : 'Something went wrong while reading Crew. Nothing was half written. Try again.';
    console.error('[pulse] crew sync failed', { orgId: ctx.orgId, error });
  }
  const status = failure ? 'failed' : 'ok';
  try {
    if (run) {
      await db.execute(
        sql`UPDATE pulse.sync_runs SET finished_at = now(), status = ${status}, created = ${tally.created}, updated = ${tally.updated + tally.removed}, skipped = ${tally.skipped},
                   skipped_closed = ${tally.skippedClosed}, error = ${failure}, updated_at = now() WHERE id = ${run.id}`,
      );
    }
    await db.execute(
      sql`UPDATE pulse.sync_state
             SET locked_until = NULL, last_run_at = now(), last_status = ${status}, last_error = ${failure},
                 last_ok_at = CASE WHEN ${status} = 'ok' THEN now() ELSE last_ok_at END,
                 counts = CASE WHEN ${status} = 'ok' THEN ${JSON.stringify(tally.counts)}::jsonb ELSE counts END, updated_at = now()
           WHERE org_id = ${ctx.orgId} AND source = 'crew'`,
    );
  } catch (error) {
    console.error('[pulse] crew sync state not saved', { orgId: ctx.orgId, error });
  }
  return {
    status,
    created: tally.created,
    updated: tally.updated,
    removed: tally.removed,
    skipped: tally.skipped,
    skippedClosed: tally.skippedClosed,
    message: failure ?? resultMessage(tally),
  };
});

/** "Sync now" on Connected apps: a manager pulls Crew hours. */
export const syncCrewNow = scoped(async function syncCrewNow(ctx: DomainContext): Promise<CrewSyncResultDTO> {
  await requirePulse(ctx, 'job:manage');
  return runCrewSync(ctx, 'manual');
});

/** Background refresh from a page load or the cron tick: runs when the last run is older than 10 minutes. Never throws. */
export const crewSyncIfStale = scoped(async function crewSyncIfStale(
  ctx: DomainContext,
  trigger: 'page' | 'cron' = 'page',
): Promise<void> {
  try {
    if (!(await crewReady(ctx))) return;
    const [state] = await rows<{ stale: boolean }>(
      db,
      sql`SELECT (last_run_at IS NULL OR last_run_at < now() - make_interval(mins => ${STALE_MINUTES})) AS stale FROM pulse.sync_state WHERE org_id = ${ctx.orgId} AND source = 'crew'`,
    );
    if (state && !state.stale) return;
    await runCrewSync(ctx, trigger);
  } catch (error) {
    logSoftFail(ctx.orgId, 'crew.syncIfStale', error);
  }
});

/** The Crew card on Connected apps. */
export const getCrewConnection = scoped(async function getCrewConnection(
  ctx: DomainContext,
): Promise<CrewConnectionDTO> {
  await requirePulse(ctx, 'pulse:read');
  const ready = await crewReady(ctx);
  const [state] = await rows<{
    last_ok_at: string | null;
    last_status: string | null;
    last_error: string | null;
    counts: Record<string, number> | null;
    running: boolean;
  }>(
    db,
    sql`SELECT to_char(last_ok_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_ok_at, last_status, last_error, counts, (locked_until IS NOT NULL AND locked_until > now()) AS running
          FROM pulse.sync_state WHERE org_id = ${ctx.orgId} AND source = 'crew'`,
  );
  const [live] = await rows<{ n: number }>(
    db,
    sql`SELECT count(*)::int AS n FROM pulse.time_punches WHERE org_id = ${ctx.orgId} AND source = 'crew' AND deleted_at IS NULL`,
  );
  return {
    state: ready ? 'connected' : 'not_set_up',
    url: crewUrl(),
    lastSyncedAt: state?.last_ok_at ?? null,
    lastStatus: state?.last_status ?? null,
    lastError: state?.last_status === 'failed' ? (state.last_error ?? null) : null,
    running: Boolean(state?.running),
    counts: state?.counts ?? {},
    livePunches: live?.n ?? 0,
  };
});

/**
 * Suggested labor hours per job for the Log work grid (SPEC 8.2 flow out 2): "Crew: 46.50 labor hours,
 * 6 people". Read only: nothing is written until the supervisor saves the row. Empty when Crew is
 * not here.
 */
export const crewJobSuggestions = scoped(async function crewJobSuggestions(
  ctx: DomainContext,
  input: { siteId: string; date: string },
): Promise<readonly CrewSuggestedJobHours[]> {
  await requirePulse(ctx, 'pulse:read');
  if (!(await crewReady(ctx))) return [];
  const answer = await crewSuggestedHours(ctx, input);
  return answer.available ? answer.rows : [];
});
