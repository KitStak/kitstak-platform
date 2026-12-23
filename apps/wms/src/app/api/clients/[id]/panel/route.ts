/** `GET /api/clients/[id]/panel`: the client panel (UX-09), sections resolved on the server per person. */
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { clientPanel } from '@/server/entity-panel/client';

export const GET = defineRoute({
  permission: 'settings.clients.view',
  params: z.object({ id: z.uuid() }),
  handler: async ({ db, auth, params }) => await clientPanel(db, auth, params.id),
});
