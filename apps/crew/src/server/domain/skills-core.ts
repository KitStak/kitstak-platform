/**
 * Shared pieces of the skills domain (docs/crew/SPEC.md 4.10, 5.6): the clearance check the schedule runs
 * when someone is put on a shift (the shift's area, template and own requirements against the person's
 * cards and skill levels), and small loaders. Not an entry point: callers check the role first.
 */
import 'server-only';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import {
  certificationTypes,
  personCertifications,
  personSkills,
  requirements,
  shifts,
  sites,
  skills,
} from '@/server/db/schema';
import { clearanceCheck, type HeldCert, type NeededItem } from '@/lib/certs';
import type { ScheduleWarning } from '@/lib/schedule';
import { todayInZone } from './_shared';

export interface ClearanceAsk {
  readonly personId: string;
  readonly shiftId: string;
}

export const clearanceKey = (personId: string, shiftId: string): string => `${personId}|${shiftId}`;

/** The live requirements on these targets, with the names they read in. */
export async function needsOf(
  executor: Executor,
  orgId: string,
  targetIds: readonly string[],
): Promise<Map<string, NeededItem[]>> {
  const out = new Map<string, NeededItem[]>();
  const ids = [...new Set(targetIds)];
  if (ids.length === 0) return out;
  const rows = await executor
    .select({
      targetId: requirements.targetId,
      certTypeId: requirements.certTypeId,
      skillId: requirements.skillId,
      minLevel: requirements.minLevel,
      typeName: certificationTypes.name,
      typeDeleted: certificationTypes.deletedAt,
      skillName: skills.name,
      skillDeleted: skills.deletedAt,
    })
    .from(requirements)
    .leftJoin(
      certificationTypes,
      and(
        eq(certificationTypes.orgId, requirements.orgId),
        eq(certificationTypes.id, requirements.certTypeId),
      ),
    )
    .leftJoin(skills, and(eq(skills.orgId, requirements.orgId), eq(skills.id, requirements.skillId)))
    .where(and(eq(requirements.orgId, orgId), inArray(requirements.targetId, ids)));
  for (const row of rows) {
    let item: NeededItem | null = null;
    if (row.certTypeId && row.typeName && !row.typeDeleted)
      item = { kind: 'cert', typeId: row.certTypeId, typeName: row.typeName };
    else if (row.skillId && row.skillName && !row.skillDeleted)
      item = { kind: 'skill', skillId: row.skillId, skillName: row.skillName, minLevel: row.minLevel ?? 1 };
    if (item) out.set(row.targetId, [...(out.get(row.targetId) ?? []), item]);
  }
  return out;
}

/** Live cards and skill levels of these people. */
export async function holdingsOf(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
): Promise<{ readonly certs: Map<string, HeldCert[]>; readonly levels: Map<string, Map<string, number>> }> {
  const certs = new Map<string, HeldCert[]>();
  const levels = new Map<string, Map<string, number>>();
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return { certs, levels };
  const certRows = await executor
    .select({
      personId: personCertifications.personId,
      typeId: personCertifications.typeId,
      earnedOn: personCertifications.earnedOn,
      expiresOn: personCertifications.expiresOn,
    })
    .from(personCertifications)
    .where(
      and(
        eq(personCertifications.orgId, orgId),
        inArray(personCertifications.personId, ids),
        isNull(personCertifications.deletedAt),
      ),
    );
  for (const row of certRows)
    certs.set(row.personId, [
      ...(certs.get(row.personId) ?? []),
      { typeId: row.typeId, earnedOn: row.earnedOn, expiresOn: row.expiresOn },
    ]);
  const skillRows = await executor
    .select({ personId: personSkills.personId, skillId: personSkills.skillId, level: personSkills.level })
    .from(personSkills)
    .where(and(eq(personSkills.orgId, orgId), inArray(personSkills.personId, ids)));
  for (const row of skillRows) {
    const mine = levels.get(row.personId) ?? new Map<string, number>();
    mine.set(row.skillId, row.level);
    levels.set(row.personId, mine);
  }
  return { certs, levels };
}

