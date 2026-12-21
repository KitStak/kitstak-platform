import { apiRoute } from '@/server/http/api';
import { getProduction } from '@/server/domain/programs/production';
import { isRangeKind } from '@/lib/production-range';
import { dateParam } from '../../_lib';

/** GET /api/v1/programs/:key/production?range=today|week|14d|month|custom&from=&to= */
export const GET = apiRoute<{ key: string }>(
  async ({ ctx, params, searchParams }) => {
    const range = searchParams.get('range');
    return getProduction(ctx, decodeURIComponent(params.key), {
      range: isRangeKind(range) ? range : null,
      from: dateParam(searchParams.get('from')),
      to: dateParam(searchParams.get('to')),
    });
  },
  { permission: 'project:read' },
);
