/**
 * The copy of a site week as people were last sent it (`crew.published_shifts` and
 * `crew.published_assignments`, migration 0003; docs/crew/SPEC.md 5.3). A publish replaces the copy
 * of the week; an approved request changes just the people it moved. Leads, viewers and My work
 * read the copy, never the working rows, so an edit waits for Send changes. Not an entry point:
 * callers check the role and hold the week lock.
 */
import 'server-only';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { areas, publishedAssignments, publishedShifts, shiftTemplates, sites } from '@/server/db/schema';
import type { SnapshotShift } from '@/lib/schedule';
import { formatClock } from '@/lib/time/zone';
import { rows } from './_shared';
import { recomputeAttendanceDay, recomputePersonDays } from './attendance-engine';
import { addNotices, noticeSubject } from './notices';
import type { RawAssignment, RawShift } from './schedule-dto';
import type { SiteRecord } from './schedule-core';

/** A published week as the DTO builder reads it. Notes and reasons are for builders, so they are not in the copy. */
export async function loadPublishedWeek(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<{ readonly shifts: RawShift[]; readonly assignments: RawAssignment[] }> {
  const found = await executor
    .select({
      shift: publishedShifts,
      areaName: areas.name,
      templateCode: shiftTemplates.code,
      templateName: shiftTemplates.name,
      color: shiftTemplates.color,
    })
    .from(publishedShifts)
    .leftJoin(areas, and(eq(areas.orgId, publishedShifts.orgId), eq(areas.id, publishedShifts.areaId)))
    .leftJoin(
      shiftTemplates,
      and(eq(shiftTemplates.orgId, publishedShifts.orgId), eq(shiftTemplates.id, publishedShifts.templateId)),
    )
    .where(
      and(
        eq(publishedShifts.orgId, orgId),
        eq(publishedShifts.siteId, siteId),
        eq(publishedShifts.weekStart, weekStart),
      ),
    )
    .orderBy(asc(publishedShifts.workDate), asc(publishedShifts.startAt), asc(shiftTemplates.code));
  const ids = found.map((row) => row.shift.shiftId);
  const assigned = ids.length
    ? await executor
        .select({
          id: publishedAssignments.id,
          shiftId: publishedAssignments.shiftId,
          personId: publishedAssignments.personId,
        })
        .from(publishedAssignments)
        .where(and(eq(publishedAssignments.orgId, orgId), inArray(publishedAssignments.shiftId, ids)))
        .orderBy(asc(publishedAssignments.createdAt), asc(publishedAssignments.personId))
    : [];
  return {
    shifts: found.map(({ shift, areaName, templateCode, templateName, color }) => ({
      id: shift.shiftId,
      version: 0,
      siteId: shift.siteId,
      workDate: shift.workDate,
      startAt: shift.startAt,
      endAt: shift.endAt,
      unpaidBreakMinutes: shift.unpaidBreakMinutes,
      headcount: shift.headcount,
      areaId: shift.areaId,
      areaName,
      templateId: shift.templateId,
      templateCode,
      templateName,
      color,
      status: shift.status,
      note: null,
      leadPersonId: shift.leadPersonId,
    })),
    assignments: assigned.map((row) => ({ ...row, overrideReason: null })),
  };
}

/** Per person, the active shifts they were sent for the week (the "before" of a publish). */
export async function publishedByPerson(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<Map<string, SnapshotShift[]>> {
  const found = await executor
    .select({
      personId: publishedAssignments.personId,
      shiftId: publishedShifts.shiftId,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
      areaId: publishedShifts.areaId,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .where(
      and(
        eq(publishedShifts.orgId, orgId),
        eq(publishedShifts.siteId, siteId),
        eq(publishedShifts.weekStart, weekStart),
        eq(publishedShifts.status, 'active'),
      ),
    );
  const out = new Map<string, SnapshotShift[]>();
  for (const row of found)
    out.set(row.personId, [
      ...(out.get(row.personId) ?? []),
      {
        shiftId: row.shiftId,
        startAt: row.startAt.toISOString(),
        endAt: row.endAt.toISOString(),
        areaId: row.areaId,
      },
    ]);
  return out;
}

/** The columns a reader of the copy can tell apart. */
const COPIED = sql.raw(
  'area_id, template_id, work_date, start_at, end_at, unpaid_break_minutes, headcount, lead_person_id, status',
);

/** True when the working week differs from the copy in anything a reader could see. */
export async function weekHasUnsent(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<boolean> {
  const [found] = await rows<{ differs: boolean }>(
    executor,
    sql`with live as (select id as shift_id, ${COPIED} from crew.shifts where org_id = ${orgId} and site_id = ${siteId} and week_start = ${weekStart} and deleted_at is null),
             sent as (select shift_id, ${COPIED} from crew.published_shifts where org_id = ${orgId} and site_id = ${siteId} and week_start = ${weekStart}),
             live_on as (select a.shift_id, a.person_id from crew.shift_assignments a join live on live.shift_id = a.shift_id where a.org_id = ${orgId} and a.deleted_at is null),
             sent_on as (select a.shift_id, a.person_id from crew.published_assignments a join sent on sent.shift_id = a.shift_id where a.org_id = ${orgId})
        select exists ((table live except table sent) union all (table sent except table live))
            or exists ((table live_on except table sent_on) union all (table sent_on except table live_on)) as differs`,
  );
  return found?.differs ?? false;
}

/** Replaces the copy of the week with the working week, and settles the requests the change touches. */
export async function sendWeek(
  tx: Executor,
  orgId: string,
  site: SiteRecord,
  weekStart: string,
): Promise<void> {
  const before = await sentByPersonDay(tx, orgId, site.id, weekStart);
  const reasked = await reopenSwaps(tx, orgId, site.id, weekStart);
  await tx
    .delete(publishedShifts)
    .where(
      and(
        eq(publishedShifts.orgId, orgId),
        eq(publishedShifts.siteId, site.id),
        eq(publishedShifts.weekStart, weekStart),
      ),
    );
  await tx.execute(sql`
    insert into crew.published_shifts (org_id, shift_id, site_id, week_start, ${COPIED})
    select org_id, id, site_id, week_start, ${COPIED} from crew.shifts
     where org_id = ${orgId} and site_id = ${site.id} and week_start = ${weekStart} and deleted_at is null`);
  await tx.execute(sql`
    insert into crew.published_assignments (org_id, shift_id, person_id, created_at)
    select a.org_id, a.shift_id, a.person_id, a.created_at from crew.shift_assignments a
      join crew.published_shifts p on p.org_id = a.org_id and p.shift_id = a.shift_id
     where a.org_id = ${orgId} and p.site_id = ${site.id} and p.week_start = ${weekStart} and a.deleted_at is null`);
  await closeStaleRequests(tx, orgId, site.id, weekStart);
  await askAgain(tx, orgId, reasked);
  await recomputeChangedDays(
    tx,
    orgId,
    site.id,
    before,
    await sentByPersonDay(tx, orgId, site.id, weekStart),
  );
}

/** What each person was sent for each day of the week: `person|date` to the shifts (id, times, status) in a stable order. */
async function sentByPersonDay(
  tx: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<Map<string, string>> {
  const found = await tx
    .select({
      personId: publishedAssignments.personId,
      workDate: publishedShifts.workDate,
      shiftId: publishedShifts.shiftId,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
      status: publishedShifts.status,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .where(
      and(
        eq(publishedShifts.orgId, orgId),
        eq(publishedShifts.siteId, siteId),
        eq(publishedShifts.weekStart, weekStart),
      ),
    );
  const lists = new Map<string, string[]>();
  for (const row of found) {
    const key = `${row.personId}|${row.workDate}`;
    lists.set(key, [
      ...(lists.get(key) ?? []),
      `${row.shiftId}:${row.startAt.toISOString()}:${row.endAt.toISOString()}:${row.status}`,
    ]);
  }
  return new Map([...lists].map(([key, list]) => [key, [...list].sort().join(',')]));
}

/**
 * A send that adds, removes or changes someone's shift on a day the rollover already worked
 * (docs/crew/SPEC.md 4.7): that day's attendance is worked again for those people, so a no call no
 * show for a shift they were taken off goes away and a moved start time is measured again. Days the
 * rollover has not reached are left to it.
 */
async function recomputeChangedDays(
  tx: Executor,
  orgId: string,
  siteId: string,
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): Promise<void> {
  const [site] = await tx
    .select({ last: sites.lastRolloverDate })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  const last = site?.last ?? null;
  if (!last) return;
  const byDate = new Map<string, string[]>();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(key) === after.get(key)) continue;
    const [personId, workDate] = key.split('|') as [string, string];
    if (workDate > last) continue;
    byDate.set(workDate, [...(byDate.get(workDate) ?? []), personId]);
  }
  for (const [workDate, personIds] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    await recomputeAttendanceDay(tx, orgId, siteId, workDate, { personIds });
  }
}

/**
 * Swaps a coworker already agreed to, where this send changes the time or place of one of the two
 * shifts: their yes was for something else, so they are asked again. Runs before the copy changes.
 */
async function reopenSwaps(
  tx: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<string[]> {
  const found = await rows<{ id: string }>(
    tx,
    sql`update crew.shift_requests r set peer_answer = null, peer_answered_at = null, updated_at = now()
         where r.org_id = ${orgId} and r.kind = 'swap' and r.status = 'pending' and r.peer_answer = 'agreed'
           and exists (select 1 from crew.published_shifts p join crew.shifts s on s.org_id = p.org_id and s.id = p.shift_id
                        where p.org_id = r.org_id and p.site_id = ${siteId} and p.week_start = ${weekStart} and p.shift_id in (r.shift_id, r.to_shift_id)
                          and (p.start_at, p.end_at, p.area_id) is distinct from (s.start_at, s.end_at, s.area_id))
        returning r.id`,
  );
  return found.map((row) => row.id);
}

/** Closes waiting requests that make no sense in the week people have now: a shift that is gone, or someone who is not on it. */
async function closeStaleRequests(
  tx: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<void> {
  const sent = (shift: string) =>
    sql`exists (select 1 from crew.published_shifts p where p.org_id = r.org_id and p.shift_id = ${sql.raw(shift)} and p.status = 'active')`;
  const on = (shift: string, person: string) =>
    sql`exists (select 1 from crew.published_assignments a where a.org_id = r.org_id and a.shift_id = ${sql.raw(shift)} and a.person_id = ${sql.raw(person)})`;
  await tx.execute(sql`
    update crew.shift_requests r set status = 'cancelled', updated_at = now()
     where r.org_id = ${orgId} and r.status = 'pending'
       and exists (select 1 from crew.shifts s where s.org_id = r.org_id and s.id in (r.shift_id, r.to_shift_id) and s.site_id = ${siteId} and s.week_start = ${weekStart})
       and (not ${sent('r.shift_id')}
         or (r.kind = 'pickup' and ${on('r.shift_id', 'r.to_person_id')})
         or (r.kind in ('drop', 'swap') and not ${on('r.shift_id', 'r.from_person_id')})
         or (r.kind = 'swap' and (not ${sent('r.to_shift_id')} or not ${on('r.to_shift_id', 'r.to_person_id')} or ${on('r.to_shift_id', 'r.from_person_id')} or ${on('r.shift_id', 'r.to_person_id')})))`);
}

/** Tells the coworkers of swaps that were opened again, with the times as they are now. */
async function askAgain(tx: Executor, orgId: string, requestIds: readonly string[]): Promise<void> {
  if (requestIds.length === 0) return;
  for (const id of requestIds) await tellSwapAsked(tx, orgId, id);
}

/** The in app notice that asks a coworker about a swap that is still waiting. */
export async function tellSwapAsked(tx: Executor, orgId: string, requestId: string): Promise<void> {
  const [ask] = await rows<{
    user_id: string | null;
    from_name: string;
    tz: string;
    date: string;
    start_at: string | Date;
    end_at: string | Date;
    to_date: string;
    to_start: string | Date;
    to_end: string | Date;
  }>(
    tx,
    sql`select t.user_id, coalesce(nullif(btrim(f.preferred_name), ''), f.first_name) || ' ' || f.last_name as from_name, si.timezone as tz,
               a.work_date::text as date, a.start_at, a.end_at, b.work_date::text as to_date, b.start_at as to_start, b.end_at as to_end
          from crew.shift_requests r
          join crew.people f on f.org_id = r.org_id and f.id = r.from_person_id
          join crew.people t on t.org_id = r.org_id and t.id = r.to_person_id
          join crew.published_shifts a on a.org_id = r.org_id and a.shift_id = r.shift_id
          join crew.published_shifts b on b.org_id = r.org_id and b.shift_id = r.to_shift_id
          join crew.sites si on si.org_id = a.org_id and si.id = a.site_id
         where r.org_id = ${orgId} and r.id = ${requestId} and r.status = 'pending'`,
  );
  if (!ask?.user_id) return;
  const time = (start: string | Date, end: string | Date) =>
    `${formatClock(new Date(start), ask.tz)} to ${formatClock(new Date(end), ask.tz)}`;
  await addNotices(tx, orgId, [
    {
      userId: ask.user_id,
      kind: 'swap_asked',
      params: {
        name: ask.from_name,
        date: ask.date,
        time: time(ask.start_at, ask.end_at),
        yourDate: ask.to_date,
        yourTime: time(ask.to_start, ask.to_end),
      },
      url: '/me',
      subject: noticeSubject('shift_request', requestId),
    },
  ]);
}

/** Takes a person off a shift in the copy, or puts them on (an approved request). */
export async function applyToCopy(
  tx: Executor,
  orgId: string,
  shiftId: string,
  move: { readonly off?: string | null; readonly on?: string | null },
): Promise<void> {
  if (move.off)
    await tx
      .delete(publishedAssignments)
      .where(
        and(
          eq(publishedAssignments.orgId, orgId),
          eq(publishedAssignments.shiftId, shiftId),
          eq(publishedAssignments.personId, move.off),
        ),
      );
  if (move.on)
    await tx.insert(publishedAssignments).values({ orgId, shiftId, personId: move.on }).onConflictDoNothing();
  // A request approved for a day the rollover already worked: both people's attendance is worked again.
  const [shift] = await tx
    .select({ workDate: publishedShifts.workDate })
    .from(publishedShifts)
    .where(and(eq(publishedShifts.orgId, orgId), eq(publishedShifts.shiftId, shiftId)));
  if (!shift) return;
  for (const personId of [move.off, move.on])
    if (personId) await recomputePersonDays(tx, orgId, personId, [shift.workDate]);
}

/** The ids of these shifts whose time, place or being there has changes that were not sent. */
export async function unsentShiftIds(
  executor: Executor,
  orgId: string,
  shiftIds: readonly string[],
): Promise<Set<string>> {
  if (shiftIds.length === 0) return new Set();
  const found = await executor
    .select({ shiftId: publishedShifts.shiftId })
    .from(publishedShifts)
    .where(
      and(
        eq(publishedShifts.orgId, orgId),
        inArray(publishedShifts.shiftId, [...shiftIds]),
        eq(publishedShifts.status, 'active'),
        sql`exists (select 1 from crew.shifts s where s.org_id = ${publishedShifts.orgId} and s.id = ${publishedShifts.shiftId} and s.deleted_at is null and s.status = 'active'
                     and (s.start_at, s.end_at, s.area_id) is not distinct from (${publishedShifts.startAt}, ${publishedShifts.endAt}, ${publishedShifts.areaId}))`,
      ),
    );
  const inStep = new Set(found.map((row) => row.shiftId));
  return new Set(shiftIds.filter((id) => !inStep.has(id)));
}
