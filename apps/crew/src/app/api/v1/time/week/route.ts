/** GET /api/v1/time/week?site&week (SPEC 8.8): the timesheet of one site and week, in the reader's sight. */
import { readTimesheet } from '@/server/domain/approvals';
import { apiRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(
  async ({ ctx, searchParams }) =>
    readTimesheet(ctx, { siteId: searchParams.get('site'), week: searchParams.get('week') }),
  { permission: 'crew:read' },
);