/**
 * Certification and skill warnings for each person and shift (SPEC 4.10), in a few queries: what the
 * shift's area, template and the shift itself require, against the person's cards (status in site time on
 * today, and on the shift date) and skill levels. Shifts that are gone answer with no warnings.
 */
export async function clearanceFor(
  executor: Executor,
  orgId: string,
  asks: readonly ClearanceAsk[],
  now: Date = new Date(),
): Promise<Map<string, ScheduleWarning[]>> {
  const out = new Map<string, ScheduleWarning[]>();
  if (asks.length === 0) return out;
  const shiftIds = [...new Set(asks.map((ask) => ask.shiftId))];
  const shiftRows = await executor
    .select({
      id: shifts.id,
      areaId: shifts.areaId,
      templateId: shifts.templateId,
      workDate: shifts.workDate,
      timezone: sites.timezone,
    })
    .from(shifts)
    .innerJoin(sites, and(eq(sites.orgId, shifts.orgId), eq(sites.id, shifts.siteId)))
    .where(and(eq(shifts.orgId, orgId), inArray(shifts.id, shiftIds)));
  const shiftBy = new Map(shiftRows.map((row) => [row.id, row]));
  const targets = shiftRows.flatMap((row) => [
    row.id,
    ...(row.areaId ? [row.areaId] : []),
    ...(row.templateId ? [row.templateId] : []),
  ]);
  const needs = await needsOf(executor, orgId, targets);
  if (needs.size === 0) {
    for (const ask of asks) out.set(clearanceKey(ask.personId, ask.shiftId), []);
    return out;
  }
  const held = await holdingsOf(
    executor,
    orgId,
    asks.map((ask) => ask.personId),
  );
  for (const ask of asks) {
    const shift = shiftBy.get(ask.shiftId);
    if (!shift) {
      out.set(clearanceKey(ask.personId, ask.shiftId), []);
      continue;
    }
    const items = [
      ...(needs.get(shift.id) ?? []),
      ...(shift.areaId ? (needs.get(shift.areaId) ?? []) : []),
      ...(shift.templateId ? (needs.get(shift.templateId) ?? []) : []),
    ];
    out.set(
      clearanceKey(ask.personId, ask.shiftId),
      items.length === 0
        ? []
        : clearanceCheck({
            needs: items,
            certs: held.certs.get(ask.personId) ?? [],
            skills: held.levels.get(ask.personId) ?? new Map(),
            shiftDate: shift.workDate,
            today: todayInZone(shift.timezone, now),
          }),
    );
  }
  return out;
}

/** Live requirements on any of these targets (all when none are given), as rows for the screens that show and edit them. */
export async function requirementRows(executor: Executor, orgId: string, targetIds?: readonly string[]) {
  if (targetIds && targetIds.length === 0) return [];
  const found = await executor
    .select({
      id: requirements.id,
      targetType: requirements.targetType,
      targetId: requirements.targetId,
      certTypeId: requirements.certTypeId,
      skillId: requirements.skillId,
      minLevel: requirements.minLevel,
      typeName: certificationTypes.name,
      skillName: skills.name,
      skillKind: skills.kind,
    })
    .from(requirements)
    .leftJoin(
      certificationTypes,
      and(
        eq(certificationTypes.orgId, requirements.orgId),
        eq(certificationTypes.id, requirements.certTypeId),
        isNull(certificationTypes.deletedAt),
      ),
    )
    .leftJoin(
      skills,
      and(
        eq(skills.orgId, requirements.orgId),
        eq(skills.id, requirements.skillId),
        isNull(skills.deletedAt),
      ),
    )
    .where(
      and(
        eq(requirements.orgId, orgId),
        targetIds ? inArray(requirements.targetId, [...targetIds]) : undefined,
      ),
    );
  return found.filter((row) => (row.certTypeId && row.typeName) || (row.skillId && row.skillName));
}
