'use client';
/**
 * Every work order of the program in one table: ordered, prior, new, remaining, progress and
 * status. Clicking a row opens its side panel. The open work order is kept in the address (?open=).
 */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { EmptyState, ToggleGroup } from '@/components/ui';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui/table';
import { cn } from '@/components/ui';
import { useWorkOrders } from '@/lib/hooks/use-programs';
import type { WorkOrderRow } from '@/lib/work-orders';
import type { WorkOrdersDTO } from '@/server/domain/programs/work-orders';
import { StatusText, WorkOrderBar } from './work-order-bits';
import { WorkOrderPanel } from './work-order-panel';

type Show = 'open' | 'held' | 'done' | 'all';
const SHOW_OPTIONS: readonly { value: Show; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'held', label: 'On hold' },
  { value: 'done', label: 'Done' },
  { value: 'all', label: 'All' },
];

const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 });
const isOpen = (row: WorkOrderRow) =>
  row.status === 'planned' || row.status === 'building' || row.status === 'hold';

function matches(row: WorkOrderRow, show: Show): boolean {
  if (show === 'open') return isOpen(row);
  if (show === 'held') return row.status === 'hold';
  if (show === 'done') return row.status === 'done' || row.status === 'short';
  return true;
}

function setOpenParam(id: string | null) {
  const params = new URLSearchParams(window.location.search);
  if (id) params.set('open', id);
  else params.delete('open');
  const query = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
}

export function WorkOrdersPage({ initial }: { readonly initial: WorkOrdersDTO }) {
  const query = useWorkOrders(initial.key, { initialData: initial });
  const data = query.data ?? initial;
  const search = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(search?.get('open') ?? null);
  const [show, setShow] = useState<Show>('open');
  const rows = useMemo(() => data.rows.filter((row) => matches(row, show)), [data.rows, show]);
  const totals = useMemo(
    () =>
      rows.reduce(
        (sum, row) => ({
          ordered: sum.ordered + row.ordered,
          prior: sum.prior + row.prior,
          newQty: sum.newQty + row.newQty,
          remaining: sum.remaining + row.remaining,
        }),
        { ordered: 0, prior: 0, newQty: 0, remaining: 0 },
      ),
    [rows],
  );
  function open(id: string | null) {
    setOpenId(id);
    setOpenParam(id);
  }
  return (
    <div className="mx-auto w-full max-w-[1240px] space-y-4 px-4 py-4 tabular-nums sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <Count label="Open" value={data.counts.open} />
          <Count label="Completed" value={data.counts.completed} />
          <Count
            label="On hold"
            value={data.counts.held}
            tone={data.counts.held ? 'text-danger-text' : undefined}
          />
          <Count
            label="Late"
            value={data.counts.late}
            tone={data.counts.late ? 'text-danger-text' : undefined}
          />
        </dl>
        <ToggleGroup size="sm" label="Show" value={show} onValueChange={setShow} options={SHOW_OPTIONS} />
      </div>
      {data.rows.length === 0 ? (
        <EmptyState title="No work orders yet" description="Plan builds and they show here as work orders." />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border-subtle bg-panel">
          <Table aria-label="Work orders" className="min-w-[760px]">
            <TableHead>
              <TableRow>
                <TableHeaderCell>WO</TableHeaderCell>
                <TableHeaderCell numeric>Ordered</TableHeaderCell>
                <TableHeaderCell numeric>Prior</TableHeaderCell>
                <TableHeaderCell numeric>New</TableHeaderCell>
                <TableHeaderCell numeric>Remaining</TableHeaderCell>
                <TableHeaderCell className="w-56">Progress</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-6 text-center text-sm text-fg-muted">
                    Nothing to show here
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((row) => (
                  <TableRow
                    key={row.id}
                    onClick={() => open(row.id)}
                    className={cn('cursor-pointer hover:bg-hover', openId === row.id && 'bg-selected')}
                  >
                    <TableCell>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          open(row.id);
                        }}
                        className="text-left font-semibold text-fg outline-none hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                      >
                        {row.number}
                      </button>
                      {row.variantName ? (
                        <span className="block text-xs text-fg-muted">{row.variantName}</span>
                      ) : null}
                    </TableCell>
                    <TableCell numeric>{number(row.ordered)}</TableCell>
                    <TableCell numeric>{number(row.prior)}</TableCell>
                    <TableCell numeric>{number(row.newQty)}</TableCell>
                    <TableCell numeric className="font-medium">
                      {number(row.remaining)}
                    </TableCell>
                    <TableCell>
                      <WorkOrderBar order={row} />
                    </TableCell>
                    <TableCell>
                      <StatusText order={row} />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
            {rows.length > 1 && (
              <tfoot className="border-t border-border-subtle text-sm font-semibold">
                <tr>
                  <td className="px-3 py-2">Total</td>
                  <td className="px-3 py-2 text-right">{number(totals.ordered)}</td>
                  <td className="px-3 py-2 text-right">{number(totals.prior)}</td>
                  <td className="px-3 py-2 text-right">{number(totals.newQty)}</td>
                  <td className="px-3 py-2 text-right">{number(totals.remaining)}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            )}
          </Table>
        </div>
      )}
      <WorkOrderPanel
        programKey={data.key}
        id={openId}
        onClose={() => open(null)}
        onMoved={(id) => open(id)}
      />
    </div>
  );
}

function Count({
  label,
  value,
  tone,
}: {
  readonly label: string;
  readonly value: number;
  readonly tone?: string;
}) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-fg-muted">{label}</dt>
      <dd className={cn('font-semibold text-fg', tone)}>{value}</dd>
    </div>
  );
}
