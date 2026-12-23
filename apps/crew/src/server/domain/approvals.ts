/**
 * Timesheets and the week lock (docs/crew/SPEC.md 4.6 and 6.1 `/time`). One site, one week: a row
 * per person with daily hours, regular, overtime and double time, and the "Needs a fix" chips.
 * Approving needs `hours:approve` for the site, a week that has ended, no blocking exception on any
 * time card of the site and week, and every warning ticked "OK as is". It stamps who and when, the
 * hours hash and the warnings accepted, and freezes the overtime split; from then on a trigger
 * refuses every punch and edit of that site and week (KC005). Reopen needs `week:reopen` and a reason,
 * is logged, and says when the week was already sent to payroll.
 *
 * Sight (3.2): owner, admin and payroll every site; supervisors their sites; a lead their crew, read
 * only; viewers no time cards. No pay field is ever here.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { vendors } from '@kitstak/db/schema';
import { crewAtSite, crewForAction, seesSite } from '@kitstak/crew-bridge';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  laborClasses,
  payrollExports,
  people,
  sites,
  weekApprovals,
  type AcceptedWarning,
} from '@/server/db/schema';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { addDays, formatDate, isRealDate } from '@/lib/dates';
import { EXCEPTION_LABELS, isBlocking, type TimeException } from '@/lib/time/card';
import { dayHours, hours100Text, sumDayHours100 } from '@/lib/time/hours';
import { weekDates, weekStartOf } from '@/lib/time/zone';
import { logActivity } from './activity';
import { crewAccessFor, requireCrew, type CrewAccess } from './access';
import { inTx, isUuid, todayInZone, type DomainContext } from './_shared';
import { clockStatuses } from './kiosk-public';
import { addNotices, noticeSubject } from './notices';
import { personName } from './schedule-dto';
import { publishWeekApproved } from './week-events';
import { ensureTimeOffTypes, paidTypeCodes } from './time-off-core';
import {
  approvalRow,
  hoursHash,
  nameOr,
  siteWeekDays,
  userNames,
  type SiteWeekDay,
  type WeekApprovalRecord,
} from './week-hours';

export type WeekState = 'open' | 'not_over' | 'blocked' | 'ready' | 'approved' | 'empty';

export interface SheetDayCell {
  readonly date: string;
  readonly minutes: number;
  readonly hours100: number;
  /** Paid time off hours inside `hours100`. */
  readonly timeOff100: number;
  /** Time off of any kind that day (a lead sees "Out" with no type). */
  readonly timeOffLabel: string | null;
  readonly exceptions: readonly {
    readonly code: string;
    readonly label: string;
    readonly blocking: boolean;
    readonly accepted: boolean;
  }[];
  readonly inProgress: boolean;
}

export interface SheetRow {
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly kind: string;
  readonly agency: string | null;
  readonly laborClass: string | null;
  readonly days: readonly (SheetDayCell | null)[];
  readonly regular100: number;
  readonly overtime100: number;
  readonly doubleTime100: number;
  /** Paid time off hours (SPEC 4.8); 0 for a lead, who sees time off as "Out" only. */
  readonly timeOff100: number;
  readonly total100: number;
  readonly blocking: number;
  readonly warnings: number;
}

export interface SheetIssue {
  readonly personId: string;
  readonly name: string;
  readonly workDate: string;
  readonly codes: readonly string[];
  readonly labels: readonly string[];
  readonly accepted: boolean;
}

export interface ApprovalDto {
  readonly status: 'approved' | 'reopened';
  readonly approvedBy: string;
  readonly approvedAt: string;
  readonly approveCount: number;
  readonly reopenedBy: string | null;
  readonly reopenedAt: string | null;
  readonly reopenReason: string | null;
  readonly changedSinceApproval: boolean;
}

export interface ExportStamp {
  readonly exportId: string;
  readonly exportedAt: string;
  readonly exportedBy: string;
  readonly changedSince: boolean;
}

