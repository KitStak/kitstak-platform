/**
 * The Certifications and Skills streams of the import center (docs/crew/SPEC.md section 7). The import
 * center (`imports.ts`) owns the batch, the raw rows, the stored plans and the counts; this file plans,
 * writes and undoes the rows of these two streams.
 *
 *   certifications  match (employee_number, certification_code, earned_on). A blank `expires_on` is worked
 *                   out from the months the certification is good for. An unknown code is an error: add the
 *                   certification type first.
 *   skills          match (employee_number, skill_kind, skill_name). A blank kind finds the skill by name.
 *                   A new name is added to the skills list when "Add new skills" is on (the default).
 *
 * Undo (7 days) puts every card and level back as it was, and removes skills the file added, unless a card
 * or level was changed by hand since; then nothing is undone.
 */
import 'server-only';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor, Transaction } from '@/server/db';
import {
  certificationTypes,
  importRows,
  people,
  personCertifications,
  personSkills,
  requirements,
  skills,
} from '@/server/db/schema';
import { conflict, forbidden } from '@/server/errors';
import { expiresFrom, levelLabel, SKILL_KIND_LABELS, type SkillKind } from '@/lib/certs';
import {
  readCertRow,
  readSkillRow,
  type CertRowValues,
  type SkillRowValues,
  type SkillStream,
  type StreamIssue,
} from '@/lib/csv/skill-files';
import type { CrewAccess } from './access';
import { logActivity } from './activity';
import { peopleScope, siteInScope } from './people';
import { writeCertification, writeSkillLevel } from './skills';
import type { DomainContext } from './_shared';

export type StreamAction = 'create' | 'update' | 'unchanged' | 'lookalike' | 'error';

export interface StreamPlan {
  readonly action: StreamAction;
  readonly issues: StreamIssue[];
  readonly matchId: string | null;
  readonly personId: string | null;
  readonly changes: string[];
  readonly cert?: {
    readonly typeId: string;
    readonly earnedOn: string | null;
    readonly expiresOn: string | null;
    readonly note: string | null | undefined;
  } | null;
  readonly skill?: {
    readonly skillId: string | null;
    readonly kind: SkillKind;
    readonly name: string;
    readonly level: number;
  } | null;
  /** Plan inputs stream (plan-imports.ts). */
  readonly planInput?: import('./plan-imports').PlanInputPlan | null;
}

const lc = (text: string | null | undefined): string => (text ?? '').trim().toLowerCase();
const err = (column: string | null, message: string): StreamIssue => ({ column, level: 'error', message });
const warn = (column: string | null, message: string): StreamIssue => ({ column, level: 'warning', message });

async function peopleByNumber(
  executor: Executor,
  ctx: DomainContext,
  access: CrewAccess,
): Promise<Map<string, { id: string; homeSiteId: string }>> {
  const rows = await executor
    .select({ id: people.id, number: people.number, homeSiteId: people.homeSiteId })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), isNull(people.deletedAt), peopleScope(access)));
  return new Map(
    rows
      .filter((row) => siteInScope(access, row.homeSiteId))
      .map((row) => [lc(row.number), { id: row.id, homeSiteId: row.homeSiteId }]),
  );
}

