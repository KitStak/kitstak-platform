/**
 * Pickups, swaps and drops (docs/crew/SPEC.md 5.3, 6.1 `/schedule/requests` and `/me`).
 *
 * Who may do each:
 *   * Ask (pickup, swap, drop): a signed in user linked to a live person (self rights, any role),
 *     only for their own person, only on published shifts that have not started. A pickup is an open
 *     slot at the person's home site. A drop or swap starts from a shift the person is on.
 *   * Cancel: only the person who asked, while it is waiting.
 *   * Approve or decline: `request:decide` (supervisor and up) inside the supervisor's sites, for
 *     both shifts of a swap. Nobody decides their own request.
 * A request ends on its own (`expired`) when its shift starts. Approving runs the same checks as
 * assigning (full shift, overlap, hours, not cleared): a warning that needs a reason takes the
 * decision note as the reason. The requester gets an in app notice of the decision.
 */
import 'server-only';
import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, scheduleWeeks, shiftAssignments, shiftRequests, shifts, sites } from '@/server/db/schema';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { isReason, needsReason, type RequestKind, type RequestStatus, type ScheduleWarning } from '@/lib/schedule';
import { formatClock } from '@/lib/time/zone';
import { requireCrew, requireSelf, type CrewAccess } from './access';
import { cleanText, inTx, isUuid, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { addNotices } from './notices';
import { siteInScope } from './people';
import { personName } from './schedule-dto';
import { insertAssignment, liveAssignmentCount, lockShifts, markChanged, reasonNeeded, warningsFor, type ShiftRecord } from './schedule-core';

/** Marks waiting requests whose shift has started as ended. Safe to call on every read. */
export async function expireRequests(executor: Executor, orgId: string): Promise<number> {
  const done = await executor
    .update(shiftRequests)
    .set({ status: 'expired', updatedAt: new Date() })
    .where(and(eq(shiftRequests.orgId, orgId), eq(shiftRequests.status, 'pending'), sql`exists (select 1 from crew.shifts s where s.org_id = ${shiftRequests.orgId} and s.id in (${shiftRequests.shiftId}, ${shiftRequests.toShiftId}) and s.start_at <= now())`))
    .returning({ id: shiftRequests.id });
  return done.length;
}

/** A shift people may ask about: live, active, in a published week, not started yet. */
async function askableShift(tx: Executor, orgId: string, shiftId: string): Promise<ShiftRecord> {
  if (!isUuid(shiftId)) throw notFound('That shift');
  const [row] = await tx
    .select({ shift: shifts, status: scheduleWeeks.status })
    .from(shifts)
    .innerJoin(scheduleWeeks, and(eq(scheduleWeeks.orgId, shifts.orgId), eq(scheduleWeeks.siteId, shifts.siteId), eq(scheduleWeeks.weekStart, shifts.weekStart)))
    .where(and(eq(shifts.orgId, orgId), eq(shifts.id, shiftId), isNull(shifts.deletedAt)));
  if (!row || row.status !== 'published') throw notFound('That shift');
  if (row.shift.status !== 'active') throw conflict('This shift was cancelled.');
  if (row.shift.startAt.getTime() <= Date.now()) throw conflict('This shift has started. Ask your supervisor in person.');
  return row.shift;
}

async function isOn(executor: Executor, orgId: string, shiftId: string, personId: string): Promise<boolean> {
  const [found] = await executor.select({ id: shiftAssignments.id }).from(shiftAssignments).where(and(eq(shiftAssignments.orgId, orgId), eq(shiftAssignments.shiftId, shiftId), eq(shiftAssignments.personId, personId), isNull(shiftAssignments.deletedAt)));
  return Boolean(found);
}

async function myPerson(executor: Executor, orgId: string, personId: string) {
  const [person] = await executor.select().from(people).where(and(eq(people.orgId, orgId), eq(people.id, personId), isNull(people.deletedAt)));
  if (!person || person.status === 'ended') throw forbidden('Your login is not linked to a person in Crew yet. Ask your supervisor to link it.');
  return person;
}

async function insertRequest(tx: Executor, ctx: DomainContext, values: { kind: RequestKind; shiftId: string; fromPersonId?: string | null; toPersonId?: string | null; toShiftId?: string | null; note?: string | null }): Promise<{ readonly id: string }> {
  const [pending] = await tx
    .select({ id: shiftRequests.id })
    .from(shiftRequests)
    .where(and(eq(shiftRequests.orgId, ctx.orgId), eq(shiftRequests.kind, values.kind), eq(shiftRequests.shiftId, values.shiftId), eq(shiftRequests.status, 'pending'), values.kind === 'pickup' ? eq(shiftRequests.toPersonId, values.toPersonId!) : eq(shiftRequests.fromPersonId, values.fromPersonId!)));
  if (pending) throw conflict('You already asked about this shift. Your supervisor will decide soon.');
  const [made] = await tx
    .insert(shiftRequests)
    .values({ orgId: ctx.orgId, kind: values.kind, shiftId: values.shiftId, fromPersonId: values.fromPersonId ?? null, toPersonId: values.toPersonId ?? null, toShiftId: values.toShiftId ?? null, requestedBy: ctx.userId, note: cleanText(values.note)?.slice(0, 500) ?? null })
    .returning({ id: shiftRequests.id });
  await logActivity(tx, ctx, { verb: `request.${values.kind}`, entityType: 'shift_request', entityId: made!.id, after: { shiftId: values.shiftId, toShiftId: values.toShiftId ?? null } });
  return { id: made!.id };
}

/** Ask to pick up an open slot on a published shift at your home site. */
export const requestPickup = scoped(async function requestPickup(ctx: DomainContext, input: { readonly shiftId: string; readonly note?: string | null }): Promise<{ readonly id: string }> {
  const access = await requireSelf(ctx);
  await expireRequests(db, ctx.orgId);
  return inTx(async (tx) => {
    const person = await myPerson(tx, ctx.orgId, access.linkedPersonId);
    const shift = await askableShift(tx, ctx.orgId, input.shiftId);
    if (shift.siteId !== person.homeSiteId) throw forbidden('You can pick up open shifts at your own site only.');
    if (await isOn(tx, ctx.orgId, shift.id, person.id)) throw conflict('You are already on this shift.');
    if ((await liveAssignmentCount(tx, ctx.orgId, shift.id)) >= shift.headcount) throw conflict('This shift has no open slot now.');
    return insertRequest(tx, ctx, { kind: 'pickup', shiftId: shift.id, toPersonId: person.id, note: input.note });
  });
});

/** Ask to give back a shift you are on. */
export const requestDrop = scoped(async function requestDrop(ctx: DomainContext, input: { readonly shiftId: string; readonly note?: string | null }): Promise<{ readonly id: string }> {
  const access = await requireSelf(ctx);
  await expireRequests(db, ctx.orgId);
  return inTx(async (tx) => {
    const person = await myPerson(tx, ctx.orgId, access.linkedPersonId);
    const shift = await askableShift(tx, ctx.orgId, input.shiftId);
    if (!(await isOn(tx, ctx.orgId, shift.id, person.id))) throw conflict('You are not on this shift.');
    return insertRequest(tx, ctx, { kind: 'drop', shiftId: shift.id, fromPersonId: person.id, note: input.note });
  });
});

/** Ask to trade your shift for a coworker's shift at the same site. */
export const requestSwap = scoped(async function requestSwap(ctx: DomainContext, input: { readonly shiftId: string; readonly toShiftId: string; readonly toPersonId: string; readonly note?: string | null }): Promise<{ readonly id: string }> {
  const access = await requireSelf(ctx);
  await expireRequests(db, ctx.orgId);
  return inTx(async (tx) => {
    const person = await myPerson(tx, ctx.orgId, access.linkedPersonId);
    const mine = await askableShift(tx, ctx.orgId, input.shiftId);
    const theirs = await askableShift(tx, ctx.orgId, input.toShiftId);
    if (input.toPersonId === person.id) throw invalid('Pick a coworker to swap with.');
    if (mine.id === theirs.id) throw invalid('Pick a different shift to swap with.');
    if (mine.siteId !== theirs.siteId) throw invalid('You can swap with shifts at the same site only.');
    if (!(await isOn(tx, ctx.orgId, mine.id, person.id))) throw conflict('You are not on this shift.');
    if (!(await isOn(tx, ctx.orgId, theirs.id, input.toPersonId))) throw conflict('That coworker is not on that shift now.');
    if (await isOn(tx, ctx.orgId, theirs.id, person.id)) throw conflict('You are already on that shift.');
    if (await isOn(tx, ctx.orgId, mine.id, input.toPersonId)) throw conflict('Your coworker is already on your shift.');
    return insertRequest(tx, ctx, { kind: 'swap', shiftId: mine.id, fromPersonId: person.id, toPersonId: input.toPersonId, toShiftId: theirs.id, note: input.note });
  });
});

/** Cancels your own waiting request. */
export const cancelRequest = scoped(async function cancelRequest(ctx: DomainContext, requestId: string): Promise<void> {
  const access = await requireSelf(ctx);
  if (!isUuid(requestId)) throw notFound('That request');
  await inTx(async (tx) => {
    const [request] = await tx.select().from(shiftRequests).where(and(eq(shiftRequests.orgId, ctx.orgId), eq(shiftRequests.id, requestId))).for('update');
    const mine = request && (request.kind === 'pickup' ? request.toPersonId : request.fromPersonId) === access.linkedPersonId;
    if (!request || !mine) throw notFound('That request');
    if (request.status !== 'pending') throw conflict('This request was already decided.');
    await tx.update(shiftRequests).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(shiftRequests.id, request.id));
    await logActivity(tx, ctx, { verb: 'request.cancelled', entityType: 'shift_request', entityId: request.id });
  });
});

