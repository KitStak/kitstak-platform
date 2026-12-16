import { apiRoute } from '@/server/http/api';
import { EXPENSE_TABS, listExpenses, type ExpenseTab } from '@/server/domain/expense-reads';

/**
 * `GET /api/v1/expenses?tab=mine&q=` (SPEC 4.8, 9.9): the expenses list. A submitter gets only their
 * own, an approver their own and the ones sent to them, `ap:read` everything.
 */
export const GET = apiRoute(
  async ({ ctx, searchParams }) => {
    const raw = searchParams.get('tab') ?? '';
    const tab = (EXPENSE_TABS as readonly string[]).includes(raw) ? (raw as ExpenseTab) : 'mine';
    return listExpenses(ctx, { tab, q: searchParams.get('q') });
  },
  { permission: ['expense:submit', 'expense:approve', 'ap:read'] },
);
