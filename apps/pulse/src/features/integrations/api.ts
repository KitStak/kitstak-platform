'use client';
/**
 * Data hooks for the integration UI: live sibling records, the search behind the link dialog,
 * the Connected apps status and the list of links. All same origin (`/api/v1/integrations/*`).
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ApiClientError, apiGet, apiPath } from '@/lib/api-client';
import type { LinkTargetType } from '@/lib/constants';
import type { ConnectedAppsDTO, LinkableType, LinkedJobDTO, LiveRecordDTO, RecordOptionDTO } from './types';

export const integrationKeys = {
  root: () => ['integrations'] as const,
  status: () => ['integrations', 'status'] as const,
  links: () => ['integrations', 'links'] as const,
  records: (targets: string) => ['integrations', 'records', targets] as const,
  search: (type: string, q: string) => ['integrations', 'search', type, q] as const,
};

export interface RecordRef {
  readonly type: LinkTargetType;
  readonly id: string;
}

export const recordKey = (ref: RecordRef): string => `${ref.type}:${ref.id}`;

/** The linked records as they are right now. Refreshes on focus and every two minutes. */
export function useLiveRecords(refs: readonly RecordRef[], enabled = true) {
  const targets = [...new Set(refs.map(recordKey))].sort().slice(0, 50).join(',');
  return useQuery({
    queryKey: integrationKeys.records(targets),
    queryFn: () => apiGet<LiveRecordDTO[]>(apiPath('integrations/records', { targets })),
    enabled: enabled && targets.length > 0,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: 120_000,
    placeholderData: keepPreviousData,
    retry: 1,
  });
}

/** Resolve the selection against the latest results before enabling or submitting a link. */
export function currentRecord(
  selection: RecordOptionDTO | null,
  options: readonly RecordOptionDTO[],
  isLinkedHere: (option: RecordOptionDTO) => boolean,
) {
  return options.find((row) => row.id === selection?.id && row.type === selection.type && !isLinkedHere(row));
}

export function useRecordSearch(type: LinkableType, q: string, enabled: boolean) {
  const result = useQuery({
    queryKey: integrationKeys.search(type, q),
    queryFn: async () => {
      try {
        return await apiGet<RecordOptionDTO[]>(apiPath('integrations/search', { type, q }));
      } catch (error) {
        // The provider can be removed while the picker is open. Discard stale choices.
        if (error instanceof ApiClientError && error.kind === 'plan' && error.code === 'NOT_ENTITLED')
          return [];
        throw error;
      }
    },
    enabled,
    staleTime: 0,
    retry: false,
  });
  // Recheck access when returning to an earlier search. Its cached rows predate the latest denial.
  return {
    isPending: result.isPending || result.isFetching,
    isError: result.isError,
    refetch: result.refetch,
    data:
      !enabled || result.isError || result.isFetching || result.isPaused || result.isPlaceholderData
        ? undefined
        : result.data,
  };
}

export function useConnectedApps(initialData?: ConnectedAppsDTO) {
  return useQuery({
    queryKey: integrationKeys.status(),
    queryFn: () => apiGet<ConnectedAppsDTO>(apiPath('integrations/status')),
    initialData,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    // A background sync can be running: look again soon while one is.
    refetchInterval: (query) => (query.state.data?.apps.some((app) => app.running) ? 3_000 : 60_000),
  });
}

export function useLinkedJobs(initialData?: LinkedJobDTO[]) {
  return useQuery({
    queryKey: integrationKeys.links(),
    queryFn: () => apiGet<LinkedJobDTO[]>(apiPath('integrations/links')),
    initialData,
    staleTime: 10_000,
  });
}
