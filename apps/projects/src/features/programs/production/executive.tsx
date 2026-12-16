import { formatQty, fromScaled, quantityToScaled } from '@kitstak/programs-engine';
import type { OpenOrder, ProgramSummaryDTO } from '@/lib/program-types';
import { progress } from '@/lib/production-progress';
import { OrderProgress } from './order-progress';

export function Executive({
  orders,
  totals,
  unit,
  open,
}: {
  totals?: ProgramSummaryDTO['orderTotals'];
  orders: readonly OpenOrder[];
  unit: string;
  open: (key: string) => void;
}) {
  const left = orders.reduce((n, row) => n + quantityToScaled(progress(row).remaining), BigInt(0));
  const stats = [
    ['Open WOs', totals?.total ?? orders.length],
    [unit + ' remaining', formatQty(totals?.remaining ?? fromScaled(left, 3))],
    ['In production', totals?.producing ?? orders.filter((row) => row.active && !row.held).length],
    ['On hold', totals?.paused ?? orders.filter((row) => row.held).length],
  ];
  return (
    <section className="min-w-0 rounded-xl border border-border-subtle bg-panel shadow-xs lg:col-span-2">
      <div className="grid grid-cols-2 border-b border-border-subtle sm:grid-cols-4">
        {stats.map(([name, value]) => (
          <div className="p-4" key={name}>
            <p className="text-sm text-fg-muted first-letter:uppercase">{name}</p>
            <p className="text-2xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>
      <h2 className="p-4 font-semibold">
        Production progress
        {totals && totals.total > orders.length && ` (first ${orders.length} of ${totals.total})`}
      </h2>
      {!orders.length && <p className="px-4 pb-4 text-sm text-fg-muted">No open work orders</p>}
      <div className="max-h-96 overflow-auto">
        {orders.map((row) => {
          const p = progress(row);
          return (
            <button
              type="button"
              key={row.key}
              onClick={() => open(row.key)}
              className="block w-full space-y-1 px-4 py-3 text-left hover:bg-hover"
            >
              <span className="block truncate font-medium">
                {row.key} · {row.title}
                {row.held ? ' · On hold' : ''}
              </span>
              <OrderProgress order={row} large />
              <span className="block text-sm text-fg-muted">
                {formatQty(p.total)} of {formatQty(row.plannedQty)} {unit} · {formatQty(p.remaining)}{' '}
                remaining
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
