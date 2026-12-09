/**
 * Phase 2 seed (docs/crew/SPEC.md section 10, org `kitstak`): the shift templates First, Second and
 * Weekend per site, last week and this week published, and next week a draft with 4 open slots at
 * MLT1. Everything goes through the domain layer. Idempotent: templates are found by code, a
 * template day that has its shift is skipped, a person already on a shift stays, and a publish with
 * nothing new tells nobody. Next week is only filled when the seed finds it empty, so edits are kept.
 */
import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, shifts, sites } from '@/server/db/schema';
import { inTx, todayInZone, type DomainContext } from '@/server/domain/_shared';
import { publishWeek } from '@/server/domain/publish';
import {
  addShiftsFromTemplates,
  assignPeopleToTemplate,
  getScheduleWeek,
  updateShift,
} from '@/server/domain/schedule';
import { createTemplate, listTemplates } from '@/server/domain/templates';
import { addDays } from '@/lib/dates';
import { weekStartOf } from '@/lib/time/zone';

export const SEED_TEMPLATES = [
  { code: 'FIRST', name: 'First', startTime: '06:00', endTime: '14:30', weekdays: [1, 2, 3, 4, 5] },
  { code: 'SECOND', name: 'Second', startTime: '14:30', endTime: '23:00', weekdays: [1, 2, 3, 4, 5] },
  { code: 'WKND', name: 'Weekend', startTime: '07:00', endTime: '15:30', weekdays: [0, 6] },
] as const;

/** Open slots the draft of next week shows (SPEC 10). */
export const SEED_OPEN_SLOTS = 4;
const OPEN_SLOT_SITE = 'MLT1';

export interface Phase2Summary {
  readonly templates: number;
  readonly shiftsAdded: number;
  readonly assigned: number;
  readonly published: number;
  readonly openSlots: number;
}

/** Who works what: of the weekday people every fourth is on Second, the rest on First; seasonal people work the weekend. */
export function crewFor(numbers: readonly { readonly id: string; readonly kind: string }[]): {
  readonly first: string[];
  readonly second: string[];
  readonly weekend: string[];
} {
  const weekend = numbers.filter((person) => person.kind === 'seasonal').map((person) => person.id);
  const weekday = numbers.filter((person) => person.kind !== 'seasonal');
  return {
    first: weekday.filter((_, index) => index % 4 !== 3).map((person) => person.id),
    second: weekday.filter((_, index) => index % 4 === 3).map((person) => person.id),
    weekend,
  };
}

export const seedPhase2 = scoped(async function seedPhase2(ctx: DomainContext): Promise<Phase2Summary> {
  const siteRows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), eq(sites.isSample, false)));
  let templates = 0;
  let shiftsAdded = 0;
  let assigned = 0;
  let published = 0;
  let openSlots = 0;
  for (const site of siteRows.filter((row) => ['MLT1', 'KS2'].includes(row.code.toUpperCase()))) {
    await inTx(async (tx) => {
      const have = new Map(
        (await listTemplates(ctx, { siteId: site.id }, tx)).map((row) => [row.code, row.id]),
      );
      for (const template of SEED_TEMPLATES) {
        if (!have.has(template.code))
          have.set(
            template.code,
            (
              await createTemplate(
                ctx,
                {
                  siteId: site.id,
                  ...template,
                  unpaidBreakMinutes: 30,
                  defaultHeadcount: 1,
                  isDefault: template.code === 'FIRST',
                },
                {},
                tx,
              )
            ).id,
          );
        templates += 1;
      }
      const crew = crewFor(
        await tx
          .select({ id: people.id, kind: people.kind })
          .from(people)
          .where(
            and(
              eq(people.orgId, ctx.orgId),
              eq(people.homeSiteId, site.id),
              eq(people.status, 'active'),
              eq(people.isSample, false),
              isNull(people.deletedAt),
              sql`${people.source} = 'system' and ${people.sourceRef} like 'seed:person:%'`,
            ),
          )
          .orderBy(people.number),
      );
      const thisWeek = weekStartOf(todayInZone(site.timezone), site.weekStart);
      for (const weekStart of [addDays(thisWeek, -7), thisWeek, addDays(thisWeek, 7)]) {
        const [has] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(shifts)
          .where(
            and(
              eq(shifts.orgId, ctx.orgId),
              eq(shifts.siteId, site.id),
              eq(shifts.weekStart, weekStart),
              isNull(shifts.deletedAt),
            ),
          );
        if ((has?.n ?? 0) > 0) continue;
        const plan = [
          { templateId: have.get('FIRST')!, personIds: crew.first },
          { templateId: have.get('SECOND')!, personIds: crew.second },
          { templateId: have.get('WKND')!, personIds: crew.weekend },
        ].filter((entry) => entry.personIds.length > 0);
        shiftsAdded += (
          await addShiftsFromTemplates(
            ctx,
            { siteId: site.id, weekStart, templateIds: plan.map((entry) => entry.templateId) },
            {},
            tx,
          )
        ).added;
        for (const entry of plan)
          assigned += (await assignPeopleToTemplate(ctx, { siteId: site.id, weekStart, ...entry }, {}, tx))
            .assigned;
      }
      for (const weekStart of [addDays(thisWeek, -7), thisWeek]) {
        const result = await publishWeek(ctx, { siteId: site.id, weekStart, email: false }, tx);
        if (!result.unchanged) published += 1;
      }
    });
    if (site.code.toUpperCase() !== OPEN_SLOT_SITE) continue;
    // Next week: exactly 4 open slots on the first shifts, only while it is the draft the seed made.
    const next = addDays(weekStartOf(todayInZone(site.timezone), site.weekStart), 7);
    let week = await getScheduleWeek(ctx, { siteId: site.id, week: next });
    const open = () => week.days.reduce((sum, day) => sum + day.openSlots, 0);
    if (week.state.publishCount === 0 && open() === 0) {
      for (const shift of week.shifts.filter((row) => row.templateCode === 'FIRST').slice(0, SEED_OPEN_SLOTS))
        await updateShift(ctx, shift.id, shift.version, { headcount: shift.headcount + 1 });
      week = await getScheduleWeek(ctx, { siteId: site.id, week: next });
    }
    openSlots = open();
  }
  return { templates, shiftsAdded, assigned, published, openSlots };
});
