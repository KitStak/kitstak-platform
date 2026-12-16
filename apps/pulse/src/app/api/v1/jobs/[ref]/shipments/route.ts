import { apiRoute } from '@/server/http/api';
import { getJobShipments } from '@/server/domain';

/** Recent shipments of the job's warehouse client, with tracking (read only, SPEC 8.3). */
export const GET = apiRoute<{ ref: string }>(
  async ({ ctx, params }) => getJobShipments(ctx, decodeURIComponent(params.ref)),
  { permission: 'pulse:read' },
);