async function planCerts(
  executor: Executor,
  ctx: DomainContext,
  access: CrewAccess,
  raws: readonly Record<string, string>[],
): Promise<StreamPlan[]> {
  const byNumber = await peopleByNumber(executor, ctx, access);
  const typeRows = await executor
    .select()
    .from(certificationTypes)
    .where(and(eq(certificationTypes.orgId, ctx.orgId), isNull(certificationTypes.deletedAt)));
  const types = new Map(typeRows.map((type) => [type.code, type]));
  const ids = [...new Set([...byNumber.values()].map((row) => row.id))];
  const existing =
    ids.length > 0
      ? await executor
          .select()
          .from(personCertifications)
          .where(
            and(
              eq(personCertifications.orgId, ctx.orgId),
              isNull(personCertifications.deletedAt),
              inArray(personCertifications.personId, ids),
            ),
          )
      : [];
  const held = new Map(
    existing.map((cert) => [`${cert.personId}|${cert.typeId}|${cert.earnedOn ?? ''}`, cert]),
  );
  const seen = new Set<string>();
  return raws.map((raw) => {
    const read = readCertRow(raw);
    const issues = [...read.issues];
    const v: CertRowValues = read.values;
    const person = v.employee_number ? byNumber.get(lc(v.employee_number)) : undefined;
    if (v.employee_number && !person)
      issues.push(err('employee_number', `There is no person with the number ${v.employee_number}.`));
    const type = v.certification_code ? types.get(v.certification_code) : undefined;
    if (v.certification_code && !type)
      issues.push(
        err(
          'certification_code',
          `There is no certification with the code ${v.certification_code}. Add it under Skills, Certification types first.`,
        ),
      );
    if (!person || !type || issues.some((issue) => issue.level === 'error'))
      return {
        action: 'error',
        issues,
        matchId: null,
        personId: person?.id ?? null,
        changes: [],
        cert: null,
      };
    const earnedOn = v.earned_on ?? null;
    const key = `${person.id}|${type.id}|${earnedOn ?? ''}`;
    if (seen.has(key))
      issues.push(err(null, 'Another row in this file is for the same person, card and earned date.'));
    seen.add(key);
    const expiresOn =
      v.expires_on ?? (earnedOn && type.validMonths ? expiresFrom(earnedOn, type.validMonths) : null);
    if (!v.expires_on && earnedOn && type.validMonths)
      issues.push(warn('expires_on', `Ends ${expiresOn}, ${type.validMonths} months after it was earned.`));
    const cert = { typeId: type.id, earnedOn, expiresOn, note: v.note };
    if (issues.some((issue) => issue.level === 'error'))
      return { action: 'error', issues, matchId: null, personId: person.id, changes: [], cert };
    const had = held.get(key);
    if (!had) return { action: 'create', issues, matchId: null, personId: person.id, changes: [], cert };
    const changes = [
      ...(had.expiresOn !== expiresOn ? ['expires_on'] : []),
      ...(v.note !== undefined && (had.note ?? '') !== v.note ? ['note'] : []),
    ];
    return {
      action: changes.length > 0 ? 'update' : 'unchanged',
      issues,
      matchId: had.id,
      personId: person.id,
      changes,
      cert,
    };
  });
}

