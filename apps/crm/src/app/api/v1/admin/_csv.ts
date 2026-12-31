/** CSV download response helper for admin exports (folder `_csv.ts` is not routed). */
import 'server-only';
import { fileResponse } from '@kitstak/auth/route-responses';

export function csvResponse(csv: string, baseName: string): Response {
  const stamp = new Date().toISOString().slice(0, 10);
  return fileResponse({
    fileName: `${baseName}-${stamp}.csv`,
    contentType: 'text/csv; charset=utf-8',
    body: csv,
  });
}
