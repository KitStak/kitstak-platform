import { apiRoute } from '@/server/http/api';
import { getWorkOrder } from '@/server/domain/programs/work-orders';

/** GET /api/v1/programs/:key/work-orders/:id: one work order with its history, materials and stock. */
export const GET = apiRoute<{ key: string; id: string }>(
  async ({ ctx, params }) => getWorkOrder(ctx, decodeURIComponent(params.key), decodeURIComponent(params.id)),
  { permission: 'project:read' },
);
