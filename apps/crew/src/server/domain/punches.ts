/**
 * Recording a punch (docs/crew/SPEC.md 4.2, 6.2, 6.3): the one place a punch is written. It checks
 * the allowed sequence, double taps and retries (`client_ref`), finds the work date and site week,
 * stores the punch and rebuilds the person's time card in the same transaction. A tap that breaks
 * the sequence is refused with a plain reason and never stored; an offline punch that arrives out of
 * sequence is stored and flagged `sequence`, because the tap really happened. Not an entry point:
 * the kiosk, the phone clock and the seed call it after their own checks.
 */
import 'server-only';
import { and, desc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { activity, areas, people, publishedShifts, punches, sites } from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import type { BreakKind } from '@/lib/time/presets';
import {
  currentRun,
  DOUBLE_TAP_SECONDS,
  isDoubleTap,
  OPEN_SHIFT_LIMIT_MINUTES,
  nextState,
  stateAfter,
  workDateForClockIn,
  type ClockState,
  type PunchKind,
} from '@/lib/time/segments';
import { wallClock, weekStartOf } from '@/lib/time/zone';
import { publishedPersonShifts } from './schedule-core';
import { personWeekBasis, rebuildTimeCards, type PunchRecord } from './time-cards';
import { lockWeekHours } from './week-hours';
import { recomputePersonDays } from './attendance-engine';

export { OPEN_SHIFT_LIMIT_MINUTES };

export type PunchSource = 'kiosk' | 'phone' | 'web' | 'import' | 'edit' | 'system' | 'sample';

/** Why a tap was refused. The kiosk and phone say it in English or Spanish. */
export type RefuseReason = 'already_in' | 'not_in' | 'on_break' | 'not_on_break' | 'week_locked';

export interface PunchInput {
  readonly personId: string;
  readonly siteId: string;
  readonly kind: PunchKind;
  readonly breakKind?: BreakKind | null;
  readonly at: Date;
  readonly areaId?: string | null;
  readonly pulseJobId?: string | null;
  /** Server-resolved floor jobs at this kiosk's linked site, never from the tablet. */
  readonly activeJobs?: readonly string[];
  readonly source: PunchSource;
  readonly deviceId?: string | null;
  readonly clientRef?: string | null;
  readonly deviceTime?: Date | null;
  /** True for a punch a tablet kept while offline: stored even out of sequence. */
  readonly queued?: boolean;
  readonly verified?: boolean;
  readonly fenceDistanceM?: number | null;
  readonly insideFence?: boolean | null;
  readonly flags?: readonly string[];
  readonly createdBy?: string | null;
  readonly isSample?: boolean;
}

export interface ClockStatus {
  readonly state: ClockState;
  /** When the current state started (the clock in, or the break start). */
  readonly since: Date | null;
  readonly areaId: string | null;
  readonly breakKind: BreakKind | null;
  readonly workDate: string | null;
  readonly lastPunch: { readonly kind: PunchKind; readonly at: Date } | null;
}

export type PunchResult =
  | { readonly status: 'saved'; readonly punch: PunchRecord; readonly clock: ClockStatus }
  | { readonly status: 'duplicate'; readonly punch: PunchRecord; readonly clock: ClockStatus }
  | { readonly status: 'already'; readonly clock: ClockStatus }
  | { readonly status: 'refused'; readonly reason: RefuseReason; readonly clock: ClockStatus };

/** The punches of the open run: everything after the last clock out, up to `at`. */
async function openRun(
  executor: Executor,
  orgId: string,
  personId: string,
  at: Date,
): Promise<PunchRecord[]> {
  const recent = await executor
    .select()
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        eq(punches.personId, personId),
        isNull(punches.supersededAt),
        lte(punches.punchedAt, at),
        gt(punches.punchedAt, new Date(at.getTime() - 4 * 86_400_000)),
      ),
    )
    .orderBy(desc(punches.punchedAt), desc(punches.createdAt))
    .limit(40);
  const run: PunchRecord[] = [];
  for (const row of recent) {
    if (row.kind === 'out') break;
    run.unshift(row);
  }
  // A clock in more than 16 hours ago with no clock out is a forgotten clock out, not a shift still
  // going: that day keeps "No clock out" for a supervisor, and the person can clock in again today.
  return currentRun(
    run,
    at.getTime(),
    (row) => row.kind as PunchKind,
    (row) => row.punchedAt.getTime(),
  );
}

