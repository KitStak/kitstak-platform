'use server';
import { z } from 'zod';
import { createMaterial, deleteMaterial, updateMaterial } from '@/server/domain';
import { runAction } from './_action';
import { name, nullableDate, uuid } from './schemas';

const quantity = z
  .string()
  .trim()
  .regex(/^\d{1,8}(\.\d{1,3})?$/, 'Enter a quantity above zero, with up to three decimal places.');
const fields = {
  sku: z.string().trim().max(80).nullable().optional(),
  unit: z.string().trim().max(20).nullable().optional(),
  neededBy: nullableDate.optional(),
  status: z.enum(['needed', 'ordered', 'on_hand']).optional(),
  note: z.string().trim().max(500).nullable().optional(),
};
const createMaterialSchema = z.object({ projectId: uuid, name: name(120), quantity, ...fields });
const updateMaterialSchema = z.object({
  materialId: uuid,
  patch: z.object({ name: name(120).optional(), quantity: quantity.optional(), ...fields }),
});
const deleteMaterialSchema = z.object({ materialId: uuid });

export async function createMaterialAction(input: z.input<typeof createMaterialSchema>) {
  return runAction(createMaterialSchema, input, (data, ctx) => createMaterial(ctx, data.projectId, data), {
    permission: 'core.org.read',
  });
}
export async function updateMaterialAction(input: z.input<typeof updateMaterialSchema>) {
  return runAction(
    updateMaterialSchema,
    input,
    (data, ctx) => updateMaterial(ctx, data.materialId, data.patch),
    { permission: 'core.org.read' },
  );
}
export async function deleteMaterialAction(input: z.input<typeof deleteMaterialSchema>) {
  return runAction(deleteMaterialSchema, input, (data, ctx) => deleteMaterial(ctx, data.materialId), {
    permission: 'core.org.read',
  });
}