async function planSkills(
  executor: Executor,
  ctx: DomainContext,
  access: CrewAccess,
  raws: readonly Record<string, string>[],
  options: { readonly makeSkills: boolean },
): Promise<StreamPlan[]> {
  const byNumber = await peopleByNumber(executor, ctx, access);
  const skillRows = await executor
    .select()
    .from(skills)
    .where(and(eq(skills.orgId, ctx.orgId), isNull(skills.deletedAt)));
  const byKindName = new Map(skillRows.map((skill) => [`${skill.kind}|${lc(skill.name)}`, skill]));
  const byName = new Map<string, (typeof skillRows)[number][]>();
  for (const skill of skillRows) byName.set(lc(skill.name), [...(byName.get(lc(skill.name)) ?? []), skill]);
  const ids = [...new Set([...byNumber.values()].map((row) => row.id))];
  const levels =
    ids.length > 0
      ? await executor
          .select()
          .from(personSkills)
          .where(and(eq(personSkills.orgId, ctx.orgId), inArray(personSkills.personId, ids)))
      : [];
  const levelBy = new Map(levels.map((row) => [`${row.personId}|${row.skillId}`, row]));
  const seen = new Set<string>();
  return raws.map((raw) => {
    const read = readSkillRow(raw);
    const issues = [...read.issues];
    const v: SkillRowValues = read.values;
    const person = v.employee_number ? byNumber.get(lc(v.employee_number)) : undefined;
    if (v.employee_number && !person)
      issues.push(err('employee_number', `There is no person with the number ${v.employee_number}.`));
    let skill: (typeof skillRows)[number] | undefined;
    let kind: SkillKind = v.skill_kind ?? 'other';
    if (v.skill_name) {
      if (v.skill_kind) skill = byKindName.get(`${v.skill_kind}|${lc(v.skill_name)}`);
      else {
        const named = byName.get(lc(v.skill_name)) ?? [];
        if (named.length > 1)
          issues.push(
            err(
              'skill_kind',
              `More than one skill is called ${v.skill_name}. Add the kind: ${named.map((row) => row.kind).join(' or ')}.`,
            ),
          );
        skill = named.length === 1 ? named[0] : undefined;
      }
      if (skill) kind = skill.kind as SkillKind;
      else if (!issues.some((issue) => issue.column === 'skill_kind')) {
        if (options.makeSkills)
          issues.push(
            warn(
              'skill_name',
              `${v.skill_name} is a new skill. Crew will add it to the list as a ${SKILL_KIND_LABELS[kind].toLowerCase()}.`,
            ),
          );
        else
          issues.push(
            err(
              'skill_name',
              `There is no skill called ${v.skill_name}. Add it under Skills, or turn on "Add new skills".`,
            ),
          );
      }
    }
    if (!person || v.level === undefined || !v.skill_name || issues.some((issue) => issue.level === 'error'))
      return {
        action: 'error',
        issues,
        matchId: null,
        personId: person?.id ?? null,
        changes: [],
        skill: null,
      };
    const key = `${person.id}|${skill?.id ?? `new:${kind}|${lc(v.skill_name)}`}`;
    if (seen.has(key)) {
      issues.push(err(null, `Another row in this file sets ${v.skill_name} for the same person.`));
      return { action: 'error', issues, matchId: null, personId: person.id, changes: [], skill: null };
    }
    seen.add(key);
    const plan = { skillId: skill?.id ?? null, kind, name: skill?.name ?? v.skill_name, level: v.level };
    const had = skill ? levelBy.get(`${person.id}|${skill.id}`) : undefined;
    if (!had)
      return { action: 'create', issues, matchId: null, personId: person.id, changes: [], skill: plan };
    if (had.level === v.level)
      return { action: 'unchanged', issues, matchId: had.id, personId: person.id, changes: [], skill: plan };
    issues.push(warn('level', `From ${levelLabel(had.level)} to ${levelLabel(v.level)}.`));
    return {
      action: 'update',
      issues,
      matchId: had.id,
      personId: person.id,
      changes: ['level'],
      skill: plan,
    };
  });
}

/** Plans every row of a certifications or skills batch (pure reads; safe inside the commit transaction). */
export async function planSkillStream(
  executor: Executor,
  ctx: DomainContext,
  access: CrewAccess,
  stream: SkillStream,
  raws: readonly Record<string, string>[],
  options: { readonly makeSkills: boolean },
): Promise<StreamPlan[]> {
  return stream === 'certifications'
    ? planCerts(executor, ctx, access, raws)
    : planSkills(executor, ctx, access, raws, options);
}

interface CertBefore {
  readonly version: number;
  readonly earnedOn: string | null;
  readonly expiresOn: string | null;
  readonly note: string | null;
}

interface SkillBefore {
  readonly level: number | null;
  readonly skillId: string;
  readonly skillMade: boolean;
}

