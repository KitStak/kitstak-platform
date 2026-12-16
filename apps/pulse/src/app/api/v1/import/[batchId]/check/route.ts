import { checkImportBatch } from '@/server/domain';
import { apiRoute } from '@/server/http/api';
import { checkImportSchema } from '@/server/operations/imports';
import { parseBody } from '@/features/imports/server/body';

export const maxDuration = 300;

/** `POST /api/v1/import/<batch>/check`: the dry run. Counts what is new, changed, the same or wrong. Saves nothing. */
export const POST = apiRoute<{ batchId: string }>(
  async ({ ctx, params, request }) =>
    checkImportBatch(ctx, params.batchId, await parseBody(request, checkImportSchema)),
  { permission: 'pulse:read' },
);
