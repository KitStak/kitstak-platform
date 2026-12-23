/**
 * Fixing a time card (docs/crew/SPEC.md 4.6 "Edits keep the original"). Punches are never changed.
 * A fix writes a `crew.punch_edits` row (`add`, `change` or `void`, a reason code, a reason, who, when,
 * before and after) and, for add and change, a new punch with `source = 'edit'`; the old punch gets
 * `superseded_at` and `superseded_by_edit_id` (the only change the append only trigger lets through).
 * The time card is rebuilt in the same transaction. An approved week refuses every fix here and in the
 * database (trigger KC005). Needs `punch:edit` for the site.
 */
import 'server-only';
import { and, asc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { areas, people, punchEdits, punches, sites } from '@/server/db/schema';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { addDays, formatDate, isRealDate } from '@/lib/dates';
import {
  EDIT_REASON_CODES,
  EDIT_REASON_LABELS,
  MIN_REASON_LENGTH,
  PUNCH_LABELS,
  type EditKind,
  type EditReasonCode,
} from '@/lib/time/edits';
import type { BreakKind } from '@/lib/time/presets';
import { PUNCH_KINDS, type PunchKind } from '@/lib/time/segments';
import { formatClock, parseClock, weekStartOf, zonedToUtc } from '@/lib/time/zone';
import { logActivity } from './activity';
import { canManageOwnRecord, requireCrew } from './access';
import { inTx, isUuid, type DomainContext } from './_shared';
import { siteInScope } from './people';
import { isWeekApproved } from './punches';
import { personWeekBasis, rebuildTimeCards, type PunchRecord } from './time-cards';
import { recomputePersonDays } from './attendance-engine';
import { lockWeekHours, nameOr, userNames } from './week-hours';

export interface EditPunchInput {
  readonly personId: string;
  /** The work date of the day being fixed. */
  readonly workDate: string;
  readonly action: EditKind;
  /** The punch to change or remove. */
  readonly punchId?: string | null;
  /** For add (and to change the kind of a punch). */
  readonly kind?: PunchKind | null;
  readonly breakKind?: BreakKind | null;
  /** `HH:MM` on the site's wall clock. */
  readonly time?: string | null;
  /** The time is on the day after the work date (a night shift clock out). */
  readonly nextDay?: boolean;
  /** Undefined keeps the area; null clears it. */
  readonly areaId?: string | null;
  /** For add: the site of the new punch (default the person's home site). */
  readonly siteId?: string | null;
  readonly reasonCode: EditReasonCode;
  readonly reason: string;
}

export interface EditPunchResult {
  readonly editId: string;
  readonly newPunchId: string | null;
}

interface PunchSnapshot {
  readonly kind: string;
  readonly breakKind: string | null;
  readonly at: string;
  readonly time: string;
  readonly areaId: string | null;
  readonly areaName: string | null;
}

async function snapshot(
  executor: Executor,
  orgId: string,
  row: Pick<PunchRecord, 'kind' | 'breakKind' | 'punchedAt' | 'areaId'>,
  timezone: string,
): Promise<PunchSnapshot> {
  let areaName: string | null = null;
  if (row.areaId) {
    const [area] = await executor
      .select({ name: areas.name })
      .from(areas)
      .where(and(eq(areas.orgId, orgId), eq(areas.id, row.areaId)));
    areaName = area?.name ?? null;
  }
  return {
    kind: row.kind,
    breakKind: row.breakKind,
    at: row.punchedAt.toISOString(),
    time: formatClock(row.punchedAt, timezone),
    areaId: row.areaId,
    areaName,
  };
}

function lockedMessage(weekStart: string): string {
  return `The week of ${formatDate(weekStart)} is approved for payroll, so it is locked. Ask payroll to reopen it first.`;
}

export const editPunch = scoped(async function editPunch(
  ctx: DomainContext,
  input: EditPunchInput,
): Promise<EditPunchResult> {
  const access = await requireCrew(ctx, 'punch:edit');
  if (!isUuid(input.personId)) throw notFound('That person');
  if (!isRealDate(input.workDate)) throw invalid('Pick the day to fix.');
  if (!(EDIT_REASON_CODES as readonly string[]).includes(input.reasonCode))
    throw invalid('Pick a reason.', { reasonCode: 'Pick a reason.' });
  const reason = input.reason.trim();
  if (reason.length < MIN_REASON_LENGTH)
    throw invalid('Say what happened, in a few words.', {
      reason: 'Type at least 3 letters, like "Left at 3:30, told the lead".',
    });

  return inTx(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-punch:${input.personId}`}))`);
    const [person] = await tx
      .select({ id: people.id, homeSiteId: people.homeSiteId })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), eq(people.id, input.personId), isNull(people.deletedAt)));
    if (!person) throw notFound('That person');

    let old: PunchRecord | null = null;
    if (input.action !== 'add') {
      if (!input.punchId || !isUuid(input.punchId)) throw invalid('Pick the punch to fix.');
      const [row] = await tx
        .select()
        .from(punches)
        .where(
          and(eq(punches.orgId, ctx.orgId), eq(punches.id, input.punchId), eq(punches.personId, person.id)),
        );
      if (!row) throw notFound('That punch');
      if (row.supersededAt)
        throw conflict('That punch was already fixed. Here is the time card as it is now.');
      old = row;
    }
    const siteId = old?.siteId ?? (input.siteId && isUuid(input.siteId) ? input.siteId : person.homeSiteId);
    if (!siteInScope(access, siteId) && (access.siteGrants || !siteInScope(access, person.homeSiteId)))
      throw forbidden('You can fix time cards only for your own sites.');
    // A different punch site must not bypass the restriction on the person's own time card.
    if (
      access.linkedPersonId === person.id &&
      !canManageOwnRecord(access, 'punch:edit', siteId, person.homeSiteId)
    )
      throw forbidden('Ask another supervisor or payroll to fix your own time card.');
    const [site] = await tx
      .select({ id: sites.id, timezone: sites.timezone, weekStart: sites.weekStart })
      .from(sites)
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, siteId)));
    if (!site) throw notFound('That site');
    const workDate = old?.workDate ?? input.workDate;
    const weekStart = old?.weekStart ?? weekStartOf(workDate, site.weekStart);
    const home = await personWeekBasis(tx, ctx.orgId, person.id, workDate);
    await lockWeekHours(tx, ctx.orgId, [weekStart, home?.weekStart ?? weekStart]);
    if (await isWeekApproved(tx, ctx.orgId, site.id, weekStart)) throw conflict(lockedMessage(weekStart));

    const editedAt = new Date();
    const before = old ? await snapshot(tx, ctx.orgId, old, site.timezone) : null;

    if (input.action === 'void') {
      const [edit] = await tx
        .insert(punchEdits)
        .values({
          orgId: ctx.orgId,
          personId: person.id,
          siteId: site.id,
          workDate,
          weekStart,
          kind: 'void',
          oldPunchId: old!.id,
          newPunchId: null,
          reasonCode: input.reasonCode,
          reason,
          editedBy: ctx.userId,
          editedAt,
          before: before as unknown as Record<string, unknown>,
          after: null,
        })
        .returning({ id: punchEdits.id });
      await tx
        .update(punches)
        .set({ supersededAt: editedAt, supersededByEditId: edit!.id })
        .where(and(eq(punches.orgId, ctx.orgId), eq(punches.id, old!.id)));
      await rebuildTimeCards(tx, ctx.orgId, person.id, workDate);
      await recomputePersonDays(tx, ctx.orgId, person.id, [workDate]);
      await logActivity(tx, ctx, {
        verb: 'punch.voided',
        entityType: 'person',
        entityId: person.id,
        before: { ...before },
        after: { reasonCode: input.reasonCode, reason, workDate },
      });
      return { editId: edit!.id, newPunchId: null };
    }

    const kind: PunchKind =
      (input.kind && (PUNCH_KINDS as readonly string[]).includes(input.kind)
        ? input.kind
        : (old?.kind as PunchKind | undefined)) ?? 'in';
    const breakKind: BreakKind | null =
      kind === 'break_start' ? (input.breakKind ?? (old?.breakKind as BreakKind | null) ?? 'meal') : null;
    let punchedAt: Date;
    if (input.time) {
      if (parseClock(input.time) === null)
        throw invalid('Type the time like 3:30 PM.', { time: 'Type a time.' });
      punchedAt = zonedToUtc(input.nextDay ? addDays(workDate, 1) : workDate, input.time, site.timezone);
    } else if (old) punchedAt = old.punchedAt;
    else throw invalid('Type the time of the punch.', { time: 'Type a time.' });
    if (punchedAt.getTime() > Date.now() + 60_000)
      throw invalid('That time has not happened yet. Pick a time in the past.', {
        time: 'Pick a time in the past.',
      });
    if (punchedAt.getTime() < Date.parse(`${addDays(workDate, -1)}T00:00:00Z`))
      throw invalid('That time is too far before the day you are fixing.', {
        time: 'Pick a time on this day.',
      });

    let areaId = input.areaId === undefined ? (old?.areaId ?? null) : input.areaId;
    if (areaId) {
      const [area] = await tx
        .select({ siteId: areas.siteId })
        .from(areas)
        .where(and(eq(areas.orgId, ctx.orgId), eq(areas.id, areaId)));
      if (!area || area.siteId !== site.id)
        throw invalid('Pick an area at this site.', { areaId: 'Pick an area at this site.' });
    }
    if (kind !== 'in' && kind !== 'switch') areaId = null;
    if (
      old &&
      old.kind === kind &&
      old.punchedAt.getTime() === punchedAt.getTime() &&
      (old.areaId ?? null) === areaId &&
      (old.breakKind ?? null) === breakKind &&
      input.action === 'change' &&
      !old.flags.includes('sequence')
    ) {
      throw invalid('Nothing changed. Change the time, the kind or the area, or close this box.');
    }

    const [made] = await tx
      .insert(punches)
      .values({
        orgId: ctx.orgId,
        personId: person.id,
        siteId: site.id,
        kind,
        breakKind,
        punchedAt,
        workDate,
        weekStart,
        areaId,
        pulseJobId: kind === 'in' || kind === 'switch' ? (old?.pulseJobId ?? null) : null,
        source: 'edit',
        verified: true,
        flags: [],
        createdBy: ctx.userId,
      })
      .returning();
    const after = await snapshot(tx, ctx.orgId, made!, site.timezone);
    const [edit] = await tx
      .insert(punchEdits)
      .values({
        orgId: ctx.orgId,
        personId: person.id,
        siteId: site.id,
        workDate,
        weekStart,
        kind: old ? 'change' : 'add',
        oldPunchId: old?.id ?? null,
        newPunchId: made!.id,
        reasonCode: input.reasonCode,
        reason,
        editedBy: ctx.userId,
        editedAt,
        before: before as unknown as Record<string, unknown> | null,
        after: after as unknown as Record<string, unknown>,
      })
      .returning({ id: punchEdits.id });
    if (old)
      await tx
        .update(punches)
        .set({ supersededAt: editedAt, supersededByEditId: edit!.id })
        .where(and(eq(punches.orgId, ctx.orgId), eq(punches.id, old.id)));
    await rebuildTimeCards(tx, ctx.orgId, person.id, workDate);
    await recomputePersonDays(tx, ctx.orgId, person.id, [workDate]);
    await logActivity(tx, ctx, {
      verb: old ? 'punch.changed' : 'punch.added',
      entityType: 'person',
      entityId: person.id,
      before: before ? { ...before } : null,
      after: { ...after, reasonCode: input.reasonCode, reason, workDate },
    });
    return { editId: edit!.id, newPunchId: made!.id };
  });
});

