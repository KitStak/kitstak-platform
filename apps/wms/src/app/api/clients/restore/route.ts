import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { restoreClient } from '@/server/repositories/clients';

export const POST = defineRoute({
  permission: 'settings.clients.create',
  body: z
    .object({
      code: z.string().trim().min(1).max(20),
      confirm: z.object({ id: z.uuid(), version: z.number().int().positive() }).optional(),
    })
    .strict(),
  handler: async ({ db, auth, actor, body }) => restoreClient(db, auth, actor, body),
});
