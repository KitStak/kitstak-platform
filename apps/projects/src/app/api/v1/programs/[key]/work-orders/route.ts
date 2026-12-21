import { apiRoute } from '@/server/http/api';
import { listWorkOrders } from '@/server/domain/programs/work-orders';

/** GET /api/v1/programs/:key/work-orders: every work order of the program, rolled up from builds. */
export const GET = apiRoute<{ key: string }>(
  async ({ ctx, params }) => listWorkOrders(ctx, decodeURIComponent(params.key)),
  { permission: 'project:read' },
);