/* Deciding -------------------------------------------------------------------------------------- */

export interface RequestDto {
  readonly id: string;
  readonly kind: RequestKind;
  readonly status: RequestStatus;
  readonly siteName: string;
  readonly shift: { readonly id: string; readonly workDate: string; readonly time: string };
  readonly toShift: { readonly id: string; readonly workDate: string; readonly time: string } | null;
  readonly fromName: string | null;
  readonly toName: string | null;
  readonly note: string | null;
  readonly decisionNote: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  /** What approving would warn about, per person (deciders only). */
  readonly warnings: readonly ScheduleWarning[];
  readonly needsReason: boolean;
  /** The shift is full now (a pickup cannot be approved without a slot). */
  readonly full: boolean;
}

const fromP = alias(people, 'from_p');
const toP = alias(people, 'to_p');
const toS = alias(shifts, 'to_s');

function requestQuery(executor: Executor) {
  return executor
    .select({ request: shiftRequests, shift: shifts, toShift: toS, siteName: sites.name, timezone: sites.timezone, from: fromP, to: toP })
    .from(shiftRequests)
    .innerJoin(shifts, and(eq(shifts.orgId, shiftRequests.orgId), eq(shifts.id, shiftRequests.shiftId)))
    .innerJoin(sites, and(eq(sites.orgId, shifts.orgId), eq(sites.id, shifts.siteId)))
    .leftJoin(toS, and(eq(toS.orgId, shiftRequests.orgId), eq(toS.id, shiftRequests.toShiftId)))
    .leftJoin(fromP, and(eq(fromP.orgId, shiftRequests.orgId), eq(fromP.id, shiftRequests.fromPersonId)))
    .leftJoin(toP, and(eq(toP.orgId, shiftRequests.orgId), eq(toP.id, shiftRequests.toPersonId)));
}

