'use client';
/**
 * Data layer for the Getting-started guide card (and the Help-menu "Setup guide" entry).
 *
 *   GET  /setup-guide → SetupGuideDto (live-derived step state)
 *   POST /setup-guide → SetupGuideDto ({ action: skip|unskip|dismiss|restore, stepKey? })
 *   POST /setup-guide/workspace → DefaultWorkspaceDto (the default workspace, made once)
 *
 * The POST returns the fresh guide state, so mutations write it straight into the
 * cache instead of waiting on a refetch.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/components/ui';
import { refreshAfterTemplate } from '@/features/wizards/api';
import type { DefaultWorkspaceDto } from '@/server/services/default-workspace';
import type { SetupGuideActionInput, SetupGuideDto } from '@/server/services/setup-guide-model';

export type { SetupGuideDto, SetupGuideStepDto } from '@/server/services/setup-guide-model';

const STALE_MS = 30_000;

export function useSetupGuide(orgId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.setupGuide(orgId),
    queryFn: ({ signal }) => apiRequest<SetupGuideDto>('/setup-guide', { orgId, signal }),
    staleTime: STALE_MS,
    enabled,
  });
}

export function useSetupGuideAction(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SetupGuideActionInput) =>
      apiRequest<SetupGuideDto>('/setup-guide', { orgId, method: 'POST', body: input }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.setupGuide(orgId), data);
    },
    onError: () => {
      toast.error('Couldn’t update the setup guide', 'Please try again.');
      void queryClient.invalidateQueries({ queryKey: queryKeys.setupGuide(orgId) });
    },
  });
}

/** "Set up your workspace": the default workspace for an org that has none (T-26). */
export function useSetUpWorkspace(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<DefaultWorkspaceDto>('/setup-guide/workspace', { orgId, method: 'POST', body: {} }),
    onSuccess: (result) => {
      if (result.created) toast.success('Your workspace is ready', 'Add your first deal to get going.');
      // The guide and the workspace list both changed, whoever made the workspace.
      refreshAfterTemplate(queryClient, orgId);
    },
    onError: (error) => {
      toast.error(
        'Couldn’t set up the workspace',
        error instanceof Error ? error.message : 'Please try again.',
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.setupGuide(orgId) });
    },
  });
}
