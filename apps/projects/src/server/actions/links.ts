'use server';
import { z } from 'zod';
import { refreshLinks } from '@/server/domain';
import { addSchema, idSchema, addLinkOperation, removeLinkOperation } from '@/server/operations/links';
import { runAction } from './_action';
import { uuid } from './schemas';

export async function addLinkAction(input: z.input<typeof addSchema>) {
  return runAction(addLinkOperation.schema, input, addLinkOperation.run);
}

export async function removeLinkAction(input: z.input<typeof idSchema>) {
  return runAction(removeLinkOperation.schema, input, removeLinkOperation.run);
}

const refreshSchema = z.union([z.object({ taskId: uuid }), z.object({ projectId: uuid })]);
export async function refreshLinksAction(input: z.input<typeof refreshSchema>) {
  return runAction(refreshSchema, input, (data, ctx) => refreshLinks(ctx, data), { revalidate: false });
}
