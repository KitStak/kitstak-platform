/**
 * Home (docs/crew/SPEC.md 6.1 `/`): per site, on site now, scheduled and not here yet, this week's
 * worked hours against scheduled hours, and the time cards that need a fix, worst first, plus the
 * setup checklist until it is done. Leads see their crew only (the today board already scopes).
 * Weeks waiting for approval came with Phase 4, time off and attendance with Phase 5, cards ending within 30 days
 * with Phase 6; the labor plan gap for the next 3 days with Phase 7.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { crewForAction } from '@kitstak/crew-bridge';
import { crewSetupSignals } from '@/server/integrations/setup';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { publishedAssignments, publishedShifts, sites, timeDays } from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import { paidMinutes } from '@/lib/schedule';
import { setupChecklist, type SetupStepState } from '@/lib/setup-steps';
import { weekStartOf } from '@/lib/time/zone';
import { crewAccessFor, type CrewAccess } from './access';
import type { DomainContext } from './_shared';
import { readNeedsFix, readTodayBoard, type NeedsFixRow, type TodaySite } from './today-board';
import { readWeeksToApprove } from './approvals';
import { readAttendance } from './attendance';
import { countTimeOffWaiting } from './time-off-reads';
import { countCertsEnding } from './skills-reads';
import { readHomePlan, type HomePlanDay } from './plan';
import { seesSiteHours } from '@/lib/home-access';

/** "Hours this week" of one site: worked against scheduled. */
export interface HomeSiteHours {
  readonly workedMinutes: number;
  readonly scheduledMinutes: number;
  /** Scheduled minutes from the start of the week to today, so the bar compares like with like. */
  readonly scheduledSoFarMinutes: number;
}

export interface HomeSite {
  readonly board: TodaySite;
  readonly weekStart: string;
  /** The reader gets this site's time cards (`seesSiteHours`), so its hours were read (DYN-14). */
  readonly seesHours: boolean;
  /** Null for a reader without the site's time cards: the hours are not read at all. */
  readonly hours: HomeSiteHours | null;
}

export interface HomeDto {
  readonly sites: readonly HomeSite[];
  readonly needsFix: {
    readonly total: number;
    readonly blocking: number;
    readonly rows: readonly NeedsFixRow[];
  };
  readonly steps: readonly SetupStepState[];
  readonly setupDone: boolean;
  readonly isLead: boolean;
  /** Viewers get no time cards (SPEC 3.2), so Home leaves out Needs a fix for them. */
  readonly seesTimeCards: boolean;
  /** Ended weeks with hours that are not approved yet, newest first (supervisors and up). */
  readonly weeksToApprove: Awaited<ReturnType<typeof readWeeksToApprove>>;
  /** Time off waiting for a decision in the reader's sites (supervisors and up). */
  readonly timeOffWaiting: Awaited<ReturnType<typeof countTimeOffWaiting>>;
  /** Unexcused attendance events of the last 14 days (supervisors and up), or null for readers who do not see attendance. */
  readonly attendanceWeek: {
    readonly late: number;
    readonly earlyOut: number;
    readonly noShow: number;
    readonly calledOut: number;
  } | null;
  /** Cards ending in the next 30 days or already ended (readers who manage skills), or null. */
  readonly certsEnding: Awaited<ReturnType<typeof countCertsEnding>>;
  /** Days of the next 3 that are people short or extra ("Tuesday: 3 people short"), or null for readers without the plan. */
  readonly planGaps: readonly HomePlanDay[] | null;
}

