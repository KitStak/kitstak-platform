'use client';

/**
 * Shared list-page shell for the M03 grids: page header + route tabs, the shared grid toolbar
 * (Equal / Starts With search, typed filters, chips, saved views, refresh), the DataGrid
 * (column chooser, density, page sizes, async Excel export) and a default filter chip.
 * Grid state lives in the URL, so render inside <Suspense>.
 */
import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { ColumnDef } from '@tanstack/react-table';
import { DataGrid, GridToolbar, useGrid, type FilterFieldDef, type RowAction } from '@/components/grid';
import { PageHeader } from '@/components/layout/page-header';
import type { PageTabGroupKey } from '@/config/page-tabs';
import type { GridFilter } from '@/server/query/grid-query';
import { NO_MATCH_HINT } from '@/lib/list-state';
import { plural, type GridRow } from './jobs-client';
import { exportTitleOf } from '@/lib/grid-defs/reports/types';
import { useApiQuery } from '@/lib/query-client';
import { Count } from '@kitstak/ui/dashboard';
import { cn } from '@/lib/utils';

/** One-click toggle filter shown above the grid, with a live count (critic R5: "Overdue"). */
export interface QuickFilter {
  readonly key: string;
  readonly label: string;
  readonly filter: GridFilter;
  /** Query string used for the live count badge (pageSize=1). */
  readonly countQuery?: string;
  readonly tone?: 'danger' | 'neutral';
}

export interface ListShellContext<T> {
  readonly selected: readonly T[];
  /** Refetches the grid; clears the selection unless `keepSelection` (non-destructive bulk updates keep it, as Logiwa does). */
  readonly refresh: (opts?: { readonly keepSelection?: boolean }) => void;
  readonly rows: readonly T[];
}

export interface ListShellProps<T extends GridRow> {
  readonly title: string;
  /** File name of the export when it is not the title. */
  readonly exportTitle?: string;
  readonly tabs?: PageTabGroupKey;
  readonly actions?: React.ReactNode;
  /** The page's one crimson action (see PageHeader `primary`); pass it as `emptyAction` too. */
  readonly primary?: React.ReactNode;
  readonly gridKey: string;
  readonly path: string;
  readonly fields: readonly FilterFieldDef[];
  readonly extraQuery?: Readonly<Record<string, string>>;
  readonly columns: ColumnDef<T, unknown>[];
  readonly exportColumns: readonly { readonly key: string; readonly label: string }[];
  readonly searchPlaceholder: string;
  readonly defaultFilters?: readonly GridFilter[];
  readonly trailing?: (ctx: ListShellContext<T>) => React.ReactNode;
  readonly rowActions?: (row: T, ctx: ListShellContext<T>) => readonly RowAction[];
  readonly rowHref?: (row: T) => string | null;
  readonly emptyTitle: string;
  readonly emptyDescription?: string;
  readonly emptyAction?: React.ReactNode;
  readonly selectable?: boolean;
  /** Lets the page re-render live cells (e.g. countdowns) without refetching. */
  readonly children?: (ctx: ListShellContext<T>) => React.ReactNode;
  readonly noun: string;
  readonly quickFilters?: readonly QuickFilter[];
}

function QuickFilterButton({
  qf,
  path,
  active,
  onToggle,
}: {
  readonly qf: QuickFilter;
  readonly path: string;
  readonly active: boolean;
  readonly onToggle: () => void;
}) {
  const countQ = useApiQuery<unknown[]>(
    ['grid', 'quick', path, qf.key],
    qf.countQuery ? `${path}?${qf.countQuery}&pageSize=1` : null,
    { timeoutMs: 30_000, retry: false },
  );
  const n = countQ.data?.meta?.total;
  // Nothing at zero (docs/design/UI-NOISE.md rule 2): an empty quick filter is drawn only while it is on.
  if (!active && typeof n === 'number' && n === 0) return null;
  const danger = qf.tone === 'danger' && typeof n === 'number' && n > 0;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onToggle}
      data-testid={`quick-filter-${qf.key}`}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/30',
        active
          ? 'border-border-strong bg-selected text-fg'
          : 'border-border bg-surface text-body hover:border-border-strong hover:bg-surface-sunken',
      )}
    >
      {qf.label}
      {/* Neutral count; only a count of overdue or broken things is critical (UI-CLEANUP "Pills" rule 6). */}
      {typeof n === 'number' ? <Count value={n} tone={danger ? 'critical' : 'neutral'} /> : null}
    </button>
  );
}