type RequestRow = Awaited<ReturnType<ReturnType<typeof requestQuery>['where']>>[number];

const timeOf = (shift: { startAt: Date; endAt: Date }, timezone: string) => `${formatClock(shift.startAt, timezone)} to ${formatClock(shift.endAt, timezone)}`;

/** Warnings approving would cause: the incoming person on each shift they would join. */
async function approvalWarnings(executor: Executor, orgId: string, row: RequestRow): Promise<{ warnings: ScheduleWarning[]; full: boolean }> {
  const { request, shift } = row;
  const facts = (p: typeof row.from) => (p ? { id: p.id, status: p.status, startDate: p.startDate, endDate: p.endDate } : null);
  const target = (s: ShiftRecord) => ({ shiftId: s.id, siteId: s.siteId, weekStart: s.weekStart, workDate: s.workDate, startAt: s.startAt, endAt: s.endAt, unpaidBreakMinutes: s.unpaidBreakMinutes });
  if (request.kind === 'pickup') {
    const person = facts(row.to);
    const full = (await liveAssignmentCount(executor, orgId, shift.id)) >= shift.headcount;
    return { warnings: person ? await warningsFor(executor, orgId, person, target(shift)) : [], full };
  }
  if (request.kind === 'swap' && row.toShift) {
    const from = facts(row.from);
    const to = facts(row.to);
    const a = from ? await warningsFor(executor, orgId, from, target(row.toShift), { ignoreShiftIds: [shift.id] }) : [];
    const b = to ? await warningsFor(executor, orgId, to, target(shift), { ignoreShiftIds: [row.toShift.id] }) : [];
    return { warnings: [...a.map((w) => ({ ...w, text: `${row.from ? personName(row.from) : 'They'}: ${w.text}` })), ...b.map((w) => ({ ...w, text: `${row.to ? personName(row.to) : 'They'}: ${w.text}` }))], full: false };
  }
  return { warnings: [], full: false };
}

