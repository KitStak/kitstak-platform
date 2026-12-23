/**
 * Shift templates (docs/crew/SPEC.md 5.3 and 6.1 `/schedule/templates`): the usual shifts of a
 * site, like First 6:00 AM to 2:30 PM. Reading needs `schedule:read`; writing needs
 * `schedule:draft` inside the supervisor's sites. Requirements on templates arrive with skills
 * (Phase 6).
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { areas, shiftTemplates, sites } from '@/server/db/schema';
import { conflict, invalid, notFound } from '@/server/errors';
import { parseClock } from '@/lib/time/zone';
import { MAX_SHIFT_MINUTES } from '@/lib/schedule';
import { accessDenied, requireCrew, type CrewAccess } from './access';
import { cleanText, inTx, isUuid, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { siteInScope } from './people';

export interface TemplateRow {
  readonly id: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly areaId: string | null;
  readonly areaName: string | null;
  readonly code: string;
  readonly name: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly unpaidBreakMinutes: number;
  readonly paidBreakMinutes: number;
  readonly weekdays: readonly number[];
  readonly defaultHeadcount: number;
  readonly color: string | null;
  /** Paid minutes of one shift: the span minus the unpaid break. */
  readonly paidMinutes: number;
  readonly isDefault: boolean;
}

/** Minutes from start to end; an end at or before the start is the next day. */
export function templateSpan(startTime: string, endTime: string): number {
  const start = parseClock(startTime) ?? 0;
  const end = parseClock(endTime) ?? 0;
  return end > start ? end - start : end + 1440 - start;
}

/** Live templates of the sites the reader may see, by site then start time. */
export const listTemplates = scoped(async function listTemplates(
  ctx: DomainContext,
  options: { readonly siteId?: string | null } = {},
  executor: Executor = db,
): Promise<TemplateRow[]> {
  const access = await requireCrew(ctx, 'schedule:read');
  const found = await executor
    .select({
      template: shiftTemplates,
      siteName: sites.name,
      defaultTemplateId: sites.defaultTemplateId,
      areaName: areas.name,
    })
    .from(shiftTemplates)
    .innerJoin(sites, and(eq(sites.orgId, shiftTemplates.orgId), eq(sites.id, shiftTemplates.siteId)))
    .leftJoin(areas, and(eq(areas.orgId, shiftTemplates.orgId), eq(areas.id, shiftTemplates.areaId)))
    .where(
      and(
        eq(shiftTemplates.orgId, ctx.orgId),
        isNull(shiftTemplates.deletedAt),
        isNull(sites.deletedAt),
        options.siteId ? eq(shiftTemplates.siteId, options.siteId) : undefined,
      ),
    )
    .orderBy(asc(sites.name), asc(shiftTemplates.startTime), asc(shiftTemplates.code));
  return found
    .filter((row) => siteInScope(access, row.template.siteId))
    .map(({ template, siteName, areaName, defaultTemplateId }) => ({
      id: template.id,
      siteId: template.siteId,
      siteName,
      areaId: template.areaId,
      areaName,
      code: template.code,
      name: template.name,
      startTime: template.startTime,
      endTime: template.endTime,
      unpaidBreakMinutes: template.unpaidBreakMinutes,
      paidBreakMinutes: template.paidBreakMinutes,
      weekdays: [...template.weekdays].sort(),
      defaultHeadcount: template.defaultHeadcount,
      color: template.color,
      paidMinutes: Math.max(
        0,
        templateSpan(template.startTime, template.endTime) - template.unpaidBreakMinutes,
      ),
      isDefault: defaultTemplateId === template.id,
    }));
});

export interface TemplateInput {
  readonly siteId: string;
  readonly areaId?: string | null;
  readonly code: string;
  readonly name: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly unpaidBreakMinutes?: number;
  readonly paidBreakMinutes?: number;
  readonly weekdays?: readonly number[];
  readonly defaultHeadcount?: number;
  readonly color?: string | null;
  /** Make it the site's default template (the labor plan's shift length, Phase 7). */
  readonly isDefault?: boolean;
}

interface CleanTemplate {
  readonly siteId: string;
  readonly areaId: string | null;
  readonly code: string;
  readonly name: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly unpaidBreakMinutes: number;
  readonly paidBreakMinutes: number;
  readonly weekdays: number[];
  readonly defaultHeadcount: number;
  readonly color: string | null;
}

const toTime = (value: string): string | null => {
  const minutes = parseClock(value);
  if (minutes === null) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
};

