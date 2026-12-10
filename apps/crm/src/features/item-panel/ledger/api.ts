'use client';
/**
 * Data hooks for the item panel's Money tab (KitStak Ledger money for an account).
 * Server: src/server/services/ledger-bridge.ts via /api/v1/crm/items/:id/ledger.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api';
import { useOrgId } from '@/lib/hooks/org-context';
import { queryKeys } from '@/lib/query-keys';
import type { ColumnDto } from '@/server/services/contracts/dto';
import type { ItemLedgerDto } from '@/server/services/ledger-bridge';

export const ledgerKeys = {
  item: (orgId: string, itemId: string) => ['org', orgId, 'crm', 'ledger', 'item', itemId] as const,
};

/** Ledger money for one account. Refreshes when the tab regains focus (payments land in Ledger). */
export function useItemLedger(itemId: string | null, enabled = true) {
  const orgId = useOrgId();
  return useQuery({
    queryKey: ledgerKeys.item(orgId, itemId ?? ''),
    queryFn: ({ signal }) => apiRequest<ItemLedgerDto>(`/crm/items/${itemId}/ledger`, { orgId, signal }),
    enabled: enabled && Boolean(itemId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** Adds the read only "Balance" column to the account's board, then refreshes the board. */
export function useAddBalanceColumn(itemId: string, boardId: string) {
  const orgId = useOrgId();
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<ColumnDto>(`/crm/items/${itemId}/ledger/balance-column`, { orgId, method: 'POST' }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.board(orgId, boardId) }),
        client.invalidateQueries({ queryKey: ledgerKeys.item(orgId, itemId) }),
      ]);
    },
  });
}
