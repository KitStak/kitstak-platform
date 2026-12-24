/**
 * Tasks added before the project page is ready. Quick add works as soon as the shell does, a moment
 * before `ProjectProvider` puts the server's task list in the cache. A task saved in between has no
 * list to join, and the list that arrives next was read before the task existed. So the project is
 * noted here, and its list counts as old from the start: it shows at once and is read again.
 */
import type { QueryClient } from '@tanstack/react-query';
import { qk } from '@/lib/query-keys';

const early = new WeakMap<QueryClient, Set<string>>();

/** Call after a task was saved in `projectKey`. Does nothing when its list is already in the cache. */
export function noteEarlyTask(queryClient: QueryClient, projectKey: string): void {
  if (queryClient.getQueryState(qk.projectTasks(projectKey))) return;
  early.set(queryClient, (early.get(queryClient) ?? new Set()).add(projectKey));
}

/** When the server's list for `projectKey` was read, or 0 (long ago) when it misses an early task. */
export function taskListReadAt(
  queryClient: QueryClient,
  projectKey: string,
  loadedAt: number | undefined,
): number | undefined {
  return early.get(queryClient)?.has(projectKey) ? 0 : loadedAt;
}
