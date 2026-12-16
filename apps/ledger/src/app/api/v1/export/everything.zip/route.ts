import { apiFileRoute } from '@/server/http/api';
import { exportEverything } from '@/server/domain/doc-exports';

export const maxDuration = 60;

/** `GET /api/v1/export/everything.zip` (SPEC 7.1): every list and file of the books this person may see, in one ZIP. */
export const GET = apiFileRoute(
  async ({ ctx }) => {
    const zip = await exportEverything(ctx);
    return { fileName: zip.fileName, contentType: 'application/zip', body: zip.body };
  },
  { permission: ['export:run'] },
);
