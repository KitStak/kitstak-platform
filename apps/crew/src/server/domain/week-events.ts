/**
 * `time_entry.approved.v1` (EVT-06, RC-02): Crew tells the other apps a site's week is approved, in
 * the transaction that approves it, so the event exists only when the approval committed.
 *
 * - One entry per person and day with hours, in hundredths, as the approved hours reader gives
 *   them (`@kitstak/crew-bridge` `crewApprovedHours`): sample people and days with no worked time
 *   are left out, and time off is not labor.
 * - `jobId` is the Pulse job when the whole paid day was clocked on one job, else null. A day split
 *   across jobs cannot be told in one entry; consumers read the split from the bridge.
 * - Entries go by day, then person, whatever order the database read them in (F-205).
 * - No pay rates and no names.
 * - A week that does not fit the contract publishes nothing and the approval still commits; the
 *   Pulse pull stays as the net. Only the outbox insert fails closed (decision D6).
 * - Before Crew migration 0021 has run the Crew login may not publish. The approval must not wait
 *   for that, so nothing is published until the grant is there.
 * - Reopening a week publishes nothing here. Pulse learns of it through its Crew pull, as before.
 */
import 'server-only';
import { publishFact, type Executor as EventExecutor } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { dayHours } from '@/lib/time/hours';
import type { Transaction } from '@/server/db';
import type { DomainContext } from './_shared';
import type { SiteWeekDay } from './week-hours';

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function publishWeekApproved(
  tx: Transaction,
  ctx: DomainContext,
  week: { siteId: string; weekStart: string; version: number; days: readonly SiteWeekDay[] },
): Promise<void> {
  const [may] = (
    await tx.execute(
      sql`SELECT to_regclass('core.event_outbox') IS NOT NULL
                 AND has_column_privilege('core.event_outbox', 'kind', 'INSERT')
                 AND has_column_privilege('core.entitlements', 'module', 'SELECT') AS ok`,
    )
  ).rows as { ok: boolean }[];
  if (!may?.ok) return;
  const worked = week.days.filter((day) => day.workedMinutes > 0);
  const people = [...new Set(worked.map((day) => day.personId))];
  const known = people.length
    ? ((
        await tx.execute(
          sql`SELECT id::text AS id, labor_class_id::text AS labor_class_id FROM crew.people
               WHERE org_id = ${ctx.orgId} AND is_sample = false
                 AND id IN (${sql.join(
                   people.map((id) => sql`${id}::uuid`),
                   sql`, `,
                 )})`,
        )
      ).rows as { id: string; labor_class_id: string | null }[])
    : [];
  const laborClass = new Map(known.map((person) => [person.id, person.labor_class_id]));
  const segments = people.length
    ? ((
        await tx.execute(
          sql`SELECT person_id::text AS person_id, to_char(work_date, 'YYYY-MM-DD') AS work_date,
                     pulse_job_id::text AS pulse_job_id, sum(minutes)::int AS minutes
                FROM crew.time_segments
               WHERE org_id = ${ctx.orgId} AND site_id = ${week.siteId}::uuid
                 AND work_date BETWEEN ${week.weekStart}::date AND ${week.weekStart}::date + 6
                 AND kind IN ('work', 'paid_break')
               GROUP BY person_id, work_date, pulse_job_id`,
        )
      ).rows as { person_id: string; work_date: string; pulse_job_id: string | null; minutes: number }[])
    : [];
  const jobs = new Map<string, Set<string | null>>();
  for (const segment of segments) {
    if (Number(segment.minutes) <= 0) continue;
    const key = `${segment.person_id}|${segment.work_date}`;
    jobs.set(key, (jobs.get(key) ?? new Set()).add(segment.pulse_job_id));
  }
  const entries = worked
    .filter((day) => laborClass.has(day.personId))
    .map((day) => {
      const hours = dayHours(day);
      const on = jobs.get(`${day.personId}|${day.workDate}`);
      return {
        personId: day.personId,
        workDate: day.workDate,
        laborClassId: laborClass.get(day.personId) ?? null,
        jobId: on?.size === 1 ? ([...on][0] ?? null) : null,
        regular: hours.regular,
        overtime: hours.overtime,
        doubleTime: hours.doubleTime,
      };
    })
    .sort((a, b) => compare(a.workDate, b.workDate) || compare(a.personId, b.personId));
  const result = await publishFact(tx as unknown as EventExecutor, ctx.orgId, 'time_entry.approved.v1', {
    actorId: ctx.actorKind === 'user' ? ctx.userId : null,
    entityId: `${week.siteId}:${week.weekStart}`,
    entityVersion: week.version,
    payload: { siteId: week.siteId, weekStart: week.weekStart, entries },
  });
  if (result === 'invalid')
    console.error('[crew] workflow event skipped', {
      orgId: ctx.orgId,
      kind: 'time_entry.approved.v1',
      siteId: week.siteId,
      weekStart: week.weekStart,
    });
}
