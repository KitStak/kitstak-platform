/** GET /api/v1/export/hours.csv?site&from&to (SPEC 7): approved hours by person and week. Pay type only for pay readers. */
import { exportHoursCsv } from '@/server/domain/payroll-export';
import { csvRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = csvRoute(
  async ({ ctx, searchParams }) =>
    exportHoursCsv(ctx, {
      siteId: searchParams.get('site'),
      from: searchParams.get('from'),
      to: searchParams.get('to'),
    }),
  { permission: 'export:run' },
);
