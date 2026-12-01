/** The comments operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { addComment } from '@/server/domain';
import { uuid } from '@/server/actions/schemas';
import { operation } from './_operation';

export const addSchema = z.object({
  taskId: uuid,
  body: z.string().trim().min(1, 'Write something before posting.').max(20_000),
  parentCommentId: uuid.nullable().optional(),
  attachmentIds: z.array(uuid).max(20).optional(),
});

export const addCommentOperation = operation(addSchema, (data, ctx) => addComment(ctx, data));
