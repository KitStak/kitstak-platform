/**
 * What the skills screens read (docs/crew/SPEC.md 3.2, 4.10, 6.1 `/skills`, the person Skills tab, `/me`, Home):
 *   - the matrix: people down, certifications and skills across, each cell a status or a level;
 *   - Ending soon: cards that end in the next 60 days or already ended, without the ones this reader snoozed;
 *   - certification types and the skills list with how many people hold each;
 *   - what each area and shift template needs (requirements);
 *   - one person's cards and skills, my own cards, and the Home count of cards ending in 30 days.
 * Sight (3.2): certifications and skills are seen by every Crew role (a lead their crew, a supervisor their
 * sites). Card copies open for the people who manage skills at the person's site and for the person.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { and, asc, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  certificationTypes,
  dismissals,
  people,
  personCertifications,
  personSkills,
  shiftTemplates,
  sites,
  skills,
} from '@/server/db/schema';
import { notFound } from '@/server/errors';
import { fileNames } from './files';
import { addDays } from '@/lib/dates';
import { formatTimeOfDay } from '@/lib/time/zone';
import {
  certStatus,
  ENDING_SOON_DAYS,
  SKILL_KIND_LABELS,
  levelLabel,
  type CertStatus,
  type RequirementTarget,
  type SkillKind,
} from '@/lib/certs';
import { exportFileName, toCsv } from '@/lib/csv/write';
import { CERT_COLUMNS, SKILL_COLUMNS } from '@/lib/csv/skill-files';
import { crewAccessFor, requireCrew, requireSelf, type CrewAccess } from './access';
import { peopleScope, siteInScope } from './people';
import { personName } from './schedule-dto';
import { cardUrl, liveCertTypes, liveSkills, SNOOZE_KIND } from './skills';
import { requirementRows } from './skills-core';
import { isUuid, todayInZone, type DomainContext } from './_shared';

export interface CertTypeDto {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly validMonths: number | null;
  readonly warnDays: number;
  readonly cardRequired: boolean;
  readonly version: number;
  readonly holders: number;
  readonly ending: number;
  readonly expired: number;
}

export interface SkillDto {
  readonly id: string;
  readonly kind: SkillKind;
  readonly kindLabel: string;
  readonly name: string;
  readonly areaId: string | null;
  readonly areaName: string | null;
  readonly version: number;
  readonly people: number;
}

export interface CertCellDto {
  readonly id: string;
  readonly typeId: string;
  readonly earnedOn: string | null;
  readonly expiresOn: string | null;
  readonly status: CertStatus;
  readonly note: string | null;
  readonly hasCard: boolean;
  /** Only for readers who may open the card copy. */
  readonly cardUrl: string | null;
  readonly cardName: string | null;
  readonly version: number;
}

export interface MatrixRow {
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly areaName: string | null;
  readonly kind: string;
  /** Per certification type id, the card that lasts longest (or none). */
  readonly certs: Readonly<Record<string, CertCellDto>>;
  /** Per skill id, the level. */
  readonly skills: Readonly<Record<string, number>>;
}

export interface EndingDto extends CertCellDto {
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly siteName: string;
  readonly typeName: string;
  readonly daysLeft: number;
}

export interface RequirementDto {
  readonly id: string;
  readonly targetType: RequirementTarget;
  readonly targetId: string;
  readonly certTypeId: string | null;
  readonly skillId: string | null;
  readonly minLevel: number | null;
  /** "Forklift card" or "Kit A100 at Can do it". */
  readonly needs: string;
}

export interface TargetDto {
  readonly id: string;
  readonly type: RequirementTarget;
  readonly name: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly detail: string | null;
  readonly needs: readonly RequirementDto[];
}

