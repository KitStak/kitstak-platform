'use client';

/**
 * Status chips above a count grid: one chip per status with its live total. Clicking a
 * chip filters the grid to that status (`f.status=in:<status>`); clicking it again clears
 * the filter. KitStaks addition: Logiwa only offers the status filter in the popover.
 */
import * as React from 'react';
import { Lock } from 'lucide-react';
import { showAllChip, statusChips } from '@/lib/list-state';
import { statusLabel } from '@/lib/status-colors';
import { countToneOf } from './count-status-pill';
import { FilterChip } from '@/components/ui/filter-chip';
import { StatusChipsError, StatusChipsLoading } from '@/components/ui/status-chip-row';
import { useApiQuery } from '@/lib/query-client';
import { COUNT_QUERY_TIMEOUT_MS } from './counts-client';
import type { GridUrlState } from '@/lib/use-url-state';

interface Summary {
  readonly total: number;
  readonly byStatus: Readonly<Record<string, number>>;
  readonly locked: number;
}

/**
 * One status chip. Label casing (statusLabel) and dot colour (statusTone, count domain)
 * come from the same source as the grid StatusPill and the detail badge, so a chip and
 * the pills it filters always match.
 */
function StatusChip({
  status,
  value,
  active,
  onClick,
}: {
  /** null = the "All" chip (no dot). */
  readonly status: string | null;
  readonly value: string;
  readonly active: boolean;
  readonly onClick: () => void;
}) {
  return (
    <FilterChip
      active={active}
      onClick={onClick}
      dot={status ? countToneOf(status, 'count').dot : undefined}
      label={status ? statusLabel(status) : 'All'}
      count={value}
    />
  );
}

export function CountStatusChips({
  kind,
  statuses,
  grid,
  gridFetching,
}: {
  readonly kind: 'plans' | 'locations' | 'skus';
  readonly statuses: readonly string[];
  readonly grid: GridUrlState;
  readonly gridFetching?: boolean;
}) {
  const summary = useApiQuery<Summary>(['count-summary', kind], `/api/counts/summary`, {
    query: { kind },
    timeoutMs: COUNT_QUERY_TIMEOUT_MS,
  });
  /* Refetch the totals each time the grid finishes a (re)fetch so the "All" chip and the grid Total never drift apart. */
  const wasFetching = React.useRef(false);
  const { refetch } = summary;
  React.useEffect(() => {
    if (wasFetching.current && !gridFetching) void refetch();
    wasFetching.current = Boolean(gridFetching);
  }, [gridFetching, refetch]);
  const current = grid.query.filters.find((f) => f.field === 'status');
  const activeValues = current && current.op === 'in' ? current.values : [];
  const only = activeValues.length === 1 ? activeValues[0] : null;
  const data = summary.data?.data;

  const toggle = (status: string) => {
    if (only === status) grid.removeFilter('status');
    else grid.upsertFilter({ field: 'status', op: 'in', values: [status] });
  };

  if (summary.isPending) return <StatusChipsLoading />;
  if (!data) return <StatusChipsError onRetry={() => void summary.refetch()} />;
  // Nothing at zero (docs/design/UI-NOISE.md rule 2).
  const chips = statusChips(statuses, data.byStatus, activeValues);
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 px-6 pt-3" role="group" aria-label="Filter by status">
      {showAllChip(chips, data.total) ? (
        <StatusChip
          status={null}
          value={data.total.toLocaleString()}
          active={!current}
          onClick={() => grid.removeFilter('status')}
        />
      ) : null}
      {chips.map((chip) => (
        <StatusChip
          key={chip.status}
          status={chip.status}
          value={chip.count.toLocaleString()}
          active={chip.active}
          onClick={() => toggle(chip.status)}
        />
      ))}
      {data.locked > 0 ? (
        <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-secondary">
          <Lock className="h-3.5 w-3.5 text-warning" aria-hidden />
          <strong className="font-semibold tabular-nums text-foreground">{data.locked}</strong>{' '}
          {kind === 'plans'
            ? data.locked === 1
              ? 'plan is'
              : 'plans are'
            : data.locked === 1
              ? 'line is'
              : 'lines are'}{' '}
          locking locations
        </span>
      ) : null}
    </div>
  );
}
