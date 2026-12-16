import { createImportBatch, listImportBatches, listImportStreams } from '@/server/domain';
import { apiRoute } from '@/server/http/api';
import { intParam, str } from '@/server/http/params';
import { createImportSchema } from '@/server/operations/imports';
import { parseBody } from '@/features/imports/server/body';

/** `GET /api/v1/import`: past imports (newest first) and one line per stream for the import center. */
export const GET = apiRoute(
  async ({ ctx, searchParams }) => {
    const [batches, streams] = await Promise.all([
      listImportBatches(ctx, {
        limit: intParam(searchParams, 'limit', 30, 100),
        stream: str(searchParams, 'stream'),
      }),
      listImportStreams(ctx),
    ]);
    return { batches, streams };
  },
  { permission: 'pulse:read' },
);

/** `POST /api/v1/import`: opens a batch for a file and answers with the first column mapping. */
export const POST = apiRoute(
  async ({ ctx, request }) => createImportBatch(ctx, await parseBody(request, createImportSchema)),
  { permission: 'pulse:read' },
);
