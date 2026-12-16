/** GET /api/v1/export/plan_inputs.csv?site&from&to (SPEC 7): plan inputs in the import template columns. Needs `export:run`. */
import { exportPlanInputsCsv } from '@/server/domain/plan';
import { csvRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = csvRoute(
  async ({ ctx, searchParams }) =>
    exportPlanInputsCsv(ctx, {
      siteId: searchParams.get('site'),
      from: searchParams.get('from'),
      to: searchParams.get('to'),
    }),
  { permission: 'export:run' },
);
