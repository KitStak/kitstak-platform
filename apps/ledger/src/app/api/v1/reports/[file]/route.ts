import { apiCsvRoute } from '@/server/http/api';
import { trialBalanceCsv } from '@/server/domain/reports';
import { DomainError } from '@/server/errors';

/** `GET /api/v1/reports/<slug>.csv` (SPEC 4.13, 7). Phase 2: `trial-balance.csv?asOf=`. */
export const GET = apiCsvRoute<{ file: string }>(
  async ({ ctx, params, searchParams }) => {
    if (params.file !== 'trial-balance.csv') throw new DomainError('NOT_FOUND', 'There is no report by that name.');
    return trialBalanceCsv(ctx, searchParams.get('asOf'));
  },
  { rights: ['export:run'] },
);