/** Writes the create and update rows. Returns how many were written. */
export async function commitSkillStream(
  tx: Transaction,
  ctx: DomainContext,
  access: CrewAccess,
  stream: SkillStream,
  batchId: string,
  rows: readonly { readonly id: string }[],
  plans: readonly StreamPlan[],
): Promise<number> {
  let written = 0;
  const madeSkills = new Map<string, string>();
  for (const [index, row] of rows.entries()) {
    const plan = plans[index]!;
    if ((plan.action !== 'create' && plan.action !== 'update') || !plan.personId) continue;
    let before: CertBefore | SkillBefore;
    let entityId: string;
    if (stream === 'certifications' && plan.cert) {
      let prior: CertBefore = { version: 0, earnedOn: null, expiresOn: null, note: null };
      if (plan.matchId) {
        const [current] = await tx
          .select()
          .from(personCertifications)
          .where(and(eq(personCertifications.orgId, ctx.orgId), eq(personCertifications.id, plan.matchId)));
        if (current)
          prior = {
            version: current.version,
            earnedOn: current.earnedOn,
            expiresOn: current.expiresOn,
            note: current.note,
          };
      }
      const result = await writeCertification(
        tx,
        ctx,
        access,
        {
          id: plan.matchId,
          personId: plan.personId,
          typeId: plan.cert.typeId,
          earnedOn: plan.cert.earnedOn,
          expiresOn: plan.cert.expiresOn,
          note: plan.cert.note === undefined ? prior.note : plan.cert.note,
        },
        { source: 'csv', importBatchId: batchId },
      );
      before = prior;
      entityId = result.id;
    } else if (stream === 'skills' && plan.skill) {
      let skillId = plan.skill.skillId;
      let skillMade = false;
      if (!skillId) {
        const key = `${plan.skill.kind}|${lc(plan.skill.name)}`;
        skillId = madeSkills.get(key) ?? null;
        if (!skillId) {
          const [made] = await tx
            .insert(skills)
            .values({ orgId: ctx.orgId, kind: plan.skill.kind, name: plan.skill.name, position: 999 })
            .returning({ id: skills.id });
          skillId = made!.id;
          madeSkills.set(key, skillId);
          skillMade = true;
          await logActivity(tx, ctx, {
            verb: 'skill.added',
            entityType: 'skill',
            entityId: skillId,
            after: { kind: plan.skill.kind, name: plan.skill.name },
            meta: { importBatchId: batchId },
          });
        }
      }
      const result = await writeSkillLevel(
        tx,
        ctx,
        access,
        { personId: plan.personId, skillId, level: plan.skill.level },
        { importBatchId: batchId },
      );
      before = { level: result.before, skillId, skillMade };
      entityId = plan.personId;
    } else continue;
    written += 1;
    await tx
      .update(importRows)
      .set({ entityId, before: before as unknown as Record<string, unknown>, updatedAt: new Date() })
      .where(and(eq(importRows.orgId, ctx.orgId), eq(importRows.id, row.id)));
  }
  return written;
}

type ImportRowRecord = typeof importRows.$inferSelect;

