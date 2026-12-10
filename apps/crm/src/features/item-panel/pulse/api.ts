'use client';
/**
 * Data hook for the item panel's Profit tab (KitStak Pulse profit for a deal or an account).
 * Server: src/server/services/pulse-bridge.ts via /api/v1/crm/items/:id/pulse.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api';
import { useOrgId } from '@/lib/hooks/org-context';
import type { ItemPulseDto } from '@/server/services/pulse-bridge';

export const pulseKeys = {
  item: (orgId: string, itemId: string) => ['org', orgId, 'crm', 'pulse', 'item', itemId] as const,
};

/** Pulse profit for one record. Refreshes when the tab regains focus (numbers change in Pulse). */
export function useItemPulse(itemId: string | null, enabled = true) {
  const orgId = useOrgId();
  return useQuery({
    queryKey: pulseKeys.item(orgId, itemId ?? ''),
    queryFn: ({ signal }) => apiRequest<ItemPulseDto>(`/crm/items/${itemId}/pulse`, { orgId, signal }),
    enabled: enabled && Boolean(itemId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** Links a Pulse job that already exists to a deal (F-11), then reloads the Profit tab and the chip. */
export function useLinkDealPulseJob(itemId: string) {
  const orgId = useOrgId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) =>
      apiRequest<{ linkId: string; jobNumber: string }>(`/crm/items/${itemId}/pulse/links`, {
        orgId,
        method: 'POST',
        body: { jobId },
      }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: pulseKeys.item(orgId, itemId) }),
  });
}
