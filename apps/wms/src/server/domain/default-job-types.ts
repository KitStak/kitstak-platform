/**
 * The default ecommerce picking job type (fix list F-23). A new warehouse gets one, so orders can be
 * allocated and picked without first building a job type in the 5-step wizard. It takes every
 * order (single and multi item), batches up to 50 orders per job and uses the warehouse's
 * allocation algorithm. Idempotent: a warehouse that already has a picking job type of any code
 * gets nothing. Tenant migration 0018 adds the same row to existing warehouses.
 */
import { eq } from 'drizzle-orm';
import { jobTypeSettingsSchema, type JobTypeSettings } from '@/lib/domain-types';
import * as schema from '@/server/db/schema';
import { recordCreate } from './change-log';
import type { DomainCtx, Tx } from './types';

export const DEFAULT_PICKING_JOB_TYPE = {
  code: 'ECOM-PICK',
  description: 'Ecommerce picking (default)',
} as const;

export const defaultPickingSettings = (): JobTypeSettings =>
  jobTypeSettingsSchema.parse({ template: 'Custom', orderScope: 'All Orders' });

/**
 * Creates the default picking job type in `warehouseId` unless the warehouse has a picking job type
 * already. Returns the new job type's id, or null when nothing was created.
 */
export async function ensureDefaultPickingJobType(
  tx: Tx,
  ctx: DomainCtx,
  warehouseId: string,
): Promise<string | null> {
  const jt = schema.jobTypes;
  const existing = await tx
    .select({ id: jt.id, code: jt.code, operationType: jt.operationType })
    .from(jt)
    .where(eq(jt.warehouseId, warehouseId));
  if (existing.some((r) => r.operationType === 'Picking')) return null;
  if (existing.some((r) => r.code.toLowerCase() === DEFAULT_PICKING_JOB_TYPE.code.toLowerCase())) return null;
  const settings = defaultPickingSettings();
  const row = (
    await tx
      .insert(jt)
      .values({
        code: DEFAULT_PICKING_JOB_TYPE.code,
        description: DEFAULT_PICKING_JOB_TYPE.description,
        warehouseId,
        operationType: 'Picking',
        template: settings.template,
        settings,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .onConflictDoNothing()
      .returning({ id: jt.id, code: jt.code })
  )[0];
  if (!row) return null;
  await recordCreate(tx, ctx, { entityType: 'job_type', entityId: row.id, entityCode: row.code });
  return row.id;
}
