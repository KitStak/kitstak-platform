/**
 * Phase 4 seed (docs/crew/SPEC.md section 10, org `kitstak`): approving hours and the payroll file,
 * through the real domain functions, so Time, Needs a fix, Home and the export page tell a story:
 *   - KS2 last week: the meal break that never ended is fixed with a reason (the edit keeps the original),
 *     the week is approved with its warnings ticked "OK as is", and sent to payroll once by week;
 *   - MLT1 last week: still waiting for approval (a supervisor approves it on Time, fixing anything in amber first);
 *   - this week: open, with the forgotten clock outs from Phase 3.
 * Idempotent: a week already approved or exported is left alone, and a day already fixed is not fixed again.
 */
import 'server-only';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { payrollExports, punches, sites } from '@/server/db/schema';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { approveWeek } from '@/server/domain/approvals';
import { createPayrollExport } from '@/server/domain/payroll-export';
import { editPunch } from '@/server/domain/punch-edits';
import { approvalRow, siteWeekDays } from '@/server/domain/week-hours';
import { addDays } from '@/lib/dates';
import { isBlocking } from '@/lib/time/card';
import { wallClock, weekStartOf } from '@/lib/time/zone';

export interface Phase4Summary {
  readonly fixes: number;
  readonly approved: readonly string[];
  readonly waiting: readonly string[];
  readonly exports: number;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Adds the missing break end 30 minutes after the open meal of a day, with a reason. */
async function fixDay(ctx: DomainContext, personId: string, workDate: string, timezone: string): Promise<boolean> {
  const rows = await db
    .select({ kind: punches.kind, punchedAt: punches.punchedAt })
    .from(punches)
    .where(and(eq(punches.orgId, ctx.orgId), eq(punches.personId, personId), eq(punches.workDate, workDate), isNull(punches.supersededAt)))
    .orderBy(asc(punches.punchedAt));
  const openBreak = [...rows].reverse().find((row) => row.kind === 'break_start');
  if (!openBreak) return false;
  const end = wallClock(new Date(openBreak.punchedAt.getTime() + 30 * 60_000), timezone);
  await editPunch(ctx, { personId, workDate, action: 'add', kind: 'break_end', time: `${pad(end.hour)}:${pad(end.minute)}`, reasonCode: 'missed_break', reason: 'Forgot to end the meal break. The lead confirmed a 30 minute meal.' });
  return true;
}

export const seedPhase4 = scoped(async function seedPhase4(ctx: DomainContext): Promise<Phase4Summary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const siteRows = await db.select().from(sites).where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), eq(sites.isSample, false))).orderBy(asc(sites.code));
  let fixes = 0;
  let exports = 0;
  const approved: string[] = [];
  const waiting: string[] = [];
  for (const site of siteRows) {
    const code = site.code.toUpperCase();
    if (code !== 'KS2' && code !== 'MLT1') continue;
    const lastWeek = addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), -7);
    const existing = await approvalRow(db, ctx.orgId, site.id, lastWeek);
    if (code === 'MLT1') {
      if (existing?.status !== 'approved') waiting.push(`${code} ${lastWeek}`);
      continue;
    }
    if (existing?.status !== 'approved') {
      const days = await siteWeekDays(db, ctx.orgId, site.id, lastWeek);
      if (days.length === 0) continue;
      for (const day of days.filter((entry) => entry.exceptions.some(isBlocking))) {
        if (await fixDay(ctx, day.personId, day.workDate, site.timezone)) fixes += 1;
      }
      const after = await siteWeekDays(db, ctx.orgId, site.id, lastWeek);
      if (after.some((entry) => entry.exceptions.some(isBlocking))) {
        waiting.push(`${code} ${lastWeek}`);
        continue;
      }
      await approveWeek(ctx, { siteId: site.id, weekStart: lastWeek, accepted: after.filter((entry) => entry.exceptions.length > 0).map((entry) => ({ personId: entry.personId, workDate: entry.workDate })) });
    }
    approved.push(`${code} ${lastWeek}`);
    const sent = await db.select({ id: payrollExports.id, weeks: payrollExports.weeks }).from(payrollExports).where(eq(payrollExports.orgId, ctx.orgId));
    if (!sent.some((row) => row.weeks.some((week) => week.siteId === site.id && week.weekStart === lastWeek))) {
      await createPayrollExport(ctx, { weeks: [{ siteId: site.id, weekStart: lastWeek }], layout: 'generic_week' });
      exports += 1;
    }
  }
  return { fixes, approved, waiting, exports };
});
