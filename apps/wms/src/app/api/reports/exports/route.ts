import { exportRefresh } from '@/server/exports/refresh';
/**
 * `POST /api/reports/exports` `{ gridKey, query, columns?, timeZone? }` — Export As Excel for
 * M13 report grids whose key is not in the shared export registry yet (RA-R4-1). Same
 * contract as `POST /api/exports`: 202 with the queued `background_tasks` row; the workbook
 * is built after the response with the caller's scope and lands in the Transactions tray
 * and Excel Export History.
 */
import { after } from 'next/server';
import { defineRoute } from '@/server/api/define-route';
import { result } from '@/server/api/envelope';
import { RATE_LIMITS } from '@/server/auth/rate-limit';
import { queueExportSchema, resolveExportTimeZone } from '@/server/exports';
import { log } from '@/server/log';
import { queueLocalExport, runLocalExport } from '@/server/repositories/reports-local-export';

export const POST = defineRoute({
  permission: 'session',
  name: 'POST /api/reports/exports',
  transaction: false,
  rateLimit: RATE_LIMITS.bulkIo,
  body: queueExportSchema,
  handler: async ({ db, auth, body, request }) => {
    const task = await queueLocalExport(db, { auth, gridKey: body.gridKey, query: body.query });
    const timeZone = await resolveExportTimeZone(db, auth, body.timeZone);
    after(async () => {
      try {
        await runLocalExport(db, task.id, {
          auth,
          refresh: exportRefresh(db, auth, request),
          columns: body.columns,
          timeZone,
        });
      } catch (error: unknown) {
        log.error('report export runner crashed', { taskId: task.id, err: error });
      }
    });
    return result(task, { status: 202 });
  },
});