async function toDto(executor: Executor, orgId: string, row: RequestRow, withWarnings: boolean): Promise<RequestDto> {
  const { request } = row;
  const check = withWarnings && request.status === 'pending' ? await approvalWarnings(executor, orgId, row) : { warnings: [], full: false };
  return {
    id: request.id,
    kind: request.kind as RequestKind,
    status: request.status as RequestStatus,
    siteName: row.siteName,
    shift: { id: row.shift.id, workDate: row.shift.workDate, time: timeOf(row.shift, row.timezone) },
    toShift: row.toShift ? { id: row.toShift.id, workDate: row.toShift.workDate, time: timeOf(row.toShift, row.timezone) } : null,
    fromName: row.from ? personName(row.from) : null,
    toName: row.to ? personName(row.to) : null,
    note: request.note,
    decisionNote: request.decisionNote,
    createdAt: request.createdAt.toISOString(),
    decidedAt: request.decidedAt ? request.decidedAt.toISOString() : null,
    warnings: check.warnings,
    needsReason: needsReason(check.warnings),
    full: check.full,
  };
}

function siteFilter(access: CrewAccess) {
  if (access.role === 'supervisor' && access.siteIds) return access.siteIds.length > 0 ? inArray(shifts.siteId, [...access.siteIds]) : sql`false`;
  return undefined;
}

/** Requests waiting, and the ones decided in the last 14 days, at the reader's sites. */
export const listShiftRequests = scoped(async function listShiftRequests(ctx: DomainContext): Promise<{ readonly pending: RequestDto[]; readonly recent: RequestDto[] }> {
  const access = await requireCrew(ctx, 'request:decide');
  await expireRequests(db, ctx.orgId);
  const pendingRows = await requestQuery(db).where(and(eq(shiftRequests.orgId, ctx.orgId), eq(shiftRequests.status, 'pending'), siteFilter(access))).orderBy(shifts.startAt).limit(200);
  const recentRows = await requestQuery(db)
    .where(and(eq(shiftRequests.orgId, ctx.orgId), inArray(shiftRequests.status, ['approved', 'declined', 'cancelled', 'expired']), gte(shiftRequests.updatedAt, new Date(Date.now() - 14 * 86_400_000)), siteFilter(access)))
    .orderBy(desc(shiftRequests.updatedAt))
    .limit(50);
  const pending: RequestDto[] = [];
  for (const row of pendingRows) pending.push(await toDto(db, ctx.orgId, row, true));
  const recent: RequestDto[] = [];
  for (const row of recentRows) recent.push(await toDto(db, ctx.orgId, row, false));
  return { pending, recent };
});

