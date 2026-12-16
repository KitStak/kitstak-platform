/** GET /api/v1/export/punches.csv?site&from&to (SPEC 7): live punches of approved weeks, real and rounded time. */
import { exportPunchesCsv } from '@/server/domain/payroll-export';
import { csvRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = csvRoute(
  async ({ ctx, searchParams }) =>
    exportPunchesCsv(ctx, {
      siteId: searchParams.get('site'),
      from: searchParams.get('from'),
      to: searchParams.get('to'),
    }),
  { permission: 'export:run' },
);