async function cleanTemplate(
  tx: Executor,
  ctx: DomainContext,
  access: CrewAccess,
  input: TemplateInput,
): Promise<CleanTemplate> {
  const fields: Record<string, string> = {};
  const code = cleanText(input.code);
  const name = cleanText(input.name);
  const startTime = toTime(input.startTime);
  const endTime = toTime(input.endTime);
  const unpaid = input.unpaidBreakMinutes ?? 30;
  const paid = input.paidBreakMinutes ?? 0;
  const weekdays = [...new Set(input.weekdays ?? [1, 2, 3, 4, 5])].sort();
  const headcount = input.defaultHeadcount ?? 1;
  if (!code) fields.code = 'Type a short code, like FIRST.';
  else if (code.length > 20) fields.code = 'Keep the code to 20 characters.';
  if (!name) fields.name = 'Type a name, like First shift.';
  if (!startTime) fields.startTime = 'Use a time like 06:00.';
  if (!endTime) fields.endTime = 'Use a time like 14:30.';
  if (startTime && endTime && startTime === endTime) fields.endTime = 'The end must differ from the start.';
  if (!Number.isInteger(unpaid) || unpaid < 0 || unpaid > 240)
    fields.unpaidBreakMinutes = 'Use 0 to 240 minutes.';
  if (!Number.isInteger(paid) || paid < 0 || paid > 240) fields.paidBreakMinutes = 'Use 0 to 240 minutes.';
  if (weekdays.length === 0 || weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
    fields.weekdays = 'Pick at least one day.';
  if (!Number.isInteger(headcount) || headcount < 1 || headcount > 200)
    fields.defaultHeadcount = 'Use 1 to 200 people.';
  if (startTime && endTime && !fields.unpaidBreakMinutes) {
    const span = templateSpan(startTime, endTime);
    if (span > MAX_SHIFT_MINUTES) fields.endTime = 'A shift can be at most 24 hours.';
    else if (unpaid >= span) fields.unpaidBreakMinutes = 'The break is longer than the shift.';
  }
  if (Object.keys(fields).length > 0) throw invalid('Some fields need another look.', fields);
  if (!isUuid(input.siteId)) throw invalid('Pick a site.', { siteId: 'Pick a site.' });
  const [site] = await tx
    .select({ id: sites.id })
    .from(sites)
    .where(
      and(
        eq(sites.orgId, ctx.orgId),
        eq(sites.id, input.siteId),
        isNull(sites.deletedAt),
        isNull(sites.archivedAt),
      ),
    );
  if (!site) throw invalid('Pick a site.', { siteId: 'That site is not open.' });
  if (!siteInScope(access, input.siteId)) throw accessDenied(access.role);
  const areaId = cleanText(input.areaId);
  if (areaId) {
    const [area] = await tx
      .select({ siteId: areas.siteId })
      .from(areas)
      .where(and(eq(areas.orgId, ctx.orgId), eq(areas.id, areaId), isNull(areas.deletedAt)));
    if (!area || area.siteId !== input.siteId)
      throw invalid('Pick an area at this site.', { areaId: 'That area is not at this site.' });
  }
  return {
    siteId: input.siteId,
    areaId,
    code: code!,
    name: name!,
    startTime: startTime!,
    endTime: endTime!,
    unpaidBreakMinutes: unpaid,
    paidBreakMinutes: paid,
    weekdays,
    defaultHeadcount: headcount,
    color: cleanText(input.color),
  };
}

async function setDefault(
  tx: Executor,
  orgId: string,
  siteId: string,
  templateId: string,
  on: boolean | undefined,
): Promise<void> {
  if (on === undefined) return;
  if (on)
    await tx
      .update(sites)
      .set({ defaultTemplateId: templateId })
      .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  else
    await tx
      .update(sites)
      .set({ defaultTemplateId: null })
      .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId), eq(sites.defaultTemplateId, templateId)));
}

const codeTaken = () => conflict('Another template at this site already uses that code.');

