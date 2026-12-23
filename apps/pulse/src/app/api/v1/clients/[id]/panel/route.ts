import { clientPanel } from '@/server/entity-panel/client';
import { apiRoute } from '@/server/http/api';

/**
 * `GET /api/v1/clients/[id]/panel`: the client panel (UX-09), sections resolved on the server per person.
 * It needs the money right, as the client page does.
 */
export const GET = apiRoute<{ id: string }>(async ({ ctx, params }) => clientPanel(ctx, params.id), {
  permission: 'money:read',
});
