'use client';

/**
 * `useGrid` ties a list page together (BUILD_PLAN F4.3): URL state (grid grammar) →
 * list query → saved views → selection. Spread `gridProps` into <DataGrid> and
 * `toolbarProps` into <GridToolbar>. Uses `useSearchParams`: render inside <Suspense>.
 *
 *   const g = useGrid<Order>({ gridKey: "orders", path: "/api/orders", fields });
 *   <GridToolbar {...g.toolbarProps} bulkActions={…} />
 *   <DataGrid {...g.gridProps} columns={columns} getRowId={(o) => o.id} />
 */
import * as React from 'react';
import type { RowSelectionState } from '@tanstack/react-table';
import { useApiQuery } from '@/lib/query-client';
import { isBareList } from '@/lib/list-state';
import { useGridUrlState, type GridUrlState } from '@/lib/use-url-state';
import { MAX_PAGE_SIZE, parseGridQuery, type GridQuery, type SortSpec } from '@/server/query/grid-query';
import type { FilterFieldDef } from './grid-types';
import { useLocalGridState } from './use-local-grid-state';
import { useSavedViews, type SavedView } from './use-saved-views';

export interface UseGridOptions {
  readonly gridKey: string;
  /** List endpoint, e.g. `/api/orders`. `null` disables fetching. */
  readonly path: string | null;
  readonly fields?: readonly FilterFieldDef[];
  /** Extra non-grid params (e.g. `{ status: "open" }` for a route tab). */
  readonly extraQuery?: Readonly<Record<string, string>>;
  /** Apply the user's default saved view when the URL carries no grid state. Default true. */
  readonly applyDefaultView?: boolean;
  /** True when `extraQuery` is a filter the viewer picked, so an empty list is "no match" and not "none yet". */
  readonly filtered?: boolean;
  /** List request timeout (default 30 s); slow lists can raise it. */
  readonly timeoutMs?: number;
  /**
   * Most records one bulk action can take after "Select all N matching" (default 1,000, the
   * server's bulk cap). Lists whose bulk endpoint takes fewer pass that number here.
   */
  readonly bulkLimit?: number;
  /**
   * Fetch every matching row when "Select all N matching" is chosen, so `selectedIds` and
   * `selectedRows` hold the whole matching set (default true). A picker that loads them itself opts out.
   */
  readonly resolveAllMatching?: boolean;
  /** Row id (default `row.id`), the same id the DataGrid's `getRowId` returns. */
  readonly getRowId?: (row: never) => string;
}

/** Most records "Select all N matching" hands to one bulk action (the server's bulk cap). */
export const SELECT_ALL_LIMIT = 1000;

/**
 * The list query for "every matching row": the same filters, search and sort, page 1, at the
 * bulk limit. The server resolves the filter; the grid never acts on just the page on screen.
 */
export function allMatchingQuery(requestQuery: string, limit: number): string {
  const params = new URLSearchParams(requestQuery);
  for (const key of ['page', 'ps', 'pageSize', 'limit']) params.delete(key);
  params.set('page', '1');
  params.set('ps', String(Math.max(1, Math.min(limit, MAX_PAGE_SIZE))));
  return params.toString();
}

function defaultRowId(row: unknown): string {
  const id = (row as { readonly id?: unknown } | null)?.id;
  return typeof id === 'string' ? id : String(id ?? '');
}

/** Grid query string without paging — the identity of "the same view". */
export function viewIdentity(queryString: string): string {
  const params = new URLSearchParams(queryString);
  params.delete('page');
  params.delete('ps');
  params.sort();
  return params.toString();
}

export function findActiveView(views: readonly SavedView[], queryString: string): SavedView | undefined {
  const id = viewIdentity(queryString);
  return views.find((v) => viewIdentity(v.query) === id);
}

function isEmptyQuery(q: GridQuery): boolean {
  return !q.q && q.filters.length === 0 && q.sort.length === 0;
}

