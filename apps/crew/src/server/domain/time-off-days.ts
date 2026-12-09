/**
 * Approved time off by date (docs/crew/SPEC.md 4.8), read by the time card rebuild, the schedule, the
 * calendar and the today board. Only schema imports, so time-cards.ts can use it without a cycle.
 */
import 'server-only';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { timeOffRequests, timeOffTypes } from '@/server/db/schema';
import { addDays } from '@/lib/dates';

/** Approved requests of people overlapping a date range (schedule, calendar, today board). */
export async function approvedTimeOffBetween(
  executor: Executor,
  orgId: string,
  from: string,
  to: string,
  personIds?: readonly string[],
) {
  return executor
    .select({
      id: timeOffRequests.id,
      personId: timeOffRequests.personId,
      startDate: timeOffRequests.startDate,
      endDate: timeOffRequests.endDate,
      days: timeOffRequests.days,
      typeId: timeOffRequests.typeId,
      typeName: timeOffTypes.name,
      typeCode: timeOffTypes.code,
      color: timeOffTypes.color,
    })
    .from(timeOffRequests)
    .innerJoin(
      timeOffTypes,
      and(eq(timeOffTypes.orgId, timeOffRequests.orgId), eq(timeOffTypes.id, timeOffRequests.typeId)),
    )
    .where(
      and(
        eq(timeOffRequests.orgId, orgId),
        eq(timeOffRequests.status, 'approved'),
        lte(timeOffRequests.startDate, to),
        gte(timeOffRequests.endDate, from),
        personIds && personIds.length > 0 ? inArray(timeOffRequests.personId, [...personIds]) : undefined,
      ),
    );
}

/** Time off minutes per date and type code for one person's week (for the time card rebuild). */
export async function timeOffMinutesByDate(
  executor: Executor,
  orgId: string,
  personId: string,
  from: string,
  toExclusive: string,
): Promise<Map<string, Record<string, number>>> {
  const rows = await approvedTimeOffBetween(executor, orgId, from, addDays(toExclusive, -1), [personId]);
  const out = new Map<string, Record<string, number>>();
  for (const row of rows) {
    for (const day of row.days ?? []) {
      if (day.date < from || day.date >= toExclusive || day.minutes <= 0) continue;
      const current = out.get(day.date) ?? {};
      out.set(day.date, { ...current, [row.typeCode]: (current[row.typeCode] ?? 0) + day.minutes });
    }
  }
  return out;
}
