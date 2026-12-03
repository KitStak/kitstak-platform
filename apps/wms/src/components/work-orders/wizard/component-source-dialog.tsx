'use client';

/**
 * Pencil on a wizard component card: choose the exact source inventory (location / LP /
 * lot / expiry / production date) the component is taken from, and how many units each row gives:
 * several rows when no single lot or bin holds enough. Required for "without picking" work orders;
 * optional (restricts allocation) for "with picking".
 */
import * as React from 'react';
import { Check, Lock, Wand2 } from 'lucide-react';
import { DisabledReason } from '@/components/ui/tooltip';
import { DatePicker } from '@/components/ui/date-picker';
import { NumberInput } from '@/components/ui/number-input';
import { TextField } from '@/components/ui/text-field';
import { Field, fromDateOnly, toDateOnly } from '../wo-ui';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { useApiQuery } from '@/lib/query-client';
import { cn } from '@/lib/utils';
import type { StockBucket } from '../wo-client';
import {
  chosenQty,
  coverage,
  lineProblem,
  linesFromValue,
  orderedLines,
  setLineQty,
  suggestedLines,
  toggleLine,
  toSourceLine,
  type PickedLine,
} from './source-pick';
import { EMPTY_SOURCE, sourceFromLines, type SourceForm } from './wo-form';

export interface ComponentSourceDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly component: {
    readonly productId: string;
    readonly sku: string;
    readonly name: string;
    readonly totalQty: number;
  } | null;
  readonly warehouseId: string | null;
  readonly clientId: string | null;
  readonly value: SourceForm;
  readonly onChange: (value: SourceForm) => void;
  /** Without picking a stock row (location) is required; with picking a lot / expiry may restrict FEFO instead. */
  readonly requireLocation?: boolean;
}

export function ComponentSourceDialog(props: ComponentSourceDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="xl">
        {props.open && props.component ? <Body {...props} component={props.component} /> : null}
      </DialogContent>
    </Dialog>
  );
}

const hasAttrs = (v: SourceForm) => Boolean(v.lotNumber || v.expiryDate || v.productionDate);
const fmt = (n: number) => n.toLocaleString('en-US');