/**
 * Toolbar legibility (critic R2-2): filter chips never shrink below a readable width; when a
 * page has bulk actions the toolbar puts them on their own row below 1600px instead of
 * squeezing the "Job status" chip, and the search box narrows on tablets.
 */
const JOBS_SHELL_CSS = `
[data-ks-jobs-shell] [aria-label="Applied filters"] > span { min-width: 150px; }
[data-ks-jobs-shell] [aria-label="Applied filters"] { flex-shrink: 0; max-width: 60%; }
@media (max-width: 1599px) { [data-ks-jobs-shell="actions"] .basis-\\[28rem\\] { flex-basis: 100%; } }
/* Critic R4-1: while the first page loads the footer reads "Total: …", never "Total: 0" (and never a dash). */
[data-ks-jobs-loading] [aria-label="Row density"] ~ span[aria-live] > span:first-child { font-size: 0; }
[data-ks-jobs-loading] [aria-label="Row density"] ~ span[aria-live] > span:first-child > * { display: none; }
[data-ks-jobs-loading] [aria-label="Row density"] ~ span[aria-live] > span:first-child::after { content: "\\2026"; font-size: 12px; }
@media (max-width: 1023px) { [data-ks-jobs-shell] input[type="search"] { width: 11rem; } }
`;

/** True while the only filters are the ones the page opens with ("Job status in Pending, Started"). */
export function isDefaultFilterOnly(
  filters: readonly GridFilter[],
  defaults: readonly GridFilter[] | undefined,
): boolean {
  return Boolean(defaults?.length) && JSON.stringify(filters) === JSON.stringify(defaults);
}

function useDefaultFilters<T>(
  defaults: readonly GridFilter[] | undefined,
  g: ReturnType<typeof useGrid<T>>,
): void {
  const params = useSearchParams();
  const applied = React.useRef(false);
  // Critic R4: the chip must be there on every first load for every role. It is applied at once
  // (not after the saved-views fetch, which can be slow on a busy server); a saved default view
  // that arrives later still replaces it (useGrid applies it when the page opened without state).
  React.useEffect(() => {
    if (applied.current || !defaults || defaults.length === 0) return;
    applied.current = true;
    const hasGridState = [...params.keys()].some((k) => k === 'q' || k === 'sort' || k.startsWith('f.'));
    const defaultView = !g.views.isLoading && g.views.views.some((v) => v.isDefault);
    if (!hasGridState && !defaultView) g.grid.setQuery({ filters: defaults });
  }, [defaults, g.views.isLoading, g.views.views, g.grid, params]);
}

