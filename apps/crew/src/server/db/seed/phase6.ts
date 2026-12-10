/**
 * Phase 6 seed (docs/crew/SPEC.md section 10, org `kitstak`): certifications and skills, through the real
 * domain functions.
 *   - Certification types: Forklift (36 months, card copy needed), Reach truck (36), Hazmat (24).
 *   - Cards: Forklift for every third person and every seasonal person, Reach truck and Hazmat for a few,
 *     with earned dates spread over the last three years. The story: 2 cards end within 30 days (a Forklift
 *     card in 9 days, a Reach truck card in 21) and 1 Forklift card ended 12 days ago, held by a seasonal
 *     person at MLT1. Some cards carry a copy (a small image).
 *   - Skills: 3 kits and 2 lines, levels for most people.
 *   - Requirements: Receiving at each site needs a Forklift card; Kitting line 2 needs the Kitting line 2
 *     skill at Can do it; Shipping at MLT1 needs Hazmat.
 *   - Next week at MLT1 (the draft): a Receiving shift on Tuesday for 2 people, one with a good Forklift card
 *     and the expired card holder, put on with a typed reason, so the grid shows the warning.
 *   - The card notices run once, so supervisors see the ending and expired cards in their notices.
 * Idempotent: types, skills and requirements are found by code or name; cards and levels are made only
 * while the org has none; the Receiving shift only while next week has none.
 */
import 'server-only';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  people,
  personCertifications,
  personSkills,
  requirements,
  shifts,
  sites,
} from '@/server/db/schema';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { sendCertNotices } from '@/server/domain/cert-notices';
import { assignPerson, createShift } from '@/server/domain/schedule';
import {
  addRequirement,
  liveCertTypes,
  liveSkills,
  saveCertification,
  saveCertType,
  saveSkill,
  setSkillLevel,
  uploadCard,
} from '@/server/domain/skills';
import { clearanceFor, clearanceKey } from '@/server/domain/skills-core';
import { addDays } from '@/lib/dates';
import { certStatus, type SkillKind } from '@/lib/certs';
import { weekStartOf } from '@/lib/time/zone';

export interface Phase6Summary {
  readonly types: number;
  readonly skills: number;
  readonly cards: number;
  readonly levels: number;
  readonly requirements: number;
  readonly receivingShift: string;
  readonly notices: number;
  readonly checks: readonly string[];
}

const TYPES = [
  { code: 'FORKLIFT', name: 'Forklift', validMonths: 36, cardRequired: true },
  { code: 'REACH', name: 'Reach truck', validMonths: 36, cardRequired: false },
  { code: 'HAZMAT', name: 'Hazmat', validMonths: 24, cardRequired: false },
] as const;

const SKILLS: readonly { readonly kind: SkillKind; readonly name: string; readonly area?: string }[] = [
  { kind: 'kit', name: 'Kit A100 holiday gift set' },
  { kind: 'kit', name: 'Kit B220 subscription box' },
  { kind: 'kit', name: 'Kit C310 sample pack' },
  { kind: 'line', name: 'Kitting line 1', area: 'KIT1' },
  { kind: 'line', name: 'Kitting line 2', area: 'KIT2' },
];

/** A 1 by 1 PNG, the card copy stand in for the demo. */
const SAMPLE_CARD = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

