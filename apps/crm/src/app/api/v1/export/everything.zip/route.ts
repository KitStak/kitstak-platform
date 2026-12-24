/**
 * `GET /api/v1/export/everything.zip` (T-26, LIFE-04): every business record of the organization
 * in the CRM as one ZIP of CSV files. Owners and admins only (checked in the service). A GET, so it
 * keeps working while the plan is view only; an app that is not in the plan stays locked.
 */
import { withApi } from '@/server/api';
import { exportEverything } from '@/server/services/export-everything';
import { svc } from '../../_lib/route-helpers';

export const runtime = 'nodejs';
/**
 * 300 seconds, as the WMS export runs (the apps deploy to the same Vercel team). Reading stops at
 * 240 seconds (`EXPORT_MAX_MS`), which leaves a minute to send what is read, write README.txt and
 * close the archive.
 */
export const maxDuration = 300;

export const GET = withApi({ permission: 'data:export', rateLimit: 'heavy' }, async (ctx) => {
  // Refuses here, before anything is sent, when the caller may not export everything.
  const zip = await exportEverything(svc(ctx));
  // Before the stream is answered, so an export is on record even when the download is cancelled.
  // The file and row counts are not known yet: they are in README.txt and in the server log.
  try {
    await ctx.audit({
      action: 'data.exported',
      targetType: 'organization',
      targetId: ctx.org.organization.id,
      metadata: { scope: 'everything', format: 'zip', boards: zip.boardCount },
    });
  } catch (error) {
    // No record, no export: stop the reading that has already begun.
    await zip.body.cancel().catch(() => undefined);
    throw error;
  }
  // Streamed (F-138): a serverless function may not answer with a buffer of more than 4.5 MB.
  return new Response(zip.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${zip.fileName}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});
