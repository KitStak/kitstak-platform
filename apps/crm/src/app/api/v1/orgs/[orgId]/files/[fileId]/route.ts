import { z } from 'zod';
import { withApi } from '@/server/api';
import { readFileForDownload } from '@/server/services/files';
import { svc, uuidParams } from '../../../../_lib/route-helpers';

/**
 * The same authenticated download as `/files/[fileId]`, with the org id in the path. An `<img>`,
 * a new tab or a download link cannot send the `x-org-id` header, so file links use this one.
 * Inline only for safe types (`?download=1` forces attachment).
 */
export const GET = withApi(
  {
    permission: 'file:read',
    params: uuidParams('orgId', 'fileId'),
    query: z.object({ download: z.enum(['0', '1']).optional() }),
  },
  async (ctx) => {
    const file = await readFileForDownload(svc(ctx), ctx.params.fileId, ctx.query.download === '1');
    return new Response(Buffer.from(file.body), { status: 200, headers: file.headers });
  },
);