export interface TimesheetDto {
  readonly sites: readonly { readonly id: string; readonly name: string; readonly code: string }[];
  readonly site: {
    readonly id: string;
    readonly name: string;
    readonly code: string;
    readonly timezone: string;
  } | null;
  readonly weekStart: string;
  readonly weekDates: readonly string[];
  readonly today: string;
  readonly state: WeekState;
  readonly rows: readonly SheetRow[];
  readonly hiddenByFilter: number;
  readonly totals: {
    readonly regular100: number;
    readonly overtime100: number;
    readonly doubleTime100: number;
    readonly timeOff100: number;
    readonly total100: number;
    readonly perDay: readonly number[];
    readonly people: number;
  };
  readonly blockers: readonly SheetIssue[];
  readonly warnings: readonly SheetIssue[];
  readonly approval: ApprovalDto | null;
  readonly lastExport: ExportStamp | null;
  readonly hoursHash: string;
  readonly agencies: readonly { readonly id: string; readonly name: string }[];
  readonly can: {
    readonly approve: boolean;
    readonly reopen: boolean;
    readonly fix: boolean;
    readonly export: boolean;
  };
  readonly readOnly: boolean;
}

export interface SheetFilters {
  readonly siteId?: string | null;
  readonly week?: string | null;
  readonly only?: 'fixes' | 'temps' | null;
  readonly agencyId?: string | null;
}

/** Sites the reader may open on the timesheet. */
async function sheetSites(ctx: DomainContext, access: CrewAccess) {
  const rows = await db
    .select({
      id: sites.id,
      name: sites.name,
      code: sites.code,
      timezone: sites.timezone,
      weekStart: sites.weekStart,
      isDefault: sites.isDefault,
    })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(asc(sites.name));
  return rows
    .filter((site) => seesSite(access, site.id))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}

function approvalDto(
  row: WeekApprovalRecord | null,
  names: ReadonlyMap<string, string>,
  hash: string,
): ApprovalDto | null {
  if (!row) return null;
  return {
    status: row.status as 'approved' | 'reopened',
    approvedBy: nameOr(names, row.approvedBy),
    approvedAt: row.approvedAt.toISOString(),
    approveCount: row.approveCount,
    reopenedBy: row.reopenedBy ? nameOr(names, row.reopenedBy) : null,
    reopenedAt: row.reopenedAt?.toISOString() ?? null,
    reopenReason: row.reopenReason,
    changedSinceApproval: row.hoursHash !== hash,
  };
}

/** The newest export holding this site and week, and whether the week changed after it. */
export async function lastExportOf(
  orgId: string,
  siteId: string,
  weekStart: string,
  currentHash: string | null,
): Promise<ExportStamp | null> {
  const [row] = await db
    .select({
      id: payrollExports.id,
      createdAt: payrollExports.createdAt,
      createdBy: payrollExports.createdBy,
      weeks: payrollExports.weeks,
    })
    .from(payrollExports)
    .where(
      and(
        eq(payrollExports.orgId, orgId),
        sql`${payrollExports.weeks} @> ${JSON.stringify([{ siteId, weekStart }])}::jsonb`,
      ),
    )
    .orderBy(desc(payrollExports.createdAt))
    .limit(1);
  if (!row) return null;
  const names = await userNames(db, [row.createdBy]);
  const entry = row.weeks.find((week) => week.siteId === siteId && week.weekStart === weekStart);
  return {
    exportId: row.id,
    exportedAt: row.createdAt.toISOString(),
    exportedBy: nameOr(names, row.createdBy),
    changedSince: Boolean(entry && currentHash && entry.hoursHash !== currentHash),
  };
}

const acceptedKey = (personId: string, workDate: string) => `${personId}|${workDate}`;

/** The week a timesheet opens on when none is asked for: last week until it is approved, then this week. */
async function defaultWeek(
  orgId: string,
  siteId: string,
  today: string,
  weekStartDay: number,
): Promise<string> {
  const thisWeek = weekStartOf(today, weekStartDay);
  const lastWeek = addDays(thisWeek, -7);
  const row = await approvalRow(db, orgId, siteId, lastWeek);
  if (row?.status === 'approved') return thisWeek;
  const days = await siteWeekDays(db, orgId, siteId, lastWeek);
  return days.length > 0 ? lastWeek : thisWeek;
}

