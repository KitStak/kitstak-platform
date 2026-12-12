'use client';

/**
 * Replenish now (F-24): runs replenishment for the chosen pick face locations
 * (`POST /api/replenishment/run`) and says what it did in a toast, with a link to the tasks.
 * Same permission as running a Replenishment wave rule.
 */
import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { QueryKey } from '@tanstack/react-query';
import { toast } from '@/components/ui/toast';
import { NO_PERMISSION, usePagePerms, useAction } from '@/components/facility/facility-shared';
import { replenishNowSummary, type ReplenishNowResult } from '@/lib/replenish-now';

export const REPLENISH_PERMISSION_PAGE = 'automation.wave_rules';

export function useReplenishNow(invalidate: readonly QueryKey[]) {
  const router = useRouter();
  const perms = usePagePerms(REPLENISH_PERMISSION_PAGE, ['run'] as const);
  const keys = React.useMemo(() => [...invalidate, ['grid', 'tasks-replenishment']], [invalidate]);
  const action = useAction(keys);
  const run = React.useCallback(
    async (locationIds: readonly string[]): Promise<ReplenishNowResult | null> => {
      const result = await action.run<ReplenishNowResult>('/api/replenishment/run', 'POST', { locationIds });
      if (!result) return null;
      const { title, message } = replenishNowSummary(result);
      const viewTasks = { label: 'View tasks', onClick: () => router.push('/tasks/replenishment') };
      if (result.taskCount > 0) toast.success(title, message, { action: viewTasks });
      else toast.info(title, message);
      return result;
    },
    [action, router],
  );
  return {
    run,
    pending: action.pending,
    disabledReason: perms.run ? (action.pending ? 'Replenishment is running…' : null) : NO_PERMISSION,
  };
}
