/**
 * Phase 4 seed (docs/crew/SPEC.md section 10, org `kitstak`): approving hours and the payroll file,
 * through the real domain functions, so Time, Needs a fix, Home and the export page tell a story.
 * Four punch edits with reasons on last week, each keeping the original punch. First whatever blocks the week
 * when Phase 3 put its meal break that never ended there (that depends on the weekday of the run): the break end
 * is added (Missed a break punch) or the punch out of order is checked (Something else). Then, in this order,
 * until there are four: KS2 Tuesday a clock in from a slow tablet moves to the time the lead saw (Wrong time),
 * MLT1 Monday a clock in moves to Receiving (Wrong job or area), KS2 Thursday the same, MLT1 Thursday a slow tablet.
 * Then KS2 last week is approved with its warnings ticked "OK as is" and sent to payroll once by week.
 * MLT1 last week is kept waiting on purpose (docs/crew/CONTRACTS.md, Phase 4 seed): one person forgot to
 * clock out last Wednesday (Phase 3), so a supervisor has a real fix to make before approving it on Time
 * (Playwright flow 7). This week stays open, with the forgotten clock outs from Phase 3.
 * Idempotent: a week already approved or exported is left alone, and a day already fixed is not fixed again.
 */
import 'server-only';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { areas, payrollExports, people, punchEdits, punches, sites } from '@/server/db/schema';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { approveWeek } from '@/server/domain/approvals';
import { createPayrollExport } from '@/server/domain/payroll-export';
import { editPunch } from '@/server/domain/punch-edits';
import { approvalRow, siteWeekDays } from '@/server/domain/week-hours';
import { addDays } from '@/lib/dates';
import { isBlocking } from '@/lib/time/card';
import { wallClock, weekStartOf } from '@/lib/time/zone';

