'use client';
/**
 * Data hooks for the item panel's Projects tab (KitStak Projects work linked to a record).
 * Server: src/server/services/projects-bridge.ts via /api/v1/crm/items/:id/projects.
 */
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BridgeTask } from '@kitstak/pm-bridge/types';
import { apiRequest } from '@/lib/api';
import { toastError } from '@/lib/hooks/cache';
import { useOrgId } from '@/lib/hooks/org-context';
import { siblingReadable, useOptionalOrg } from '@/features/shell/org-context';
import type {
  CreateItemTaskInput,
  ItemProjectsDto,
  ProjectOptionsDto,
} from '@/server/services/projects-bridge';

export const projectsKeys = {
  item: (orgId: string, itemId: string) => ['org', orgId, 'crm', 'projects', 'item', itemId] as const,
  options: (orgId: string) => ['org', orgId, 'crm', 'projects', 'options'] as const,
};

/** Linked projects/tasks for one record. Refreshes when the tab regains focus (work changes in Projects). */
export function useItemProjects(itemId: string | null, enabled = true) {
  const orgId = useOrgId();
  return useQuery({
    queryKey: projectsKeys.item(orgId, itemId ?? ''),
    queryFn: ({ signal }) => apiRequest<ItemProjectsDto>(`/crm/items/${itemId}/projects`, { orgId, signal }),
    enabled: enabled && Boolean(itemId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * Starts loading a record's linked Projects work as soon as the page knows the record id
 * (`?item=` in the URL), before the board and the item panel have loaded. A deep link to
 * `?itemTab=projects` then shows linked work as soon as the panel opens instead of skeletons.
 */
export function usePrefetchItemProjects(itemId: string | null) {
  const orgId = useOrgId();
  const queryClient = useQueryClient();
  const entitled = siblingReadable(useOptionalOrg()?.apps, 'projects');
  useEffect(() => {
    if (!itemId || !entitled) return;
    void queryClient.prefetchQuery({
      queryKey: projectsKeys.item(orgId, itemId),
      queryFn: ({ signal }) =>
        apiRequest<ItemProjectsDto>(`/crm/items/${itemId}/projects`, { orgId, signal }),
      staleTime: 15_000,
    });
  }, [entitled, itemId, orgId, queryClient]);
}

/** Projects the user can add tasks to (with their statuses) + the people they can assign. */
export function useProjectOptions(enabled: boolean) {
  const orgId = useOrgId();
  const result = useQuery({
    queryKey: projectsKeys.options(orgId),
    queryFn: ({ signal }) => apiRequest<ProjectOptionsDto>('/crm/projects/options', { orgId, signal }),
    enabled,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
  });
  // A denied refetch retains the previous response in React Query. Do not offer it again.
  return {
    data: enabled && result.isSuccess && !result.isFetching ? result.data : undefined,
    isPending: result.isPending || result.isFetching,
    isError: result.isError,
  };
}

export function useCreateItemTask(itemId: string) {
  const orgId = useOrgId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateItemTaskInput) =>
      apiRequest<BridgeTask>(`/crm/items/${itemId}/projects`, { orgId, method: 'POST', body: input }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: projectsKeys.item(orgId, itemId) }),
  });
}

export function useLinkItemProject(itemId: string) {
  const orgId = useOrgId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiRequest<{ linkId: string }>(`/crm/items/${itemId}/projects/links`, {
        orgId,
        method: 'POST',
        body: { projectId },
      }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: projectsKeys.item(orgId, itemId) }),
  });
}

export function useUnlinkItemWork(itemId: string) {
  const orgId = useOrgId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (linkId: string) =>
      apiRequest<{ removed: boolean }>(`/crm/items/${itemId}/projects/links/${linkId}`, {
        orgId,
        method: 'DELETE',
      }),
    onError: (error) => toastError(error, 'Couldn’t unlink it'),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: projectsKeys.item(orgId, itemId) }),
  });
}
