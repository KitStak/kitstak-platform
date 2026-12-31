/**
 * Sample data (docs/crew/SPEC.md 10, `/settings` Sample data, `/welcome` "How do you want to start?"):
 * one site, 10 people and 2 weeks (this week published, next week a draft with open slots). Every
 * row it makes is flagged `is_sample`, so "Clear sample data" removes exactly those rows and nothing
 * else. Sample people have no login and no email, so nobody is told about the sample schedule, and
 * sample rows never count for onboarding or billing. Needs `sample:manage` (admin).
 */
import 'server-only';
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  activity,
  agencyLinks,
  agencySubmissions,
  areas,
  breakRules,
  outboxEmail,
  people,
  punches,
  scheduleWeeks,
  settings,
  shiftAssignments,
  shiftRequests,
  shiftTemplates,
  shifts,
  siteRules,
  sites,
  timeDays,
  userPrefs,
} from '@/server/db/schema';
import { conflict } from '@/server/errors';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';
import { requireCrew } from './access';
import { inTx, todayInZone, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { publishWeek } from './publish';
import { addShiftsFromTemplates, assignPeopleToTemplate } from './schedule';
import { loadSettings } from './settings';
import { createTemplate } from './templates';
import { lockRulesAndApprovals } from './week-hours';

export const SAMPLE_SITE = { code: 'SAMPLE', name: 'Sample floor' } as const;

const SAMPLE_PEOPLE = [
  ['Ava', 'Martin', 'employee', 'LINE1'],
  ['Ben', 'Ortiz', 'employee', 'LINE1'],
  ['Cleo', 'Ward', 'employee', 'LINE1'],
  ['Dev', 'Patel', 'employee', 'PACK'],
  ['Eva', 'Sims', 'employee', 'PACK'],
  ['Finn', 'Reed', 'temp', 'LINE1'],
  ['Gia', 'Lowe', 'temp', 'PACK'],
  ['Hugo', 'Banks', 'employee', 'LINE1'],
  ['Iris', 'Cole', 'seasonal', 'PACK'],
  ['Jude', 'Hart', 'employee', 'PACK'],
] as const;

export interface SampleStatus {
  readonly loaded: boolean;
  readonly loadedAt: string | null;
  readonly people: number;
  readonly siteId: string | null;
}

export const sampleStatus = scoped(async function sampleStatus(ctx: DomainContext): Promise<SampleStatus> {
  await requireCrew(ctx, 'sample:manage');
  const current = await loadSettings(ctx.orgId);
  const [site] = await db
    .select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), eq(sites.isSample, true), isNull(sites.deletedAt)));
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.isSample, true)));
  return {
    loaded: current.sampleLoadedAt !== null || Boolean(site),
    loadedAt: current.sampleLoadedAt?.toISOString() ?? null,
    people: count?.n ?? 0,
    siteId: site?.id ?? null,
  };
});

/** A site code no live site uses yet: SAMPLE, else SAMPLE2, SAMPLE3. */
async function freeCode(tx: Executor, orgId: string): Promise<string> {
  for (let n = 1; n < 20; n += 1) {
    const code = n === 1 ? SAMPLE_SITE.code : `${SAMPLE_SITE.code}${n}`;
    const [taken] = await tx
      .select({ id: sites.id })
      .from(sites)
      .where(
        and(eq(sites.orgId, orgId), sql`lower(${sites.code}) = lower(${code})`, isNull(sites.deletedAt)),
      );
    if (!taken) return code;
  }
  throw conflict('Crew could not find a free site code for the sample data.');
}

