'use client';

/**
 * Transfer Product (spec 04 §2.7).
 *  - One Stock row: partial quantity + Move to LP/Location.
 *  - Several eligible rows (bulk): every free unit of each row moves, to one shared destination
 *    or, for a row given its own, to that one (F-24). One request; results are reported per row.
 * Rows a mixed selection cannot move (not Stock, count-locked, fully allocated) are listed as
 * skipped instead of blocking the action. The destination is pre-checked as soon as it is picked
 * (count lock, "only 1 SKU"); the check times out with a Retry instead of spinning, and Transfer
 * stays disabled until quantity and destination are valid.
 */
import * as React from 'react';
import { z } from 'zod';
import { useApiMutation } from '@/lib/query-client';
import { apiRequest, isApiError } from '@/lib/api-client';
import { toast } from '@/components/ui/toast';
import { Drawer } from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Form, FormField, useZodForm } from '@/components/ui/form';
import { DestinationPicker } from './destination-picker';
import { BucketCard } from './bucket-card';
import { formatPackQty, formatPackTotals, sumByPack } from '@/lib/pack-qty';
import { formatQty, useInventoryRefresh } from './inventory-shared';
import {
  DrawerFooter,
  PlacementNotice,
  QtyInput,
  isLargeQty,
  qtyIssue,
  usePlacementCheck,
} from './inventory-form-kit';
import { qtyValue } from './quantity-drawer';
import {
  countLockReason,
  skippedSummary,
  type BucketRow,
  type SkippedRow,
  type TransferResult,
} from './by-location-types';

const targetSchema = z.object({ kind: z.enum(['location', 'lp']), id: z.string() }).nullable();
type Target = z.infer<typeof targetSchema>;

export function transferProductSchema(maxPacks: number) {
  return z.object({ qty: qtyValue, target: targetSchema }).superRefine((v, ctx) => {
    const issue = qtyIssue(v.qty, { requiredMessage: 'Transfer Product Quantity is required' });
    if (issue) ctx.addIssue({ code: 'custom', path: ['qty'], message: issue });
    else if ((v.qty as number) > maxPacks)
      ctx.addIssue({
        code: 'custom',
        path: ['qty'],
        message: `The entered transfer quantity exceeds the existing inventory amount (${formatQty(maxPacks)} available).`,
      });
    if (!v.target)
      ctx.addIssue({ code: 'custom', path: ['target'], message: 'Move to LP/Location is required' });
  });
}

/** Why Transfer is disabled before submit (quantity / destination not valid yet). Null when ready. */
export function transferInputReason(
  qty: number | null | undefined,
  maxPacks: number,
  target: Target,
): string | null {
  const issue = qtyIssue(qty, { requiredMessage: 'Enter the quantity to transfer' });
  if (issue) return issue;
  if ((qty as number) > maxPacks) return `Only ${formatQty(maxPacks)} available`;
  if (!target) return 'Pick where to move it';
  return null;
}

/**
 * F-82: a transfer that takes all of the row off its LP asks first. The LP itself stays where it
 * is, and once nothing is on it, it drops off Inventory by location. Null when no warning is due.
 */
export function lpEmptyWarning(
  row: Pick<BucketRow, 'lpNumber' | 'sku' | 'location' | 'totalPackQty'>,
  qty: number | null | undefined,
): { readonly title: string; readonly description: string } | null {
  if (!row.lpNumber || typeof qty !== 'number' || qty < row.totalPackQty) return null;
  return {
    title: `Move all of ${row.sku} off LP ${row.lpNumber}?`,
    description: `No ${row.sku} stays on LP ${row.lpNumber}. If the LP holds nothing else, it is left empty at ${row.location} and no longer shows in Inventory by location. You can still find it under LP numbers.`,
  };
}

/** Toast line for LPs a transfer left empty, or an empty string. */
export function emptiedLpsMessage(lps: readonly string[] | undefined): string {
  if (!lps || lps.length === 0) return '';
  return lps.length === 1 ? `LP ${lps[0]} is now empty.` : `LPs ${lps.join(', ')} are now empty.`;
}

