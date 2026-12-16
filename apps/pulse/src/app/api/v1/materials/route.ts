import { apiRoute } from '@/server/http/api';
import { dateParam, flag, intParam, uuidParam } from '@/server/http/params';
import { listMaterialUsage } from '@/server/domain';

/** Material usage rows, newest first. `?job=&site=&from=&to=&deleted=1&limit=`. */
export const GET = apiRoute(
  async ({ ctx, searchParams }) =>
    listMaterialUsage(ctx, {
      jobId: uuidParam(searchParams, 'job'),
      clientId: uuidParam(searchParams, 'client'),
      siteId: uuidParam(searchParams, 'site'),
      from: dateParam(searchParams, 'from'),
      to: dateParam(searchParams, 'to'),
      includeDeleted: flag(searchParams, 'deleted'),
      limit: intParam(searchParams, 'limit', 2000, 10000),
    }),
  { permission: 'pulse:read' },
);