export interface UseGridResult<T> {
  readonly grid: GridUrlState;
  readonly rows: readonly T[];
  readonly total: number;
  readonly isLoading: boolean;
  readonly isFetching: boolean;
  readonly error: string | null;
  readonly refetch: () => void;
  /**
   * Ids the bulk actions act on: the rows ticked (across pages), or, after "Select all N
   * matching", every matching id up to `bulkLimit` (empty while they load).
   */
  readonly selectedIds: readonly string[];
  /** The rows behind `selectedIds` (rows seen on any page, or the whole matching set). */
  readonly selectedRows: readonly T[];
  readonly allMatchingSelected: boolean;
  /** "Select all N matching" is loading the matching ids; bulk actions wait for it. */
  readonly allMatchingPending: boolean;
  /** Most records one bulk action takes. */
  readonly bulkLimit: number;
  readonly clearSelection: () => void;
  /** A search or a filter narrows the list. */
  readonly filtered: boolean;
  /** Nothing exists yet: draw the empty state alone (docs/design/UI-NOISE.md rule 2). */
  readonly bare: boolean;
  readonly views: ReturnType<typeof useSavedViews>;
  readonly activeView: SavedView | undefined;
  readonly applyView: (view: SavedView) => void;
  readonly gridProps: {
    readonly gridKey: string;
    readonly queryString: string;
    readonly data: T[];
    readonly total: number;
    readonly page: number;
    readonly pageSize: number;
    readonly onPageChange: (page: number) => void;
    readonly onPageSizeChange: (size: number) => void;
    readonly loading: boolean;
    /** True while the rows shown belong to the previous query (placeholder data): DataGrid dims them. */
    readonly refreshing: boolean;
    readonly error: string | null;
    readonly onRetry: () => void;
    readonly sort: readonly SortSpec[];
    readonly onSortChange: (sort: readonly SortSpec[]) => void;
    readonly selection: RowSelectionState;
    readonly onSelectionChange: (next: RowSelectionState) => void;
    readonly allMatchingSelected: boolean;
    readonly onAllMatchingSelectedChange: (value: boolean) => void;
    /** How many matching rows the selection resolved to (null until loaded). */
    readonly allMatchingCount: number | null;
    readonly allMatchingPending: boolean;
    readonly allMatchingError: string | null;
    readonly allMatchingLimit: number;
    readonly hideToolbar: true;
    readonly filtered: boolean;
    readonly onClearFilters: () => void;
  };
  readonly toolbarProps: {
    readonly grid: GridUrlState;
    readonly fields: readonly FilterFieldDef[];
    readonly views: ReturnType<typeof useSavedViews>;
    readonly activeViewId: string | null;
    readonly onApplyView: (view: SavedView) => void;
    readonly selectedIds: readonly string[];
    readonly onRefresh: () => void;
    readonly refreshing: boolean;
    /** Nothing exists yet, so there is nothing to search or filter: the toolbar is not drawn. */
    readonly bare: boolean;
  };
}

interface SelectionState {
  readonly base: string;
  readonly rows: RowSelectionState;
  readonly allMatching: boolean;
  /** Bumped on each "Select all N matching" so the matching rows are fetched fresh, never from cache. */
  readonly stamp?: number;
}

/** A list request that hangs longer than this shows the grid error state with Retry, not an endless skeleton. */
const GRID_TIMEOUT_MS = 30_000;

/** URL-backed grid (list pages). */
export function useGrid<T>(options: UseGridOptions): UseGridResult<T> {
  return useGridCore<T>(useGridUrlState(options.gridKey), options);
}

/** In-memory grid (pickers inside modals/drawers); default views are not applied. */
export function useLocalGrid<T>(
  options: UseGridOptions & { readonly initial?: Partial<GridQuery> },
): UseGridResult<T> {
  return useGridCore<T>(useLocalGridState(options.gridKey, options.initial), {
    ...options,
    applyDefaultView: false,
  });
}