export const readTimesheet = scoped(async function readTimesheet(
  ctx: DomainContext,
  filters: SheetFilters = {},
): Promise<TimesheetDto> {
  const reader = await requireCrew(ctx, 'crew:read');
  const siteList = (await sheetSites(ctx, reader)).filter((site) => {
    const atSite = crewAtSite(reader, site.id);
    return (
      atSite.role === 'lead' ||
      crewAllows(ctx, atSite, 'hours:approve') ||
      crewAllows(ctx, atSite, 'punch:edit')
    );
  });
  if (!siteList.length && reader.role !== 'lead')
    throw forbidden(
      'Your Crew role does not show time cards. Ask an admin of your workspace if you need them.',
    );
  const chosen =
    (filters.siteId && siteList.find((site) => site.id === filters.siteId)) || siteList[0] || null;
  const access = chosen ? crewAtSite(reader, chosen.id) : reader;
  const agencies = await db
    .select({ id: vendors.id, name: vendors.name })
    .from(vendors)
    .where(and(eq(vendors.orgId, ctx.orgId), sql`'temp_agency' = any(${vendors.kinds})`))
    .orderBy(asc(vendors.name));
  const can = {
    approve: crewAllows(ctx, access, 'hours:approve') && Boolean(chosen && seesSite(access, chosen.id)),
    reopen: crewAllows(ctx, access, 'week:reopen'),
    fix: crewAllows(ctx, access, 'punch:edit') && Boolean(chosen && seesSite(access, chosen.id)),
    export: crewAllows(ctx, access, 'export:payroll'),
  };
  if (!chosen) {
    const today = todayInZone('UTC');
    const weekStart = weekStartOf(today, 0);
    return {
      sites: [],
      site: null,
      weekStart,
      weekDates: weekDates(weekStart),
      today,
      state: 'empty',
      rows: [],
      hiddenByFilter: 0,
      totals: {
        regular100: 0,
        overtime100: 0,
        doubleTime100: 0,
        timeOff100: 0,
        total100: 0,
        perDay: [0, 0, 0, 0, 0, 0, 0],
        people: 0,
      },
      blockers: [],
      warnings: [],
      approval: null,
      lastExport: null,
      hoursHash: '',
      agencies,
      can,
      readOnly: true,
    };
  }
  const today = todayInZone(chosen.timezone);
  const weekStart =
    filters.week && isRealDate(filters.week)
      ? weekStartOf(filters.week, chosen.weekStart)
      : await defaultWeek(ctx.orgId, chosen.id, today, chosen.weekStart);
  const dates = weekDates(weekStart);
  const days = await siteWeekDays(db, ctx.orgId, chosen.id, weekStart);
  const paid = access.role === 'lead' ? [] : await paidTypeCodes(db, ctx.orgId);
  const offName = new Map((await ensureTimeOffTypes(db, ctx.orgId)).map((type) => [type.code, type.name]));
  const offLabel = (day: SiteWeekDay): string | null => {
    const codes = Object.keys(day.timeOffMinutes).filter((code) => (day.timeOffMinutes[code] ?? 0) > 0);
    if (codes.length === 0) return null;
    return access.role === 'lead' ? 'Out' : codes.map((code) => offName.get(code) ?? code).join(', ');
  };
  const personIds = [...new Set(days.map((day) => day.personId))];
  const personRows =
    personIds.length > 0
      ? await db
          .select({
            id: people.id,
            number: people.number,
            firstName: people.firstName,
            lastName: people.lastName,
            preferredName: people.preferredName,
            kind: people.kind,
            agencyVendorId: people.agencyVendorId,
            laborClassId: people.laborClassId,
            leadPersonId: people.leadPersonId,
          })
          .from(people)
          .where(and(eq(people.orgId, ctx.orgId), inArray(people.id, personIds)))
      : [];
  const classRows = await db
    .select({ id: laborClasses.id, name: laborClasses.name })
    .from(laborClasses)
    .where(eq(laborClasses.orgId, ctx.orgId));
  const className = new Map(classRows.map((row) => [row.id, row.name]));
  const agencyName = new Map(agencies.map((row) => [row.id, row.name]));
  const visible = personRows.filter(
    (person) =>
      access.role !== 'lead' ||
      (access.linkedPersonId !== null &&
        (person.leadPersonId === access.linkedPersonId || person.id === access.linkedPersonId)),
  );
  const approval = await approvalRow(db, ctx.orgId, chosen.id, weekStart);
  const approved = approval?.status === 'approved';
  const accepted = new Set(
    (approval?.accepted ?? []).map((entry) => acceptedKey(entry.personId, entry.workDate)),
  );
  // A shift still going is not a missing clock out (the Home rule).
  const openCandidates = days
    .filter((day) => day.exceptions.includes('missing_out') || day.exceptions.includes('missing_break_end'))
    .map((day) => day.personId);
  const open =
    !approved && openCandidates.length > 0
      ? await clockStatuses(db, ctx.orgId, [...new Set(openCandidates)], new Date())
      : new Map();
  const stillGoing = (day: SiteWeekDay) => {
    const status = open.get(day.personId) as { state: string; workDate: string | null } | undefined;
    return Boolean(status && status.state !== 'off' && status.workDate === day.workDate);
  };
  const liveCodes = (day: SiteWeekDay) =>
    stillGoing(day)
      ? day.exceptions.filter((code) => code !== 'missing_out' && code !== 'missing_break_end')
      : day.exceptions;

  const blockers: SheetIssue[] = [];
  const warnings: SheetIssue[] = [];
  const rowsOut: SheetRow[] = [];
  for (const person of visible) {
    const mine = days.filter((day) => day.personId === person.id);
    const name = personName(person);
    let blocking = 0;
    let warningCount = 0;
    const cells = dates.map((date): SheetDayCell | null => {
      const day = mine.find((entry) => entry.workDate === date);
      if (!day) return null;
      const codes = liveCodes(day);
      const isAccepted = accepted.has(acceptedKey(person.id, date));
      const block = codes.filter(isBlocking);
      const warn = codes.filter((code) => !isBlocking(code));
      if (block.length > 0) {
        blocking += 1;
        blockers.push({
          personId: person.id,
          name,
          workDate: date,
          codes: block,
          labels: block.map((code) => EXCEPTION_LABELS[code as TimeException] ?? code),
          accepted: false,
        });
      }
      if (warn.length > 0) {
        warningCount += 1;
        warnings.push({
          personId: person.id,
          name,
          workDate: date,
          codes: warn,
          labels: warn.map((code) => EXCEPTION_LABELS[code as TimeException] ?? code),
          accepted: isAccepted,
        });
      }
      return {
        date,
        minutes: day.workedMinutes,
        hours100: dayHours(day, paid).total,
        timeOff100: Object.values(dayHours(day, paid).timeOff).reduce((sum, value) => sum + value, 0),
        timeOffLabel: offLabel(day),
        exceptions: codes.map((code) => ({
          code,
          label: EXCEPTION_LABELS[code as TimeException] ?? code,
          blocking: isBlocking(code),
          accepted: !isBlocking(code) && isAccepted,
        })),
        inProgress: stillGoing(day),
      };
    });
    rowsOut.push({
      personId: person.id,
      name,
      number: person.number,
      kind: person.kind,
      agency: person.agencyVendorId ? (agencyName.get(person.agencyVendorId) ?? null) : null,
      laborClass: person.laborClassId ? (className.get(person.laborClassId) ?? null) : null,
      days: cells,
      regular100: sumDayHours100(mine.map((day) => day.regularMinutes)),
      overtime100: sumDayHours100(mine.map((day) => day.otMinutes)),
      doubleTime100: sumDayHours100(mine.map((day) => day.dtMinutes)),
      timeOff100: mine.reduce(
        (sum, day) => sum + Object.values(dayHours(day, paid).timeOff).reduce((acc, value) => acc + value, 0),
        0,
      ),
      total100: mine.reduce((sum, day) => sum + dayHours(day, paid).total, 0),
      blocking,
      warnings: warningCount,
    });
  }
  rowsOut.sort((a, b) => b.blocking - a.blocking || a.name.localeCompare(b.name));
  const filtered = rowsOut.filter((row) => {
    if (filters.only === 'fixes' && row.blocking + row.warnings === 0) return false;
    if (filters.only === 'temps' && row.kind !== 'temp') return false;
    if (filters.agencyId && isUuid(filters.agencyId) && agencyName.get(filters.agencyId) !== row.agency)
      return false;
    return true;
  });
  const hash = hoursHash(days);
  const weekOver = today > addDays(weekStart, 6);
  const state: WeekState = approved
    ? 'approved'
    : days.length === 0
      ? 'empty'
      : !weekOver
        ? 'not_over'
        : blockers.length > 0
          ? 'blocked'
          : 'ready';
  const names = await userNames(db, [approval?.approvedBy, approval?.reopenedBy]);
  return {
    sites: siteList.map((site) => ({ id: site.id, name: site.name, code: site.code })),
    site: { id: chosen.id, name: chosen.name, code: chosen.code, timezone: chosen.timezone },
    weekStart,
    weekDates: dates,
    today,
    state,
    rows: filtered,
    hiddenByFilter: rowsOut.length - filtered.length,
    totals: {
      regular100: filtered.reduce((sum, row) => sum + row.regular100, 0),
      overtime100: filtered.reduce((sum, row) => sum + row.overtime100, 0),
      doubleTime100: filtered.reduce((sum, row) => sum + row.doubleTime100, 0),
      timeOff100: filtered.reduce((sum, row) => sum + row.timeOff100, 0),
      total100: filtered.reduce((sum, row) => sum + row.total100, 0),
      perDay: dates.map((_, index) =>
        filtered.reduce((sum, row) => sum + (row.days[index]?.hours100 ?? 0), 0),
      ),
      people: filtered.length,
    },
    blockers: blockers.sort((a, b) => a.workDate.localeCompare(b.workDate) || a.name.localeCompare(b.name)),
    warnings: warnings.sort((a, b) => a.workDate.localeCompare(b.workDate) || a.name.localeCompare(b.name)),
    approval: approvalDto(approval, names, hash),
    lastExport: can.export
      ? await lastExportOf(ctx.orgId, chosen.id, weekStart, approved ? approval!.hoursHash : null)
      : null,
    hoursHash: hash,
    agencies,
    can,
    readOnly: access.role === 'lead',
  };
});