function statusOf(run: readonly PunchRecord[], last: PunchRecord | null): ClockStatus {
  const state = stateAfter(run.map((row) => ({ kind: row.kind as PunchKind })));
  const firstIn = run.find((row) => row.kind === 'in') ?? null;
  const lastBreak = [...run].reverse().find((row) => row.kind === 'break_start') ?? null;
  const lastWork = [...run]
    .reverse()
    .find((row) => row.kind === 'in' || row.kind === 'switch' || row.kind === 'break_end');
  const areaRow = [...run]
    .reverse()
    .find((row) => (row.kind === 'in' || row.kind === 'switch') && row.areaId);
  return {
    state,
    since:
      state === 'on_break'
        ? (lastBreak?.punchedAt ?? null)
        : state === 'working'
          ? (firstIn?.punchedAt ?? lastWork?.punchedAt ?? null)
          : null,
    areaId: state === 'off' ? null : (areaRow?.areaId ?? null),
    breakKind: state === 'on_break' ? ((lastBreak?.breakKind ?? 'meal') as BreakKind) : null,
    workDate: state === 'off' ? null : (firstIn?.workDate ?? run[0]?.workDate ?? null),
    lastPunch: last ? { kind: last.kind as PunchKind, at: last.punchedAt } : null,
  };
}

/** Where a person stands now (or at `at`). */
export async function clockStatus(
  executor: Executor,
  orgId: string,
  personId: string,
  at: Date = new Date(),
): Promise<ClockStatus> {
  const run = await openRun(executor, orgId, personId, at);
  const [last] = await executor
    .select()
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        eq(punches.personId, personId),
        isNull(punches.supersededAt),
        lte(punches.punchedAt, at),
      ),
    )
    .orderBy(desc(punches.punchedAt))
    .limit(1);
  return statusOf(run, last ?? null);
}

function refuseReason(state: ClockState, kind: PunchKind): RefuseReason {
  if (kind === 'in') return state === 'on_break' ? 'on_break' : 'already_in';
  if (kind === 'break_end') return 'not_on_break';
  return state === 'on_break' ? 'on_break' : 'not_in';
}

