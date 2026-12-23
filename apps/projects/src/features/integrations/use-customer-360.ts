'use client';
import { useQuery } from '@tanstack/react-query';
import { apiGet, apiPath } from '@/lib/api-client';
import type { Customer360 } from '@/server/integrations/customer360';

export const customer360Key = (projectKey: string) => ['project', projectKey, 'customer-360'] as const;

/** The project's client picture (linked deal, risks across apps). Refetched when the window regains focus. */
export function useCustomer360(projectKey: string, options: { readonly enabled?: boolean } = {}) {
  return useQuery({
    queryKey: customer360Key(projectKey),
    queryFn: () => apiGet<Customer360>(apiPath(`projects/${encodeURIComponent(projectKey)}/customer-360`)),
    staleTime: 30_000,
    refetchOnWindowFocus: 'always',
    refetchInterval: 120_000,
    enabled: options.enabled ?? true,
  });
}
