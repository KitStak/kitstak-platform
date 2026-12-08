// @vitest-environment jsdom
/**
 * F-13: "Select all N matching" must act on the whole matching set, not the 100 rows on the page.
 * A 220-order day: tick the page (100), choose "Select all 220 matching", and the grid hands the
 * bulk actions all 220 ids and rows in one go. Above the bulk limit the banner says so plainly,
 * and order labels go to the server in batches of 200.
 */
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

interface Row {
  readonly id: string;
  readonly code: string;
}

const ALL: readonly Row[] = Array.from({ length: 220 }, (_, i) => ({
  id: `o${i + 1}`,
  code: `SO${String(i + 1).padStart(4, '0')}`,
}));
const requests: string[] = [];

function respond(path: string | null, query: unknown) {
  if (!path || path !== '/api/orders') return undefined;
  const params = new URLSearchParams(typeof query === 'string' ? query : '');
  requests.push(params.toString());
  const ps = Number(params.get('ps') ?? 100);
  const page = Number(params.get('page') ?? 1);
  return { data: ALL.slice((page - 1) * ps, page * ps), meta: { total: ALL.length } };
}

vi.mock('@/lib/query-client', () => {
  const cache = new Map<string, unknown>();
  return {
    useApiQuery: (key: readonly unknown[], path: string | null, opts: { query?: unknown } = {}) => {
      const k = JSON.stringify([key, path, opts.query]);
      if (!cache.has(k)) cache.set(k, respond(path, opts.query));
      const data = cache.get(k);
      return {
        data,
        error: null,
        isPending: data === undefined && path !== null,
        isFetching: false,
        isPlaceholderData: false,
        refetch: vi.fn(),
      };
    },
    useApiMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  };
});

const apiFetch = vi.fn();
vi.mock('@/lib/api-client', async (orig) => ({
  ...(await orig<typeof import('@/lib/api-client')>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

import { useLocalGrid, allMatchingQuery } from '@/components/grid/use-grid';
import { SelectionBanner } from '@/components/grid/selection-banner';
import { runLabels, LABEL_BATCH_SIZE } from '@/components/orders/orders-client';

function Harness({ bulkLimit }: { readonly bulkLimit?: number }) {
  const g = useLocalGrid<Row>({ gridKey: 'f13', path: '/api/orders', bulkLimit });
  const pageIds = g.rows.map((r) => r.id);
  return (
    <div>
      <button
        type="button"
        onClick={() => g.gridProps.onSelectionChange(Object.fromEntries(pageIds.map((id) => [id, true])))}
      >
        Tick page
      </button>
      <SelectionBanner
        pageCount={pageIds.length}
        pageAllSelected={pageIds.length > 0 && pageIds.every((id) => g.gridProps.selection[id])}
        total={g.total}
        selectedCount={g.selectedIds.length}
        allMatching={g.allMatchingSelected}
        allMatchingCount={g.gridProps.allMatchingCount}
        allMatchingPending={g.gridProps.allMatchingPending}
        allMatchingError={g.gridProps.allMatchingError}
        limit={g.gridProps.allMatchingLimit}
        onSelectAllMatching={() => g.gridProps.onAllMatchingSelectedChange(true)}
        onClear={g.clearSelection}
      />
      <span data-testid="ids">{g.selectedIds.length}</span>
      <span data-testid="rows">{g.selectedRows.map((r) => r.code).join(',')}</span>
    </div>
  );
}

describe('F-13 select all matching', () => {
  beforeEach(() => {
    requests.length = 0;
    apiFetch.mockReset();
  });

  it('asks the server for the same query at the bulk limit, from page 1', () => {
    expect(allMatchingQuery('q=acme&page=3&ps=100&view=backlog', 1000)).toBe(
      'q=acme&view=backlog&page=1&ps=1000',
    );
    expect(allMatchingQuery('', 5000)).toBe('page=1&ps=1000');
  });

  it('hands every matching order (220), not the 100 on the page, to the bulk actions', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Tick page' }));
    expect(screen.getByTestId('ids').textContent).toBe('100');
    await user.click(screen.getByRole('button', { name: 'Select all 220 matching' }));
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toBe('220'));
    const codes = (screen.getByTestId('rows').textContent ?? '').split(',');
    expect(codes).toHaveLength(220);
    expect(codes.at(-1)).toBe('SO0220');
    expect(screen.getByRole('status').textContent).toContain('All 220 matching items are selected.');
    expect(requests).toContain('page=1&ps=1000');
  });

  it('says the limit plainly before running when more match than one bulk action takes', async () => {
    const user = userEvent.setup();
    render(<Harness bulkLimit={200} />);
    await user.click(screen.getByRole('button', { name: 'Tick page' }));
    expect(screen.getByRole('status').textContent).toContain(
      'Bulk actions take up to 200 at a time, of 220 matching.',
    );
    await user.click(screen.getByRole('button', { name: 'Select the first 200 matching' }));
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toBe('200'));
    expect(screen.getByRole('status').textContent).toContain(
      'The first 200 of 220 matching items are selected.',
    );
  });

  it('sends labels for 220 orders in batches of 200 and merges the result', async () => {
    apiFetch.mockImplementation(async (_path: string, init: { body: { ids: string[] } }) => ({
      succeeded: init.body.ids,
      failed: [],
      outcomes: [],
      fileIds: [`file-${init.body.ids.length}`],
    }));
    const ids = ALL.map((r) => r.id);
    const result = await runLabels('create', ids);
    expect(LABEL_BATCH_SIZE).toBe(200);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(apiFetch.mock.calls.map((c) => (c[1] as { body: { ids: string[] } }).body.ids.length)).toEqual([
      200, 20,
    ]);
    expect(result.succeeded).toHaveLength(220);
    expect(result.fileIds).toEqual(['file-200', 'file-20']);
  });
});
