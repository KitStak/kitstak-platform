/** GET /api/v1/schedule?site&week (SPEC 8.8): one site week as the reader may see it (sight rules of SPEC 3.2). */
import { getScheduleWeek } from '@/server/domain/schedule';
import { apiRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(
  async ({ ctx, searchParams }) =>
    getScheduleWeek(ctx, { siteId: searchParams.get('site'), week: searchParams.get('week') }),
  { permission: 'schedule:read' },
);
