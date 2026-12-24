import { apiFileRoute } from '@/server/http/api';
import { exportEverything } from '@/server/domain/doc-exports';

/**
 * 300 seconds, as the Ledger tick and agent routes already run and as the WMS export does. Reading
 * stops at 240 seconds (`EXPORT_MAX_MS`), which leaves a minute to send what is read, write
 * README.txt and close the archive.
 */
export const maxDuration = 300;

/**
 * `GET /api/v1/export/everything.zip` (SPEC 7.1): every list and file of the books this person may
 * see, in one ZIP, streamed while it is read (F-138): a serverless function may not answer with a
 * buffer of more than 4.5 MB.
 */
export const GET = apiFileRoute(
  async ({ ctx }) => {
    const zip = await exportEverything(ctx);
    return { fileName: zip.fileName, contentType: 'application/zip', body: zip.body };
  },
  { permission: ['export:run'] },
);