export interface SkillsPageDto {
  readonly today: string;
  readonly sites: readonly { readonly id: string; readonly name: string }[];
  readonly siteId: string | null;
  readonly types: readonly CertTypeDto[];
  readonly skills: readonly SkillDto[];
  readonly rows: readonly MatrixRow[];
  readonly ending: readonly EndingDto[];
  readonly snoozed: number;
  readonly targets: readonly TargetDto[];
  readonly areas: readonly { readonly id: string; readonly name: string; readonly siteName: string }[];
  readonly can: { readonly manage: boolean; readonly types: boolean; readonly cards: boolean };
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function needsLabel(row: {
  readonly typeName: string | null;
  readonly skillName: string | null;
  readonly minLevel: number | null;
}): string {
  return row.typeName
    ? `${row.typeName} card`
    : `${row.skillName ?? 'A skill'} at ${levelLabel(row.minLevel ?? 1)}`;
}

/** The sites a reader works with, default first. */
async function sitesFor(access: CrewAccess, orgId: string) {
  const rows = await db
    .select({ id: sites.id, name: sites.name, timezone: sites.timezone, isDefault: sites.isDefault })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(asc(sites.name));
  return rows
    .filter((site) => siteInScope(access, site.id))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}

type CertRow = { cert: typeof personCertifications.$inferSelect; cardName: string | null };

async function certRowsFor(orgId: string, personIds: readonly string[]): Promise<CertRow[]> {
  if (personIds.length === 0) return [];
  const certs = await db
    .select({ cert: personCertifications })
    .from(personCertifications)
    .where(
      and(
        eq(personCertifications.orgId, orgId),
        inArray(personCertifications.personId, [...personIds]),
        isNull(personCertifications.deletedAt),
      ),
    )
    .orderBy(asc(personCertifications.expiresOn));
  const names = await fileNames(
    db,
    orgId,
    certs.flatMap((row) => (row.cert.cardAttachmentId ? [row.cert.cardAttachmentId] : [])),
  );
  return certs.map((row) => ({
    cert: row.cert,
    cardName: row.cert.cardAttachmentId ? (names.get(row.cert.cardAttachmentId) ?? null) : null,
  }));
}

function toCell(row: CertRow, today: string, warnDays: number, openCard: boolean): CertCellDto {
  const c = row.cert;
  return {
    id: c.id,
    typeId: c.typeId,
    earnedOn: c.earnedOn,
    expiresOn: c.expiresOn,
    status: certStatus(c.expiresOn, today, warnDays),
    note: c.note,
    hasCard: c.cardAttachmentId !== null,
    cardUrl: openCard && c.cardAttachmentId ? cardUrl(c.cardAttachmentId) : null,
    cardName: openCard ? row.cardName : null,
    version: c.version,
  };
}

/** The card that lasts longest wins the cell (never ending beats any date). */
const better = (a: CertCellDto, b: CertCellDto): CertCellDto =>
  a.expiresOn === null ? a : b.expiresOn === null ? b : a.expiresOn >= b.expiresOn ? a : b;

export const readSkillsPage = scoped(async function readSkillsPage(
  ctx: DomainContext,
  filters: { readonly siteId?: string | null } = {},
): Promise<SkillsPageDto> {
  const access = await requireCrew(ctx, 'crew:read');
  const siteList = await sitesFor(access, ctx.orgId);
  const siteId =
    filters.siteId && siteList.some((site) => site.id === filters.siteId) ? filters.siteId : null;
  const zone = siteList.find((site) => site.id === siteId)?.timezone ?? siteList[0]?.timezone ?? 'UTC';
  const today = todayInZone(zone);
  const manage = crewAllows(ctx, access, 'skills:manage');
  const [typeRows, skillRows] = await Promise.all([liveCertTypes(db, ctx.orgId), liveSkills(db, ctx.orgId)]);
  const peopleRows = await db
    .select({
      id: people.id,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      number: people.number,
      kind: people.kind,
      homeSiteId: people.homeSiteId,
      siteName: sites.name,
      areaName: areas.name,
    })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .leftJoin(areas, and(eq(areas.orgId, people.orgId), eq(areas.id, people.usualAreaId)))
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
        peopleScope(access),
        siteId ? eq(people.homeSiteId, siteId) : undefined,
      ),
    )
    .orderBy(asc(people.lastName), asc(people.firstName));
  const ids = peopleRows.map((row) => row.id);
  const warnBy = new Map(typeRows.map((type) => [type.id, type.warnDays]));
  const typeName = new Map(typeRows.map((type) => [type.id, type.name]));
  const certs = (await certRowsFor(ctx.orgId, ids)).filter((row) => warnBy.has(row.cert.typeId));
  const levels =
    ids.length > 0
      ? await db
          .select({
            personId: personSkills.personId,
            skillId: personSkills.skillId,
            level: personSkills.level,
          })
          .from(personSkills)
          .where(and(eq(personSkills.orgId, ctx.orgId), inArray(personSkills.personId, ids)))
      : [];
  const personBy = new Map(peopleRows.map((row) => [row.id, row]));
  const openCard = (personId: string) =>
    manage && siteInScope(access, personBy.get(personId)?.homeSiteId ?? '');