const TARGET_ERROR_CODES = new Set(['RULE_VIOLATION', 'VALIDATION', 'NOT_FOUND']);

export interface TransferProductDrawerProps {
  /** Eligible rows; null closes the drawer. */
  readonly rows: readonly BucketRow[] | null;
  readonly skipped?: readonly SkippedRow[];
  readonly onClose: () => void;
  readonly onDone: () => void;
}

export function TransferProductDrawer({ rows, skipped = [], onClose, onDone }: TransferProductDrawerProps) {
  const open = rows !== null && rows.length > 0;
  const single = rows && rows.length === 1 ? rows[0] : null;
  return (
    <Drawer
      open={open}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={rows && rows.length > 1 ? `Transfer product (${rows.length} rows)` : 'Transfer product'}
      width={35}
    >
      {single ? (
        <TransferProductForm
          key={single.id}
          row={single}
          skipped={skipped}
          onClose={onClose}
          onDone={onDone}
        />
      ) : null}
      {rows && rows.length > 1 ? (
        <BulkTransferForm
          key={rows.map((r) => r.id).join(',')}
          rows={rows}
          skipped={skipped}
          onClose={onClose}
          onDone={onDone}
        />
      ) : null}
    </Drawer>
  );
}

/** "N of M selected rows will be skipped (…)" with the first few rows named. */
export function SkippedRowsCallout({
  eligible,
  skipped,
}: {
  readonly eligible: readonly BucketRow[];
  readonly skipped: readonly SkippedRow[];
}) {
  const summary = skippedSummary({ eligible, skipped });
  if (!summary) return null;
  return (
    <Callout variant="attention" title={summary}>
      <ul className="mt-0.5 max-h-24 overflow-auto">
        {skipped.slice(0, 8).map((s) => (
          <li key={s.row.id} className="truncate">
            {s.row.sku} @ {s.row.location}
            {s.row.lpNumber ? ` / ${s.row.lpNumber}` : ''}: {s.message}
          </li>
        ))}
        {skipped.length > 8 ? <li className="text-faint">+{skipped.length - 8} more</li> : null}
      </ul>
    </Callout>
  );
}

