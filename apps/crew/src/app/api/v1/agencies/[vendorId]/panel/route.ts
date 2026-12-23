/** GET /api/v1/agencies/[vendorId]/panel: the vendor panel of an agency (UX-09), sections resolved on the server per person. */
import { agencyPanel } from '@/server/entity-panel/vendor';
import { apiRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = apiRoute<{ vendorId: string }>(
  async ({ ctx, params }) => agencyPanel(ctx, params.vendorId),
  { permission: 'person:manage' },
);
