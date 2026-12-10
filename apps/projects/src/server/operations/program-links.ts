/** The program links operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { linkRecord, unlinkRecord } from '@/server/domain/programs';
import { operation } from './_operation';

export const TYPES = [
  'core_customer',
  'core_item',
  'crm_deal',
  'crm_account',
  'pm_project',
  'pm_program',
  'pm_task',
  'pm_build',
  'pm_variant',
  'pulse_job',
  'wms_work_order',
  'wms_shipment_order',
  'wms_client',
  'wms_product',
] as const;
export const ref = z.object({ type: z.enum(TYPES), id: z.string().trim().min(1).max(200) });
export const linkSchema = z.object({
  from: ref,
  to: ref,
  relation: z.enum(['related', 'belongs_to', 'uses_kit', 'created_from']).default('related'),
  cache: z
    .object({
      title: z.string().max(500).optional(),
      status: z.string().max(120).optional(),
      url: z.string().max(2000).optional(),
    })
    .optional(),
});
export const unlinkSchema = z.object({ linkId: z.string().min(1).max(200) });

export const linkRecordOperation = operation(linkSchema, (data, ctx) =>
  linkRecord(ctx, data.from, data.to, data.relation, data.cache),
);

export const unlinkRecordOperation = operation(unlinkSchema, async (data, ctx) => {
  await unlinkRecord(ctx, data.linkId);
  return {};
});
