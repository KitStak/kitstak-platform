/** GET /api/v1/people/[id]/panel: the employee panel (UX-09), sections resolved on the server per person. */
import { personPanel } from '@/server/entity-panel/employee';
import { apiRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ id: string }>(async ({ ctx, params }) => personPanel(ctx, params.id), {
  permission: 'crew:read',
});