function TransferProductForm({
  row,
  skipped,
  onClose,
  onDone,
}: {
  readonly row: BucketRow;
  readonly skipped: readonly SkippedRow[];
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const schema = React.useMemo(() => transferProductSchema(row.freePackQty), [row.freePackQty]);
  const form = useZodForm(schema, { qty: null, target: null });
  const target = form.watch('target');
  const qty = form.watch('qty');
  const placement = usePlacementCheck(target, [row.productId], [row.id]);
  const refresh = useInventoryRefresh();
  const mutation = useApiMutation<z.output<typeof schema>, TransferResult, z.input<typeof schema>>({
    path: '/api/inventory/transfer-product',
    body: (v) => ({ inventoryId: row.id, qty: v.qty, target: v.target, version: row.version }),
    successTitle: 'Transfer completed successfully',
    errorTitle: 'Transfer was not completed',
    successMessage: (d) =>
      [
        d.moved.map((m) => `${formatQty(m.qty)} × ${m.sku}: ${m.from} → ${m.to}`).join(' · '),
        emptiedLpsMessage(d.emptiedLps),
      ]
        .filter(Boolean)
        .join(' '),
    form,
    onError: (error) => {
      if (TARGET_ERROR_CODES.has(error.code) && !error.fieldErrors)
        form.setError('target', { message: error.message });
      if (error.code === 'INSUFFICIENT_STOCK') form.setError('qty', { message: error.message });
    },
    onSuccess: () => {
      refresh();
      form.reset(form.getValues());
      onDone();
    },
  });
  const sourceLock = countLockReason(row);
  const blocked =
    sourceLock ??
    transferInputReason(qty as number | null, row.freePackQty, target) ??
    placement.check?.blocking ??
    (placement.checking ? 'Checking the destination…' : null);
  const [pendingConfirm, setPendingConfirm] = React.useState<z.output<typeof schema> | null>(null);
  // Only replaced when a new warning opens, so the title and text stay put while the dialog closes.
  const [lpWarning, setLpWarning] = React.useState<ReturnType<typeof lpEmptyWarning>>(null);
  return (
    <Form
      form={form}
      onSubmit={(v) => {
        const warning = lpEmptyWarning(row, v.qty);
        if (warning) {
          setLpWarning(warning);
          setPendingConfirm(v);
          return;
        }
        return mutation.mutateAsync(v);
      }}
      className="flex h-full flex-col"
      guardUnsaved
    >
      <div className="flex flex-col gap-4">
        <SkippedRowsCallout eligible={[row]} skipped={skipped} />
        <BucketCard row={row} compact locationLabel="Transfer from LP/Loc" />
        {sourceLock ? (
          <p
            role="alert"
            className="rounded-md border border-danger/30 bg-danger-soft px-2.5 py-1.5 text-xs text-danger"
          >
            {sourceLock}
          </p>
        ) : null}
        <FormField
          name="qty"
          label="Transfer Product Quantity"
          required
          description={
            isLargeQty(qty)
              ? `Large quantity: ${formatQty(qty as number)}. Double-check it.`
              : `${formatQty(row.freePackQty)} ${row.packType} available`
          }
        >
          {(c) => (
            <div className="flex items-center gap-2">
              <QtyInput
                id={c.id}
                name={c.name}
                aria-describedby={c['aria-describedby']}
                aria-invalid={c['aria-invalid']}
                value={c.value as number | null}
                onChange={(v) => c.onChange(v)}
                onBlur={c.onBlur}
                invalid={c.invalid}
                placeholder="Enter quantity"
                className="flex-1"
                data-autofocus
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  form.setValue('qty', row.freePackQty, { shouldDirty: true, shouldValidate: true })
                }
              >
                All {formatPackQty(row.freePackQty, row.packType)}
              </Button>
            </div>
          )}
        </FormField>
        <FormField name="target" label="Move to LP/Location" required>
          {(c) => (
            <div className="flex flex-col gap-1.5">
              <DestinationPicker
                value={c.value as Target}
                onChange={(v) => {
                  c.onChange(v);
                  form.clearErrors('target');
                }}
                warehouseId={row.warehouseId}
                productIds={[row.productId]}
                exclude={[row.id]}
                onScanMiss={(code, reason) =>
                  form.setError('target', { message: reason ?? `No destination matches "${code}"` })
                }
              />
              <PlacementNotice state={placement} />
            </div>
          )}
        </FormField>
      </div>
      <DrawerFooter
        submitLabel="Transfer"
        onCancel={onClose}
        pending={mutation.isPending}
        blockedReason={blocked}
      />
      <ConfirmDialog
        open={pendingConfirm !== null}
        onOpenChange={(o) => {
          if (!o) setPendingConfirm(null);
        }}
        variant="attention"
        title={lpWarning?.title ?? ''}
        description={lpWarning?.description}
        confirmLabel="Yes, move it all"
        cancelLabel="Go back"
        onConfirm={async () => {
          const v = pendingConfirm;
          setPendingConfirm(null);
          if (v) await mutation.mutateAsync(v).catch(() => undefined);
        }}
      />
    </Form>
  );
}

interface RowOutcome {
  readonly id: string;
  readonly ok: boolean;
  readonly message: string;
}

/** `POST /api/inventory/transfer-product/bulk` response (F-24). */
export interface BulkTransferResponse {
  readonly succeeded: readonly string[];
  readonly failed: readonly { readonly id: string; readonly code: string; readonly message: string }[];
  readonly moved: readonly { readonly id: string; readonly to: string }[];
  readonly emptiedLps: readonly string[];
}

/**
 * F-24: where each row goes. A row with its own destination uses it; every other row uses the
 * shared one. Null for a row that has neither yet. PURE.
 */
export function rowTarget(
  rowId: string,
  shared: Target,
  overrides: Readonly<Record<string, Target>>,
): Target {
  return overrides[rowId] ?? shared;
}

