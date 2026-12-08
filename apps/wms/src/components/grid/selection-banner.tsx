'use client';

/**
 * "All 100 on this page are selected · Select all 220 matching" banner. Selection is id-based,
 * so it survives paging. "All matching" resolves the whole query on the server (up to the bulk
 * limit, said plainly before anything runs), so bulk actions act on every matching row and not
 * just the page on screen.
 */
import * as React from 'react';
import { useFormat } from '@/lib/format';

export interface SelectionBannerProps {
  readonly pageCount: number;
  readonly pageAllSelected: boolean;
  readonly total: number;
  readonly selectedCount: number;
  readonly allMatching: boolean;
  /** Rows the "all matching" selection resolved to (null while loading). */
  readonly allMatchingCount?: number | null;
  readonly allMatchingPending?: boolean;
  readonly allMatchingError?: string | null;
  /** Most records one bulk action takes; above it the banner offers and says "the first N". */
  readonly limit?: number;
  readonly onSelectAllMatching?: () => void;
  readonly onClear: () => void;
}

export function SelectionBanner({
  pageCount,
  pageAllSelected,
  total,
  selectedCount,
  allMatching,
  allMatchingCount = null,
  allMatchingPending = false,
  allMatchingError = null,
  limit = Number.POSITIVE_INFINITY,
  onSelectAllMatching,
  onClear,
}: SelectionBannerProps) {
  const fmt = useFormat();
  const capped = total > limit;
  const reach = capped ? limit : total;
  const offerAll = !allMatching && pageAllSelected && total > pageCount && Boolean(onSelectAllMatching);
  const showSelectedElsewhere =
    !allMatching && !pageAllSelected && selectedCount > 0 && selectedCount > pageCount;
  if (!allMatching && !offerAll && !showSelectedElsewhere) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 border-b border-primary/20 bg-primary-soft px-4 py-1.5 text-xs text-body"
    >
      {allMatching && allMatchingError ? (
        <span className="text-danger">Couldn&apos;t select every matching item. {allMatchingError}</span>
      ) : allMatching && allMatchingPending ? (
        <span>
          Selecting {capped ? 'the first ' : 'all '}
          <strong className="tabular-nums">{fmt.number(reach)}</strong> matching items…
        </span>
      ) : allMatching && capped ? (
        <span>
          The first <strong className="tabular-nums">{fmt.number(allMatchingCount ?? limit)}</strong> of{' '}
          <strong className="tabular-nums">{fmt.number(total)}</strong> matching items are selected. Bulk
          actions take up to {fmt.number(limit)} at a time.
        </span>
      ) : allMatching ? (
        <span>
          All <strong className="tabular-nums">{fmt.number(allMatchingCount ?? total)}</strong> matching items
          are selected.
        </span>
      ) : offerAll ? (
        <>
          <span>
            All <strong className="tabular-nums">{fmt.number(pageCount)}</strong> on this page are selected.
          </span>
          <button
            type="button"
            onClick={onSelectAllMatching}
            className="font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:underline"
          >
            {capped
              ? `Select the first ${fmt.number(limit)} matching`
              : `Select all ${fmt.number(total)} matching`}
          </button>
          {capped ? (
            <span>
              Bulk actions take up to {fmt.number(limit)} at a time, of {fmt.number(total)} matching.
            </span>
          ) : null}
        </>
      ) : (
        <span>
          <strong className="tabular-nums">{fmt.number(selectedCount)}</strong> selected across pages.
        </span>
      )}
      <button
        type="button"
        onClick={onClear}
        className="font-semibold text-secondary hover:text-danger focus-visible:outline-none focus-visible:underline"
      >
        Clear selection
      </button>
    </div>
  );
}
