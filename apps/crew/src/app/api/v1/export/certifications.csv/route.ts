/** GET /api/v1/export/certifications.csv?site (SPEC 7): every card in the import template columns. Needs `export:run`. */
import { exportCertificationsCsv } from '@/server/domain/skills-reads';
import { csvRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = csvRoute(
  async ({ ctx, searchParams }) => exportCertificationsCsv(ctx, { siteId: searchParams.get('site') }),
  { permission: 'export:run' },
);