export interface ApproveInput {
  readonly siteId: string;
  readonly weekStart: string;
  /** Warnings ticked "OK as is", per person and day. */
  readonly accepted: readonly { readonly personId: string; readonly workDate: string }[];
  /** The hash the approver saw: hours that changed since then must be looked at again. */
  readonly hoursHash?: string | null;
}

export interface ApproveResult {
  readonly approvalId: string;
  readonly people: number;
  readonly hours100: number;
  readonly approveCount: number;
}

async function loadSiteFor(ctx: DomainContext, siteId: string) {
  if (!isUuid(siteId)) throw notFound('That site');
  const [site] = await db
    .select({ id: sites.id, name: sites.name, timezone: sites.timezone, weekStart: sites.weekStart })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, siteId), isNull(sites.deletedAt)));
  if (!site) throw notFound('That site');
  return site;
}

export const approveWeek = scoped(async function approveWeek(
  ctx: DomainContext,
  input: ApproveInput,
): Promise<ApproveResult> {
  const access = await requireCrew(ctx, 'hours:approve');
  const site = await loadSiteFor(ctx, input.siteId);
  if (!seesSite(access, site.id)) throw forbidden('You can approve weeks only for your own sites.');
  if (!isRealDate(input.weekStart) || weekStartOf(input.weekStart, site.weekStart) !== input.weekStart)
    throw invalid('Pick a week to approve.');
  const today = todayInZone(site.timezone);
  const weekEnd = addDays(input.weekStart, 6);
  if (today <= weekEnd)
    throw invalid(
      `This week is not over yet. You can approve it on ${formatDate(addDays(weekEnd, 1))}, so nobody gets locked out of the time clock.`,
    );
  return inTx(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-week:${site.id}:${input.weekStart}`}))`,
    );
    const existing = await approvalRow(tx, ctx.orgId, site.id, input.weekStart);
    if (existing?.status === 'approved') throw conflict('This week is already approved.');
    const days = await siteWeekDays(tx, ctx.orgId, site.id, input.weekStart);
    if (days.length === 0)
      throw invalid(`Nobody has hours at ${site.name} that week, so there is nothing to approve.`);
    const hash = hoursHash(days);
    if (input.hoursHash && input.hoursHash !== hash)
      throw conflict('Hours changed since you opened this page. Look at the week again, then approve.');
    const blocking = days.filter((day) => day.exceptions.some(isBlocking));
    if (blocking.length > 0)
      throw invalid(
        blocking.length === 1
          ? 'One time card still needs a fix. Fix it first, then approve.'
          : `${blocking.length} time cards still need a fix. Fix them first, then approve.`,
      );
    const ticked = new Set(input.accepted.map((entry) => acceptedKey(entry.personId, entry.workDate)));
    const warned = days.filter((day) => day.exceptions.length > 0);
    const missing = warned.filter((day) => !ticked.has(acceptedKey(day.personId, day.workDate)));
    if (missing.length > 0)
      throw invalid(
        missing.length === 1
          ? 'One warning is not ticked. Tick "OK as is" or fix it first.'
          : `${missing.length} warnings are not ticked. Tick "OK as is" for each, or fix them first.`,
      );
    const accepted: AcceptedWarning[] = warned.map((day) => ({
      personId: day.personId,
      workDate: day.workDate,
      codes: [...day.exceptions],
    }));
    const minutes = days.reduce((sum, day) => sum + day.workedMinutes, 0);
    const peopleCount = new Set(days.map((day) => day.personId)).size;
    const paid = await paidTypeCodes(tx, ctx.orgId);
    const hours100 = days.reduce((sum, day) => sum + dayHours(day, paid).total, 0);
    const now = new Date();
    const values = {
      status: 'approved',
      approvedBy: ctx.userId,
      approvedAt: now,
      accepted,
      hoursHash: hash,
      approvedMinutes: minutes,
      people: peopleCount,
      updatedAt: now,
    };
    const [row] = existing
      ? await tx
          .update(weekApprovals)
          .set({
            ...values,
            approveCount: sql`${weekApprovals.approveCount} + 1`,
            version: sql`${weekApprovals.version} + 1`,
          })
          .where(and(eq(weekApprovals.orgId, ctx.orgId), eq(weekApprovals.id, existing.id)))
          .returning()
      : await tx
          .insert(weekApprovals)
          .values({ orgId: ctx.orgId, siteId: site.id, weekStart: input.weekStart, ...values })
          .returning();
    await logActivity(tx, ctx, {
      verb: 'week.approved',
      entityType: 'week_approval',
      entityId: row!.id,
      after: {
        siteId: site.id,
        weekStart: input.weekStart,
        people: peopleCount,
        minutes,
        hours: hours100Text(hours100),
        accepted: accepted.length,
        hoursHash: hash,
        approveCount: row!.approveCount,
      },
    });
    // Tell payroll the week is ready for the file.
    if (ctx.actorKind === 'user') {
      const payroll = await tx.execute(
        sql`SELECT user_id FROM crew.member_roles WHERE org_id = ${ctx.orgId} AND role = 'payroll' AND user_id <> ${ctx.userId}`,
      );
      const ids = (payroll.rows as { user_id: string }[]).map((entry) => entry.user_id);
      await addNotices(
        tx,
        ctx.orgId,
        ids.map((userId) => ({
          userId,
          kind: 'week_approved' as const,
          params: {
            siteName: site.name,
            weekStart: input.weekStart,
            name: ctx.userName,
            hours: hours100Text(hours100),
            people: peopleCount,
          },
          url: '/time/export',
          subject: noticeSubject('week', site.id, input.weekStart),
        })),
      );
    }
    // The versioned event for the other apps (EVT-06), last in this transaction.
    await publishWeekApproved(tx, ctx, {
      siteId: site.id,
      weekStart: input.weekStart,
      version: row!.version,
      days,
    });
    return { approvalId: row!.id, people: peopleCount, hours100, approveCount: row!.approveCount };
  });
});