/** The request body for the rows still to move. PURE. */
export function bulkTransferItems(
  rows: readonly Pick<BucketRow, 'id' | 'version'>[],
  shared: Target,
  overrides: Readonly<Record<string, Target>>,
): { inventoryId: string; target: NonNullable<Target>; version: number }[] {
  return rows.flatMap((r) => {
    const target = rowTarget(r.id, shared, overrides);
    return target ? [{ inventoryId: r.id, target, version: r.version }] : [];
  });
}

/** Per-row outcomes from the bulk response, in row order. PURE. */
export function bulkOutcomes(
  rows: readonly Pick<BucketRow, 'id' | 'freePackQty' | 'packType'>[],
  res: Pick<BulkTransferResponse, 'succeeded' | 'failed' | 'moved'>,
): RowOutcome[] {
  const ok = new Set(res.succeeded);
  const failed = new Map(res.failed.map((f) => [f.id, f.message]));
  return rows.flatMap((r): RowOutcome[] => {
    if (ok.has(r.id)) {
      const to = res.moved.find((m) => m.id === r.id)?.to;
      return [
        {
          id: r.id,
          ok: true,
          message: `${formatPackQty(r.freePackQty, r.packType)} moved${to ? ` to ${to}` : ''}`,
        },
      ];
    }
    const message = failed.get(r.id);
    return message === undefined ? [] : [{ id: r.id, ok: false, message }];
  });
}

/** Why the bulk Transfer is disabled, or null when every remaining row has a valid destination. PURE. */
export function bulkBlockedReason(input: {
  readonly mixedWarehouses: boolean;
  readonly remaining: readonly Pick<BucketRow, 'id' | 'sku' | 'location'>[];
  readonly shared: Target;
  readonly overrides: Readonly<Record<string, Target>>;
  /** The shared destination's check, when a remaining row uses it. */
  readonly sharedCheck: { readonly blocking: string | null; readonly checking: boolean } | null;
  readonly rowBlocks: Readonly<Record<string, string | null>>;
}): string | null {
  if (input.mixedWarehouses)
    return 'The selected rows are in different warehouses. Transfer one warehouse at a time.';
  const missing = input.remaining.filter((r) => !rowTarget(r.id, input.shared, input.overrides));
  if (missing.length === input.remaining.length && missing.length > 0) return 'Pick where to move it';
  if (missing.length > 0)
    return `Pick where to move ${missing.length === 1 ? '1 row' : `${missing.length} rows`}`;
  if (input.shared && input.sharedCheck) {
    if (input.sharedCheck.blocking) return input.sharedCheck.blocking;
    if (input.sharedCheck.checking) return 'Checking the destination…';
  }
  for (const r of input.remaining) {
    const reason = input.overrides[r.id] ? input.rowBlocks[r.id] : null;
    if (reason) return `${r.sku} @ ${r.location}: ${reason}`;
  }
  return null;
}

/**
 * Bulk (F-24): every free unit of each row moves, each row to its own destination. One shared
 * destination is the default for speed; Change gives a row its own. One request; the server
 * checks and moves each row on its own and answers row by row.
 */