/** A person's own requests, newest first (for `/me`). */
export async function requestsOfPerson(executor: Executor, orgId: string, personId: string): Promise<RequestDto[]> {
  const found = await requestQuery(executor)
    .where(and(eq(shiftRequests.orgId, orgId), or(and(eq(shiftRequests.kind, 'pickup'), eq(shiftRequests.toPersonId, personId)), and(inArray(shiftRequests.kind, ['drop', 'swap']), eq(shiftRequests.fromPersonId, personId))), or(eq(shiftRequests.status, 'pending'), gte(shiftRequests.updatedAt, new Date(Date.now() - 14 * 86_400_000)))))
    .orderBy(desc(shiftRequests.createdAt))
    .limit(30);
  const out: RequestDto[] = [];
  for (const row of found) out.push(await toDto(executor, orgId, row, false));
  return out;
}

export interface DecideInput {
  readonly requestId: string;
  readonly approve: boolean;
  /** Shown to the person. When approving needs a reason (not cleared), this is the reason. */
  readonly note?: string | null;
}

/** Approves or declines a waiting request (see the rules at the top of this file). */
export const decideShiftRequest = scoped(async function decideShiftRequest(ctx: DomainContext, input: DecideInput): Promise<{ readonly status: RequestStatus }> {
  const access = await requireCrew(ctx, 'request:decide');
  if (!isUuid(input.requestId)) throw notFound('That request');
  // Outside the transaction: it touches other people's requests, and an ended one stays ended.
  await expireRequests(db, ctx.orgId);
  return inTx(async (tx) => {
    const [asked] = await tx.select({ shiftId: shiftRequests.shiftId, toShiftId: shiftRequests.toShiftId }).from(shiftRequests).where(and(eq(shiftRequests.orgId, ctx.orgId), eq(shiftRequests.id, input.requestId)));
    if (!asked) throw notFound('That request');
    // Weeks, then shifts, then the request: the order every other writer takes them in.
    const held = await lockShifts(tx, ctx.orgId, asked.toShiftId ? [asked.shiftId, asked.toShiftId] : [asked.shiftId]);
    const [locked] = await tx.select().from(shiftRequests).where(and(eq(shiftRequests.orgId, ctx.orgId), eq(shiftRequests.id, input.requestId))).for('update');
    if (!locked) throw notFound('That request');
    const [row] = await requestQuery(tx).where(and(eq(shiftRequests.orgId, ctx.orgId), eq(shiftRequests.id, locked.id)));
    if (!row) throw notFound('That request');
    if (!siteInScope(access, row.shift.siteId) || (row.toShift && !siteInScope(access, row.toShift.siteId))) throw notFound('That request');
    if (locked.status === 'expired') throw conflict('This request ended when its shift started.');
    if (locked.status !== 'pending') throw conflict('This request was already decided.');
    const requester = locked.kind === 'pickup' ? locked.toPersonId : locked.fromPersonId;
    if (access.linkedPersonId && requester === access.linkedPersonId) throw forbidden('You cannot decide your own request. Ask another supervisor.');
    const note = cleanText(input.note)?.slice(0, 500) ?? null;
    const status: RequestStatus = input.approve ? 'approved' : 'declined';
    if (input.approve) await apply(tx, ctx, locked, held, note);
    await tx.update(shiftRequests).set({ status, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: note, updatedAt: new Date() }).where(eq(shiftRequests.id, locked.id));
    const [requesterRow] = requester ? await tx.select({ userId: people.userId }).from(people).where(and(eq(people.orgId, ctx.orgId), eq(people.id, requester))) : [];
    if (requesterRow?.userId) {
      await addNotices(tx, ctx.orgId, [{ userId: requesterRow.userId, kind: input.approve ? 'request_approved' : 'request_declined', params: { kind: locked.kind, date: row.shift.workDate, time: timeOf(row.shift, row.timezone), note }, url: '/me' }]);
    }
    await logActivity(tx, ctx, { verb: `request.${status}`, entityType: 'shift_request', entityId: locked.id, after: { kind: locked.kind, note } });
    return { status };
  });
});

