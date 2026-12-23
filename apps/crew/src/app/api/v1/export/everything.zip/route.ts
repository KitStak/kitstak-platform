/**
 * GET /api/v1/export/everything.zip (T-26, LIFE-04): every Crew record of the workspace in one ZIP
 * of CSV files. A read, so it passes the plan gate while Crew is view only; a workspace without
 * Crew in its plan is still refused.
 *
 * The wrapper checks the session, the workspace and the plan. The right itself is checked in
 * `exportEverything` (an owner or admin of Crew for every site), so a refusal is a plain 403 that
 * the wrapper writes to the denied log. `apiFileRoute` would answer 404 for a right named here,
 * which suits card copies and not this file.
 */
import { exportEverything } from '@/server/domain/export-everything';
import { apiFileRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export const GET = apiFileRoute(
  async ({ ctx }) => {
    const zip = await exportEverything(ctx);
    return { fileName: zip.fileName, contentType: 'application/zip', body: zip.body };
  },
  { permission: 'membership' },
);