  const certMap = new Map<string, Record<string, CertCellDto>>();
  for (const row of certs) {
    const cell = toCell(row, today, warnBy.get(row.cert.typeId) ?? 30, openCard(row.cert.personId));
    const mine = certMap.get(row.cert.personId) ?? {};
    mine[cell.typeId] = mine[cell.typeId] ? better(mine[cell.typeId]!, cell) : cell;
    certMap.set(row.cert.personId, mine);
  }
  const levelMap = new Map<string, Record<string, number>>();
  for (const row of levels)
    levelMap.set(row.personId, { ...(levelMap.get(row.personId) ?? {}), [row.skillId]: row.level });

  const rows: MatrixRow[] = peopleRows.map((row) => ({
    personId: row.id,
    name: personName(row),
    number: row.number,
    siteId: row.homeSiteId,
    siteName: row.siteName,
    areaName: row.areaName,
    kind: row.kind,
    certs: certMap.get(row.id) ?? {},
    skills: levelMap.get(row.id) ?? {},
  }));

  // Ending soon: the best card per person and type that ends within 60 days or already ended.
  const snoozedIds = new Set(
    (
      await db
        .select({ targetId: dismissals.targetId })
        .from(dismissals)
        .where(
          and(
            eq(dismissals.orgId, ctx.orgId),
            eq(dismissals.kind, SNOOZE_KIND),
            eq(dismissals.userId, ctx.userId),
            or(isNull(dismissals.until), gt(dismissals.until, new Date())),
          ),
        )
    ).map((row) => row.targetId),
  );
  const horizon = addDays(today, ENDING_SOON_DAYS);
  const endingAll: EndingDto[] = rows.flatMap((row) =>
    Object.values(row.certs)
      .filter((cell) => cell.expiresOn !== null && cell.expiresOn <= horizon)
      .map((cell) => ({
        ...cell,
        personId: row.personId,
        name: row.name,
        number: row.number,
        siteName: row.siteName,
        typeName: typeName.get(cell.typeId) ?? 'Card',
        daysLeft: daysBetween(today, cell.expiresOn!),
      })),
  );
  const ending = endingAll
    .filter((entry) => !snoozedIds.has(entry.id))
    .sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name));

  const types: CertTypeDto[] = typeRows.map((type) => {
    const cells = rows.map((row) => row.certs[type.id]).filter((cell): cell is CertCellDto => Boolean(cell));
    return {
      id: type.id,
      code: type.code,
      name: type.name,
      validMonths: type.validMonths,
      warnDays: type.warnDays,
      cardRequired: type.cardRequired,
      version: type.version,
      holders: cells.filter((cell) => cell.status !== 'expired').length,
      ending: cells.filter((cell) => cell.status === 'ending').length,
      expired: cells.filter((cell) => cell.status === 'expired').length,
    };
  });
  const areaRows = await db
    .select({ id: areas.id, name: areas.name, siteId: areas.siteId })
    .from(areas)
    .where(and(eq(areas.orgId, ctx.orgId), isNull(areas.deletedAt), isNull(areas.archivedAt)))
    .orderBy(asc(areas.position), asc(areas.name));
  const areaName = new Map(areaRows.map((area) => [area.id, area.name]));
  const skillDtos: SkillDto[] = skillRows.map((skill) => ({
    id: skill.id,
    kind: skill.kind as SkillKind,
    kindLabel: SKILL_KIND_LABELS[skill.kind as SkillKind] ?? skill.kind,
    name: skill.name,
    areaId: skill.areaId,
    areaName: skill.areaId ? (areaName.get(skill.areaId) ?? null) : null,
    version: skill.version,
    people: rows.filter((row) => row.skills[skill.id] !== undefined).length,
  }));

  // What each area and shift template needs, for the sites in view.
  const siteName = new Map(siteList.map((site) => [site.id, site.name]));
  const inView = (id: string) => siteName.has(id) && (!siteId || id === siteId);
  const templateRows = await db
    .select({
      id: shiftTemplates.id,
      name: shiftTemplates.name,
      code: shiftTemplates.code,
      siteId: shiftTemplates.siteId,
      startTime: shiftTemplates.startTime,
      endTime: shiftTemplates.endTime,
    })
    .from(shiftTemplates)
    .where(
      and(
        eq(shiftTemplates.orgId, ctx.orgId),
        isNull(shiftTemplates.deletedAt),
        isNull(shiftTemplates.archivedAt),
      ),
    )
    .orderBy(asc(shiftTemplates.code));
  const areaTargets = areaRows.filter((area) => inView(area.siteId));
  const templateTargets = templateRows.filter((template) => inView(template.siteId));
  const reqs = await requirementRows(db, ctx.orgId, [
    ...areaTargets.map((area) => area.id),
    ...templateTargets.map((template) => template.id),
  ]);
  const reqBy = new Map<string, RequirementDto[]>();
  for (const req of reqs)
    reqBy.set(req.targetId, [
      ...(reqBy.get(req.targetId) ?? []),
      {
        id: req.id,
        targetType: req.targetType as RequirementTarget,
        targetId: req.targetId,
        certTypeId: req.certTypeId,
        skillId: req.skillId,
        minLevel: req.minLevel,
        needs: needsLabel(req),
      },
    ]);
  const targets: TargetDto[] = [
    ...areaTargets.map((area) => ({
      id: area.id,
      type: 'area' as const,
      name: area.name,
      siteId: area.siteId,
      siteName: siteName.get(area.siteId) ?? '',
      detail: null,
      needs: reqBy.get(area.id) ?? [],
    })),
    ...templateTargets.map((template) => ({
      id: template.id,
      type: 'shift_template' as const,
      name: template.name,
      siteId: template.siteId,
      siteName: siteName.get(template.siteId) ?? '',
      detail: `${formatTimeOfDay(template.startTime)} to ${formatTimeOfDay(template.endTime)}`,
      needs: reqBy.get(template.id) ?? [],
    })),
  ];
  return {
    today,
    sites: siteList.map((site) => ({ id: site.id, name: site.name })),
    siteId,
    types,
    skills: skillDtos,
    rows,
    ending,
    snoozed: endingAll.length - ending.length,
    targets,
    areas: areaRows
      .filter((area) => siteName.has(area.siteId))
      .map((area) => ({ id: area.id, name: area.name, siteName: siteName.get(area.siteId) ?? '' })),
    can: { manage, types: crewAllows(ctx, access, 'certtype:manage'), cards: manage },
  };
});