/** One site's worked and scheduled minutes for the week. Only called for a reader with its time cards. */
async function siteHours(
  ctx: DomainContext,
  access: CrewAccess,
  board: TodaySite,
  weekStart: string,
): Promise<HomeSiteHours> {
  const end = addDays(weekStart, 7);
  const visibleIds = new Set(
    board.areas.flatMap((area) =>
      [...area.here, ...area.notHere, ...area.done].map((person) => person.personId),
    ),
  );
  const [days, shifts] = await Promise.all([
    db
      .select({ personId: timeDays.personId, worked: timeDays.workedMinutes })
      .from(timeDays)
      .where(
        and(
          eq(timeDays.orgId, ctx.orgId),
          eq(timeDays.siteId, board.siteId),
          gte(timeDays.workDate, weekStart),
          lt(timeDays.workDate, end),
        ),
      ),
    db
      .select({
        personId: publishedAssignments.personId,
        workDate: publishedShifts.workDate,
        startAt: publishedShifts.startAt,
        endAt: publishedShifts.endAt,
        unpaid: publishedShifts.unpaidBreakMinutes,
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
          eq(publishedAssignments.orgId, ctx.orgId),
          eq(publishedShifts.siteId, board.siteId),
          eq(publishedShifts.status, 'active'),
          gte(publishedShifts.workDate, weekStart),
          lt(publishedShifts.workDate, end),
        ),
      ),
  ]);
  const lead = access.role === 'lead';
  const keep = (personId: string) => !lead || visibleIds.has(personId);
  return {
    workedMinutes: days.filter((row) => keep(row.personId)).reduce((sum, row) => sum + row.worked, 0),
    scheduledMinutes: shifts
      .filter((row) => keep(row.personId))
      .reduce((sum, row) => sum + paidMinutes(row.startAt, row.endAt, row.unpaid), 0),
    scheduledSoFarMinutes: shifts
      .filter((row) => keep(row.personId) && row.workDate <= board.today)
      .reduce((sum, row) => sum + paidMinutes(row.startAt, row.endAt, row.unpaid), 0),
  };
}

export const readHome = scoped(async function readHome(ctx: DomainContext): Promise<HomeDto> {
  const access = await crewAccessFor(ctx);
  const [boards, needsFix, signals, weeksToApprove, timeOffWaiting] = await Promise.all([
    readTodayBoard(ctx),
    readNeedsFix(ctx, { limit: 6 }),
    crewSetupSignals(ctx.orgId).catch(() => null),
    readWeeksToApprove(ctx),
    countTimeOffWaiting(ctx),
  ]);
  const attendanceWeek = crewAllows(ctx, access, 'attendance:read')
    ? await readAttendance(ctx, {})
        .then((dto) => ({
          late: dto.totals.late,
          earlyOut: dto.totals.early_out,
          noShow: dto.totals.no_call_no_show,
          calledOut: dto.totals.called_out,
        }))
        .catch(() => null)
    : null;
  const certsEnding = await countCertsEnding(ctx).catch(() => null);
  const planGaps = await readHomePlan(ctx).catch(() => null);
  const siteRows =
    boards.length > 0
      ? await db
          .select({ id: sites.id, weekStart: sites.weekStart })
          .from(sites)
          .where(
            and(
              eq(sites.orgId, ctx.orgId),
              inArray(
                sites.id,
                boards.map((board) => board.siteId),
              ),
            ),
          )
      : [];
  const out: HomeSite[] = [];
  // The same range the timesheet checks a site against (`readTimesheet`).
  const reader = crewForAction(access, 'crew:read');
  for (const board of boards) {
    const weekStartDay = siteRows.find((row) => row.id === board.siteId)?.weekStart ?? 0;
    const weekStart = weekStartOf(board.today, weekStartDay);
    // A viewer gets no time cards (SPEC 3.2), so the week's hours are not read for them (DYN-14).
    const seesHours = seesSiteHours(ctx, reader, board.siteId);
    out.push({
      board,
      weekStart,
      seesHours,
      hours: seesHours ? await siteHours(ctx, access, board, weekStart) : null,
    });
  }
  const steps = setupChecklist(signals);
  return {
    sites: out,
    needsFix,
    steps,
    setupDone: steps.every((step) => step.done || step.key === 'crew_approve' || step.key === 'crew_connect'),
    isLead: access.role === 'lead',
    seesTimeCards: access.role !== 'viewer',
    weeksToApprove,
    timeOffWaiting,
    attendanceWeek,
    certsEnding,
    planGaps,
  };
});
