import { apiRoute } from '@/server/http/api';
import { getExpenseDetail } from '@/server/domain/expense-reads';
import { notFound } from '@/server/errors';

/** `GET /api/v1/expenses/[ref]`: one expense by number or id, if the reader may see it (else 404). */
export const GET = apiRoute<{ ref: string }>(
  async ({ ctx, params }) => {
    const detail = await getExpenseDetail(ctx, decodeURIComponent(params.ref));
    if (!detail) throw notFound('That expense');
    return detail;
  },
  { permission: ['expense:submit', 'expense:approve', 'ap:read'] },
);