export function ListShell<T extends GridRow>(props: ListShellProps<T>) {
  const router = useRouter();
  const g = useGrid<T>({
    gridKey: props.gridKey,
    path: props.path,
    fields: props.fields,
    extraQuery: props.extraQuery,
  });
  useDefaultFilters(props.defaultFilters, g);

  // Selection survives paging: remember every row seen so bulk menus know their facts.
  const [seen, setSeen] = React.useState<ReadonlyMap<string, T>>(new Map());
  React.useEffect(() => {
    if (g.rows.length > 0) setSeen((prev) => new Map([...prev, ...g.rows.map((r) => [r.id, r] as const)]));
  }, [g.rows]);
  const current = new Map(g.rows.map((r) => [r.id, r] as const));
  const selected = g.selectedIds
    .map((id) => current.get(id) ?? seen.get(id))
    .filter((r): r is T => Boolean(r));
  const refresh = React.useCallback(
    (opts?: { readonly keepSelection?: boolean }) => {
      g.refetch();
      if (!opts?.keepSelection) g.clearSelection();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [g.refetch, g.clearSelection],
  );
  const ctx: ListShellContext<T> = { selected, refresh, rows: g.rows };
  // The default filters are not the viewer's: their empty list keeps the page's own words ("No open jobs").
  const onlyDefaults = !g.grid.query.q && isDefaultFilterOnly(g.grid.query.filters, props.defaultFilters);
  const extra = props.extraQuery ? new URLSearchParams(props.extraQuery).toString() : '';

  return (
    <div
      className="flex h-[calc(100dvh-3.5rem)] min-h-0 flex-col overflow-hidden pb-4"
      data-ks-jobs-shell={props.trailing ? 'actions' : 'plain'}
      data-ks-jobs-loading={g.gridProps.loading ? '' : undefined}
    >
      <style href="ks-jobs-shell" precedence="default">
        {JOBS_SHELL_CSS}
      </style>
      <PageHeader title={props.title} tabs={props.tabs} actions={props.actions} primary={props.primary} />
      {props.quickFilters && props.quickFilters.length > 0 && !g.bare ? (
        <div
          className="flex flex-wrap items-center gap-2 px-6 pt-2 empty:hidden"
          role="group"
          aria-label="Quick filters"
        >
          {props.quickFilters.map((qf) => {
            const active = g.grid.query.filters.some((f) => f.field === qf.filter.field);
            return (
              <QuickFilterButton
                key={qf.key}
                qf={qf}
                path={props.path}
                active={active}
                onToggle={() =>
                  g.grid.setQuery({
                    filters: active
                      ? g.grid.query.filters.filter((f) => f.field !== qf.filter.field)
                      : [...g.grid.query.filters, qf.filter],
                  })
                }
              />
            );
          })}
        </div>
      ) : null}
      <GridToolbar
        {...g.toolbarProps}
        searchPlaceholder={props.searchPlaceholder}
        onRefresh={() => refresh()}
        trailing={
          // Bulk actions show once rows are selected; they stay mounted so an open dialog survives the refresh.
          props.trailing ? (
            <span className={selected.length > 0 ? 'contents' : 'hidden'}>{props.trailing(ctx)}</span>
          ) : null
        }
      />
      <div className="flex min-h-0 flex-1 flex-col">
        <DataGrid<T>
          {...g.gridProps}
          selectable={props.selectable !== false}
          queryString={
            extra
              ? `${g.gridProps.queryString}${g.gridProps.queryString ? '&' : ''}${extra}`
              : g.gridProps.queryString
          }
          exportColumns={props.exportColumns}
          exportName={exportTitleOf(props)}
          columns={props.columns}
          getRowId={(row) => row.id}
          rowActions={props.rowActions ? (row: T) => props.rowActions?.(row, ctx) ?? [] : undefined}
          onRowClick={
            props.rowHref
              ? (row) => {
                  const href = props.rowHref?.(row);
                  if (href) router.push(href);
                }
              : undefined
          }
          emptyTitle={props.emptyTitle}
          emptyDescription={props.emptyDescription}
          filteredEmpty={
            onlyDefaults
              ? { title: props.emptyTitle, description: props.emptyDescription }
              : { title: `No ${plural(2, props.noun).slice(2)} match`, description: NO_MATCH_HINT }
          }
          emptyAction={props.emptyAction}
        />
      </div>
      {props.children?.(ctx)}
      <span className="sr-only" aria-live="polite">
        {g.isFetching ? `Loading ${props.title.toLowerCase()}` : plural(g.total, props.noun)}
      </span>
    </div>
  );
}
