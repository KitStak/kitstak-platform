import { apiRoute } from '@/server/http/api';
import { customerPanel } from '@/server/entity-panel/panels';

/** `GET /api/v1/customers/[id]/panel`: the customer panel (UX-09), sections resolved on the server per person. */
export const GET = apiRoute<{ id: string }>(
  async ({ ctx, access, params }) => customerPanel(ctx, access, decodeURIComponent(params.id)),
  { permission: ['money:read'] },
);
