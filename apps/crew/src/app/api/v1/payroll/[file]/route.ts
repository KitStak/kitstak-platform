/** GET /api/v1/payroll/<exportId>.csv (SPEC 8.8): a past payroll export, exactly as it was sent. Needs `export:payroll`. */
import { downloadPayrollExport } from '@/server/domain/payroll-export';
import { csvRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = csvRoute<{ file: string }>(
  async ({ ctx, params }) => downloadPayrollExport(ctx, params.file.replace(/\.csv$/i, '')),
  { permission: 'export:payroll' },
);
