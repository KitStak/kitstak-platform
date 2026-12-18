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
 * Job hours (owner approved exception of 2026-12-10 to Crew decision 0.2 item 3): with the workspace
 * switch "Put Crew job hours on Log work" on (`settings.crew_auto_job_hours`, off by default), the
 * same run also writes Log work lines (`production_entries`, `source = 'crew'`, `source_ref =
 * crew:job:<job_id>:<work_date>:<labor_class_id>`). Each approved day is shared out over the jobs the
 * person clocked onto by `splitCrewDay` (`@/lib/crew-job-hours`); the punch above keeps the whole day,
 * so paid hours do not change. The rules:
 *
 *  - Only a job of this workspace counts; any other job id the time clock stored is time not on a
 *    job. A new line goes only on a job that is not deleted, archived or cancelled; a line already
 *    written stays and keeps following Crew when its job is archived or cancelled later.
 *  - A line is the sync's own while its source ref is `crew:job:` and nobody changed its hours,
 *    people, overtime, setup, job, day, class, shift or task (`meta.locked_fields`, and the values
 *    the sync last wrote in `meta.crew_job`). Units and notes may be typed on it.
 *  - A person keeps a job's day: when that job and day hold any live line the sync does not own that
 *    carries labor (hours, overtime, setup or people above zero: a line a supervisor saved in any
 *    class, shift or task, "Use these hours", a punch file, Projects, or the sync's own line once a
 *    person changed it), the sync writes nothing there and takes its own lines of that job and day
 *    out. A line with units and no labor (the warehouse build line) does not: the Crew line sits next
 *    to it. When a warehouse line with no labor has the very key the Crew line needs (job, day, shift
 *    `day`, class, no task), the two cannot both be live, so the sync fills in that line's labor
 *    instead (hours, overtime, people; setup 0) and marks it `crew_job.filled` with the ref. The line
 *    keeps its source, units and note, and the WMS sync only ever writes its units. The filled labor
 *    follows the sync's own line rules: kept up while it equals what the sync wrote, a person's once
 *    they change it, back to 0 (never deleted) when the Crew hours go. It also takes a line out when its Crew hours are gone (the
 *    week was reopened, the labor class moved). Taking out: with no units the line is deleted (and
 *    marked `crew_job.removed`), with units typed it keeps them and its hours go to 0.
 *  - A line a person deleted never comes back by itself (so Undo still works). A line the sync took
 *    out comes back as the same row when its hours do.
 *  - No backfill: a new line is made only when a Crew week approved after the switch was last turned
 *    on (`settings.crew_auto_job_hours_since`) brings hours to it, or when the sync already wrote
 *    hours of one of its people for that day (`crew_job.people`, on a live line or one it took out).
 *    So a day the sync covers keeps being kept, even across off and on or a class remap, and a day it
 *    never covered is not filled in. A line then holds every approved Crew hour of its job, day and class.
 *  - Running it twice changes nothing. Closed months are never written. Turned off, nothing is added
 *    and the lines already written stay as they are.
 *
 * Crew is optional: when Crew is not in this workspace's plan, or the crew schema is not
 * in this database, the sync is skipped quietly and Pulse works as before.
 */
import { runFeedPull } from '@kitstak/db/feed-pulls';
import { orgPulseAccess } from '@/server/entitlements';
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { settings } from '@/server/db/schema';
import type { CrewSuggestedJobHours } from '@kitstak/crew-bridge';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { crewUrl } from '@/server/env';
import { crewApprovedHours, crewReady, crewSuggestedHours } from '@/server/integrations/crew';
import { logSoftFail } from '@/server/integrations/log';
import { invalid, isDomainError } from '@/server/errors';
import { fromHundredths, splitCrewDay, toHundredths } from '@/lib/crew-job-hours';
import { inTx, isUuid, monthStart, rows, type DomainContext } from './_shared';
import { requirePulse } from './access';
import { logActivity } from './activity';
import { rollupPunches } from './punches';
import {
  closedMonths,
  finishWrite,
  newTouched,
  restampFixedJob,
  restampProduction,
  touchDay,
  type Touched,
} from './recalc';
import { loadSettings } from './settings';