export interface Phase4Summary {
  /** Punch edits made by this run (4 on a fresh clock, 0 when run again). */
  readonly edits: number;
  readonly approved: readonly string[];
  readonly waiting: readonly string[];
  readonly exports: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (at: Date, timezone: string) => {
  const clock = wallClock(at, timezone);
  return `${pad(clock.hour)}:${pad(clock.minute)}`;
};

type SiteRow = typeof sites.$inferSelect;

async function livePunches(ctx: DomainContext, personId: string, workDate: string) {
  return db
    .select()
    .from(punches)
    .where(
      and(
        eq(punches.orgId, ctx.orgId),
        eq(punches.personId, personId),
        eq(punches.workDate, workDate),
        isNull(punches.supersededAt),
      ),
    )
    .orderBy(asc(punches.punchedAt));
}

async function wasFixed(ctx: DomainContext, personId: string, workDate: string): Promise<boolean> {
  const [row] = await db
    .select({ id: punchEdits.id })
    .from(punchEdits)
    .where(
      and(
        eq(punchEdits.orgId, ctx.orgId),
        eq(punchEdits.personId, personId),
        eq(punchEdits.workDate, workDate),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Adds the missing break end 30 minutes after the open meal of a day, with a reason. */
async function addBreakEnd(
  ctx: DomainContext,
  personId: string,
  workDate: string,
  timezone: string,
): Promise<boolean> {
  const rows = await livePunches(ctx, personId, workDate);
  const openBreak = [...rows].reverse().find((row) => row.kind === 'break_start');
  if (!openBreak) return false;
  const end = new Date(openBreak.punchedAt.getTime() + 30 * 60_000);
  await editPunch(ctx, {
    personId,
    workDate,
    action: 'add',
    kind: 'break_end',
    time: hhmm(end, timezone),
    reasonCode: 'missed_break',
    reason: 'Forgot to end the meal break. The lead confirmed a 30 minute meal.',
  });
  return true;
}

/** Checks the punch that came in out of order from the offline tablet: same time, saved with a reason. */
async function checkOutOfOrder(
  ctx: DomainContext,
  personId: string,
  workDate: string,
  timezone: string,
): Promise<boolean> {
  const rows = await livePunches(ctx, personId, workDate);
  const late = rows.find((row) => row.flags.includes('sequence'));
  if (!late) return false;
  await editPunch(ctx, {
    personId,
    workDate,
    action: 'change',
    punchId: late.id,
    time: hhmm(late.punchedAt, timezone),
    reasonCode: 'other',
    reason: 'Checked with the lead. The tablet was offline and sent this punch late. The time is right.',
  });
  return true;
}

/** The people of a site with a clock in on a day and no fix yet, by number (never a supervisor's own card). */
async function clockInsOn(ctx: DomainContext, site: SiteRow, workDate: string) {
  const rows = await db
    .select({
      personId: punches.personId,
      punchId: punches.id,
      punchedAt: punches.punchedAt,
      areaId: punches.areaId,
      number: people.number,
    })
    .from(punches)
    .innerJoin(people, and(eq(people.orgId, punches.orgId), eq(people.id, punches.personId)))
    .where(
      and(
        eq(punches.orgId, ctx.orgId),
        eq(punches.siteId, site.id),
        eq(punches.workDate, workDate),
        eq(punches.kind, 'in'),
        isNull(punches.supersededAt),
        isNull(people.userId),
        isNull(people.deletedAt),
      ),
    )
    .orderBy(asc(people.number));
  const open: typeof rows = [];
  for (const row of rows) if (!(await wasFixed(ctx, row.personId, workDate))) open.push(row);
  return open;
}

/** The slow tablet: the first clock in of a day moves back to the quarter hour the lead saw. */
async function fixSlowTablet(ctx: DomainContext, site: SiteRow, workDate: string): Promise<boolean> {
  const [first] = await clockInsOn(ctx, site, workDate);
  if (!first) return false;
  const clock = wallClock(first.punchedAt, site.timezone);
  const minutes = clock.hour * 60 + clock.minute;
  const quarter = Math.floor(minutes / 15) * 15;
  const target = quarter === minutes ? minutes - 5 : quarter;
  await editPunch(ctx, {
    personId: first.personId,
    workDate,
    action: 'change',
    punchId: first.punchId,
    time: `${pad(Math.floor(target / 60))}:${pad(target % 60)}`,
    reasonCode: 'wrong_time',
    reason: 'The tablet at the door was slow to wake up. The lead saw the start and confirmed the time.',
  });
  return true;
}

/** The early truck: a clock in on the line moves to Receiving, where the person really started. */
async function fixWrongArea(ctx: DomainContext, site: SiteRow, workDate: string): Promise<boolean> {
  const [receiving] = await db
    .select({ id: areas.id })
    .from(areas)
    .where(
      and(
        eq(areas.orgId, ctx.orgId),
        eq(areas.siteId, site.id),
        eq(areas.name, 'Receiving'),
        isNull(areas.deletedAt),
      ),
    );
  if (!receiving) return false;
  const candidate = (await clockInsOn(ctx, site, workDate)).find((row) => row.areaId !== receiving.id);
  if (!candidate) return false;
  await editPunch(ctx, {
    personId: candidate.personId,
    workDate,
    action: 'change',
    punchId: candidate.punchId,
    areaId: receiving.id,
    reasonCode: 'wrong_job',
    reason: 'Started on Receiving to unload the early truck, not on the line. The lead moved them there.',
  });
  return true;
}

/** Every fix made on a site's week so far. */
async function editsInWeek(ctx: DomainContext, siteId: string, weekStart: string): Promise<number> {
  const rows = await db
    .select({ id: punchEdits.id })
    .from(punchEdits)
    .where(
      and(
        eq(punchEdits.orgId, ctx.orgId),
        eq(punchEdits.siteId, siteId),
        eq(punchEdits.weekStart, weekStart),
      ),
    );
  return rows.length;
}

/** Fixes what blocks a week, except a forgotten clock out (that is the supervisor's fix on Time). */
async function fixBlockers(ctx: DomainContext, site: SiteRow, weekStart: string): Promise<void> {
  const days = await siteWeekDays(db, ctx.orgId, site.id, weekStart);
  for (const day of days) {
    if (day.exceptions.includes('missing_out') || (await wasFixed(ctx, day.personId, day.workDate))) continue;
    if (day.exceptions.includes('missing_break_end'))
      await addBreakEnd(ctx, day.personId, day.workDate, site.timezone);
    else if (day.exceptions.includes('sequence'))
      await checkOutOfOrder(ctx, day.personId, day.workDate, site.timezone);
  }
}

/** How many punch edits with reasons the kitstak story has (SPEC 10). */
const STORY_EDITS = 4;

export const seedPhase4 = scoped(async function seedPhase4(ctx: DomainContext): Promise<Phase4Summary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const siteRows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), eq(sites.isSample, false)))
    .orderBy(asc(sites.code));
  const ks2 = siteRows.find((site) => site.code.toUpperCase() === 'KS2');
  const mlt1 = siteRows.find((site) => site.code.toUpperCase() === 'MLT1');
  const story = [ks2, mlt1].filter((site): site is SiteRow => Boolean(site));
  const weekOf = (site: SiteRow) => addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), -7);
  const openWeek = async (site: SiteRow) =>
    (await approvalRow(db, ctx.orgId, site.id, weekOf(site)))?.status !== 'approved';
  const countEdits = async () => {
    let total = 0;
    for (const site of story) total += await editsInWeek(ctx, site.id, weekOf(site));
    return total;
  };
  const before = await countEdits();

  // 1. Whatever blocks last week (the meal break that never ended, a punch out of order), when Phase 3 put it there.
  for (const site of story) if (await openWeek(site)) await fixBlockers(ctx, site, weekOf(site));
  // 2. The rest of the four story fixes, in this order, until there are four.
  const candidates: readonly (readonly [SiteRow | undefined, (site: SiteRow) => Promise<boolean>])[] = [
    [ks2, (site) => fixSlowTablet(ctx, site, addDays(weekOf(site), 2))],
    [mlt1, (site) => fixWrongArea(ctx, site, addDays(weekOf(site), 1))],
    [ks2, (site) => fixWrongArea(ctx, site, addDays(weekOf(site), 4))],
    [mlt1, (site) => fixSlowTablet(ctx, site, addDays(weekOf(site), 4))],
  ];
  for (const [site, fix] of candidates) {
    if ((await countEdits()) >= STORY_EDITS) break;
    if (site && (await openWeek(site))) await fix(site);
  }

  let exports = 0;
  const approved: string[] = [];
  const waiting: string[] = [];
  for (const site of story) {
    const code = site.code.toUpperCase();
    const lastWeek = weekOf(site);
    if (site === mlt1) {
      // Kept waiting on purpose: the forgotten clock out of last Wednesday is the supervisor's fix (flow 7).
      if (await openWeek(site)) {
        waiting.push(`${code} ${lastWeek}`);
        continue;
      }
    } else if (await openWeek(site)) {
      const after = await siteWeekDays(db, ctx.orgId, site.id, lastWeek);
      if (after.length === 0) continue;
      if (after.some((entry) => entry.exceptions.some(isBlocking))) {
        waiting.push(`${code} ${lastWeek}`);
        continue;
      }
      await approveWeek(ctx, {
        siteId: site.id,
        weekStart: lastWeek,
        accepted: after
          .filter((entry) => entry.exceptions.length > 0)
          .map((entry) => ({ personId: entry.personId, workDate: entry.workDate })),
      });
    }
    approved.push(`${code} ${lastWeek}`);
    const sent = await db
      .select({ id: payrollExports.id, weeks: payrollExports.weeks })
      .from(payrollExports)
      .where(eq(payrollExports.orgId, ctx.orgId));
    if (
      !sent.some((row) => row.weeks.some((week) => week.siteId === site.id && week.weekStart === lastWeek))
    ) {
      await createPayrollExport(ctx, {
        weeks: [{ siteId: site.id, weekStart: lastWeek }],
        layout: 'generic_week',
      });
      exports += 1;
    }
  }
  return { edits: (await countEdits()) - before, approved, waiting, exports };
});