export const loadSampleData = scoped(async function loadSampleData(
  ctx: DomainContext,
): Promise<{ readonly siteId: string; readonly people: number; readonly shifts: number }> {
  await requireCrew(ctx, 'sample:manage');
  return inTx(async (tx) => {
    const current = await loadSettings(ctx.orgId, tx);
    const [already] = await tx
      .select({ id: sites.id })
      .from(sites)
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.isSample, true), isNull(sites.deletedAt)));
    if (current.sampleLoadedAt || already) throw conflict('Sample data is already loaded. Clear it first.');
    const [home] = await tx
      .select({ timezone: sites.timezone })
      .from(sites)
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.isDefault, true), isNull(sites.deletedAt)));
    const timezone = home?.timezone ?? current.defaultTimezone;
    const [site] = await tx
      .insert(sites)
      .values({
        orgId: ctx.orgId,
        code: await freeCode(tx, ctx.orgId),
        name: SAMPLE_SITE.name,
        timezone,
        weekStart: current.weekStart,
        isSample: true,
      })
      .returning();
    const areaRows = await tx
      .insert(areas)
      .values([
        { orgId: ctx.orgId, siteId: site!.id, code: 'LINE1', name: 'Line 1', position: 0, isSample: true },
        { orgId: ctx.orgId, siteId: site!.id, code: 'PACK', name: 'Packing', position: 1, isSample: true },
      ])
      .returning({ id: areas.id, code: areas.code });
    const areaBy = new Map(areaRows.map((row) => [row.code, row.id]));
    const today = todayInZone(timezone);
    const madePeople = await tx
      .insert(people)
      .values(
        SAMPLE_PEOPLE.map(([firstName, lastName, kind, area], index) => ({
          orgId: ctx.orgId,
          number: `SMP-${101 + index}`,
          firstName,
          lastName,
          kind,
          homeSiteId: site!.id,
          usualAreaId: areaBy.get(area) ?? null,
          startDate: addDays(today, -90),
          notifyEmail: false,
          source: 'sample',
          isSample: true,
          createdBy: ctx.actorKind === 'user' ? ctx.userId : null,
        })),
      )
      .returning({ id: people.id });
    const ids = madePeople.map((row) => row.id);
    const first = await createTemplate(
      ctx,
      {
        siteId: site!.id,
        areaId: areaBy.get('LINE1') ?? null,
        code: 'FIRST',
        name: 'First shift',
        startTime: '06:00',
        endTime: '14:30',
        unpaidBreakMinutes: 30,
        weekdays: [1, 2, 3, 4, 5],
        defaultHeadcount: 5,
        isDefault: true,
      },
      { isSample: true },
      tx,
    );
    const second = await createTemplate(
      ctx,
      {
        siteId: site!.id,
        areaId: areaBy.get('PACK') ?? null,
        code: 'SECOND',
        name: 'Second shift',
        startTime: '14:30',
        endTime: '23:00',
        unpaidBreakMinutes: 30,
        weekdays: [1, 2, 3, 4, 5],
        defaultHeadcount: 4,
      },
      { isSample: true },
      tx,
    );
    const thisWeek = weekStartOf(today, current.weekStart);
    let shiftCount = 0;
    for (const weekStart of [thisWeek, addDays(thisWeek, 7)]) {
      shiftCount += (
        await addShiftsFromTemplates(ctx, { siteId: site!.id, weekStart }, { isSample: true }, tx)
      ).added;
      await assignPeopleToTemplate(
        ctx,
        { siteId: site!.id, weekStart, templateId: first.id, personIds: ids.slice(0, 4) },
        { isSample: true },
        tx,
      );
      await assignPeopleToTemplate(
        ctx,
        { siteId: site!.id, weekStart, templateId: second.id, personIds: ids.slice(5, 8) },
        { isSample: true },
        tx,
      );
    }
    await publishWeek(ctx, { siteId: site!.id, weekStart: thisWeek }, tx);
    await tx
      .update(settings)
      .set({ sampleLoadedAt: new Date(), updatedAt: new Date() })
      .where(eq(settings.orgId, ctx.orgId));
    await logActivity(tx, ctx, {
      verb: 'sample.loaded',
      entityType: 'settings',
      after: { siteId: site!.id, people: ids.length, shifts: shiftCount },
    });
    return { siteId: site!.id, people: ids.length, shifts: shiftCount };
  });
});

/**
 * Waits for the punches that sample people, or anyone at a sample site, are saving right now, and holds back the next
 * ones (F-189). The order is the one of a punch: the lock of the person first, then the site its row points at.
 */
async function lockSamplePunches(
  tx: Executor,
  orgId: string,
  siteIds: readonly string[],
  personIds: readonly string[],
): Promise<void> {
  const known = new Set(personIds);
  if (siteIds.length > 0) {
    for (const table of [punches, timeDays]) {
      const rows = await tx
        .selectDistinct({ id: table.personId })
        .from(table)
        .where(and(eq(table.orgId, orgId), inArray(table.siteId, [...siteIds])));
      for (const row of rows) known.add(row.id);
    }
  }
  for (const id of [...known].sort())
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-punch:${id}`}))`);
  if (siteIds.length > 0)
    await tx
      .select({ id: sites.id })
      .from(sites)
      .where(and(eq(sites.orgId, orgId), inArray(sites.id, [...siteIds])))
      .orderBy(sites.id)
      .for('update');
}