/** How far back the reader keeps Crew hours in step (the bridge allows 120 days). */
export const CREW_SYNC_DAYS = 119;
const LEASE_MINUTES = 5;
const STALE_MINUTES = 10;

export interface CrewJobLineTally {
  created: number;
  updated: number;
  removed: number;
  /** Job, day and class groups the sync left to a person: a line was saved by hand there. */
  leftAlone: number;
}

export interface CrewSyncTally {
  created: number;
  updated: number;
  removed: number;
  skipped: number;
  skippedClosed: number;
  counts: Record<string, number>;
  /** Log work lines from Crew job hours (only with the switch on). */
  jobLines?: CrewJobLineTally;
}

export interface CrewSyncResultDTO {
  readonly status: 'ok' | 'failed' | 'skipped';
  readonly created: number;
  readonly updated: number;
  readonly removed: number;
  readonly skipped: number;
  readonly skippedClosed: number;
  /** Log work lines written from Crew job hours; null when the switch is off. */
  readonly jobLines: Readonly<CrewJobLineTally> | null;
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
  /** "Put Crew job hours on Log work": approved job hours become Log work lines by themselves. */
  readonly autoJobHours: boolean;
  /** Log work lines from Crew job hours that count now. */
  readonly liveJobLines: number;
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

/** The source ref of a Log work line written from Crew job hours. */
export const crewJobLineRef = (jobId: string, workDate: string, laborClassId: string | null): string =>
  `crew:job:${jobId}:${workDate}:${laborClassId ?? 'none'}`;

/** Fields that make a line a person's own once they change them (see `lockedFields` in production.ts). */
const PERSON_OWNED_FIELDS: ReadonlySet<string> = new Set([
  'jobId',
  'workDate',
  'shift',
  'laborClassId',
  'pmTaskId',
  'headcount',
  'hours',
  'overtimeHours',
  'setupHours',
]);

interface JobLineWanted {
  readonly ref: string;
  readonly jobId: string;
  readonly siteId: string;
  readonly pricingModel: string;
  /** The job may get a new line: not deleted, archived or cancelled. A line already there is kept either way. */
  readonly creatable: boolean;
  readonly workDate: string;
  readonly laborClassId: string | null;
  hours100: number;
  overtime100: number;
  /** Crew person ids whose hours are in this line. */
  readonly people: Set<string>;
  /** The newest Crew approval among the days in this line (ISO). */
  approvedAt: string;
}

interface JobLineHeld {
  readonly id: string;
  readonly job_id: string;
  readonly site_id: string;
  readonly pricing_model: string;
  readonly work_date: string;
  readonly labor_class_id: string | null;
  readonly shift: string;
  readonly pm_task_id: string | null;
  readonly source: string;
  readonly source_ref: string | null;
  readonly hours: string;
  readonly overtime_hours: string;
  readonly headcount: string | null;
  readonly setup_hours: string;
  readonly units: string;
  readonly meta: Record<string, unknown> | null;
  readonly deleted: boolean;
}

interface CrewJobSnapshot {
  readonly hours?: string;
  readonly overtimeHours?: string;
  readonly headcount?: string | null;
  /** Crew person ids whose hours the sync wrote on the line. */
  readonly people?: readonly string[];
  /** The sync itself took the line out (a person did not delete it). */
  readonly removed?: boolean;
  /** A warehouse line whose labor the sync filled in (it keeps its source, units and note). */
  readonly filled?: boolean;
  /** On a filled warehouse line: the Crew job line ref the labor stands for. */
  readonly ref?: string;
}

const snapshotOf = (row: Pick<JobLineHeld, 'meta'>): CrewJobSnapshot | null => {
  const last = (row.meta ?? {}).crew_job;
  return last && typeof last === 'object' ? (last as CrewJobSnapshot) : null;
};

/** A warehouse line whose labor the sync filled in (`crew_job.filled`). */
const isFilledWms = (row: Pick<JobLineHeld, 'source' | 'meta'>): boolean => {
  const last = snapshotOf(row);
  return row.source === 'wms' && last?.filled === true && Boolean(last.ref?.startsWith('crew:job:'));
};

/** The Crew job line ref a line stands for: its own source ref, or the ref a filled warehouse line carries. */
const crewRefOf = (row: JobLineHeld): string | null => {
  if (row.source === 'crew') return row.source_ref?.startsWith('crew:job:') ? row.source_ref : null;
  return isFilledWms(row) ? (snapshotOf(row)?.ref ?? null) : null;
};

/**
 * The sync's own live line, or the labor it filled in on a warehouse line: no person change to the
 * hours or the line key, and the values it last wrote.
 */
function isSyncOwned(row: JobLineHeld): boolean {
  if (row.deleted || crewRefOf(row) === null) return false;
  const meta = row.meta ?? {};
  const locked = Array.isArray(meta.locked_fields) ? (meta.locked_fields as unknown[]) : [];
  if (locked.some((field) => typeof field === 'string' && PERSON_OWNED_FIELDS.has(field))) return false;
  const last = snapshotOf(row);
  if (!last) return false;
  return (
    sameNumber(row.hours, last.hours ?? '-1') &&
    sameNumber(row.overtime_hours, last.overtimeHours ?? '-1') &&
    sameNumber(row.headcount ?? '-1', last.headcount ?? '-1')
  );
}

/** A line of Crew job hours the sync took out itself, so it may bring it back. */
const isSyncRemoved = (row: JobLineHeld): boolean =>
  row.deleted && row.source === 'crew' && snapshotOf(row)?.removed === true;

const LABOR_FIELDS: ReadonlySet<string> = new Set(['hours', 'overtimeHours', 'headcount', 'setupHours']);

/** A person set the line's labor at some point (`meta.locked_fields`, see `lockedFields` in production.ts). */
const hasLaborLock = (row: JobLineHeld): boolean => {
  const locked = (row.meta ?? {}).locked_fields;
  return (
    Array.isArray(locked) && locked.some((field) => typeof field === 'string' && LABOR_FIELDS.has(field))
  );
};

/** Hours, overtime (with double time), setup or people above zero. */
const carriesLabor = (row: JobLineHeld): boolean =>
  Number(row.hours) > 0 ||
  Number(row.overtime_hours) > 0 ||
  Number(row.setup_hours) > 0 ||
  Number(row.headcount ?? 0) > 0;

/**
 * A Log work line where the sync's Crew job labor still counts: its own line (or a warehouse line it
 * filled in), unchanged by a person, with hours, overtime, setup or people above zero. Log work hides
 * "Use these hours" for that job and day only then.
 */
export function holdsCrewJobLabor(line: {
  readonly source: string;
  readonly sourceRef: string | null;
  readonly hours: string;
  readonly overtimeHours: string;
  readonly setupHours: string;
  readonly headcount: string | null;
  readonly meta: Record<string, unknown> | null;
}): boolean {
  const row: JobLineHeld = {
    id: '',
    job_id: '',
    site_id: '',
    pricing_model: '',
    work_date: '',
    labor_class_id: null,
    shift: '',
    pm_task_id: null,
    source: line.source,
    source_ref: line.sourceRef,
    hours: line.hours,
    overtime_hours: line.overtimeHours,
    headcount: line.headcount,
    setup_hours: line.setupHours,
    units: '0',
    meta: line.meta,
    deleted: false,
  };
  return isSyncOwned(row) && carriesLabor(row);
}

const lineKey = (
  jobId: string,
  workDate: string,
  shift: string,
  laborClassId: string | null,
  taskId: string | null,
): string => `${jobId}|${workDate}|${shift}|${laborClassId ?? ''}|${taskId ?? ''}`;

const jobDay = (jobId: string, workDate: string): string => `${jobId}|${workDate}`;

/**
 * Writes the Log work lines of Crew job hours inside the sync's transaction (rules in the header).
 * Records what it touched; the caller ends with `finishWrite`.
 */
async function writeJobLines(
  tx: Executor,
  ctx: DomainContext,
  range: { from: string; to: string },
  closed: ReadonlySet<string>,
  wanted: ReadonlyMap<string, JobLineWanted>,
  since: Date | null,
  touched: Touched,
): Promise<CrewJobLineTally> {
  const tally: CrewJobLineTally = { created: 0, updated: 0, removed: 0, leftAlone: 0 };
  const jobIds = [...new Set([...wanted.values()].map((line) => line.jobId))];
  const refs = [...wanted.keys()];
  const list = (values: readonly string[]) =>
    sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    );
  const jobArray = jobIds.length === 0 ? sql`ARRAY[]::uuid[]` : sql`ARRAY[${list(jobIds)}]::uuid[]`;
  const refArray = refs.length === 0 ? sql`ARRAY[]::text[]` : sql`ARRAY[${list(refs)}]::text[]`;
  // Every live line of the jobs Crew hours point at or the sync already wrote on, in the range; any
  // line holding one of the refs; and the lines of Crew job hours that were deleted, to tell who did it.
  const held = await rows<JobLineHeld>(
    tx,
    sql`SELECT p.id, p.job_id, j.site_id, j.pricing_model, to_char(p.work_date, 'YYYY-MM-DD') AS work_date, p.labor_class_id, p.shift, p.pm_task_id, p.source, p.source_ref,
               p.hours::text AS hours, p.overtime_hours::text AS overtime_hours, p.headcount::text AS headcount,
               p.setup_hours::text AS setup_hours, (p.units_good + p.units_scrap + p.units_rework)::text AS units, p.meta, (p.deleted_at IS NOT NULL) AS deleted
          FROM pulse.production_entries p
          JOIN pulse.jobs j ON j.org_id = p.org_id AND j.id = p.job_id
         WHERE p.org_id = ${ctx.orgId}
           AND ((p.deleted_at IS NULL AND p.work_date BETWEEN ${range.from}::date AND ${range.to}::date
                 AND (p.job_id = ANY(${jobArray}) OR p.job_id IN (
                   SELECT o.job_id FROM pulse.production_entries o
                    WHERE o.org_id = ${ctx.orgId} AND o.deleted_at IS NULL
                      AND ((o.source = 'crew' AND o.source_ref LIKE 'crew:job:%') OR (o.source = 'wms' AND o.meta->'crew_job'->>'filled' = 'true'))
                      AND o.work_date BETWEEN ${range.from}::date AND ${range.to}::date)))
                OR (p.deleted_at IS NULL AND p.source = 'crew' AND p.source_ref = ANY(${refArray}))
                OR (p.deleted_at IS NULL AND p.source = 'wms' AND p.meta->'crew_job'->>'ref' = ANY(${refArray}))
                OR (p.deleted_at IS NOT NULL
                    AND ((p.source = 'crew' AND p.source_ref LIKE 'crew:job:%') OR (p.source = 'wms' AND p.meta->'crew_job'->>'filled' = 'true'))
                    AND p.work_date BETWEEN ${range.from}::date AND ${range.to}::date))
         ORDER BY p.updated_at DESC
         FOR UPDATE OF p`,
  );
  const live = held.filter((row) => !row.deleted);
  const liveByRef = new Map<string, JobLineHeld>();
  for (const row of live) {
    const ref = crewRefOf(row);
    if (ref) liveByRef.set(ref, row);
  }
  // Newest first, so the first deleted row of a ref is the latest word on it. A filled warehouse
  // line a person deleted counts too: its Crew labor does not come back on a new line.
  const deletedByRef = new Map<string, JobLineHeld>();
  for (const row of held) {
    const ref = row.deleted ? crewRefOf(row) : null;
    if (ref && !deletedByRef.has(ref)) deletedByRef.set(ref, row);
  }
  // A job and day with any live line the sync does not own: a person keeps that whole day of the job.
  // Only a line that carries labor takes the day: a warehouse build line with units and no hours does not.
  const personsDay = new Set(
    live
      .filter(
        (row) =>
          !isSyncOwned(row) && carriesLabor(row) && row.work_date >= range.from && row.work_date <= range.to,
      )
      .map((row) => jobDay(row.job_id, row.work_date)),
  );
  // Line keys (job, day, shift, class, task) held by a live line the sync does not own. A Crew line
  // goes on shift 'day' with no task. When a warehouse line with no labor already has that key, the
  // two cannot both be live, so the sync fills in that line's labor instead (its units, note and
  // source stay). Any other line on the key: the sync writes nothing there.
  const takenKeys = new Map(
    live
      .filter((row) => !isSyncOwned(row))
      .map((row) => [lineKey(row.job_id, row.work_date, row.shift, row.labor_class_id, row.pm_task_id), row]),
  );
  // Person and day the sync has already written for (live, or taken out by itself): kept up regardless of `since`.
  const covered = new Set<string>();
  for (const row of held) {
    if (!(isSyncOwned(row) || isSyncRemoved(row))) continue;
    for (const person of snapshotOf(row)?.people ?? []) covered.add(`${person}|${row.work_date}`);
  }
  const ids: string[] = [];
  const fixedJobs = new Set<string>();
  const wrote = (jobId: string, siteId: string, date: string, pricingModel: string, id: string) => {
    ids.push(id);
    touched.jobIds.add(jobId);
    touchDay(touched, siteId, date);
    if (pricingModel === 'fixed') fixedJobs.add(jobId);
  };
  const leftDays = new Set<string>();
  for (const want of wanted.values()) {
    if (closed.has(monthStart(want.workDate))) continue;
    if (personsDay.has(jobDay(want.jobId, want.workDate))) {
      leftDays.add(jobDay(want.jobId, want.workDate));
      continue;
    }
    const hours = fromHundredths(want.hours100);
    const overtime = fromHundredths(want.overtime100);
    const headcount = String(want.people.size);
    const snapshot: CrewJobSnapshot = {
      hours,
      overtimeHours: overtime,
      headcount,
      people: [...want.people].sort(),
    };
    const mine = liveByRef.get(want.ref);
    const mark = (row: JobLineHeld | undefined): string =>
      JSON.stringify({
        crew_job: row?.source === 'wms' ? { ...snapshot, filled: true, ref: want.ref } : snapshot,
      });
    if (mine && !isSyncOwned(mine)) {
      // A person changed the line and moved it out of this day: it is theirs.
      leftDays.add(jobDay(want.jobId, want.workDate));
      continue;
    }
    if (mine) {
      const last = snapshotOf(mine);
      if (
        sameNumber(mine.hours, hours) &&
        sameNumber(mine.overtime_hours, overtime) &&
        sameNumber(mine.headcount ?? '-1', headcount) &&
        (last?.people ?? []).join(',') === (snapshot.people ?? []).join(',') &&
        // A line a person brought back after the sync took it out loses the mark, so a later delete sticks.
        last?.removed !== true
      )
        continue;
      await tx.execute(
        sql`UPDATE pulse.production_entries
               SET hours = ${hours}::numeric, overtime_hours = ${overtime}::numeric, setup_hours = LEAST(setup_hours, ${hours}::numeric),
                   headcount = ${headcount}::numeric, hours_confirmed = true,
                   meta = meta || ${mark(mine)}::jsonb,
                   version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
             WHERE org_id = ${ctx.orgId} AND id = ${mine.id}`,
      );
      wrote(want.jobId, want.siteId, want.workDate, want.pricingModel, mine.id);
      tally.updated += 1;
      continue;
    }
    const gone = deletedByRef.get(want.ref);
    if (gone && !isSyncRemoved(gone)) {
      // A person deleted the line: it never comes back by itself.
      leftDays.add(jobDay(want.jobId, want.workDate));
      continue;
    }
    // A new line: only on a job that is open to work, and only for a Crew week approved after the
    // switch was last turned on, unless the sync already wrote these people's hours for that day.
    if (!want.creatable) continue;
    const occupant = takenKeys.get(lineKey(want.jobId, want.workDate, 'day', want.laborClassId, null));
    // A warehouse placeholder is filled only while no person ever set its labor (a lock on hours,
    // overtime, people or setup counts even when the value is back to 0).
    if (occupant && !(occupant.source === 'wms' && !carriesLabor(occupant) && !hasLaborLock(occupant))) {
      leftDays.add(jobDay(want.jobId, want.workDate));
      continue;
    }
    const isCovered = [...want.people].some((person) => covered.has(`${person}|${want.workDate}`));
    if (since && !isCovered && !(Date.parse(want.approvedAt) >= since.getTime())) continue;
    if (occupant) {
      // The warehouse line has the key and no labor: the Crew labor goes on it.
      await tx.execute(
        sql`UPDATE pulse.production_entries
               SET hours = ${hours}::numeric, overtime_hours = ${overtime}::numeric, setup_hours = 0,
                   headcount = ${headcount}::numeric, hours_confirmed = true,
                   meta = meta || ${mark(occupant)}::jsonb,
                   version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
             WHERE org_id = ${ctx.orgId} AND id = ${occupant.id} AND source = 'wms'`,
      );
      wrote(want.jobId, want.siteId, want.workDate, want.pricingModel, occupant.id);
      tally.created += 1;
      continue;
    }
    if (gone) {
      // The sync took this line out before (the week was reopened): bring the same row back.
      await tx.execute(
        sql`UPDATE pulse.production_entries
               SET deleted_at = NULL, hours = ${hours}::numeric, overtime_hours = ${overtime}::numeric, setup_hours = LEAST(setup_hours, ${hours}::numeric),
                   headcount = ${headcount}::numeric, hours_confirmed = true,
                   meta = meta || ${JSON.stringify({ crew_job: snapshot })}::jsonb,
                   version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
             WHERE org_id = ${ctx.orgId} AND id = ${gone.id}`,
      );
      wrote(want.jobId, want.siteId, want.workDate, want.pricingModel, gone.id);
      tally.created += 1;
      continue;
    }
    const [row] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO pulse.production_entries (org_id, job_id, site_id, work_date, shift, labor_class_id, headcount, hours, overtime_hours, hours_confirmed,
                                                source, source_ref, meta, created_by, updated_by)
          VALUES (${ctx.orgId}, ${want.jobId}, ${want.siteId}, ${want.workDate}::date, 'day', ${want.laborClassId}, ${headcount}::numeric, ${hours}::numeric, ${overtime}::numeric, true,
                  'crew', ${want.ref}, ${JSON.stringify({ crew_job: snapshot })}::jsonb, ${ctx.userId}, ${ctx.userId})
          RETURNING id`,
    );
    wrote(want.jobId, want.siteId, want.workDate, want.pricingModel, row!.id);
    tally.created += 1;
  }
  tally.leftAlone = leftDays.size;
  // The sync's own lines to take out: their Crew hours are gone (the week was reopened, the class
  // moved), or a person keeps that job and day. No units: deleted. Units typed: kept, hours to 0. A
  // filled warehouse line is never deleted: only the labor the sync wrote goes back to 0.
  for (const row of live) {
    const ref = crewRefOf(row);
    if (!isSyncOwned(row) || !ref) continue;
    if (row.work_date < range.from || row.work_date > range.to) continue;
    if (closed.has(monthStart(row.work_date))) continue;
    const yielded = personsDay.has(jobDay(row.job_id, row.work_date));
    if (!yielded && wanted.has(ref)) continue;
    if (Number(row.units) === 0 && row.source === 'crew') {
      await tx.execute(
        sql`UPDATE pulse.production_entries
               SET deleted_at = now(), meta = jsonb_set(meta, '{crew_job,removed}', 'true'::jsonb),
                   version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
             WHERE org_id = ${ctx.orgId} AND id = ${row.id}`,
      );
      touched.jobIds.add(row.job_id);
      touchDay(touched, row.site_id, row.work_date);
      if (row.pricing_model === 'fixed') fixedJobs.add(row.job_id);
    } else {
      if (Number(row.hours) === 0 && Number(row.overtime_hours) === 0 && row.headcount === null) continue;
      // Units a person typed on the line stay; only the Crew hours go.
      await tx.execute(
        sql`UPDATE pulse.production_entries
               SET hours = 0, overtime_hours = 0, setup_hours = 0, headcount = NULL,
                   hours_confirmed = CASE WHEN source = 'wms' THEN false ELSE hours_confirmed END,
                   meta = meta || ${JSON.stringify({ crew_job: { ...snapshotOf(row), hours: '0', overtimeHours: '0', headcount: null } })}::jsonb,
                   version = version + 1, updated_by = ${ctx.userId}, updated_at = now()
             WHERE org_id = ${ctx.orgId} AND id = ${row.id}`,
      );
      wrote(row.job_id, row.site_id, row.work_date, row.pricing_model, row.id);
    }
    tally.removed += 1;
  }
  if (ids.length > 0)
    await restampProduction(
      tx,
      ctx.orgId,
      sql`src.id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
  for (const jobId of fixedJobs) await restampFixedJob(tx, ctx, jobId);
  return tally;
}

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
  const settingsRow = await loadSettings(ctx.orgId);
  const autoJobHours = settingsRow.crewAutoJobHours;
  // Jobs a Crew time clock id may stand for: this workspace's only. A deleted, archived or cancelled
  // job gets no new line, but a line the sync already wrote on it keeps following Crew.
  const clockJobIds = autoJobHours
    ? [
        ...new Set(
          answer.rows.flatMap((row) =>
            row.jobMinutes.map((item) => item.pulseJobId).filter((id) => isUuid(id)),
          ),
        ),
      ]
    : [];
  const pulseJobs = new Map(
    (clockJobIds.length === 0
      ? []
      : await rows<{ id: string; site_id: string; pricing_model: string; creatable: boolean }>(
          db,
          sql`SELECT id, site_id, pricing_model, (deleted_at IS NULL AND archived_at IS NULL AND status <> 'cancelled') AS creatable
                FROM pulse.jobs
               WHERE org_id = ${ctx.orgId}
                 AND id IN (${sql.join(
                   clockJobIds.map((id) => sql`${id}::uuid`),
                   sql`, `,
                 )})`,
        )
    ).map((job) => [job.id, job]),
  );
  const jobLines = new Map<string, JobLineWanted>();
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
    if (!autoJobHours) continue;
    const shares = splitCrewDay({
      regular100: toHundredths(row.regularHours),
      overtime100: toHundredths(row.overtimeHours),
      doubleTime100: toHundredths(row.doubleTimeHours),
      segmentMinutes: row.segmentMinutes,
      // A job id this workspace does not have (another workspace, a made up id) is time not on a job.
      jobMinutes: row.jobMinutes
        .filter((item) => pulseJobs.has(item.pulseJobId))
        .map((item) => ({ jobId: item.pulseJobId, minutes: item.minutes })),
    });
    for (const share of shares) {
      const job = pulseJobs.get(share.jobId)!;
      const lineRef = crewJobLineRef(share.jobId, row.workDate, laborClassId);
      const line = jobLines.get(lineRef) ?? {
        ref: lineRef,
        jobId: share.jobId,
        siteId: job.site_id,
        pricingModel: job.pricing_model,
        creatable: job.creatable,
        workDate: row.workDate,
        laborClassId,
        hours100: 0,
        overtime100: 0,
        people: new Set<string>(),
        approvedAt: row.approvedAt,
      };
      if (Date.parse(row.approvedAt) > Date.parse(line.approvedAt)) line.approvedAt = row.approvedAt;
      line.hours100 += share.hours100;
      line.overtime100 += share.overtime100;
      line.people.add(row.personId);
      jobLines.set(lineRef, line);
    }
  }
  tally.skipped += unmapped;
  await inTx(async (tx: Executor) => {
    // The owner can revoke or restart the opt-in while Crew hours are being read.
    // Hold the current decision through commit. Paid hours remain independent.
    const [optIn] = autoJobHours
      ? await tx
          .select({ since: settings.crewAutoJobHoursSince })
          .from(settings)
          .where(and(eq(settings.orgId, ctx.orgId), eq(settings.crewAutoJobHours, true)))
          .for('share')
      : [];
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
    const touched = newTouched();
    if (days.length > 0) await rollupPunches(tx, ctx, days, touched);
    if (optIn)
      tally.jobLines = await writeJobLines(
        tx,
        ctx,
        { from, to: today },
        closed,
        jobLines,
        optIn.since,
        touched,
      );
    const lines = tally.jobLines;
    const linesChanged = lines ? lines.created + lines.updated + lines.removed > 0 : false;
    if (days.length === 0 && !linesChanged) return;
    await logActivity(tx, ctx, {
      verb: 'production.logged',
      entityType: 'time_punch',
      meta: {
        via: 'crew',
        created: tally.created,
        updated: tally.updated,
        removed: tally.removed,
        skippedClosed: tally.skippedClosed,
        ...(lines
          ? {
              jobLinesCreated: lines.created,
              jobLinesUpdated: lines.updated,
              jobLinesRemoved: lines.removed,
              jobLinesLeftAlone: lines.leftAlone,
            }
          : {}),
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
    ...(tally.jobLines ? { jobLines: jobLines.size, jobLinesLeftAlone: tally.jobLines.leftAlone } : {}),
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
  const lines = tally.jobLines;
  if (lines) {
    const changed: string[] = [];
    if (lines.created > 0) changed.push(`${lines.created} added`);
    if (lines.updated > 0) changed.push(`${lines.updated} updated`);
    if (lines.removed > 0) changed.push(`${lines.removed} taken out`);
    if (changed.length > 0) parts.push(`job lines on Log work: ${changed.join(', ')}`);
    if (lines.leftAlone > 0)
      parts.push(
        `${lines.leftAlone} job ${lines.leftAlone === 1 ? 'line was' : 'lines were'} left as a person saved ${lines.leftAlone === 1 ? 'it' : 'them'}`,
      );
  }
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
  const none = { created: 0, updated: 0, removed: 0, skipped: 0, skippedClosed: 0, jobLines: null };
  if (!(await crewReady(ctx)))
    return { ...none, status: 'skipped', message: 'KitStak Crew is not connected for this workspace.' };
  let leaseUntil: string;
  try {
    // Manual and queued runs must both stop when the destination is no longer writable.
    if ((await orgPulseAccess(ctx.orgId)) !== 'full')
      return { ...none, status: 'skipped', message: 'KitStak Pulse needs full access to sync hours.' };
    const [lease] = await rows<{ lease_until: string }>(
      db,
      sql`INSERT INTO pulse.sync_state (org_id, source, locked_until) VALUES (${ctx.orgId}, 'crew', clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}))
          ON CONFLICT (org_id, source) DO UPDATE SET locked_until = clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}), updated_at = clock_timestamp()
            WHERE pulse.sync_state.locked_until IS NULL OR pulse.sync_state.locked_until <= clock_timestamp()
          RETURNING locked_until::text AS lease_until`,
    );
    if (!lease)
      return { ...none, status: 'skipped', message: 'A sync is already running. Try again in a minute.' };
    leaseUntil = lease.lease_until;
  } catch {
    return { ...none, status: 'skipped', message: 'Sync could not start. Try again in a minute.' };
  }
  const [run] = await rows<{ id: string }>(
    db,
    sql`INSERT INTO pulse.sync_runs (org_id, source, status, trigger) VALUES (${ctx.orgId}, 'crew', 'running', ${trigger}) RETURNING id`,
  );
  const tally: CrewSyncTally = {
    created: 0,
    updated: 0,
    removed: 0,
    skipped: 0,
    skippedClosed: 0,
    counts: {},
  };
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
           WHERE org_id = ${ctx.orgId} AND source = 'crew' AND locked_until = ${leaseUntil}::timestamptz`,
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
    jobLines: failure ? null : (tally.jobLines ?? null),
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
    if ((await orgPulseAccess(ctx.orgId)) !== 'full') return;
    if (
      await runFeedPull(db, ctx.orgId, 'pulse', 'crew', async () => (await runCrewSync(ctx, trigger)).status)
    )
      return;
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
    sql`SELECT to_char(last_ok_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_ok_at, last_status, last_error, counts, (locked_until IS NOT NULL AND locked_until > clock_timestamp()) AS running
          FROM pulse.sync_state WHERE org_id = ${ctx.orgId} AND source = 'crew'`,
  );
  const [live] = await rows<{ n: number; lines: number }>(
    db,
    sql`SELECT (SELECT count(*)::int FROM pulse.time_punches WHERE org_id = ${ctx.orgId} AND source = 'crew' AND deleted_at IS NULL) AS n,
               (SELECT count(*)::int FROM pulse.production_entries WHERE org_id = ${ctx.orgId} AND source = 'crew' AND deleted_at IS NULL) AS lines`,
  );
  const settingsRow = await loadSettings(ctx.orgId);
  return {
    state: ready ? 'connected' : 'not_set_up',
    url: crewUrl(),
    lastSyncedAt: state?.last_ok_at ?? null,
    lastStatus: state?.last_status ?? null,
    lastError: state?.last_status === 'failed' ? (state.last_error ?? null) : null,
    running: Boolean(state?.running),
    counts: state?.counts ?? {},
    livePunches: live?.n ?? 0,
    autoJobHours: settingsRow.crewAutoJobHours,
    liveJobLines: live?.lines ?? 0,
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
