import { apiCsvRoute } from '@/server/http/api';
import { trialBalanceCsv } from '@/server/domain/reports';
import { agingCsv } from '@/server/domain/aging-reads';
import { apAgingCsv } from '@/server/domain/payables-reads';
import { bankLinesCsv, unmatchedLinesCsv } from '@/server/domain/bank-reads';
import { balanceSheetCsv, profitAndLossCsv } from '@/server/domain/financial-statements';
import { DomainError } from '@/server/errors';

/** `GET /api/v1/reports/<slug>.csv` (SPEC 4.13, 7): `profit-and-loss.csv?period=&month=&compare=1`, `balance-sheet.csv?asOf=`, `trial-balance.csv?asOf=`, `ar-aging.csv?asOf=`, `ar-aging-detail.csv?asOf=`, `ap-aging.csv?asOf=`, `ap-aging-detail.csv?asOf=`, `unmatched-bank.csv?asOf=`, `bank-lines-<bank account id>.csv`. */
export const GET = apiCsvRoute<{ file: string }>(
  async ({ ctx, params, searchParams }) => {
    if (params.file === 'profit-and-loss.csv') return profitAndLossCsv(ctx, { period: searchParams.get('period'), month: searchParams.get('month'), compare: searchParams.get('compare') === '1' });
    if (params.file === 'balance-sheet.csv') return balanceSheetCsv(ctx, searchParams.get('asOf'));
    if (params.file === 'trial-balance.csv') return trialBalanceCsv(ctx, searchParams.get('asOf'));
    if (params.file === 'ar-aging.csv') return agingCsv(ctx, searchParams.get('asOf'), false);
    if (params.file === 'ar-aging-detail.csv') return agingCsv(ctx, searchParams.get('asOf'), true);
    if (params.file === 'ap-aging.csv') return apAgingCsv(ctx, searchParams.get('asOf'), false);
    if (params.file === 'ap-aging-detail.csv') return apAgingCsv(ctx, searchParams.get('asOf'), true);
    if (params.file === 'unmatched-bank.csv') return unmatchedLinesCsv(ctx, searchParams.get('asOf'));
    const bankLines = /^bank-lines-([0-9a-f-]{36})\.csv$/.exec(params.file);
    if (bankLines) return bankLinesCsv(ctx, bankLines[1]!);
    throw new DomainError('NOT_FOUND', 'There is no report by that name.');
  },
  { rights: ['export:run'] },
);
