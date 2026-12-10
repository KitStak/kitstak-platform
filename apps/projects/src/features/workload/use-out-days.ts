'use client';
/** Approved Crew time off for the people on the workload (docs/crew/SPEC.md 8.3). No days when Crew is not here. */
import { useQuery } from '@tanstack/react-query';
import { apiGet, apiPath } from '@/lib/api-client';
import { addDaysIso, type IsoDate } from '@/lib/dates';
import type { OutDay } from './out-days';

const EMPTY: readonly OutDay[] = [];

export function useOutDays(userIds: readonly string[], weeks: readonly IsoDate[]): readonly OutDay[] {
  const from = weeks[0];
  const last = weeks.at(-1);
  const to = last ? addDaysIso(last, 6) : undefined;
  const users = [...userIds].sort().join(',');
  const query = useQuery({
    queryKey: ['crew-time-off', from, to, users],
    queryFn: () => apiGet<{ available: boolean; days: OutDay[] }>(apiPath('time-off', { from, to, users })),
    enabled: Boolean(from && to && users),
    staleTime: 5 * 60_000,
    retry: false,
  });
  return query.data?.days ?? EMPTY;
}
