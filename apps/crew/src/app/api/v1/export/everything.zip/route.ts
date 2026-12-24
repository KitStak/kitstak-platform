/**
 * GET /api/v1/export/everything.zip (T-26, LIFE-04): every Crew record of the workspace in one ZIP
 * of CSV files. A read, so it passes the plan gate while Crew is view only; a workspace without
 * Crew in its plan is still refused.
 *
 * The wrapper checks the session, the workspace, the plan and the export right, as for the single
 * files (a reader without it gets the 404 of `apiFileRoute`). `exportEverything` then asks for more:
 * an owner or admin of Crew for every site. That refusal is a plain 403 in the denied log.
 *
 * The ZIP is streamed while it is read (F-138): a serverless function may not answer with a buffer
 * of more than 4.5 MB.
 */
import { exportEverything } from '@/server/domain/export-everything';
import { apiFileRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';
/**
 * 300 seconds, as the Crew tick and agent routes already run and as the WMS export does. Reading
 * stops at 240 seconds (`EXPORT_MAX_MS`), which leaves a minute to send what is read, write
 * README.txt and close the archive.
 */
export const maxDuration = 300;

export const GET = apiFileRoute(
  async ({ ctx }) => {
    const zip = await exportEverything(ctx);
    return { fileName: zip.fileName, contentType: 'application/zip', body: zip.body };
  },
  { permission: 'export:run' },
);
