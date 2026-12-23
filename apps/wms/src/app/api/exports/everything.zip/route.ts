/**
 * `GET /api/exports/everything.zip` (T-26, LIFE-04): every business record of the session's
 * warehouse as CSV files in one ZIP, streamed while it is read.
 *
 * A GET on purpose: the plan gate lets reads through while the WMS is view only, so a customer
 * can still take their data out then. A locked WMS (not in the plan) stays refused by the gate.
 * Only a warehouse admin who sees all of the org's data may call it (`mayExportEverything`).
 */
import { defineRoute } from '@/server/api/define-route';
import { forbiddenError } from '@/server/api/errors';
import { RATE_LIMITS } from '@/server/auth/rate-limit';
import { EXPORT_EVERYTHING_PERMISSION, mayExportEverything } from '@/server/exports/everything/access';
import { everythingFileName, writeEverything } from '@/server/exports/everything/export-everything';
import { streamFromSink } from '@kitstak/export-archive/zip-stream';
import { log } from '@/server/log';

export const maxDuration = 300;

export const GET = defineRoute({
  permission: EXPORT_EVERYTHING_PERMISSION,
  rateLimit: RATE_LIMITS.bulkIo,
  handler: async ({ db, auth, audit, requestId }) => {
    if (!(await mayExportEverything(db, auth))) {
      await audit({
        action: 'security.permission_denied',
        entity: 'route',
        entityId: '/api/exports/everything.zip',
        outcome: 'failure',
        detail: { reason: 'not_a_full_access_admin' },
      });
      throw forbiddenError();
    }
    await audit({ action: 'data.export_everything', entity: 'company', entityId: auth.user.orgId });
    const now = new Date();
    const body = streamFromSink(async (sink) => {
      try {
        const summary = await writeEverything(db, sink, {
          madeBy: auth.user.email,
          now,
          onFileError: (file, error) =>
            log.error('export everything: a file could not be read', {
              requestId,
              userId: auth.user.id,
              file,
              err: error,
            }),
        });
        log.info('export everything', {
          requestId,
          userId: auth.user.id,
          complete: summary.complete,
          bytes: summary.bytes,
          rows: summary.files.reduce((sum, f) => sum + f.rows, 0),
        });
      } catch (error: unknown) {
        log.error('export everything failed', { requestId, userId: auth.user.id, err: error });
        throw error;
      }
    });
    return new Response(body, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${everythingFileName(now)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'x-request-id': requestId,
      },
    });
  },
});
