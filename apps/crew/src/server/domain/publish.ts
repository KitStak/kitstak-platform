/**
 * Publish a site week (docs/crew/SPEC.md 6.1 and 12 Phase 2): count what changes, publish, and tell
 * each person whose shifts changed, once. In app notices go to people with a login; email goes
 * through the outbox to people with an email address and email notices on, when the org has
 * schedule email on. A second publish with nothing new tells nobody ("notices go once per publish").
 * After a publish, any edit marks the week "changed since publish" and stays with the people who build
 * the schedule; publishing again is "Send changes", which replaces the copy everyone else reads
 * (`published.ts`).
 */
import 'server-only';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { areas, people, scheduleWeeks, shiftAssignments, shiftTemplates, shifts } from '@/server/db/schema';
import { invalid } from '@/server/errors';
import { buildSnapshot, changedPeople, type SnapshotShift } from '@/lib/schedule';
import { formatClock, weekStartOf } from '@/lib/time/zone';
import type { NoticeShift } from '@/lib/notices';
import { requireCrew } from './access';
import { assertVersion, inTx, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { addNotices, noticeSubject, queueEmails, type EmailInput, type NoticeInput } from './notices';
import { publishedByPerson, sendWeek, weekHasUnsent } from './published';
import { findWeek, loadSite, requireSiteScope, type SiteRecord, type WeekRecord } from './schedule-core';
import { loadSettings } from './settings';

interface WeekShiftsByPerson {
  readonly snapshot: Map<string, SnapshotShift[]>;
  readonly notice: Map<string, NoticeShift[]>;
  readonly shiftCount: number;
  readonly openSlots: number;
}

/** What each person would be sent now: their live assignments on active shifts of the week. */
async function weekByPerson(
  executor: Executor,
  orgId: string,
  site: SiteRecord,
  weekStart: string,
): Promise<WeekShiftsByPerson> {
  const rowsFound = await executor
    .select({ shift: shifts, areaName: areas.name, templateName: shiftTemplates.name })
    .from(shifts)
    .leftJoin(areas, and(eq(areas.orgId, shifts.orgId), eq(areas.id, shifts.areaId)))
    .leftJoin(
      shiftTemplates,
      and(eq(shiftTemplates.orgId, shifts.orgId), eq(shiftTemplates.id, shifts.templateId)),
    )
    .where(
      and(
        eq(shifts.orgId, orgId),
        eq(shifts.siteId, site.id),
        eq(shifts.weekStart, weekStart),
        eq(shifts.status, 'active'),
        isNull(shifts.deletedAt),
      ),
    )
    .orderBy(asc(shifts.startAt));
  const ids = rowsFound.map((row) => row.shift.id);
  const assigned = ids.length
    ? await executor
        .select({ shiftId: shiftAssignments.shiftId, personId: shiftAssignments.personId })
        .from(shiftAssignments)
        .where(
          and(
            eq(shiftAssignments.orgId, orgId),
            inArray(shiftAssignments.shiftId, ids),
            isNull(shiftAssignments.deletedAt),
          ),
        )
    : [];
  const snapshot = new Map<string, SnapshotShift[]>();
  const notice = new Map<string, NoticeShift[]>();
  const counts = new Map<string, number>();
  const byId = new Map(rowsFound.map((row) => [row.shift.id, row]));
  // Shifts come back in start order; the people on them do not.
  const order = new Map(ids.map((id, index) => [id, index]));
  for (const row of [...assigned].sort((a, b) => order.get(a.shiftId)! - order.get(b.shiftId)!)) {
    const found = byId.get(row.shiftId);
    if (!found) continue;
    counts.set(row.shiftId, (counts.get(row.shiftId) ?? 0) + 1);
    const { shift } = found;
    snapshot.set(row.personId, [
      ...(snapshot.get(row.personId) ?? []),
      {
        shiftId: shift.id,
        startAt: shift.startAt.toISOString(),
        endAt: shift.endAt.toISOString(),
        areaId: shift.areaId,
      },
    ]);
    notice.set(row.personId, [
      ...(notice.get(row.personId) ?? []),
      {
        date: shift.workDate,
        time: `${formatClock(shift.startAt, site.timezone)} to ${formatClock(shift.endAt, site.timezone)}`,
        area: found.areaName,
        name: found.templateName,
      },
    ]);
  }
  const openSlots = rowsFound.reduce(
    (sum, row) => sum + Math.max(0, row.shift.headcount - (counts.get(row.shift.id) ?? 0)),
    0,
  );
  return { snapshot, notice, shiftCount: rowsFound.length, openSlots };
}

export interface PublishPreview {
  readonly firstPublish: boolean;
  readonly shifts: number;
  readonly openSlots: number;
  /** People with shifts this week. */
  readonly people: number;
  /** People who will be told: new, changed or taken off. */
  readonly toTell: number;
  readonly removed: number;
  readonly upToDate: boolean;
}

function preview(
  week: WeekRecord | null,
  data: WeekShiftsByPerson,
  previous: Readonly<Record<string, string>>,
  unsent: boolean,
): PublishPreview {
  const next = buildSnapshot(data.snapshot);
  const diff = changedPeople(previous, next);
  const firstPublish = !week || week.publishCount === 0;
  return {
    firstPublish,
    shifts: data.shiftCount,
    openSlots: data.openSlots,
    people: Object.keys(next).length,
    toTell: diff.changed.length + diff.removed.length,
    removed: diff.removed.length,
    upToDate: !firstPublish && week?.status === 'published' && !unsent,
  };
}

/** What a publish would do now: the numbers on the Publish button's dialog. */
export const publishPreview = scoped(async function publishPreview(
  ctx: DomainContext,
  input: { readonly siteId: string; readonly weekStart: string },
): Promise<PublishPreview> {
  const access = await requireCrew(ctx, 'schedule:publish');
  requireSiteScope(access, input.siteId);
  const site = await loadSite(db, ctx.orgId, input.siteId);
  const weekStart = weekStartOf(input.weekStart, site.weekStart);
  const [week, data, sent, unsent] = await Promise.all([
    findWeek(db, ctx.orgId, site.id, weekStart),
    weekByPerson(db, ctx.orgId, site, weekStart),
    publishedByPerson(db, ctx.orgId, site.id, weekStart),
    weekHasUnsent(db, ctx.orgId, site.id, weekStart),
  ]);
  return preview(week, data, buildSnapshot(sent), unsent);
});

export interface PublishResult {
  readonly publishCount: number;
  /** Nothing changed since the last publish: nobody was told. */
  readonly unchanged: boolean;
  readonly told: number;
  readonly notices: number;
  readonly emails: number;
}

/**
 * Publishes the week. Locks the week row, so two supervisors pressing Publish at once publish once.
 * `version` (optional) is the week version the dialog showed: a stale one is a 409. `email: false`
 * (the seed) queues no email.
 */
export const publishWeek = scoped(async function publishWeek(
  ctx: DomainContext,
  input: {
    readonly siteId: string;
    readonly weekStart: string;
    readonly version?: number | null;
    readonly email?: boolean;
  },
  existing?: Executor,
): Promise<PublishResult> {
  const access = await requireCrew(ctx, 'schedule:publish');
  requireSiteScope(access, input.siteId);
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    const weekStart = weekStartOf(input.weekStart, site.weekStart);
    const [week] = await tx
      .select()
      .from(scheduleWeeks)
      .where(
        and(
          eq(scheduleWeeks.orgId, ctx.orgId),
          eq(scheduleWeeks.siteId, site.id),
          eq(scheduleWeeks.weekStart, weekStart),
        ),
      )
      .for('update');
    if (!week) throw invalid('Add shifts to this week before you publish it.');
    assertVersion(week.version, input.version);
    const data = await weekByPerson(tx, ctx.orgId, site, weekStart);
    if (data.shiftCount === 0 && week.publishCount === 0)
      throw invalid('Add shifts to this week before you publish it.');
    const next = buildSnapshot(data.snapshot);
    const previous = buildSnapshot(await publishedByPerson(tx, ctx.orgId, site.id, weekStart));
    const diff = changedPeople(previous, next);
    if (week.status === 'published' && !(await weekHasUnsent(tx, ctx.orgId, site.id, weekStart))) {
      // Edits that were undone, or a second press: nothing to send, nobody is told again.
      if (week.changedSincePublish)
        await tx
          .update(scheduleWeeks)
          .set({ changedSincePublish: false, updatedAt: new Date() })
          .where(eq(scheduleWeeks.id, week.id));
      return { publishCount: week.publishCount, unchanged: true, told: 0, notices: 0, emails: 0 };
    }
    const publishCount = week.publishCount + 1;
    const now = new Date();
    await tx
      .update(scheduleWeeks)
      .set({
        status: 'published',
        publishCount,
        publishedAt: now,
        publishedBy: ctx.actorKind === 'user' ? ctx.userId : null,
        changedSincePublish: false,
        version: week.version + 1,
        updatedAt: now,
      })
      .where(eq(scheduleWeeks.id, week.id));
    await sendWeek(tx, ctx.orgId, site, weekStart);

    const tell = [...diff.changed, ...diff.removed];
    const settings = await loadSettings(ctx.orgId, tx);
    const who = tell.length
      ? await tx
          .select({
            id: people.id,
            userId: people.userId,
            email: people.email,
            notifyEmail: people.notifyEmail,
            status: people.status,
            isSample: people.isSample,
          })
          .from(people)
          .where(and(eq(people.orgId, ctx.orgId), inArray(people.id, tell), isNull(people.deletedAt)))
      : [];
    const notices: NoticeInput[] = [];
    const emails: EmailInput[] = [];
    for (const person of who) {
      if (person.isSample) continue;
      const kind = previous[person.id] ? 'schedule_changed' : 'schedule_published';
      const params = {
        siteName: site.name,
        weekStart,
        shifts: data.notice.get(person.id) ?? [],
        publishCount,
      };
      if (person.userId)
        notices.push({
          userId: person.userId,
          kind,
          params,
          url: '/me',
          subject: noticeSubject('schedule', site.id, weekStart),
        });
      if (
        input.email !== false &&
        settings.scheduleEmail &&
        person.status !== 'ended' &&
        person.notifyEmail &&
        person.email
      )
        emails.push({
          personId: person.id,
          kind,
          params,
          idempotencyKey: `schedule:${week.id}:${publishCount}:${person.id}`,
        });
    }
    const noticeCount = await addNotices(tx, ctx.orgId, notices);
    const emailCount = await queueEmails(tx, ctx.orgId, emails);
    if (!week.isSample) {
      await logActivity(tx, ctx, {
        verb: week.publishCount === 0 ? 'schedule.published' : 'schedule.changes_sent',
        entityType: 'schedule_week',
        entityId: week.id,
        after: {
          siteId: site.id,
          weekStart,
          publishCount,
          shifts: data.shiftCount,
          told: tell.length,
          notices: noticeCount,
          emails: emailCount,
        },
      });
    }
    return { publishCount, unchanged: false, told: tell.length, notices: noticeCount, emails: emailCount };
  }, existing);
});
