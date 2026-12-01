/** The links operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { addLink, removeLink } from '@/server/domain';
import { integrationTargetType, uuid } from '@/server/actions/schemas';
import { operation } from './_operation';

export const addSchema = z.object({
  taskId: uuid.nullable().optional(),
  projectId: uuid.nullable().optional(),
  targetType: integrationTargetType,
  targetId: z.string().min(1).max(100),
});
export const idSchema = z.object({ linkId: uuid });

export const addLinkOperation = operation(addSchema, (data, ctx) => addLink(ctx, data));

export const removeLinkOperation = operation(idSchema, (data, ctx) => removeLink(ctx, data.linkId));