type RequestRecord = typeof shiftRequests.$inferSelect;

/** Makes an approved request true on the schedule. */
async function apply(tx: Executor, ctx: DomainContext, request: RequestRecord, held: ReadonlyMap<string, ShiftRecord>, note: string | null): Promise<void> {
  const shift = held.get(request.shiftId);
  if (!shift || shift.status !== 'active') throw conflict('This shift was cancelled.');
  if (request.kind === 'pickup') {
    await insertAssignment(tx, ctx, shift, request.toPersonId!, { overrideReason: note && isReason(note) ? note : null });
  } else if (request.kind === 'drop') {
    const done = await tx.update(shiftAssignments).set({ deletedAt: new Date(), updatedAt: new Date() }).where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.shiftId, shift.id), eq(shiftAssignments.personId, request.fromPersonId!), isNull(shiftAssignments.deletedAt))).returning({ id: shiftAssignments.id });
    if (done.length === 0) throw conflict('This person is not on the shift anymore.');
  } else {
    const other = held.get(request.toShiftId!);
    if (!other || other.status !== 'active') throw conflict('The other shift was cancelled.');
    const [mine] = await tx.select().from(shiftAssignments).where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.shiftId, shift.id), eq(shiftAssignments.personId, request.fromPersonId!), isNull(shiftAssignments.deletedAt)));
    const [theirs] = await tx.select().from(shiftAssignments).where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.shiftId, other.id), eq(shiftAssignments.personId, request.toPersonId!), isNull(shiftAssignments.deletedAt)));
    if (!mine || !theirs) throw conflict('One of them is not on their shift anymore.');
    const facts = async (personId: string) => {
      const [p] = await tx.select({ id: people.id, status: people.status, startDate: people.startDate, endDate: people.endDate }).from(people).where(and(eq(people.orgId, ctx.orgId), eq(people.id, personId)));
      if (!p || p.status === 'ended') throw conflict('One of them has ended.');
      return p;
    };
    const target = (s: ShiftRecord) => ({ shiftId: s.id, siteId: s.siteId, weekStart: s.weekStart, workDate: s.workDate, startAt: s.startAt, endAt: s.endAt, unpaidBreakMinutes: s.unpaidBreakMinutes });
    const a = await warningsFor(tx, ctx.orgId, await facts(request.fromPersonId!), target(other), { ignoreShiftIds: [shift.id] });
    const b = await warningsFor(tx, ctx.orgId, await facts(request.toPersonId!), target(shift), { ignoreShiftIds: [other.id] });
    const reason = note && isReason(note) ? note : null;
    if ((needsReason(a) || needsReason(b)) && !reason) throw reasonNeeded([...a, ...b]);
    await tx.update(shiftAssignments).set({ personId: request.toPersonId!, warnings: b, overrideReason: needsReason(b) ? reason : null, assignedBy: ctx.userId, updatedAt: new Date() }).where(eq(shiftAssignments.id, mine.id));
    await tx.update(shiftAssignments).set({ personId: request.fromPersonId!, warnings: a, overrideReason: needsReason(a) ? reason : null, assignedBy: ctx.userId, updatedAt: new Date() }).where(eq(shiftAssignments.id, theirs.id));
    await markChanged(tx, ctx.orgId, other.siteId, other.weekStart);
  }
  await markChanged(tx, ctx.orgId, shift.siteId, shift.weekStart);
}

