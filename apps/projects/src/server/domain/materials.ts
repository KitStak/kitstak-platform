/**
 * The manual material list of a project (fallback FB-01): what the project needs, typed by hand.
 * It works with or without the WMS and never reads or changes stock. Reading follows project
 * access; edits need `structure:manage` (project editors and owners) and are activity-logged.
 */
import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { materialRequirements } from '@/server/db/schema';
import { invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { MaterialRequirementDTO, MaterialStatus } from '@/lib/types';
import { cleanText, type DomainContext } from './_shared';
import { requireProject } from './access';
import { logActivity } from './activity';

export const MATERIAL_STATUSES = ['needed', 'ordered', 'on_hand'] as const;

type Row = typeof materialRequirements.$inferSelect;
const toDTO = (row: Row): MaterialRequirementDTO => ({
  id: row.id,
  projectId: row.projectId,
  name: row.name,
  sku: row.sku,
  quantity: String(Number(row.quantity)),
  unit: row.unit,
  neededBy: row.neededBy,
  status: row.status,
  note: row.note,
});

export interface MaterialInput {
  name?: string;
  sku?: string | null;
  quantity?: string | number;
  unit?: string | null;
  neededBy?: string | null;
  status?: MaterialStatus;
  note?: string | null;
}

function text(value: string | null | undefined, field: string, max: number): string | null {
  const clean = cleanText(value)?.replace(/\s+/g, ' ') ?? null;
  if (clean && clean.length > max)
    throw invalid(`Keep it under ${max} characters.`, { [field]: 'Too long.' });
  return clean;
}

function quantity(value: string | number): string {
  const raw = String(value).trim();
  const amount = Number(raw);
  if (!/^\d{1,8}(\.\d{1,3})?$/.test(raw) || !(amount > 0))
    throw invalid('Enter a quantity above zero, with up to three decimal places.', {
      quantity: 'Enter a quantity above zero.',
    });
  return raw;
}

/** Checked values for the fields present in `input`. */
function values(input: MaterialInput) {
  const set: Partial<typeof materialRequirements.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = text(input.name, 'name', 120);
    if (!name) throw invalid('Give the material a name.', { name: 'Give the material a name.' });
    set.name = name;
  }
  if (input.sku !== undefined) set.sku = text(input.sku, 'sku', 80);
  if (input.quantity !== undefined) set.quantity = quantity(input.quantity);
  if (input.unit !== undefined) set.unit = text(input.unit, 'unit', 20) ?? 'each';
  if (input.neededBy !== undefined) {
    if (input.neededBy && !isIsoDate(input.neededBy))
      throw invalid('Pick a valid date.', { neededBy: 'Pick a valid date.' });
    set.neededBy = input.neededBy || null;
  }
  if (input.status !== undefined) {
    if (!MATERIAL_STATUSES.includes(input.status))
      throw invalid('Pick a status from the list.', { status: 'Pick a status from the list.' });
    set.status = input.status;
  }
  if (input.note !== undefined) set.note = text(input.note, 'note', 500);
  return set;
}

/** The live list of one project. The caller has already checked project access. */
export async function materialsOf(orgId: string, projectId: string): Promise<MaterialRequirementDTO[]> {
  const rows = await db
    .select()
    .from(materialRequirements)
    .where(
      and(
        eq(materialRequirements.orgId, orgId),
        eq(materialRequirements.projectId, projectId),
        isNull(materialRequirements.deletedAt),
      ),
    )
    .orderBy(sql`${materialRequirements.neededBy} asc nulls last`, asc(materialRequirements.createdAt));
  return rows.map(toDTO);
}

export async function listMaterials(ctx: DomainContext, projectId: string) {
  const { project } = await requireProject(ctx, { id: projectId });
  return materialsOf(ctx.orgId, project.id);
}

export async function createMaterial(
  ctx: DomainContext,
  projectId: string,
  input: MaterialInput & { name: string; quantity: string | number },
): Promise<MaterialRequirementDTO> {
  const { project } = await requireProject(ctx, { id: projectId }, 'structure:manage');
  const set = values(input);
  const row = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(materialRequirements)
      .values({
        ...set,
        name: set.name as string,
        quantity: set.quantity as string,
        orgId: ctx.orgId,
        projectId: project.id,
        createdBy: ctx.userId,
      })
      .returning();
    await logActivity(tx, ctx, {
      verb: 'material.created',
      entityType: 'material',
      entityId: inserted.id,
      projectId: project.id,
      after: { name: inserted.name, quantity: inserted.quantity, unit: inserted.unit },
    });
    return inserted;
  });
  return toDTO(row);
}

async function current(ctx: DomainContext, materialId: string): Promise<Row> {
  const [row] = await db
    .select()
    .from(materialRequirements)
    .where(
      and(
        eq(materialRequirements.id, materialId),
        eq(materialRequirements.orgId, ctx.orgId),
        isNull(materialRequirements.deletedAt),
      ),
    );
  if (!row) throw notFound('That material');
  // No project access reads as not found (requireProject), the same as a line that does not exist.
  await requireProject(ctx, { id: row.projectId }, 'structure:manage');
  return row;
}

export async function updateMaterial(
  ctx: DomainContext,
  materialId: string,
  patch: MaterialInput,
): Promise<MaterialRequirementDTO> {
  const before = await current(ctx, materialId);
  const set = values(patch);
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(materialRequirements)
      .set({ ...set, updatedAt: new Date() })
      .where(
        and(
          eq(materialRequirements.id, materialId),
          eq(materialRequirements.orgId, ctx.orgId),
          isNull(materialRequirements.deletedAt),
        ),
      )
      .returning();
    if (!updated) throw notFound('That material');
    await logActivity(tx, ctx, {
      verb: 'material.updated',
      entityType: 'material',
      entityId: materialId,
      projectId: before.projectId,
      before: { name: before.name, quantity: before.quantity, status: before.status },
      after: { name: updated.name, quantity: updated.quantity, status: updated.status },
    });
    return updated;
  });
  return toDTO(row);
}

export async function deleteMaterial(ctx: DomainContext, materialId: string): Promise<void> {
  const before = await current(ctx, materialId);
  await db.transaction(async (tx) => {
    await tx
      .update(materialRequirements)
      .set({ deletedAt: new Date() })
      .where(and(eq(materialRequirements.id, materialId), eq(materialRequirements.orgId, ctx.orgId)));
    await logActivity(tx, ctx, {
      verb: 'material.deleted',
      entityType: 'material',
      entityId: materialId,
      projectId: before.projectId,
      before: { name: before.name },
    });
  });
}