function useGridCore<T>(
  grid: GridUrlState,
  {
    gridKey,
    path,
    fields = [],
    extraQuery,
    applyDefaultView = true,
    filtered: extraFiltered = false,
    timeoutMs = GRID_TIMEOUT_MS,
    bulkLimit: bulkLimitOption,
    resolveAllMatching = true,
    getRowId,
  }: UseGridOptions,
): UseGridResult<T> {
  const views = useSavedViews(gridKey);
  const extra = React.useMemo(() => new URLSearchParams(extraQuery ?? {}).toString(), [extraQuery]);
  const requestQuery = extra ? `${grid.queryString}${grid.queryString ? '&' : ''}${extra}` : grid.queryString;
  const list = useApiQuery<T[]>(['grid', gridKey, path ?? ''], path, {
    query: requestQuery,
    placeholderData: (prev) => prev,
    timeoutMs,
  });

  // Default view: once, only when the page opened without grid state.
  const defaultApplied = React.useRef(false);
  const initialEmpty = React.useRef(isEmptyQuery(grid.query));
  React.useEffect(() => {
    if (defaultApplied.current || !applyDefaultView || views.isLoading) return;
    defaultApplied.current = true;
    const def = views.views.find((v) => v.isDefault);
    if (def && initialEmpty.current) grid.setQuery(parseGridQuery(def.query).query);
  }, [applyDefaultView, views.isLoading, views.views, grid]);

  const base = viewIdentity(grid.queryString);
  const [selection, setSelection] = React.useState<SelectionState>({ base, rows: {}, allMatching: false });
  const current = selection.base === base ? selection : { base, rows: {}, allMatching: false };
  const tickedIds = Object.keys(current.rows).filter((id) => current.rows[id]);
  const rowIdOf = (getRowId ?? defaultRowId) as (row: T) => string;
  const bulkLimit = Math.max(1, Math.min(bulkLimitOption ?? SELECT_ALL_LIMIT, MAX_PAGE_SIZE));

  // "Select all N matching": the server resolves the same query to every matching row (up to the
  // bulk limit), so bulk actions run on the whole set and not on the page on screen (fix F-13).
  const resolving = current.allMatching && resolveAllMatching;
  const matching = useApiQuery<T[]>(
    ['grid', gridKey, path ?? '', 'all-matching', current.stamp ?? 0],
    resolving ? path : null,
    { query: allMatchingQuery(requestQuery, bulkLimit), timeoutMs: Math.max(timeoutMs, 60_000) },
  );
  const matchingRows =
    resolving && Array.isArray(matching.data?.data) && !matching.isPlaceholderData
      ? (matching.data.data as T[]).slice(0, bulkLimit)
      : null;

  // Selection survives paging: remember every row seen so bulk actions know their facts.
  const [seen] = React.useState(() => new Map<string, T>());

  const applyView = React.useCallback(
    (view: SavedView) => grid.setQuery({ ...parseGridQuery(view.query).query, page: 1 }),
    [grid],
  );
  const activeView = findActiveView(views.views, grid.queryString);
  const refetch = () => {
    void list.refetch();
  };
  const rows = (Array.isArray(list.data?.data) ? list.data.data : []) as T[];
  for (const r of rows) seen.set(rowIdOf(r), r);
  const total = list.data?.meta?.total ?? rows.length;
  const selectedRows: readonly T[] = resolving
    ? (matchingRows ?? [])
    : tickedIds.map((id) => seen.get(id)).filter((r): r is T => r !== undefined);
  // A picker that resolves "all matching" itself (resolveAllMatching: false) keeps the ticked ids.
  const selectedIds: readonly string[] = resolving ? selectedRows.map(rowIdOf) : tickedIds;
  const allMatchingPending = resolving && matchingRows === null && !matching.error;
  const allMatchingError = resolving && matching.error ? matching.error.message : null;
  const error = list.error ? list.error.message : null;
  const filtered = extraFiltered || Boolean(grid.query.q) || grid.query.filters.length > 0;
  const bare = isBareList({
    total,
    filtered,
    loading: list.isPending,
    error: error !== null,
    stale: list.isPlaceholderData,
  });

  return {
    grid,
    rows,
    total,
    isLoading: list.isPending,
    isFetching: list.isFetching,
    error,
    refetch,
    selectedIds,
    selectedRows,
    allMatchingSelected: current.allMatching,
    allMatchingPending,
    bulkLimit,
    clearSelection: () => setSelection({ base, rows: {}, allMatching: false }),
    filtered,
    bare,
    views,
    activeView,
    applyView,
    gridProps: {
      gridKey,
      queryString: grid.queryString,
      data: rows,
      total,
      page: grid.query.page,
      pageSize: grid.query.pageSize,
      onPageChange: grid.setPage,
      onPageSizeChange: grid.setPageSize,
      loading: list.isPending,
      refreshing: list.isPlaceholderData,
      error,
      onRetry: refetch,
      sort: grid.query.sort,
      onSortChange: grid.setSort,
      selection: current.rows,
      onSelectionChange: (next) => setSelection({ base, rows: next, allMatching: false }),
      allMatchingSelected: current.allMatching,
      onAllMatchingSelectedChange: (value) =>
        setSelection({ base, rows: current.rows, allMatching: value, stamp: value ? Date.now() : undefined }),
      allMatchingCount: matchingRows ? matchingRows.length : null,
      allMatchingPending,
      allMatchingError,
      allMatchingLimit: bulkLimit,
      hideToolbar: true,
      filtered,
      onClearFilters: grid.reset,
    },
    toolbarProps: {
      grid,
      fields,
      views,
      activeViewId: activeView?.id ?? null,
      onApplyView: applyView,
      selectedIds,
      onRefresh: refetch,
      refreshing: list.isFetching,
      bare,
    },
  };
}