export const createTemplate = scoped(async function createTemplate(
  ctx: DomainContext,
  input: TemplateInput,
  options: { readonly isSample?: boolean } = {},
  existing?: Executor,
): Promise<{ readonly id: string }> {
  const access = await requireCrew(ctx, 'schedule:draft');
  return inTx(async (tx) => {
    const clean = await cleanTemplate(tx, ctx, access, input);
    const [taken] = await tx
      .select({ id: shiftTemplates.id })
      .from(shiftTemplates)
      .where(
        and(
          eq(shiftTemplates.orgId, ctx.orgId),
          eq(shiftTemplates.siteId, clean.siteId),
          sql`lower(${shiftTemplates.code}) = lower(${clean.code})`,
          isNull(shiftTemplates.deletedAt),
        ),
      );
    if (taken) throw codeTaken();
    const [made] = await tx
      .insert(shiftTemplates)
      .values({
        orgId: ctx.orgId,
        ...clean,
        isSample: options.isSample ?? false,
        createdBy: ctx.actorKind === 'user' ? ctx.userId : null,
        updatedBy: ctx.actorKind === 'user' ? ctx.userId : null,
      })
      .returning({ id: shiftTemplates.id });
    await setDefault(tx, ctx.orgId, clean.siteId, made!.id, input.isDefault);
    if (!options.isSample)
      await logActivity(tx, ctx, {
        verb: 'template.created',
        entityType: 'shift_template',
        entityId: made!.id,
        after: { ...clean },
      });
    return { id: made!.id };
  }, existing);
});

export const updateTemplate = scoped(async function updateTemplate(
  ctx: DomainContext,
  templateId: string,
  input: TemplateInput,
): Promise<{ readonly id: string }> {
  const access = await requireCrew(ctx, 'schedule:draft');
  if (!isUuid(templateId)) throw notFound('That template');
  return inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(shiftTemplates)
      .where(
        and(
          eq(shiftTemplates.orgId, ctx.orgId),
          eq(shiftTemplates.id, templateId),
          isNull(shiftTemplates.deletedAt),
        ),
      )
      .for('update');
    if (!current) throw notFound('That template');
    if (!siteInScope(access, current.siteId)) throw accessDenied(access.role);
    const clean = await cleanTemplate(tx, ctx, access, { ...input, siteId: current.siteId });
    const [taken] = await tx
      .select({ id: shiftTemplates.id })
      .from(shiftTemplates)
      .where(
        and(
          eq(shiftTemplates.orgId, ctx.orgId),
          eq(shiftTemplates.siteId, clean.siteId),
          sql`lower(${shiftTemplates.code}) = lower(${clean.code})`,
          isNull(shiftTemplates.deletedAt),
          sql`${shiftTemplates.id} <> ${templateId}`,
        ),
      );
    if (taken) throw codeTaken();
    await tx
      .update(shiftTemplates)
      .set({ ...clean, updatedAt: new Date(), updatedBy: ctx.actorKind === 'user' ? ctx.userId : null })
      .where(and(eq(shiftTemplates.orgId, ctx.orgId), eq(shiftTemplates.id, templateId)));
    await setDefault(tx, ctx.orgId, clean.siteId, templateId, input.isDefault);
    await logActivity(tx, ctx, {
      verb: 'template.changed',
      entityType: 'shift_template',
      entityId: templateId,
      before: {
        code: current.code,
        name: current.name,
        areaId: current.areaId,
        startTime: current.startTime,
        endTime: current.endTime,
        unpaidBreakMinutes: current.unpaidBreakMinutes,
        paidBreakMinutes: current.paidBreakMinutes,
        weekdays: current.weekdays,
        defaultHeadcount: current.defaultHeadcount,
        color: current.color,
      },
      after: { ...clean },
    });
    return { id: templateId };
  });
});

/** Archiving keeps every shift made from the template; it only leaves the picker. */
export const archiveTemplate = scoped(async function archiveTemplate(
  ctx: DomainContext,
  templateId: string,
): Promise<void> {
  const access = await requireCrew(ctx, 'schedule:draft');
  if (!crewAllows(ctx, access, 'schedule:draft') || !isUuid(templateId)) throw notFound('That template');
  await inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(shiftTemplates)
      .where(
        and(
          eq(shiftTemplates.orgId, ctx.orgId),
          eq(shiftTemplates.id, templateId),
          isNull(shiftTemplates.deletedAt),
        ),
      );
    if (!current) throw notFound('That template');
    if (!siteInScope(access, current.siteId)) throw accessDenied(access.role);
    await tx
      .update(sites)
      .set({ defaultTemplateId: null })
      .where(and(eq(sites.orgId, ctx.orgId), eq(sites.defaultTemplateId, templateId)));
    await tx
      .update(shiftTemplates)
      .set({ archivedAt: new Date(), deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(shiftTemplates.orgId, ctx.orgId), eq(shiftTemplates.id, templateId)));
    await logActivity(tx, ctx, {
      verb: 'template.archived',
      entityType: 'shift_template',
      entityId: templateId,
      before: { code: current.code, name: current.name },
    });
  });
});
