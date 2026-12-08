// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataGrid } from '@/components/grid/data-grid';
import { GridFooter } from '@/components/grid/grid-footer';
import { GridToolbar } from '@/components/grid/grid-toolbar';
import { useLocalGridState } from '@/components/grid/use-local-grid-state';

vi.mock('next/navigation', () => ({
  usePathname: () => '/orders',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(cleanup);

type Row = { id: string; name: string };
const base = {
  columns: [{ id: 'name', accessorKey: 'name', header: 'Name' }],
  data: [] as Row[],
  total: 0,
  page: 1,
  pageSize: 100,
  onPageChange: () => undefined,
  getRowId: (r: Row) => r.id,
  emptyTitle: 'No return orders yet',
  emptyDescription: 'Make one.',
  emptyAction: <button type="button">New RMA</button>,
};

describe('DataGrid empty states', () => {
  it('shows the empty state alone when nothing exists yet', () => {
    const { container } = render(<DataGrid<Row> {...base} />);
    expect(screen.getByText('No return orders yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New RMA' })).toBeTruthy();
    expect(container.querySelector('[data-list-empty]')).not.toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).toBeNull();
    expect(screen.queryByText(/Total:/)).toBeNull();
  });

  it('keeps the table and offers Clear filters when filters hide every row', async () => {
    const clear = vi.fn();
    const { container } = render(<DataGrid<Row> {...base} filtered onClearFilters={clear} />);
    expect(screen.getByText('No return orders match')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New RMA' })).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(container.querySelector('[data-list-empty]')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(clear).toHaveBeenCalledOnce();
  });

  it('drops the header row when filters hide every row, and keeps it while rows load', () => {
    const { rerender } = render(<DataGrid<Row> {...base} filtered onClearFilters={vi.fn()} />);
    expect(screen.queryAllByRole('columnheader')).toHaveLength(0);
    rerender(<DataGrid<Row> {...base} filtered loading />);
    expect(screen.getAllByRole('columnheader').length).toBeGreaterThan(0);
    rerender(<DataGrid<Row> {...base} data={[{ id: '1', name: 'A' }]} total={1} filtered />);
    expect(screen.getByRole('columnheader', { name: /Name/ })).toBeTruthy();
  });
});

describe('GridFooter', () => {
  const footer = (props: Partial<React.ComponentProps<typeof GridFooter>>) => (
    <GridFooter
      total={5}
      page={1}
      pageSize={100}
      selectedCount={0}
      density="Small"
      onDensityChange={() => undefined}
      onPageChange={() => undefined}
      onPageSizeChange={() => undefined}
      {...props}
    />
  );

  it('draws the pager and the page size only when they can change something', () => {
    const { rerender } = render(footer({}));
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).toBeNull();
    expect(screen.queryByLabelText('Rows per page')).toBeNull();
    expect(screen.queryByText(/Selected:/)).toBeNull();
    rerender(footer({ total: 250, selectedCount: 2 }));
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeTruthy();
    expect(screen.getByLabelText('Rows per page')).toBeTruthy();
    expect(screen.getByText(/Selected:/)).toBeTruthy();
    rerender(footer({ total: 250, pageSize: 1000 }));
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).toBeNull();
    expect(screen.getByLabelText('Rows per page')).toBeTruthy();
  });
});

describe('GridToolbar on an empty list', () => {
  function Toolbar({ onRefresh }: { readonly onRefresh: () => void }) {
    const grid = useLocalGridState('t');
    return (
      <GridToolbar
        grid={grid}
        fields={[]}
        bare
        onRefresh={onRefresh}
        persistent={<button type="button">Export history</button>}
        trailing={<button type="button">Tag</button>}
      />
    );
  }

  it('keeps Refresh and the page controls, and drops search, filters and bulk actions', async () => {
    const refresh = vi.fn();
    render(<Toolbar onRefresh={refresh} />);
    expect(screen.getByRole('button', { name: 'Export history' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tag' })).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    expect(refresh).toHaveBeenCalledOnce();
  });
});