/* One person ------------------------------------------------------------------------------------- */

export interface PersonCertDto extends CertCellDto {
  readonly typeName: string;
  readonly cardRequired: boolean;
}

export interface PersonSkillsDto {
  readonly personId: string;
  readonly name: string;
  readonly today: string;
  readonly certs: readonly PersonCertDto[];
  readonly skills: readonly {
    readonly skillId: string;
    readonly name: string;
    readonly kind: SkillKind;
    readonly kindLabel: string;
    readonly level: number;
  }[];
  readonly types: readonly {
    readonly id: string;
    readonly name: string;
    readonly validMonths: number | null;
    readonly cardRequired: boolean;
  }[];
  readonly skillOptions: readonly {
    readonly id: string;
    readonly name: string;
    readonly kindLabel: string;
  }[];
  readonly canManage: boolean;
}

async function personCerts(
  orgId: string,
  personId: string,
  today: string,
  openCard: boolean,
): Promise<PersonCertDto[]> {
  const types = await liveCertTypes(db, orgId);
  const typeBy = new Map(types.map((type) => [type.id, type]));
  const rows = await certRowsFor(orgId, [personId]);
  return rows
    .filter((row) => typeBy.has(row.cert.typeId))
    .map((row) => {
      const type = typeBy.get(row.cert.typeId)!;
      return {
        ...toCell(row, today, type.warnDays, openCard),
        typeName: type.name,
        cardRequired: type.cardRequired,
      };
    })
    .sort(
      (a, b) =>
        a.typeName.localeCompare(b.typeName) || (b.expiresOn ?? '9999').localeCompare(a.expiresOn ?? '9999'),
    );
}