function BulkTransferForm({
  rows,
  skipped,
  onClose,
  onDone,
}: {
  readonly rows: readonly BucketRow[];
  readonly skipped: readonly SkippedRow[];
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const form = useZodForm(z.object({ target: targetSchema }), { target: null });
  const target = form.watch('target');
  const [overrides, setOverrides] = React.useState<Readonly<Record<string, Target>>>({});
  const [editing, setEditing] = React.useState<string | null>(null);
  const [rowBlocks, setRowBlocks] = React.useState<Readonly<Record<string, string | null>>>({});
  const reportBlock = React.useCallback((rowId: string, reason: string | null) => {
    setRowBlocks((prev) => (prev[rowId] === reason ? prev : { ...prev, [rowId]: reason }));
  }, []);
  const sharedRows = rows.filter((r) => !overrides[r.id]);
  // The SKUs the shared destination must take: only the rows that still use it.
  const productIds = React.useMemo(
    () => [...new Set(rows.filter((r) => !overrides[r.id]).map((r) => r.productId))],
    [rows, overrides],
  );
  const rowIds = React.useMemo(() => rows.map((r) => r.id), [rows]);
  const placement = usePlacementCheck(sharedRows.length > 0 ? target : null, productIds, rowIds);
  const refresh = useInventoryRefresh();
  const [pending, setPending] = React.useState(false);
  const [outcomes, setOutcomes] = React.useState<readonly RowOutcome[]>([]);
  const warehouses = new Set(rows.map((r) => r.warehouseId));
  // "600 Case, 12 Each": free quantities in each row's pack type, never all called units (F-19).
  const totalFree = formatPackTotals(
    sumByPack(rows.map((r) => ({ packType: r.packType, qty: r.freePackQty }))),
  );
  const done = new Set(outcomes.filter((o) => o.ok).map((o) => o.id));
  const remaining = rows.filter((r) => !done.has(r.id));

  const submit = async () => {
    const items = bulkTransferItems(remaining, target, overrides);
    if (items.length === 0) return;
    setPending(true);
    let next: RowOutcome[] = outcomes.filter((o) => o.ok);
    let emptied: readonly string[] = [];
    try {
      const res = await apiRequest<BulkTransferResponse>('/api/inventory/transfer-product/bulk', {
        method: 'POST',
        body: { items },
      });
      emptied = res.data.emptiedLps ?? [];
      next = [...next, ...bulkOutcomes(remaining, res.data)];
    } catch (e) {
      const message = isApiError(e) ? e.message : 'Transfer failed';
      next = [...next, ...remaining.map((r) => ({ id: r.id, ok: false, message }))];
    }
    setOutcomes(next);
    setPending(false);
    refresh();
    const ok = next.filter((o) => o.ok).length;
    const failed = next.length - ok;
    const emptiedNote = emptiedLpsMessage(emptied);
    if (failed === 0) {
      toast.success(
        'Transfer completed successfully',
        `${ok} of ${rows.length} rows moved${skipped.length ? ` · ${skipped.length} skipped` : ''}.${emptiedNote ? ` ${emptiedNote}` : ''}`,
      );
      form.reset(form.getValues());
      onDone();
    } else {
      toast.error(
        'Transfer partly completed',
        `${ok} of ${rows.length} rows moved · ${failed} failed. See the drawer for each row.${emptiedNote ? ` ${emptiedNote}` : ''}`,
      );
    }
  };

  const blocked = bulkBlockedReason({
    mixedWarehouses: warehouses.size > 1,
    remaining,
    shared: target,
    overrides,
    sharedCheck: sharedRows.some((r) => !done.has(r.id))
      ? { blocking: placement.check?.blocking ?? null, checking: placement.checking }
      : null,
    rowBlocks,
  });
  const outcomeFor = (id: string) => outcomes.find((o) => o.id === id);
  const sharedCode = target ? placement.check?.code : undefined;

  return (
    <Form form={form} onSubmit={() => submit()} className="flex h-full flex-col" guardUnsaved>
      <div className="flex flex-col gap-4">
        <SkippedRowsCallout eligible={rows} skipped={skipped} />
        <FormField
          name="target"
          label="Move to LP/Location"
          required={sharedRows.length > 0}
          description="Every row goes here unless you change it for that row below."
        >
          {(c) => (
            <div className="flex flex-col gap-1.5">
              <DestinationPicker
                value={c.value as Target}
                onChange={(v) => c.onChange(v)}
                warehouseId={rows[0]?.warehouseId ?? null}
                productIds={productIds}
                exclude={rowIds}
                onScanMiss={(code, reason) =>
                  form.setError('target', { message: reason ?? `No destination matches "${code}"` })
                }
              />
              {sharedRows.length > 0 ? <PlacementNotice state={placement} /> : null}
            </div>
          )}
        </FormField>
        <div className="rounded-lg border border-border bg-surface-sunken/60 p-3 text-sm">
          <div className="font-semibold text-foreground">
            {rows.length} rows · {totalFree} free to move
          </div>
          <p className="text-xs text-secondary">
            Each row moves everything that is free. Allocated stock stays where it is. To move part of a row,
            transfer it on its own.
            {rows.some((r) => r.lpNumber)
              ? ' An LP left with nothing on it stays where it is, empty, and no longer shows here.'
              : null}
          </p>
          <ul className="mt-2 max-h-72 overflow-auto">
            {rows.map((r) => (
              <BulkRowLine
                key={r.id}
                row={r}
                override={overrides[r.id] ?? null}
                sharedCode={sharedCode}
                hasShared={Boolean(target)}
                editing={editing === r.id}
                outcome={outcomeFor(r.id)}
                disabled={pending || done.has(r.id)}
                onEdit={() => setEditing(editing === r.id ? null : r.id)}
                onChange={(t) => {
                  setOverrides((prev) => {
                    const nextOverrides = { ...prev };
                    if (t) nextOverrides[r.id] = t;
                    else delete nextOverrides[r.id];
                    return nextOverrides;
                  });
                  if (!t) reportBlock(r.id, null);
                }}
                onBlock={reportBlock}
              />
            ))}
          </ul>
        </div>
      </div>
      <DrawerFooter
        submitLabel={
          outcomes.some((o) => !o.ok) ? `Retry ${remaining.length} failed` : `Transfer ${rows.length} rows`
        }
        onCancel={onClose}
        pending={pending}
        blockedReason={blocked}
        dirty={Object.keys(overrides).length > 0}
      />
    </Form>
  );
}

/** One row of the bulk list: where it goes, Change to give it its own destination, its outcome. */
function BulkRowLine({
  row,
  override,
  sharedCode,
  hasShared,
  editing,
  outcome,
  disabled,
  onEdit,
  onChange,
  onBlock,
}: {
  readonly row: BucketRow;
  readonly override: Target;
  readonly sharedCode: string | undefined;
  readonly hasShared: boolean;
  readonly editing: boolean;
  readonly outcome: RowOutcome | undefined;
  readonly disabled: boolean;
  readonly onEdit: () => void;
  readonly onChange: (target: Target) => void;
  readonly onBlock: (rowId: string, reason: string | null) => void;
}) {
  const placement = usePlacementCheck(override, [row.productId], [row.id]);
  const blocking = override ? (placement.check?.blocking ?? null) : null;
  React.useEffect(() => {
    onBlock(row.id, blocking);
  }, [row.id, blocking, onBlock]);
  const destination = override
    ? `to ${placement.check?.code ?? 'Checking…'}`
    : hasShared
      ? `to ${sharedCode ?? 'the destination above'}`
      : 'No destination yet';
  return (
    <li className="border-b border-border/60 py-1 last:border-b-0">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-body">
          {row.sku} · {row.location}
          {row.lpNumber ? ` / ${row.lpNumber}` : ''}
        </span>
        <span className="shrink-0 tabular-nums text-secondary">
          {formatQty(row.freePackQty)} {row.packType}
        </span>
        <span
          className={`shrink-0 max-w-[30%] truncate text-xs ${override ? 'font-medium text-foreground' : 'text-secondary'}`}
          title={override ? 'This row has its own destination' : 'Uses the destination above'}
        >
          {destination}
        </span>
        {outcome?.ok ? null : (
          <Button variant="ghost" size="sm" onClick={onEdit} disabled={disabled} aria-expanded={editing}>
            {editing ? 'Done' : 'Change'}
          </Button>
        )}
      </div>
      {outcome ? (
        <p
          className={outcome.ok ? 'text-xs text-success' : 'text-xs text-danger'}
          role={outcome.ok ? undefined : 'alert'}
        >
          {outcome.message}
        </p>
      ) : null}
      {blocking ? <p className="text-xs text-danger">{blocking}</p> : null}
      {editing ? (
        <div className="mt-1.5 flex flex-col gap-1.5 rounded-md border border-border bg-surface p-2">
          <DestinationPicker
            value={override}
            onChange={onChange}
            warehouseId={row.warehouseId}
            productIds={[row.productId]}
            exclude={[row.id]}
          />
          {override ? (
            <div className="flex items-center justify-between gap-2">
              <PlacementNotice state={placement} />
              <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
                Use the destination above
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