async function findByRef(executor: Executor, orgId: string, input: PunchInput): Promise<PunchRecord | null> {
  if (!input.clientRef) return null;
  const [row] = await executor
    .select()
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        eq(punches.clientRef, input.clientRef),
        input.deviceId
          ? eq(punches.deviceId, input.deviceId)
          : and(isNull(punches.deviceId), eq(punches.personId, input.personId)),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Records one tap. Must run inside a transaction (`tx`). */
export async function recordPunch(tx: Executor, orgId: string, input: PunchInput): Promise<PunchResult> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-punch:${input.personId}`}))`);
  const existing = await findByRef(tx, orgId, input);
  if (existing)
    return { status: 'duplicate', punch: existing, clock: await clockStatus(tx, orgId, input.personId) };

  const [site] = await tx
    .select({ timezone: sites.timezone, weekStart: sites.weekStart })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), eq(sites.id, input.siteId)));
  if (!site) throw new Error('A punch needs a site of this workspace.');
  const run = await openRun(tx, orgId, input.personId, input.at);
  const [last] = await tx
    .select()
    .from(punches)
    .where(
      and(
        eq(punches.orgId, orgId),
        eq(punches.personId, input.personId),
        isNull(punches.supersededAt),
        lte(punches.punchedAt, new Date(input.at.getTime() + DOUBLE_TAP_SECONDS * 1000)),
      ),
    )
    .orderBy(desc(punches.punchedAt))
    .limit(1);
  const before = statusOf(run, last ?? null);
  if (last && isDoubleTap({ kind: last.kind as PunchKind, at: last.punchedAt }, input.kind, input.at))
    return { status: 'already', clock: before };

  const flags = new Set(input.flags ?? []);
  if (nextState(before.state, input.kind) === null) {
    if (!input.queued)
      return { status: 'refused', reason: refuseReason(before.state, input.kind), clock: before };
    flags.add('sequence');
  }

  let workDate: string;
  if (input.kind === 'in' || before.state === 'off') {
    const local = wallClock(input.at, site.timezone).date;
    const near = await publishedPersonShifts(
      tx,
      orgId,
      [input.personId],
      addDays(local, -1),
      addDays(local, 2),
    );
    workDate = workDateForClockIn(
      input.at,
      near.filter((shift) => shift.siteId === input.siteId),
      site.timezone,
    );
  } else workDate = before.workDate ?? wallClock(input.at, site.timezone).date;

  const weekStart = weekStartOf(workDate, site.weekStart);
  // The card below is rebuilt for the week of the home site, which can start on another day.
  const home = await personWeekBasis(tx, orgId, input.personId, workDate);
  await lockWeekHours(tx, orgId, [weekStart, home?.weekStart ?? weekStart]);
  if (await isWeekApproved(tx, orgId, input.siteId, weekStart)) {
    // An approved week is locked (SPEC 4.6). The tap is refused, never lost without a trace: the
    // activity log keeps what came in, so payroll can reopen the week and add it by hand.
    await tx.insert(activity).values({
      orgId,
      actorId: input.createdBy ?? null,
      actorKind: input.deviceId ? 'device' : input.createdBy ? 'user' : 'system',
      verb: 'punch.refused_week_locked',
      entityType: 'person',
      entityId: input.personId,
      after: {
        kind: input.kind,
        at: input.at.toISOString(),
        siteId: input.siteId,
        workDate,
        weekStart,
        source: input.source,
        queued: input.queued ?? false,
      },
    });
    return { status: 'refused', reason: 'week_locked', clock: before };
  }

  // A switch of area alone keeps the active job. Explicit null leaves the job.
  let pulseJobId = input.pulseJobId ?? null;
  if (input.kind === 'switch' && input.pulseJobId === undefined && input.source === 'kiosk') {
    const previous = [...run].reverse().find((row) => row.kind === 'in' || row.kind === 'switch');
    if (previous?.siteId === input.siteId) pulseJobId = previous.pulseJobId;
  }
  if (input.source === 'kiosk' && pulseJobId && !input.activeJobs?.includes(pulseJobId)) pulseJobId = null;
  let areaId = input.areaId ?? null;
  if (!areaId && input.kind === 'switch') areaId = before.areaId;
  if (areaId) {
    const [area] = await tx
      .select({ siteId: areas.siteId })
      .from(areas)
      .where(and(eq(areas.orgId, orgId), eq(areas.id, areaId)));
    if (!area || area.siteId !== input.siteId) areaId = null;
  }

  const [punch] = await tx
    .insert(punches)
    .values({
      orgId,
      personId: input.personId,
      siteId: input.siteId,
      kind: input.kind,
      breakKind: input.kind === 'break_start' ? (input.breakKind ?? 'meal') : null,
      punchedAt: input.at,
      workDate,
      weekStart,
      areaId: input.kind === 'in' || input.kind === 'switch' ? areaId : null,
      pulseJobId: input.kind === 'in' || input.kind === 'switch' ? pulseJobId : null,
      source: input.source,
      deviceId: input.deviceId ?? null,
      clientRef: input.clientRef ?? null,
      deviceTime: input.deviceTime ?? null,
      queued: input.queued ?? false,
      verified: input.verified ?? true,
      fenceDistanceM: input.fenceDistanceM ?? null,
      insideFence: input.insideFence ?? null,
      flags: [...flags],
      isSample: input.isSample ?? false,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  await rebuildTimeCards(tx, orgId, input.personId, workDate);
  // A punch on a day the rollover already worked changes that day's attendance at once (SPEC 4.7).
  await recomputePersonDays(tx, orgId, input.personId, [workDate]);
  return {
    status: 'saved',
    punch: punch!,
    clock: await clockStatus(tx, orgId, input.personId, new Date(Math.max(Date.now(), input.at.getTime()))),
  };
}

/** The usual area for a clock in: today's shift area at this site, else the person's usual area. */
export async function defaultArea(
  executor: Executor,
  orgId: string,
  personId: string,
  siteId: string,
  date: string,
): Promise<string | null> {
  const shifts = await publishedPersonShifts(executor, orgId, [personId], date, addDays(date, 1));
  const [person] = await executor
    .select({ usualAreaId: people.usualAreaId })
    .from(people)
    .where(and(eq(people.orgId, orgId), eq(people.id, personId)));
  const onShift = shifts.find((shift) => shift.siteId === siteId);
  if (onShift) {
    const [row] = await executor
      .select({ areaId: publishedShifts.areaId })
      .from(publishedShifts)
      .where(and(eq(publishedShifts.orgId, orgId), eq(publishedShifts.shiftId, onShift.shiftId)))
      .limit(1);
    if (row?.areaId) return row.areaId;
  }
  return person?.usualAreaId ?? null;
}

/** True when the site's week is approved, so its punches and edits are locked (SPEC 4.6, trigger KC005). */
export async function isWeekApproved(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<boolean> {
  const result = await executor.execute(
    sql`SELECT crew.week_is_approved(${orgId}::uuid, ${siteId}::uuid, ${weekStart}::date) AS approved`,
  );
  return Boolean((result.rows[0] as { approved?: boolean } | undefined)?.approved);
}
