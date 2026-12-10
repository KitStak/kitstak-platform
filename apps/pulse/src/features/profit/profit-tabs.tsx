'use client';
/** The Profit tabs (Jobs, Clients, Job types, ..., Time). Each is a URL that keeps the period and the filters. */
import { useSearchParams } from 'next/navigation';
import { RouteTabs } from '@/components/pulse/route-tabs';
import { routes, type ProfitView } from '@/lib/routes';
import { useShell } from '@/features/shell/shell-context';
import { TAB_LABELS, isTimeGroup, profitTabs, tabOf } from './profit-model';
import { buildQuery } from './use-query-state';

export interface ProfitTabsProps {
  readonly active: ProfitView;
  /** How many sites, job types and extra services there are; `null` when unknown. A tab with one row or none is left out. */
  readonly counts: {
    readonly sites: number | null;
    readonly jobTypes: number | null;
    readonly services: number | null;
  };
}

export function ProfitTabs({ active, counts }: ProfitTabsProps) {
  const params = useSearchParams();
  const shell = useShell();
  const views = profitTabs({ active, projects: shell.integrations.projects, ...counts });
  return (
    <RouteTabs
      label="Profit views"
      active={tabOf(active)}
      tabs={views.map((id) => {
        // Time opens by month; on the Time tab its link keeps the month, week or day picked.
        const by = id === 'time' ? (isTimeGroup(active) ? active : 'month') : id;
        // A new grouping starts from its own default view, sort and columns.
        const query = buildQuery(params, {
          by: by === 'job' ? null : by,
          view: null,
          sort: null,
          cols: null,
          entries: null,
          day: null,
          pivot: null,
        });
        return { id, label: TAB_LABELS[id], href: query ? `${routes.profit()}?${query}` : routes.profit() };
      })}
    />
  );
}
