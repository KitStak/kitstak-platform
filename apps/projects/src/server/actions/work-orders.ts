'use server';
import { z } from 'zod';
import { updateWorkOrder } from '@/server/domain/programs/work-orders';
import { runAction } from './_action';
import { isoDate, programKey, uuid } from './program-schemas';

const workOrderId = z
  .string()
  .min(4)
  .max(80)
  .regex(/^(ref:.+|build:[0-9a-f-]{36})$/i, 'That work order is not valid.');

const updateSchema = z.object({
  key: programKey,
  id: workOrderId,
  /** The builds the person saw, so a save never lands on a work order that changed meanwhile. */
  buildIds: z.array(uuid).min(1).max(500).optional(),
  patch: z
    .object({
      workOrderRef: z.string().max(64, 'Use 64 characters or fewer.').nullable().optional(),
      held: z.boolean().optional(),
      holdReason: z.string().max(500, 'Use 500 characters or fewer.').nullable().optional(),
      customerDueOn: isoDate.nullable().optional(),
      lineId: uuid.nullable().optional(),
    })
    .strict(),
});

export async function updateWorkOrderAction(input: z.input<typeof updateSchema>) {
  return runAction(
    updateSchema,
    input,
    (data, ctx) => updateWorkOrder(ctx, data.key, data.id, data.patch, data.buildIds),
    { permission: 'core.org.read', revalidate: false, name: 'updateWorkOrder' },
  );
}