/**
 * Removes every sample row and only those: sample people with their private and pay rows, the sample
 * site with its areas, templates, weeks, shifts, assignments and requests, and anything else that
 * pointed at them. A real person whose home site is the sample site stops it with a plain message.
 */
export const clearSampleData = scoped(async function clearSampleData(
  ctx: DomainContext,
): Promise<{ readonly people: number; readonly shifts: number }> {
  await requireCrew(ctx, 'sample:manage');
  return inTx(async (tx) => {
    await lockRulesAndApprovals(tx, ctx.orgId);
    const org = ctx.orgId;
    const siteIds = (
      await tx
        .select({ id: sites.id })
        .from(sites)
        .where(and(eq(sites.orgId, org), eq(sites.isSample, true)))
    ).map((row) => row.id);
    const personIds = (
      await tx
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.orgId, org), eq(people.isSample, true)))
    ).map((row) => row.id);
    await lockSamplePunches(tx, org, siteIds, personIds);
    const inSites = (column: AnyPgColumn): SQL =>
      siteIds.length > 0 ? inArray(column, siteIds) : sql`false`;
    const inPeople = (column: AnyPgColumn): SQL =>
      personIds.length > 0 ? inArray(column, personIds) : sql`false`;
    if (siteIds.length > 0) {
      const [real] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(people)
        .where(
          and(
            eq(people.orgId, org),
            eq(people.isSample, false),
            isNull(people.deletedAt),
            inSites(people.homeSiteId),
          ),
        );
      if ((real?.n ?? 0) > 0)
        throw conflict(
          `${real!.n} of your own ${real!.n === 1 ? 'person has' : 'people have'} the sample site as their home site. Move them to a real site first.`,
        );
      // A removed person cannot be moved by hand: they go to the default site, so the sample site can leave.
      const [home] = await tx
        .select({ id: sites.id })
        .from(sites)
        .where(
          and(
            eq(sites.orgId, org),
            eq(sites.isDefault, true),
            eq(sites.isSample, false),
            isNull(sites.deletedAt),
          ),
        );
      if (home)
        await tx
          .update(people)
          .set({ homeSiteId: home.id, usualAreaId: null })
          .where(and(eq(people.orgId, org), eq(people.isSample, false), inSites(people.homeSiteId)));
    }
    const shiftIds = (
      await tx
        .select({ id: shifts.id })
        .from(shifts)
        .where(and(eq(shifts.orgId, org), or(eq(shifts.isSample, true), inSites(shifts.siteId))))
    ).map((row) => row.id);
    const inShifts = (column: AnyPgColumn): SQL =>
      shiftIds.length > 0 ? inArray(column, shiftIds) : sql`false`;

    // Clock rows (Phase 3) of sample people or at the sample site. Punches and edits are append only,
    // so this purge says so for this transaction only (the 0004 triggers let it through).
    const clockPeople =
      personIds.length > 0
        ? sql`person_id in (${sql.join(
            personIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`
        : sql`false`;
    const clockSites =
      siteIds.length > 0
        ? sql`site_id in (${sql.join(
            siteIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`
        : sql`false`;
    await tx.execute(sql`select set_config('crew.allow_purge', 'on', true)`);
    await tx.execute(
      sql`update crew.punches set superseded_by_edit_id = null where org_id = ${org} and (${clockPeople} or ${clockSites} or is_sample)`,
    );
    await tx.execute(
      sql`delete from crew.punch_edits where org_id = ${org} and (${clockPeople} or ${clockSites})`,
    );
    await tx.execute(
      sql`delete from crew.punches where org_id = ${org} and (${clockPeople} or ${clockSites} or is_sample)`,
    );
    await tx.execute(
      sql`delete from crew.time_segments where org_id = ${org} and (${clockPeople} or ${clockSites})`,
    );
    await tx.execute(
      sql`delete from crew.time_days where org_id = ${org} and (${clockPeople} or ${clockSites})`,
    );
    await tx.execute(sql`delete from crew.kiosk_devices where org_id = ${org} and ${clockSites}`);
    await tx.execute(sql`select set_config('crew.allow_purge', 'off', true)`);
    await tx
      .delete(shiftRequests)
      .where(
        and(
          eq(shiftRequests.orgId, org),
          or(
            eq(shiftRequests.isSample, true),
            inShifts(shiftRequests.shiftId),
            inShifts(shiftRequests.toShiftId),
            inPeople(shiftRequests.fromPersonId),
            inPeople(shiftRequests.toPersonId),
          ),
        ),
      );
    await tx
      .delete(shiftAssignments)
      .where(
        and(
          eq(shiftAssignments.orgId, org),
          or(
            eq(shiftAssignments.isSample, true),
            inShifts(shiftAssignments.shiftId),
            inPeople(shiftAssignments.personId),
          ),
        ),
      );
    await tx
      .update(people)
      .set({ leadPersonId: null })
      .where(and(eq(people.orgId, org), eq(people.isSample, false), inPeople(people.leadPersonId)));
    await tx
      .update(shifts)
      .set({ leadPersonId: null })
      .where(and(eq(shifts.orgId, org), inPeople(shifts.leadPersonId)));
    const gone = await tx
      .delete(shifts)
      .where(and(eq(shifts.orgId, org), inShifts(shifts.id)))
      .returning({ id: shifts.id });
    await tx
      .update(sites)
      .set({ defaultTemplateId: null })
      .where(
        and(
          eq(sites.orgId, org),
          or(
            inSites(sites.id),
            sql`${sites.defaultTemplateId} in (select id from crew.shift_templates where org_id = ${org} and is_sample)`,
          ),
        ),
      );
    await tx
      .delete(shiftTemplates)
      .where(
        and(
          eq(shiftTemplates.orgId, org),
          or(eq(shiftTemplates.isSample, true), inSites(shiftTemplates.siteId)),
        ),
      );
    await tx
      .delete(scheduleWeeks)
      .where(
        and(
          eq(scheduleWeeks.orgId, org),
          or(eq(scheduleWeeks.isSample, true), inSites(scheduleWeeks.siteId)),
        ),
      );
    await tx.delete(outboxEmail).where(and(eq(outboxEmail.orgId, org), inPeople(outboxEmail.personId)));
    await tx
      .update(agencySubmissions)
      .set({ personId: null })
      .where(and(eq(agencySubmissions.orgId, org), inPeople(agencySubmissions.personId)));
    const removedPeople = await tx
      .delete(people)
      .where(and(eq(people.orgId, org), inPeople(people.id)))
      .returning({ id: people.id });
    if (siteIds.length > 0) {
      await tx
        .update(userPrefs)
        .set({ defaultSiteId: null })
        .where(and(eq(userPrefs.orgId, org), inSites(userPrefs.defaultSiteId)));
      const linkIds = (
        await tx
          .select({ id: agencyLinks.id })
          .from(agencyLinks)
          .where(and(eq(agencyLinks.orgId, org), inSites(agencyLinks.siteId)))
      ).map((row) => row.id);
      if (linkIds.length > 0) {
        await tx
          .delete(agencySubmissions)
          .where(and(eq(agencySubmissions.orgId, org), inArray(agencySubmissions.linkId, linkIds)));
        await tx.delete(agencyLinks).where(and(eq(agencyLinks.orgId, org), inArray(agencyLinks.id, linkIds)));
      }
      const ruleIds = (
        await tx
          .select({ id: siteRules.id })
          .from(siteRules)
          .where(and(eq(siteRules.orgId, org), inSites(siteRules.siteId)))
      ).map((row) => row.id);
      if (ruleIds.length > 0) {
        await tx
          .delete(breakRules)
          .where(and(eq(breakRules.orgId, org), inArray(breakRules.siteRuleId, ruleIds)));
        await tx.delete(siteRules).where(and(eq(siteRules.orgId, org), inArray(siteRules.id, ruleIds)));
      }
    }
    await tx
      .update(people)
      .set({ usualAreaId: null })
      .where(
        and(
          eq(people.orgId, org),
          sql`${people.usualAreaId} in (select id from crew.areas where org_id = ${org} and is_sample)`,
        ),
      );
    await tx
      .delete(areas)
      .where(and(eq(areas.orgId, org), or(eq(areas.isSample, true), inSites(areas.siteId))));
    await tx.delete(sites).where(and(eq(sites.orgId, org), inSites(sites.id)));
    // Activity about sample rows goes with them; the "loaded" and "cleared" lines stay as the record.
    const entityIds = [...personIds, ...siteIds, ...shiftIds];
    if (entityIds.length > 0)
      await tx.delete(activity).where(and(eq(activity.orgId, org), inArray(activity.entityId, entityIds)));
    await tx
      .update(settings)
      .set({ sampleLoadedAt: null, updatedAt: new Date() })
      .where(eq(settings.orgId, org));
    await logActivity(tx, ctx, {
      verb: 'sample.cleared',
      entityType: 'settings',
      before: { people: removedPeople.length, shifts: gone.length },
    });
    return { people: removedPeople.length, shifts: gone.length };
  });
});
