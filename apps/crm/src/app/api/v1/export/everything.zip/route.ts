/**
 * `GET /api/v1/export/everything.zip` (T-26, LIFE-04): every business record of the organization
 * in the CRM as one ZIP of CSV files. Owners and admins only (checked in the service). A GET, so it
 * keeps working while the plan is view only; an app that is not in the plan stays locked.
 */
import { withApi } from '@/server/api';
import { exportEverything } from '@/server/services/export-everything';
import { svc } from '../../_lib/route-helpers';

export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = withApi({ permission: 'data:export', rateLimit: 'heavy' }, async (ctx) => {
  const zip = await exportEverything(svc(ctx));
  await ctx.audit({
    action: 'data.exported',
    targetType: 'organization',
    targetId: ctx.org.organization.id,
    metadata: {
      scope: 'everything',
      format: 'zip',
      files: zip.fileCount,
      boards: zip.boardCount,
      rows: zip.rowCount,
    },
  });
  return new Response(zip.body as BodyInit, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${zip.fileName}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});
