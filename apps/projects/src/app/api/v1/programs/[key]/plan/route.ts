import { apiRoute } from '@/server/http/api';
import { getProductionPlan } from '@/server/domain/programs/plan-view';
import { dateParam } from '../../_lib';

/** GET /api/v1/programs/:key/plan?from=&to=: the day plan, lines and builds for the Schedule. */
export const GET = apiRoute<{ key: string }>(
  async ({ ctx, params, searchParams }) =>
    getProductionPlan(ctx, decodeURIComponent(params.key), {
      from: dateParam(searchParams.get('from')),
      to: dateParam(searchParams.get('to')),
    }),
  { permission: 'project:read' },
);