export const readPersonSkills = scoped(async function readPersonSkills(
  ctx: DomainContext,
  personId: string,
): Promise<PersonSkillsDto> {
  const access = await requireCrew(ctx, 'crew:read');
  if (!isUuid(personId)) throw notFound('That person');
  const [person] = await db
    .select({
      id: people.id,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      homeSiteId: people.homeSiteId,
      timezone: sites.timezone,
    })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        eq(people.id, personId),
        isNull(people.deletedAt),
        peopleScope(access),
      ),
    );
  if (!person) throw notFound('That person');
  const today = todayInZone(person.timezone);
  const manage = crewAllows(ctx, access, 'skills:manage') && siteInScope(access, person.homeSiteId);
  const [types, skillRows] = await Promise.all([liveCertTypes(db, ctx.orgId), liveSkills(db, ctx.orgId)]);
  const levels = await db
    .select({ skillId: personSkills.skillId, level: personSkills.level })
    .from(personSkills)
    .where(and(eq(personSkills.orgId, ctx.orgId), eq(personSkills.personId, person.id)));
  const levelBy = new Map(levels.map((row) => [row.skillId, row.level]));
  return {
    personId: person.id,
    name: personName(person),
    today,
    certs: await personCerts(ctx.orgId, person.id, today, manage || access.linkedPersonId === person.id),
    skills: skillRows
      .filter((skill) => levelBy.has(skill.id))
      .map((skill) => ({
        skillId: skill.id,
        name: skill.name,
        kind: skill.kind as SkillKind,
        kindLabel: SKILL_KIND_LABELS[skill.kind as SkillKind] ?? skill.kind,
        level: levelBy.get(skill.id)!,
      })),
    types: types.map((type) => ({
      id: type.id,
      name: type.name,
      validMonths: type.validMonths,
      cardRequired: type.cardRequired,
    })),
    skillOptions: skillRows.map((skill) => ({
      id: skill.id,
      name: skill.name,
      kindLabel: SKILL_KIND_LABELS[skill.kind as SkillKind] ?? skill.kind,
    })),
    canManage: manage,
  };
});

/** My own cards and when they end (`/me`), for any linked person whatever their role. */
export const readMyCerts = scoped(async function readMyCerts(ctx: DomainContext): Promise<{
  readonly today: string;
  readonly certs: readonly PersonCertDto[];
  readonly skills: readonly { readonly name: string; readonly level: string }[];
}> {
  const access = await requireSelf(ctx);
  const [person] = await db
    .select({ timezone: sites.timezone })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, access.linkedPersonId)));
  const today = todayInZone(person?.timezone ?? 'UTC');
  const levels = await db
    .select({ name: skills.name, level: personSkills.level })
    .from(personSkills)
    .innerJoin(
      skills,
      and(
        eq(skills.orgId, personSkills.orgId),
        eq(skills.id, personSkills.skillId),
        isNull(skills.deletedAt),
      ),
    )
    .where(and(eq(personSkills.orgId, ctx.orgId), eq(personSkills.personId, access.linkedPersonId)))
    .orderBy(asc(skills.name));
  return {
    today,
    certs: await personCerts(ctx.orgId, access.linkedPersonId, today, true),
    skills: levels.map((row) => ({ name: row.name, level: levelLabel(row.level) })),
  };
});

