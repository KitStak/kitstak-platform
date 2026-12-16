import { apiCsvRoute } from '@/server/http/api';
import { trialBalanceCsv } from '@/server/domain/reports';
import { agingCsv } from '@/server/domain/aging-reads';
import { apAgingCsv } from '@/server/domain/payables-reads';
import { bankLinesCsv, unmatchedLinesCsv } from '@/server/domain/bank-reads';
import { balanceSheetCsv, profitAndLossCsv } from '@/server/domain/financial-statements';
import { DomainError } from '@/server/errors';
import { overheadCsv } from '@/server/domain/overhead-report';
import {
  auditLogCsv,
  cashInOutCsv,
  earnedVsBilledCsv,
  generalLedgerCsv,
  salesTaxCsv,
  vendor1099Csv,
} from '@/server/domain/report-reads';

/** `GET /api/v1/reports/<slug>.csv` (SPEC 4.13, 7): `profit-and-loss.csv?period=&month=&compare=1`, `balance-sheet.csv?asOf=`, `trial-balance.csv?asOf=`, `ar-aging.csv?asOf=`, `ar-aging-detail.csv?asOf=`, `ap-aging.csv?asOf=`, `ap-aging-detail.csv?asOf=`, `unmatched-bank.csv?asOf=`, `bank-lines-<bank account id>.csv`, `general-ledger.csv?from&to&account`, `sales-tax.csv?year`, `vendor-1099.csv?year`, `cash.csv?from&to`, `overhead.csv?through`, `earned-vs-billed.csv?through`, `audit-log.csv?from&to&area&person`. */
export const GET = apiCsvRoute<{ file: string }>(
  async ({ ctx, params, searchParams }) => {
    if (params.file === 'profit-and-loss.csv')
      return profitAndLossCsv(ctx, {
        period: searchParams.get('period'),
        month: searchParams.get('month'),
        compare: searchParams.get('compare') === '1',
      });
    if (params.file === 'balance-sheet.csv') return balanceSheetCsv(ctx, searchParams.get('asOf'));
    if (params.file === 'trial-balance.csv') return trialBalanceCsv(ctx, searchParams.get('asOf'));
    if (params.file === 'ar-aging.csv') return agingCsv(ctx, searchParams.get('asOf'), false);
    if (params.file === 'ar-aging-detail.csv') return agingCsv(ctx, searchParams.get('asOf'), true);
    if (params.file === 'ap-aging.csv') return apAgingCsv(ctx, searchParams.get('asOf'), false);
    if (params.file === 'ap-aging-detail.csv') return apAgingCsv(ctx, searchParams.get('asOf'), true);
    if (params.file === 'unmatched-bank.csv') return unmatchedLinesCsv(ctx, searchParams.get('asOf'));
    if (params.file === 'general-ledger.csv')
      return generalLedgerCsv(ctx, {
        from: searchParams.get('from'),
        to: searchParams.get('to'),
        account: searchParams.get('account'),
      });
    if (params.file === 'sales-tax.csv') return salesTaxCsv(ctx, { year: searchParams.get('year') });
    if (params.file === 'vendor-1099.csv') return vendor1099Csv(ctx, { year: searchParams.get('year') });
    if (params.file === 'cash.csv')
      return cashInOutCsv(ctx, { from: searchParams.get('from'), to: searchParams.get('to') });
    if (params.file === 'overhead.csv') return overheadCsv(ctx, { through: searchParams.get('through') });
    if (params.file === 'earned-vs-billed.csv')
      return earnedVsBilledCsv(ctx, { through: searchParams.get('through') });
    if (params.file === 'audit-log.csv')
      return auditLogCsv(ctx, {
        from: searchParams.get('from'),
        to: searchParams.get('to'),
        area: searchParams.get('area'),
        person: searchParams.get('person'),
      });
    const bankLines = /^bank-lines-([0-9a-f-]{36})\.csv$/.exec(params.file);
    if (bankLines) return bankLinesCsv(ctx, bankLines[1]!);
    throw new DomainError('NOT_FOUND', 'There is no report by that name.');
  },
  { permission: ['export:run'] },
);