/** Puts every card or level back. Refused as a whole when anything was changed by hand since. */
export async function undoSkillStream(
  tx: Transaction,
  ctx: DomainContext,
  access: CrewAccess,
  stream: SkillStream,
  committedAt: Date,
  rows: readonly ImportRowRecord[],
): Promise<{ readonly removed: number; readonly restored: number }> {
  let removed = 0;
  let restored = 0;
  const changedSince = () =>
    conflict(
      'Some cards or skills in this file were changed after it was brought in, so undo would lose that work. Change them by hand instead.',
    );
  if (stream === 'certifications') {
    const ids = rows.flatMap((row) => (row.entityId ? [row.entityId] : []));
    const current =
      ids.length > 0
        ? await tx
            .select()
            .from(personCertifications)
            .where(and(eq(personCertifications.orgId, ctx.orgId), inArray(personCertifications.id, ids)))
            .for('update')
        : [];
    const byId = new Map(current.map((cert) => [cert.id, cert]));
    const personIds = [...new Set(current.map((cert) => cert.personId))];
    const homes =
      personIds.length > 0
        ? await tx
            .select({ id: people.id, homeSiteId: people.homeSiteId })
            .from(people)
            .where(and(eq(people.orgId, ctx.orgId), inArray(people.id, personIds)))
        : [];
    if (homes.some((person) => !siteInScope(access, person.homeSiteId)))
      throw forbidden('This file has people at a site that is not one of yours, so you cannot undo it.');
    for (const row of rows) {
      const cert = row.entityId ? byId.get(row.entityId) : undefined;
      const before = row.before as unknown as CertBefore | null;
      if (!cert || cert.deletedAt || cert.version !== (before?.version ?? 0) + 1) throw changedSince();
    }
    for (const row of rows) {
      const cert = byId.get(row.entityId!)!;
      const before = row.before as unknown as CertBefore;
      if (row.action === 'create') {
        await tx
          .update(personCertifications)
          .set({
            deletedAt: new Date(),
            updatedBy: ctx.userId,
            updatedAt: new Date(),
            version: sql`${personCertifications.version} + 1`,
          })
          .where(and(eq(personCertifications.orgId, ctx.orgId), eq(personCertifications.id, cert.id)));
        removed += 1;
      } else {
        await tx
          .update(personCertifications)
          .set({
            earnedOn: before.earnedOn,
            expiresOn: before.expiresOn,
            note: before.note,
            warnedSoonAt: null,
            warnedExpiredAt: null,
            updatedBy: ctx.userId,
            updatedAt: new Date(),
            version: sql`${personCertifications.version} + 1`,
          })
          .where(and(eq(personCertifications.orgId, ctx.orgId), eq(personCertifications.id, cert.id)));
        restored += 1;
      }
    }
    return { removed, restored };
  }
  const pairs = rows.flatMap((row) => {
    const before = row.before as unknown as SkillBefore | null;
    return row.entityId && before ? [{ row, personId: row.entityId, before }] : [];
  });
  for (const pair of pairs) {
    const [person] = await tx
      .select({ homeSiteId: people.homeSiteId })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), eq(people.id, pair.personId)));
    if (person && !siteInScope(access, person.homeSiteId))
      throw forbidden('This file has people at a site that is not one of yours, so you cannot undo it.');
    const [current] = await tx
      .select()
      .from(personSkills)
      .where(
        and(
          eq(personSkills.orgId, ctx.orgId),
          eq(personSkills.personId, pair.personId),
          eq(personSkills.skillId, pair.before.skillId),
        ),
      )
      .for('update');
    // A little room for the database clock: the import itself wrote the row just before it was marked brought in.
    if (!current || current.updatedAt.getTime() > committedAt.getTime() + 2000) throw changedSince();
  }
  for (const pair of pairs) {
    const at = and(
      eq(personSkills.orgId, ctx.orgId),
      eq(personSkills.personId, pair.personId),
      eq(personSkills.skillId, pair.before.skillId),
    );
    if (pair.before.level === null) {
      await tx.delete(personSkills).where(at);
      removed += 1;
    } else {
      await tx
        .update(personSkills)
        .set({ level: pair.before.level, setBy: ctx.userId, setAt: new Date(), updatedAt: new Date() })
        .where(at);
      restored += 1;
    }
  }
  // Skills the file added leave again when nobody holds them and nothing requires them.
  for (const skillId of [
    ...new Set(pairs.filter((pair) => pair.before.skillMade).map((pair) => pair.before.skillId)),
  ]) {
    const [held] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(personSkills)
      .where(and(eq(personSkills.orgId, ctx.orgId), eq(personSkills.skillId, skillId)));
    const [needed] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(requirements)
      .where(and(eq(requirements.orgId, ctx.orgId), eq(requirements.skillId, skillId)));
    if ((held?.n ?? 0) + (needed?.n ?? 0) === 0)
      await tx
        .update(skills)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(skills.orgId, ctx.orgId), eq(skills.id, skillId)));
  }
  return { removed, restored };
}
