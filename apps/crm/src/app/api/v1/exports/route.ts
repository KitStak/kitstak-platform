/** POST → board export as a CSV or XLSX download. Every export is audited. */
import { fileResponse } from '@kitstak/auth/route-responses';
import { withApi } from '@/server/api';
import { exportSchema } from '@/server/services/import-export-contracts';
import { exportBoard } from '@/server/services/import-export-export';
import { svc } from '../_lib/route-helpers';

export const runtime = 'nodejs';

export const POST = withApi(
  {
    permission: 'data:export',
    planRead: true,
    rateLimit: 'heavy',
    body: exportSchema,
    maxBodyBytes: 512 * 1024,
  },
  async (ctx) => {
    const file = await exportBoard(svc(ctx), ctx.body);
    await ctx.audit({
      action: 'data.exported',
      targetType: 'board',
      targetId: ctx.body.boardId,
      metadata: {
        format: ctx.body.format,
        rows: file.rowCount,
        includeSubitems: ctx.body.includeSubitems,
        scope: ctx.body.itemIds?.length ? 'selection' : ctx.body.groupId ? 'group' : 'board',
      },
    });
    return fileResponse(
      { fileName: file.fileName, contentType: file.contentType, body: file.body },
      { keepName: true, headers: { 'X-Export-Rows': String(file.rowCount) } },
    );
  },
);
