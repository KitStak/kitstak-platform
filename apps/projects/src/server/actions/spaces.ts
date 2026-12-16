'use server';
import { z } from 'zod';
import { deleteSpace, updateSpace } from '@/server/domain';
import { fields, createSchema, createSpaceOperation } from '@/server/operations/spaces';
import { runAction } from './_action';
import { name, rank, uuid } from './schemas';

export async function createSpaceAction(input: z.input<typeof createSchema>) {
  return runAction(createSpaceOperation.schema, input, createSpaceOperation.run, {
    permission: 'space:manage',
  });
}

const updateSchema = z.object({
  spaceId: uuid,
  patch: z.object({
    ...fields,
    name: name(80).optional(),
    position: rank.optional(),
    archived: z.boolean().optional(),
  }),
});
export async function updateSpaceAction(input: z.input<typeof updateSchema>) {
  return runAction(updateSchema, input, (data, ctx) => updateSpace(ctx, data.spaceId, data.patch), {
    permission: 'space:manage',
  });
}

const idSchema = z.object({ spaceId: uuid });
export async function deleteSpaceAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => deleteSpace(ctx, data.spaceId), {
    permission: 'space:manage',
  });
}
