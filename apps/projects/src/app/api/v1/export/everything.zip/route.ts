import { apiFileRoute } from '@/server/http/api';
import { exportEverything } from '@/server/domain/export-everything';

export const maxDuration = 60;

/**
 * `GET /api/v1/export/everything.zip` (LIFE-04): every record of the organization in Projects, as
 * one ZIP of CSV files. A GET, so it also works while the plan is view only. Owners and admins who
 * can see every project only; `exportEverything` checks that again and writes the activity entry.
 */
export const GET = apiFileRoute(
  async ({ ctx }) => {
    const zip = await exportEverything(ctx);
    return { fileName: zip.fileName, contentType: 'application/zip', body: zip.body };
  },
  { permission: 'workspace:manage' },
);
