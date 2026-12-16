import { useId, useState } from 'react';
import { formatQty } from '@kitstak/programs-engine';
import { Button, Input } from '@/components/ui';
import type { BuildBlockDTO } from '@/lib/program-types';
import { progress } from '@/lib/production-progress';
import { trimQty } from '../kit/qty-input';
import { OrderProgress } from './order-progress';

export function ProductionDetails({
  build,
  unit,
  editable,
  save,
}: {
  build: BuildBlockDTO;
  unit: string;
  editable: boolean;
  save: (qty: string) => Promise<void>;
}) {
  const inputId = useId();
  const prior = build.priorQty ?? '0';
  const [value, setValue] = useState(trimQty(prior));
  const [busy, setBusy] = useState(false);
  const { total, remaining } = progress(build);
  const facts = [
    ['Original order quantity', build.plannedQty],
    ['Prior production', prior],
    ['Newly logged production', build.builtQty],
    ['Total completed', total],
    ['Remaining', remaining],
  ] as const;
  return (
    <div className="mb-3 space-y-3 border-b border-border-subtle py-3">
      <OrderProgress order={build} large />
      <div className="flex justify-between font-semibold">
        <h3>Production details</h3>
        <span className="first-letter:uppercase">{unit}</span>
      </div>
      <dl className="space-y-1 text-sm tabular-nums">
        {facts.map(([label, qty], i) => (
          <div key={label} className="flex items-center justify-between gap-2">
            <dt>{label}</dt>
            <dd className={i >= 3 ? 'font-semibold' : ''}>{formatQty(qty)}</dd>
          </div>
        ))}
      </dl>
      {editable && build.setupOpen && !build.locked && (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            event.stopPropagation();
            setBusy(true);
            try {
              await save(value);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor={inputId}>Prior production</label>
            <Input
              id={inputId}
              size="sm"
              containerClassName="w-28"
              type="number"
              min="0"
              max={build.plannedQty}
              step="0.001"
              required
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy || value === trimQty(prior)}>
              Save
            </Button>
          </div>
          <p className="text-xs text-fg-muted">Excluded from billing and inventory.</p>
        </form>
      )}
    </div>
  );
}