/** The earned date that makes a card of `months` end `endsIn` days from today. */
export function earnedFor(today: string, months: number, endsIn: number): string {
  const end = addDays(today, endsIn);
  const [y, m, d] = addDays(end, 1).split('-').map(Number) as [number, number, number];
  const total = m - 1 - months;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

export const seedPhase6 = scoped(async function seedPhase6(ctx: DomainContext): Promise<Phase6Summary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const siteRows = await db
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), eq(sites.isSample, false)))
    .orderBy(asc(sites.code));
  const mlt1 = siteRows.find((site) => site.code.toUpperCase() === 'MLT1');
  if (!mlt1) throw new Error('Seed: site MLT1 is missing.');
  const today = todayInZone(mlt1.timezone);

  // 1. Certification types and the skills list, found by code and name.
  const haveTypes = await liveCertTypes(db, ctx.orgId);
  for (const type of TYPES)
    if (!haveTypes.some((row) => row.code === type.code)) await saveCertType(ctx, { ...type, warnDays: 30 });
  const types = new Map((await liveCertTypes(db, ctx.orgId)).map((row) => [row.code, row]));
  const areaRows = await db
    .select({ id: areas.id, code: areas.code, siteId: areas.siteId })
    .from(areas)
    .where(and(eq(areas.orgId, ctx.orgId), isNull(areas.deletedAt)));
  const areaOf = (siteId: string, code: string) =>
    areaRows.find((area) => area.siteId === siteId && area.code.toUpperCase() === code)?.id ?? null;
  const haveSkills = await liveSkills(db, ctx.orgId);
  for (const skill of SKILLS)
    if (!haveSkills.some((row) => row.kind === skill.kind && row.name === skill.name))
      await saveSkill(ctx, {
        kind: skill.kind,
        name: skill.name,
        areaId: skill.area ? areaOf(mlt1.id, skill.area) : null,
      });
  const skillRows = await liveSkills(db, ctx.orgId);
  const skillId = (name: string) => skillRows.find((row) => row.name === name)!.id;

  // 2. Requirements on areas.
  let requirementCount = 0;
  const need = async (
    targetId: string | null,
    input: { certTypeId?: string; skillId?: string; minLevel?: number },
  ) => {
    if (!targetId) return;
    const [has] = await db
      .select({ id: requirements.id })
      .from(requirements)
      .where(
        and(
          eq(requirements.orgId, ctx.orgId),
          eq(requirements.targetId, targetId),
          input.certTypeId
            ? eq(requirements.certTypeId, input.certTypeId)
            : eq(requirements.skillId, input.skillId!),
        ),
      );
    if (!has) await addRequirement(ctx, { targetType: 'area', targetId, ...input });
    requirementCount += 1;
  };
  for (const site of siteRows.filter((row) => ['MLT1', 'KS2'].includes(row.code.toUpperCase()))) {
    await need(areaOf(site.id, 'RECV'), { certTypeId: types.get('FORKLIFT')!.id });
    await need(areaOf(site.id, 'KIT2'), { skillId: skillId('Kitting line 2'), minLevel: 1 });
  }
  await need(areaOf(mlt1.id, 'SHIP'), { certTypeId: types.get('HAZMAT')!.id });

  // 3. Cards and levels, made once.
  const crew = await db
    .select({ id: people.id, number: people.number, kind: people.kind, homeSiteId: people.homeSiteId })
    .from(people)
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
        eq(people.isSample, false),
        sql`${people.source} = 'system' and ${people.sourceRef} like 'seed:person:%'`,
      ),
    )
    .orderBy(asc(people.number));
  const seasonalMlt = crew.filter((person) => person.kind === 'seasonal' && person.homeSiteId === mlt1.id);
  const expiredHolder = seasonalMlt[0] ?? crew.find((person) => person.homeSiteId === mlt1.id)!;
  const goodReceiver =
    seasonalMlt[1] ?? crew.find((person) => person.homeSiteId === mlt1.id && person.id !== expiredHolder.id)!;
  const [anyCard] = await db
    .select({ id: personCertifications.id })
    .from(personCertifications)
    .where(eq(personCertifications.orgId, ctx.orgId))
    .limit(1);
  let cards = 0;
  let levels = 0;
  if (!anyCard) {
    const forklift = types.get('FORKLIFT')!;
    const reach = types.get('REACH')!;
    const hazmat = types.get('HAZMAT')!;
    const story = new Set([expiredHolder.id]);
    const add = async (personId: string, type: typeof forklift, earnedOn: string, withCopy: boolean) => {
      const made = await saveCertification(ctx, { personId, typeId: type.id, earnedOn });
      if (withCopy)
        await uploadCard(ctx, {
          certId: made.id,
          name: `${type.code.toLowerCase()}-card.png`,
          contentType: 'image/png',
          bytes: SAMPLE_CARD,
        });
      cards += 1;
      return made.id;
    };
    // The story: one Forklift card ended 12 days ago, one Forklift card ends in 9 days, one Reach truck card in 21.
    await add(expiredHolder.id, forklift, earnedFor(today, 36, -12), true);
    const others = crew.filter((person) => !story.has(person.id));
    const endingForklift = others.find((person, index) => index % 3 === 0 && person.id !== goodReceiver.id)!;
    await add(endingForklift.id, forklift, earnedFor(today, 36, 9), true);
    const endingReach = others.find((person, index) => index % 5 === 1)!;
    await add(endingReach.id, reach, earnedFor(today, 36, 21), false);
    for (const [index, person] of others.entries()) {
      if (person.id === endingForklift.id) continue;
      // Good cards: earned between 2 and 30 months ago.
      const earned = (months: number) => addDays(today, -Math.round(months * 30.4));
      if (index % 3 === 0 || person.kind === 'seasonal')
        await add(person.id, forklift, earned(2 + (index % 28)), index % 2 === 0);
      if (index % 7 === 2 && person.id !== endingReach.id)
        await add(person.id, reach, earned(4 + (index % 20)), false);
      if (index % 9 === 4) await add(person.id, hazmat, earned(1 + (index % 12)), false);
    }
    // Levels: most people on one or two kits, the line they work, and a few who can train others.
    for (const [index, person] of crew.entries()) {
      const picks: [string, number][] = [];
      picks.push([
        SKILLS[index % 3]!.name,
        index % 11 === 0 ? 3 : index % 4 === 0 ? 0 : index % 3 === 0 ? 2 : 1,
      ]);
      if (index % 2 === 0) picks.push([SKILLS[(index + 1) % 3]!.name, index % 5 === 0 ? 2 : 1]);
      if (person.kind !== 'seasonal')
        picks.push([
          index % 2 === 0 ? 'Kitting line 1' : 'Kitting line 2',
          index % 6 === 0 ? 3 : index % 4 === 1 ? 0 : 2,
        ]);
      for (const [name, level] of picks) {
        await setSkillLevel(ctx, { personId: person.id, skillId: skillId(name), level });
        levels += 1;
      }
    }
  }

  // 4. Next week at MLT1: a Receiving shift with the expired card holder on it (the warning shows on the grid).
  const nextWeek = addDays(weekStartOf(today, mlt1.weekStart), 7);
  const receiving = areaOf(mlt1.id, 'RECV');
  let receivingShift = 'skipped';
  if (receiving) {
    const [has] = await db
      .select({ id: shifts.id })
      .from(shifts)
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.siteId, mlt1.id),
          eq(shifts.weekStart, nextWeek),
          eq(shifts.areaId, receiving),
          isNull(shifts.deletedAt),
        ),
      );
    if (has) receivingShift = 'kept';
    else {
      const made = await createShift(ctx, {
        siteId: mlt1.id,
        workDate: addDays(nextWeek, 2),
        startTime: '06:00',
        endTime: '14:30',
        unpaidBreakMinutes: 30,
        headcount: 2,
        areaId: receiving,
        note: 'Truck day: two containers',
      });
      await assignPerson(ctx, { shiftId: made.id, personId: goodReceiver.id, overrideReason: null });
      await assignPerson(ctx, {
        shiftId: made.id,
        personId: expiredHolder.id,
        overrideReason: 'Renewal class is booked. Works next to a cleared driver until then.',
      });
      receivingShift = 'made';
    }
  }

  // 5. The card notices, once.
  const notices = await db.transaction((tx) => sendCertNotices(tx, ctx.orgId));

  // 6. Checks: the story statuses, and the grid warning on the expired card holder.
  const checks: string[] = [];
  const live = await db
    .select({
      personId: personCertifications.personId,
      expiresOn: personCertifications.expiresOn,
      typeId: personCertifications.typeId,
      soon: personCertifications.warnedSoonAt,
      expired: personCertifications.warnedExpiredAt,
    })
    .from(personCertifications)
    .where(and(eq(personCertifications.orgId, ctx.orgId), isNull(personCertifications.deletedAt)));
  const ending = live.filter((card) => certStatus(card.expiresOn, today, 30) === 'ending').length;
  const expired = live.filter((card) => certStatus(card.expiresOn, today, 30) === 'expired').length;
  if (ending !== 2) checks.push(`expected 2 cards ending within 30 days, found ${ending}`);
  if (expired !== 1) checks.push(`expected 1 expired card, found ${expired}`);
  if (live.some((card) => certStatus(card.expiresOn, today, 30) !== 'good' && !card.soon && !card.expired))
    checks.push('a card that ends soon was never told');
  if (receiving) {
    const [shift] = await db
      .select({ id: shifts.id })
      .from(shifts)
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.weekStart, nextWeek),
          eq(shifts.areaId, receiving),
          isNull(shifts.deletedAt),
        ),
      );
    const warnings = shift
      ? await clearanceFor(db, ctx.orgId, [
          { personId: expiredHolder.id, shiftId: shift.id },
          { personId: goodReceiver.id, shiftId: shift.id },
        ])
      : new Map();
    if (!shift || (warnings.get(clearanceKey(expiredHolder.id, shift.id)) ?? []).length !== 1)
      checks.push('the expired card holder on Receiving shows no warning');
    if (shift && (warnings.get(clearanceKey(goodReceiver.id, shift.id)) ?? []).length !== 0)
      checks.push('the cleared driver on Receiving shows a warning');
  }
  const [skillCount] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(personSkills)
    .where(eq(personSkills.orgId, ctx.orgId));
  return {
    types: types.size,
    skills: skillRows.length,
    cards: cards || live.length,
    levels: levels || (skillCount?.n ?? 0),
    requirements: requirementCount,
    receivingShift,
    notices: notices.notices,
    checks:
      checks.length > 0 ? checks : [`ok (expired: ${expiredHolder.number}, cleared: ${goodReceiver.number})`],
  };
});