export interface EditHistoryEntry {
  readonly id: string;
  readonly workDate: string;
  readonly kind: EditKind;
  readonly kindLabel: string;
  readonly reasonCode: string;
  readonly reasonLabel: string;
  readonly reason: string;
  readonly editedBy: string;
  readonly editedAt: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly oldPunchId: string | null;
  readonly newPunchId: string | null;
}

const describe = (value: unknown): string | null => {
  if (!value || typeof value !== 'object') return null;
  const snap = value as Partial<PunchSnapshot>;
  const label =
    snap.kind === 'break_start'
      ? snap.breakKind === 'rest'
        ? 'Start rest break'
        : 'Start meal break'
      : (PUNCH_LABELS[snap.kind ?? ''] ?? snap.kind ?? 'Punch');
  return [`${label} ${snap.time ?? ''}`.trim(), snap.areaName].filter(Boolean).join(', ');
};

/** Every fix of a person's week, newest first, with who, when and why (the time card history). */
export async function editHistory(
  orgId: string,
  personId: string,
  weekStart: string,
): Promise<EditHistoryEntry[]> {
  const rows = await db
    .select()
    .from(punchEdits)
    .where(
      and(
        eq(punchEdits.orgId, orgId),
        eq(punchEdits.personId, personId),
        gte(punchEdits.workDate, weekStart),
        lt(punchEdits.workDate, addDays(weekStart, 7)),
      ),
    )
    .orderBy(asc(punchEdits.editedAt));
  const names = await userNames(
    db,
    rows.map((row) => row.editedBy),
  );
  return rows
    .map((row) => ({
      id: row.id,
      workDate: row.workDate,
      kind: row.kind as EditKind,
      kindLabel: row.kind === 'add' ? 'Added' : row.kind === 'change' ? 'Changed' : 'Removed',
      reasonCode: row.reasonCode,
      reasonLabel: EDIT_REASON_LABELS[row.reasonCode as EditReasonCode] ?? row.reasonCode,
      reason: row.reason,
      editedBy: nameOr(names, row.editedBy),
      editedAt: row.editedAt.toISOString(),
      before: describe(row.before),
      after: describe(row.after),
      oldPunchId: row.oldPunchId,
      newPunchId: row.newPunchId,
    }))
    .reverse();
}