function Body({
  onOpenChange,
  component,
  warehouseId,
  clientId,
  value,
  onChange,
  requireLocation = true,
}: ComponentSourceDialogProps & {
  readonly component: NonNullable<ComponentSourceDialogProps['component']>;
}) {
  const stock = useApiQuery<StockBucket[]>(
    ['kit-stock', component.productId, warehouseId ?? ''],
    warehouseId ? '/api/kits/stock' : null,
    {
      query: { productId: component.productId, warehouseId: warehouseId ?? '', clientId: clientId ?? '' },
      staleTime: 0,
    },
  );
  const buckets = React.useMemo(() => stock.data?.data ?? [], [stock.data]);
  const need = component.totalQty;
  const [lines, setLines] = React.useState<readonly PickedLine[]>([]);
  // Lot / expiry restricting FEFO (with picking, no row chosen).
  const [attrs, setAttrs] = React.useState<SourceForm>(value.locationId ? EMPTY_SOURCE : value);
  const suggested = React.useMemo(() => suggestedLines(buckets, need), [buckets, need]);
  // Once stock arrives: the saved rows, or the FEFO/FIFO plan when nothing was chosen yet.
  const initialised = React.useRef(false);
  React.useEffect(() => {
    if (initialised.current || !stock.data) return;
    initialised.current = true;
    if (value.locationId) setLines(linesFromValue(value, buckets, need));
    else if (!hasAttrs(value)) setLines(suggested);
  }, [stock.data, buckets, need, suggested, value]);
  const byId = new Map(buckets.map((b) => [b.id, b]));
  const problem = lines.map((l) => lineProblem(l, byId.get(l.bucketId))).find(Boolean) ?? null;
  const cover = coverage(lines, need);
  const suggestedIds = new Set(suggested.map((l) => l.bucketId));
  // Apply needs loaded stock and valid rows (or, with picking, attributes or an explicit Clear).
  const applyReason = !warehouseId
    ? 'Select a warehouse first'
    : stock.isPending
      ? 'Loading stock…'
      : stock.error
        ? 'Stock could not be loaded'
        : problem
          ? problem
          : lines.length === 0 && requireLocation && !value.locationId
            ? 'Select a source row'
            : lines.length === 0 &&
                !requireLocation &&
                !hasAttrs(attrs) &&
                !value.locationId &&
                !hasAttrs(value)
              ? 'Select a source row or enter a lot / expiry to restrict allocation'
              : null;
  const lockedCount = buckets.filter((b) => b.lockedBy).length;
  const patchAttr = (p: Partial<SourceForm>) => setAttrs((v) => ({ ...v, ...p }));
  const apply = () => {
    const chosen = orderedLines(lines, buckets).map(toSourceLine);
    onChange(
      chosen.length ? sourceFromLines(chosen) : lines.length === 0 && !requireLocation ? attrs : EMPTY_SOURCE,
    );
    onOpenChange(false);
  };

  return (
    <>
      <DialogHeader
        title={`Source inventory · ${component.sku}`}
        description={`${component.name}. ${fmt(need)} ${need === 1 ? 'unit is' : 'units are'} needed for this work order. Choose where they come from; tick several rows when one lot or bin doesn't hold enough.`}
      />
      <DialogBody>
        {!warehouseId ? (
          <Callout variant="attention" title="Choose a warehouse first">
            Select the warehouse in step 1 to see its stock.
          </Callout>
        ) : stock.isPending ? (
          <div role="status" aria-live="polite" className="flex flex-col gap-2">
            <span className="flex items-center gap-2 text-xs text-secondary">
              <Spinner className="h-3.5 w-3.5" label="Loading stock" />
              Loading stock…
            </span>
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : stock.error ? (
          <Callout variant="error" title="Stock not available">
            {stock.error.message}
          </Callout>
        ) : buckets.length === 0 ? (
          <Callout variant="attention" title="No stock">
            {component.sku} has no free stock in this warehouse. Receive or move stock first, or use a work
            order with picking.
          </Callout>
        ) : (
          <div className="ks-scroll max-h-[48vh] overflow-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-xs">
              <caption className="sr-only">Stock of {component.sku}</caption>
              <thead className="sticky top-0 z-10 bg-surface-sunken text-left text-2xs font-semibold text-faint">
                <tr>
                  <th scope="col" className="w-8 px-3 py-2">
                    <span className="sr-only">Use</span>
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Location
                  </th>
                  <th scope="col" className="px-3 py-2">
                    LP
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Lot no
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Exp date
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Prod date
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Free
                  </th>
                  <th scope="col" className="w-32 px-3 py-2 text-right">
                    Take
                  </th>
                </tr>
              </thead>
              <tbody>
                {buckets.map((b) => {
                  const line = lines.find((l) => l.bucketId === b.id);
                  const active = Boolean(line);
                  const locked = Boolean(b.lockedBy);
                  const lineErr = line ? lineProblem(line, b) : null;
                  return (
                    <tr
                      key={b.id}
                      aria-disabled={locked || undefined}
                      title={
                        locked
                          ? `Locked by count plan ${b.lockedBy}: stock can't leave this location until the count is finished or cancelled`
                          : undefined
                      }
                      className={cn(
                        'border-t border-border',
                        locked
                          ? 'cursor-not-allowed bg-surface-sunken/40 text-faint'
                          : 'cursor-pointer hover:bg-surface-sunken/60',
                        active && 'bg-primary-soft hover:bg-primary-soft',
                      )}
                      onClick={(e) => {
                        if (locked || (e.target as HTMLElement).closest('[data-take]')) return;
                        setLines((ls) => toggleLine(ls, b, need));
                      }}
                    >
                      <td className="px-3 py-1.5">
                        <input
                          type="checkbox"
                          aria-label={
                            locked
                              ? `${b.locationCode} is locked by count plan ${b.lockedBy}`
                              : `Use ${b.locationCode}${b.lotNumber ? ` lot ${b.lotNumber}` : ''}`
                          }
                          checked={active}
                          disabled={locked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => setLines((ls) => toggleLine(ls, b, need))}
                          className="accent-[var(--color-primary)] disabled:cursor-not-allowed"
                        />
                      </td>
                      <td
                        className={cn('px-3 py-1.5 font-semibold', locked ? 'text-faint' : 'text-foreground')}
                      >
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          {b.locationCode}
                          {locked ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-1.5 py-0.5 text-2xs font-semibold text-danger">
                              <Lock className="h-2.5 w-2.5" aria-hidden />
                              Locked · {b.lockedBy}
                            </span>
                          ) : null}
                          {suggestedIds.has(b.id) ? (
                            <span
                              className="rounded-full bg-success-soft px-1.5 py-0.5 text-2xs font-semibold text-success"
                              title="First expiring / first received stock that covers the quantity"
                            >
                              FEFO pick
                            </span>
                          ) : null}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-secondary">{b.lpNumber ?? 'None'}</td>
                      <td className="px-3 py-1.5 text-secondary">{b.lotNumber ?? 'None'}</td>
                      <td className="px-3 py-1.5 text-secondary">{b.expiryDate?.slice(0, 10) ?? 'None'}</td>
                      <td className="px-3 py-1.5 text-secondary">
                        {b.productionDate?.slice(0, 10) ?? 'None'}
                      </td>
                      <td
                        className={cn(
                          'px-3 py-1.5 text-right font-semibold tabular-nums',
                          b.freeQty >= need ? 'text-foreground' : 'text-secondary',
                        )}
                        title={b.freeQty >= need ? undefined : 'Less than the work order needs on its own'}
                      >
                        {fmt(b.freeQty)}
                      </td>
                      <td className="px-3 py-1" data-take>
                        {line ? (
                          <NumberInput
                            size="sm"
                            value={line.qty}
                            min={0}
                            max={b.freeQty}
                            hideStepper
                            invalid={Boolean(lineErr)}
                            aria-label={`Units to take from ${b.locationCode}${b.lotNumber ? ` lot ${b.lotNumber}` : ''}`}
                            className="ml-auto w-24 text-right"
                            onChange={(v) => setLines((ls) => setLineQty(ls, b.id, v))}
                          />
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {warehouseId && !stock.isPending && !stock.error && buckets.length > 0 ? (
          <div
            role="status"
            aria-live="polite"
            className={cn(
              'mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-xs',
              lines.length === 0
                ? 'bg-surface-sunken text-secondary'
                : cover.short > 0
                  ? 'bg-warning-soft text-warning'
                  : 'bg-success-soft text-success',
            )}
          >
            {lines.length === 0 ? (
              <span>No row chosen.</span>
            ) : (
              <span className="font-semibold">
                {lines.length} {lines.length === 1 ? 'row gives' : 'rows give'} {fmt(cover.chosen)} of{' '}
                {fmt(need)}
                {cover.short > 0
                  ? ` · ${fmt(cover.short)} short`
                  : cover.extra > 0
                    ? ` · ${fmt(cover.extra)} more than needed`
                    : ' · covered'}
              </span>
            )}
            {cover.short > 0 && suggested.length > 0 && chosenQty(suggested) > cover.chosen ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="ml-auto"
                onClick={() => setLines(suggested)}
              >
                <Wand2 className="h-3.5 w-3.5" aria-hidden />
                Fill FEFO
              </Button>
            ) : null}
            {cover.short > 0 && chosenQty(suggested) < need ? (
              <span className="basis-full text-2xs text-secondary">
                All usable stock gives {fmt(chosenQty(suggested))}. Receive or move stock, or lower the kit
                quantity.
              </span>
            ) : null}
          </div>
        ) : null}
        {lockedCount > 0 ? (
          <p className="mt-2 flex items-center gap-1.5 text-2xs text-secondary">
            <Lock className="h-3 w-3 text-danger" aria-hidden />
            {lockedCount} bucket{lockedCount === 1 ? ' is' : 's are'} in a location locked by a count plan and
            can&rsquo;t be used until the count is finished or cancelled.
          </p>
        ) : null}
        {warehouseId && !stock.isPending && !stock.error ? (
          <fieldset className="mt-4 flex flex-col gap-2 rounded-lg border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">Attributes</legend>
            {lines.length > 0 ? (
              <p className="text-xs text-secondary">
                Taken from the chosen stock: lot{' '}
                <strong className="text-foreground">
                  {[...new Set(lines.map((l) => l.lotNumber ?? 'None'))].join(', ')}
                </strong>
                . Untick every row to enter attributes instead.
              </p>
            ) : requireLocation ? (
              <p className="text-xs text-secondary">
                Without picking, choose a stock row above; its lot, expiry and production date are used.
              </p>
            ) : (
              <>
                <p className="text-xs text-secondary">
                  No fixed location: allocation picks FEFO stock that matches these attributes.
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field id="srcLot" label="Lot / batch number">
                    <TextField
                      id="srcLot"
                      value={attrs.lotNumber ?? ''}
                      maxLength={120}
                      placeholder="Any lot"
                      onChange={(e) =>
                        patchAttr({ lotNumber: e.target.value.trim() ? e.target.value : null })
                      }
                    />
                  </Field>
                  <Field id="srcExpiry" label="Expiry date">
                    <DatePicker
                      id="srcExpiry"
                      value={fromDateOnly(attrs.expiryDate)}
                      onChange={(d) => patchAttr({ expiryDate: toDateOnly(d) })}
                    />
                  </Field>
                  <Field id="srcProduction" label="Production date">
                    <DatePicker
                      id="srcProduction"
                      value={fromDateOnly(attrs.productionDate)}
                      onChange={(d) => patchAttr({ productionDate: toDateOnly(d) })}
                    />
                  </Field>
                </div>
              </>
            )}
          </fieldset>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          className="mr-auto"
          disabled={lines.length === 0 && !hasAttrs(attrs)}
          onClick={() => {
            setLines([]);
            setAttrs(EMPTY_SOURCE);
          }}
        >
          Clear source
        </Button>
        <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <DisabledReason reason={applyReason}>
          <Button type="button" variant="primary" disabled={Boolean(applyReason)} onClick={apply}>
            <Check className="h-3.5 w-3.5" aria-hidden />
            Apply
          </Button>
        </DisabledReason>
      </DialogFooter>
    </>
  );
}