export interface ReopenResult {
  readonly exportedOn: string | null;
  readonly message: string;
}

export const reopenWeek = scoped(async function reopenWeek(
  ctx: DomainContext,
  input: { readonly siteId: string; readonly weekStart: string; readonly reason: string },
): Promise<ReopenResult> {
  const access = await requireCrew(ctx, 'week:reopen');
  if (!seesSite(access, input.siteId)) throw forbidden('You can reopen weeks only for your own sites.');
  const site = await loadSiteFor(ctx, input.siteId);
  const reason = input.reason.trim();
  if (reason.length < 3)
    throw invalid('Say why you are reopening this week.', { reason: 'Type a reason of at least 3 letters.' });
  return inTx(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-week:${site.id}:${input.weekStart}`}))`,
    );
    const existing = await approvalRow(tx, ctx.orgId, site.id, input.weekStart);
    if (!existing || existing.status !== 'approved')
      throw conflict('This week is not approved, so there is nothing to reopen.');
    const exported = await lastExportOf(ctx.orgId, site.id, input.weekStart, null);
    const now = new Date();
    await tx
      .update(weekApprovals)
      .set({
        status: 'reopened',
        reopenedBy: ctx.userId,
        reopenedAt: now,
        reopenReason: reason.slice(0, 500),
        version: sql`${weekApprovals.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(weekApprovals.orgId, ctx.orgId), eq(weekApprovals.id, existing.id)));
    const exportedOn = exported ? todayInZone(site.timezone, new Date(exported.exportedAt)) : null;
    await logActivity(tx, ctx, {
      verb: 'week.reopened',
      entityType: 'week_approval',
      entityId: existing.id,
      before: {
        status: 'approved',
        approvedBy: existing.approvedBy,
        approvedAt: existing.approvedAt.toISOString(),
      },
      after: { status: 'reopened', reason, exportedOn },
    });
    if (existing.approvedBy && existing.approvedBy !== ctx.userId) {
      await addNotices(tx, ctx.orgId, [
        {
          userId: existing.approvedBy,
          kind: 'week_reopened',
          params: { siteName: site.name, weekStart: input.weekStart, name: ctx.userName, reason, exportedOn },
          url: `/time?site=${site.id}&week=${input.weekStart}`,
          subject: noticeSubject('week', site.id, input.weekStart),
        },
      ]);
    }
    return {
      exportedOn,
      message: exportedOn
        ? `This week was sent to payroll on ${formatDate(exportedOn)}. You will need a new export.`
        : 'The week is open again. Fix what you need, then approve it again.',
    };
  });
});

/** Weeks waiting for approval (ended, not approved, with hours), per site in the reader's scope. For Home. */
export const readWeeksToApprove = scoped(async function readWeeksToApprove(ctx: DomainContext): Promise<
  readonly {
    readonly siteId: string;
    readonly siteName: string;
    readonly weekStart: string;
    readonly people: number;
    readonly blocking: number;
    readonly reopened: boolean;
  }[]
> {
  const access = crewForAction(await crewAccessFor(ctx), 'hours:approve');
  if (!crewAllows(ctx, access, 'hours:approve')) return [];
  const siteList = await sheetSites(ctx, access);
  const out: {
    siteId: string;
    siteName: string;
    weekStart: string;
    people: number;
    blocking: number;
    reopened: boolean;
  }[] = [];
  for (const site of siteList) {
    const thisWeek = weekStartOf(todayInZone(site.timezone), site.weekStart);
    const result = await db.execute(sql`
      SELECT to_char(d.week_start, 'YYYY-MM-DD') AS week_start, count(DISTINCT d.person_id)::int AS people,
             count(*) FILTER (WHERE d.exceptions && ARRAY['missing_out','missing_break_end','sequence','unverified','overlap']::text[])::int AS blocking,
             bool_or(a.status = 'reopened') AS reopened
      FROM crew.time_days d
      LEFT JOIN crew.week_approvals a ON a.org_id = d.org_id AND a.site_id = d.site_id AND a.week_start = d.week_start
      WHERE d.org_id = ${ctx.orgId} AND d.site_id = ${site.id} AND d.week_start < ${thisWeek}::date AND d.week_start >= ${addDays(thisWeek, -56)}::date
        AND (a.id IS NULL OR a.status <> 'approved')
      GROUP BY d.week_start ORDER BY d.week_start DESC`);
    for (const row of result.rows as {
      week_start: string;
      people: number;
      blocking: number;
      reopened: boolean | null;
    }[]) {
      out.push({
        siteId: site.id,
        siteName: site.name,
        weekStart: row.week_start,
        people: row.people,
        blocking: row.blocking,
        reopened: Boolean(row.reopened),
      });
    }
  }
  return out;
});

/** The approval of the site week that holds a person's day (for the time card banner). */
export async function approvalForDay(
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<{ readonly status: string; readonly approvedBy: string; readonly approvedAt: string } | null> {
  const row = await approvalRow(db, orgId, siteId, weekStart);
  if (!row || row.status !== 'approved') return null;
  const names = await userNames(db, [row.approvedBy]);
  return {
    status: row.status,
    approvedBy: nameOr(names, row.approvedBy),
    approvedAt: row.approvedAt.toISOString(),
  };
}
