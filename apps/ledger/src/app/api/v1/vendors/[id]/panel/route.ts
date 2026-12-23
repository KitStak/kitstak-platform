import { apiRoute } from '@/server/http/api';
import { vendorPanel } from '@/server/entity-panel/panels';

/** `GET /api/v1/vendors/[id]/panel`: the vendor panel (UX-09), sections resolved on the server per person. */
export const GET = apiRoute<{ id: string }>(
  async ({ ctx, access, params }) => vendorPanel(ctx, access, decodeURIComponent(params.id)),
  { permission: ['ap:read'] },
);
