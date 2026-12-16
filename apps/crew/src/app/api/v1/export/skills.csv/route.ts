/** GET /api/v1/export/skills.csv?site (SPEC 7): every skill level in the import template columns. Needs `export:run`. */
import { exportSkillsCsv } from '@/server/domain/skills-reads';
import { csvRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = csvRoute(
  async ({ ctx, searchParams }) => exportSkillsCsv(ctx, { siteId: searchParams.get('site') }),
  { permission: 'export:run' },
);
