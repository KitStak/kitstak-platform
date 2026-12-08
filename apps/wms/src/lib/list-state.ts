/**
 * Pure rules for quiet lists (docs/design/UI-NOISE.md rules 2 and 3). Shared by DataGrid,
 * GridToolbar, the status chip rows and PageHeader.
 */

export interface ListState {
  /** Total rows that match the query. */
  readonly total: number;
  /** A search or a filter narrows the list. */
  readonly filtered: boolean;
  readonly loading: boolean;
  readonly error: boolean;
  /** The rows on screen belong to the previous query. */
  readonly stale?: boolean;
}

/** Nothing exists yet: the list shows its empty state alone (no header row, pager, toolbar or chips). */
export function isBareList({ total, filtered, loading, error, stale = false }: ListState): boolean {
  return total === 0 && !filtered && !loading && !error && !stale;
}

export const NO_MATCH_HINT = 'Change or clear the filters to see more.';

/** "No return orders yet" becomes "No return orders match"; any other title becomes "Nothing matches". */
export function noMatchTitle(emptyTitle: string): string {
  const noun = /^No (.+?)(?: yet)?\.?$/.exec(emptyTitle.trim())?.[1];
  return noun ? `No ${noun} match` : 'Nothing matches';
}

export interface EmptyCopy {
  readonly title: string;
  readonly description?: string;
}

/** Words for an empty list. A title a page already wrote for the filtered case ("... match ...") is kept. */
export function emptyCopy(filtered: boolean, copy: EmptyCopy): EmptyCopy {
  if (!filtered || /\bmatch(es)?\b/i.test(copy.title)) return copy;
  return { title: noMatchTitle(copy.title), description: NO_MATCH_HINT };
}

export interface CountedChip {
  readonly count: number;
  readonly active: boolean;
}

/** Status chips worth drawing: a count above 0, or the filter that is on. */
export function visibleChips<T extends CountedChip>(chips: readonly T[]): readonly T[] {
  return chips.filter((chip) => chip.count > 0 || chip.active);
}

/**
 * One chip per status for a status filter. Every status in the active filter is active (a filter can
 * name several), so its chip stays even at 0.
 */
export function statusChips<S extends string>(
  statuses: readonly S[],
  counts: Readonly<Record<string, number>>,
  selected: readonly string[],
): readonly (CountedChip & { readonly status: S })[] {
  return visibleChips(
    statuses.map((status) => ({ status, count: counts[status] ?? 0, active: selected.includes(status) })),
  );
}

/**
 * The "All" chip says a number no status chip says. When one status chip already counts every row
 * ("All 5" next to "Completed 5"), All is the same number twice and is left out. Picking the one
 * chip again still takes its filter off. With no total (the counts did not load), All stays.
 */
export function showAllChip(chips: readonly CountedChip[], total: number | undefined): boolean {
  if (total === undefined) return true;
  return !(chips.length === 1 && chips[0]?.count === total);
}

/** True when the tab strip already says the title, so the strip is the header. */
export function isSameLabel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
