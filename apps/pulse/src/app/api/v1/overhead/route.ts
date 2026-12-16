import { apiRoute } from '@/server/http/api';
import { intParam } from '@/server/http/params';
import { getOverhead } from '@/server/domain';

/** The Overhead page: company costs by category and month, what the hourly rates covered, and repeating costs. `?months=12` (full months before this one). */
export const GET = apiRoute(
  async ({ ctx, searchParams }) => getOverhead(ctx, { months: intParam(searchParams, 'months', 12, 36) }),
  { permission: 'pulse:read' },
);
