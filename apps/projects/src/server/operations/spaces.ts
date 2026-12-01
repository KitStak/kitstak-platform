/** The spaces operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createSpace } from '@/server/domain';
import { color, icon, name } from '@/server/actions/schemas';
import { operation } from './_operation';

export const fields = {
  name: name(80),
  description: z.string().max(1000).nullable().optional(),
  color: color.optional(),
  icon: icon.optional(),
  isPrivate: z.boolean().optional(),
};
export const createSchema = z.object(fields);

export const createSpaceOperation = operation(createSchema, (data, ctx) => createSpace(ctx, data));
