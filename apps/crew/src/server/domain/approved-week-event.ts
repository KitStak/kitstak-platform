import 'server-only';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { publishWorkflow } from '@kitstak/events';
import { shareByMinutes, type Part } from '@kitstak/crew-bridge/allocation';
import { minutesToHours100 } from '@/lib/time/round';
import type { Transaction } from '@/server/db';
import type { DomainContext } from './_shared';
import type { SiteWeekDay } from './week-hours';

export function approvedBuckets(
  day: Pick<SiteWeekDay, 'regularMinutes' | 'otMinutes' | 'dtMinutes'>,
  segments: Part[],
) {
  const parts = segments.some((s) => s.minutes > 0)
    ? segments.filter((s) => s.minutes > 0)
    : [{ key: null, minutes: 1 }];
  const allocate = (minutes: number) => shareByMinutes(minutesToHours100(minutes), parts);
  const regular = allocate(day.regularMinutes),
    overtime = allocate(day.otMinutes),
    doubleTime = allocate(day.dtMinutes);
  return parts
    .map(({ key }, i) => ({
      jobId: key,
      regular: regular[i]!,
      overtime: overtime[i]!,
      doubleTime: doubleTime[i]!,
    }))
    .filter((row) => row.regular + row.overtime + row.doubleTime > 0);
}

/** Called only under the approval lock after the site, actor, exceptions and week hash checks. */
export async function publishApprovedWeek(
  tx: Transaction,
  ctx: DomainContext,
  siteId: string,
  weekStart: string,
  version: number,
  at: Date,
  days: readonly SiteWeekDay[],
) {
  if (
    ctx.actorKind !== 'user' ||
    !ctx.orgId ||
    process.env.KITSTAK_TIME_PREVIEW_ORG !== ctx.orgId ||
    !(process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  )
    return;
  const rows = await tx.execute<{
    person_id: string;
    work_date: string;
    labor_class_id: string | null;
    job_id: string | null;
    minutes: number;
  }>(sql`
    select d.person_id,to_char(d.work_date,'YYYY-MM-DD') as work_date,p.labor_class_id,
      s.pulse_job_id as job_id,coalesce(sum(s.minutes),0)::int as minutes
    from crew.time_days d join crew.people p on p.id=d.person_id and p.org_id=d.org_id
    left join crew.time_segments s on s.org_id=d.org_id and s.site_id=d.site_id
      and s.person_id=d.person_id and s.work_date=d.work_date and s.kind in ('work','paid_break')
    where d.org_id=${ctx.orgId} and d.site_id=${siteId} and d.week_start=${weekStart}::date
      and d.worked_minutes>0 and not p.is_sample
    group by d.person_id,d.work_date,p.labor_class_id,s.pulse_job_id
    order by d.work_date,d.person_id,s.pulse_job_id nulls last`);
  const grouped = new Map<string, { laborClassId: string | null; parts: Part[] }>();
  for (const row of rows.rows) {
    const key = row.person_id + ':' + row.work_date;
    const group = grouped.get(key) ?? { laborClassId: row.labor_class_id, parts: [] as Part[] };
    group.parts.push({ key: row.job_id, minutes: row.minutes });
    grouped.set(key, group);
  }
  const entries = days.flatMap((day) => {
    const group = grouped.get(day.personId + ':' + day.workDate);
    if (!group) return [];
    return approvedBuckets(day, group.parts).map((split) => ({
      personId: day.personId,
      workDate: day.workDate,
      laborClassId: group.laborClassId,
      ...split,
    }));
  });
  // This is a complete week snapshot. Reapproval after replacing the last
  // worked shift with leave must supersede the old snapshot with zero work.
  await publishWorkflow(tx, ctx.orgId, 'crew', {
    eventId: randomUUID(),
    type: 'time_entry.approved.v1',
    source: 'crew',
    entityType: 'time_entry',
    tenantId: ctx.orgId,
    actorId: ctx.userId,
    entityId: siteId + ':' + weekStart,
    entityVersion: version,
    occurredAt: at.toISOString(),
    payload: { siteId, weekStart, entries },
  });
}
