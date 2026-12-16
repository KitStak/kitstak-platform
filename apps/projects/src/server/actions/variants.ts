'use server';
import { z } from 'zod';
import { deleteVariant, linkVariantKit, reorderVariants } from '@/server/domain/programs';
import {
  createSchema,
  updateSchema,
  idOnly,
  attributesSchema,
  rateSchema,
  createVariantsOperation,
  updateVariantOperation,
  retireVariantOperation,
  restoreVariantOperation,
  saveAttributesOperation,
  setVariantRateOperation,
} from '@/server/operations/variants';
import { runAction } from './_action';
import { programKey, uuid } from './program-schemas';

export async function createVariantsAction(input: z.input<typeof createSchema>) {
  return runAction(createVariantsOperation.schema, input, createVariantsOperation.run, {
    permission: 'project:update',
    revalidate: false,
  });
}

export async function updateVariantAction(input: z.input<typeof updateSchema>) {
  return runAction(updateVariantOperation.schema, input, updateVariantOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const reorderSchema = z.object({ key: programKey, ids: z.array(uuid).max(500) });
export async function reorderVariantsAction(input: z.input<typeof reorderSchema>) {
  return runAction(
    reorderSchema,
    input,
    async (data, ctx) => {
      await reorderVariants(ctx, data.key, data.ids);
      return {};
    },
    { permission: 'project:update', revalidate: false },
  );
}

export async function retireVariantAction(input: z.input<typeof idOnly>) {
  return runAction(retireVariantOperation.schema, input, retireVariantOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}
export async function restoreVariantAction(input: z.input<typeof idOnly>) {
  return runAction(restoreVariantOperation.schema, input, restoreVariantOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}
export async function deleteVariantAction(input: z.input<typeof idOnly>) {
  return runAction(
    idOnly,
    input,
    async (data, ctx) => {
      await deleteVariant(ctx, data.id);
      return {};
    },
    { permission: 'core.org.read', revalidate: false },
  );
}

const kitSchema = z.object({
  id: uuid,
  coreItemId: uuid.nullable().optional(),
  wmsProductId: z.string().trim().min(1).max(64).nullable().optional(),
  title: z.string().max(200).optional(),
  sku: z.string().max(64).nullable().optional(),
});
export async function linkVariantKitAction(input: z.input<typeof kitSchema>) {
  return runAction(kitSchema, input, (data, ctx) => linkVariantKit(ctx, data.id, data), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function saveAttributesAction(input: z.input<typeof attributesSchema>) {
  return runAction(saveAttributesOperation.schema, input, saveAttributesOperation.run, {
    permission: 'project:update',
    revalidate: false,
  });
}

export async function setVariantRateAction(input: z.input<typeof rateSchema>) {
  return runAction(setVariantRateOperation.schema, input, setVariantRateOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}
