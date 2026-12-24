import { apiFileRoute } from '@/server/http/api';
import { exportEverything } from '@/server/domain/export-everything';

/**
 * 300 seconds, as the WMS export runs (the apps deploy to the same Vercel team). Reading stops at
 * 240 seconds (`EXPORT_MAX_MS`), which leaves a minute to send what is read, write README.txt and
 * close the archive.
 */
export const maxDuration = 300;

/**
 * `GET /api/v1/export/everything.zip` (LIFE-04): every record of the organization in Projects, as
 * one ZIP of CSV files. A GET, so it also works while the plan is view only. Owners and admins who
 * can see every project only; `exportEverything` checks that again and writes the activity entry.
 *
 * The ZIP is streamed while it is read (F-138): a serverless function may not answer with a buffer
 * of more than 4.5 MB.
 */
export const GET = apiFileRoute(
  async ({ ctx }) => {
    const zip = await exportEverything(ctx);
    return { fileName: zip.fileName, contentType: 'application/zip', body: zip.body };
  },
  { permission: 'workspace:manage' },
);
