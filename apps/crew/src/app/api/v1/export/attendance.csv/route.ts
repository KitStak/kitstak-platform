/** GET /api/v1/export/attendance.csv?site&from&to&kind&state&person (SPEC 6.1 `/attendance`): the events of the filters, one row each. */
import { exportAttendanceCsv } from '@/server/domain/attendance';
import { csvRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = csvRoute(
  async ({ ctx, searchParams }) =>
    exportAttendanceCsv(ctx, {
      siteId: searchParams.get('site'),
      from: searchParams.get('from'),
      to: searchParams.get('to'),
      kind: searchParams.get('kind'),
      state: searchParams.get('state'),
      personId: searchParams.get('person'),
    }),
  { permission: 'export:run' },
);