/** Home: cards that end in the next 30 days or already ended, for readers who manage skills. */
export const countCertsEnding = scoped(async function countCertsEnding(ctx: DomainContext): Promise<{
  readonly count: number;
  readonly expired: number;
  readonly first: readonly {
    readonly personId: string;
    readonly name: string;
    readonly typeName: string;
    readonly expiresOn: string;
    readonly status: CertStatus;
  }[];
} | null> {
  const access = await crewAccessFor(ctx);
  if (!crewAllows(ctx, access, 'skills:manage')) return null;
  const siteList = await sitesFor(access, ctx.orgId);
  const today = todayInZone(siteList[0]?.timezone ?? 'UTC');
  const rows = await db
    .select({
      cert: personCertifications,
      typeName: certificationTypes.name,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      homeSiteId: people.homeSiteId,
    })
    .from(personCertifications)
    .innerJoin(
      certificationTypes,
      and(
        eq(certificationTypes.orgId, personCertifications.orgId),
        eq(certificationTypes.id, personCertifications.typeId),
        isNull(certificationTypes.deletedAt),
      ),
    )
    .innerJoin(
      people,
      and(
        eq(people.orgId, personCertifications.orgId),
        eq(people.id, personCertifications.personId),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
      ),
    )
    .where(and(eq(personCertifications.orgId, ctx.orgId), isNull(personCertifications.deletedAt)))
    .orderBy(asc(personCertifications.expiresOn));
  // Only the card that lasts longest per person and type counts: a renewed card hides the old one.
  const best = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.cert.personId}|${row.cert.typeId}`;
    const had = best.get(key);
    if (
      !had ||
      (had.cert.expiresOn !== null &&
        (row.cert.expiresOn === null || row.cert.expiresOn > had.cert.expiresOn))
    )
      best.set(key, row);
  }
  const horizon = addDays(today, 30);
  const mine = [...best.values()]
    .filter(
      (row) =>
        siteInScope(access, row.homeSiteId) && row.cert.expiresOn !== null && row.cert.expiresOn <= horizon,
    )
    .sort((a, b) => a.cert.expiresOn!.localeCompare(b.cert.expiresOn!));
  return {
    count: mine.length,
    expired: mine.filter((row) => row.cert.expiresOn! < today).length,
    first: mine.slice(0, 5).map((row) => ({
      personId: row.cert.personId,
      name: personName(row),
      typeName: row.typeName,
      expiresOn: row.cert.expiresOn!,
      status: certStatus(row.cert.expiresOn, today, 30),
    })),
  };
});

/* Files out (SPEC 7: the import template columns, so an export imported again changes nothing) ----------- */

export const exportCertificationsCsv = scoped(async function exportCertificationsCsv(
  ctx: DomainContext,
  filters: { readonly siteId?: string | null } = {},
): Promise<{ readonly fileName: string; readonly csv: string }> {
  const access = await requireCrew(ctx, 'export:run');
  const rows = await db
    .select({
      number: people.number,
      homeSiteId: people.homeSiteId,
      code: certificationTypes.code,
      earnedOn: personCertifications.earnedOn,
      expiresOn: personCertifications.expiresOn,
      note: personCertifications.note,
    })
    .from(personCertifications)
    .innerJoin(
      people,
      and(
        eq(people.orgId, personCertifications.orgId),
        eq(people.id, personCertifications.personId),
        isNull(people.deletedAt),
      ),
    )
    .innerJoin(
      certificationTypes,
      and(
        eq(certificationTypes.orgId, personCertifications.orgId),
        eq(certificationTypes.id, personCertifications.typeId),
        isNull(certificationTypes.deletedAt),
      ),
    )
    .where(
      and(
        eq(personCertifications.orgId, ctx.orgId),
        isNull(personCertifications.deletedAt),
        peopleScope(access),
        filters.siteId && isUuid(filters.siteId) ? eq(people.homeSiteId, filters.siteId) : undefined,
      ),
    )
    .orderBy(asc(people.number), asc(certificationTypes.code), asc(personCertifications.earnedOn));
  const today = todayInZone('UTC');
  const csv = toCsv(
    CERT_COLUMNS.map((column) => column.key),
    rows
      .filter((row) => siteInScope(access, row.homeSiteId))
      .map((row) => [row.number, row.code, row.earnedOn ?? '', row.expiresOn ?? '', row.note ?? '']),
  );
  return { fileName: exportFileName('certifications', ctx.orgSlug, today, today), csv };
});

export const exportSkillsCsv = scoped(async function exportSkillsCsv(
  ctx: DomainContext,
  filters: { readonly siteId?: string | null } = {},
): Promise<{ readonly fileName: string; readonly csv: string }> {
  const access = await requireCrew(ctx, 'export:run');
  const rows = await db
    .select({
      number: people.number,
      homeSiteId: people.homeSiteId,
      kind: skills.kind,
      name: skills.name,
      level: personSkills.level,
    })
    .from(personSkills)
    .innerJoin(
      people,
      and(
        eq(people.orgId, personSkills.orgId),
        eq(people.id, personSkills.personId),
        isNull(people.deletedAt),
      ),
    )
    .innerJoin(
      skills,
      and(
        eq(skills.orgId, personSkills.orgId),
        eq(skills.id, personSkills.skillId),
        isNull(skills.deletedAt),
      ),
    )
    .where(
      and(
        eq(personSkills.orgId, ctx.orgId),
        peopleScope(access),
        filters.siteId && isUuid(filters.siteId) ? eq(people.homeSiteId, filters.siteId) : undefined,
      ),
    )
    .orderBy(asc(people.number), asc(skills.kind), asc(skills.name));
  const today = todayInZone('UTC');
  const csv = toCsv(
    SKILL_COLUMNS.map((column) => column.key),
    rows
      .filter((row) => siteInScope(access, row.homeSiteId))
      .map((row) => [row.number, row.kind, row.name, String(row.level)]),
  );
  return { fileName: exportFileName('skills', ctx.orgSlug, today, today), csv };
});

export interface TargetNeedsDto {
  /** Per target id (an area, a shift template or a shift), what it needs. */
  readonly needs: Readonly<Record<string, readonly RequirementDto[]>>;
  readonly types: readonly { readonly id: string; readonly name: string }[];
  readonly skills: readonly { readonly id: string; readonly name: string; readonly kindLabel: string }[];
}

/** What these places need, with the lists to add more from (templates page, the schedule shift menu). */
export const readTargetNeeds = scoped(async function readTargetNeeds(
  ctx: DomainContext,
  targetIds: readonly string[],
): Promise<TargetNeedsDto> {
  await requireCrew(ctx, 'crew:read');
  const [rows, types, skillRows] = await Promise.all([
    requirementRows(db, ctx.orgId, targetIds.filter(isUuid)),
    liveCertTypes(db, ctx.orgId),
    liveSkills(db, ctx.orgId),
  ]);
  const needs: Record<string, RequirementDto[]> = {};
  for (const row of rows)
    needs[row.targetId] = [
      ...(needs[row.targetId] ?? []),
      {
        id: row.id,
        targetType: row.targetType as RequirementTarget,
        targetId: row.targetId,
        certTypeId: row.certTypeId,
        skillId: row.skillId,
        minLevel: row.minLevel,
        needs: needsLabel(row),
      },
    ];
  return {
    needs,
    types: types.map((type) => ({ id: type.id, name: type.name })),
    skills: skillRows.map((skill) => ({
      id: skill.id,
      name: skill.name,
      kindLabel: SKILL_KIND_LABELS[skill.kind as SkillKind] ?? skill.kind,
    })),
  };
});
