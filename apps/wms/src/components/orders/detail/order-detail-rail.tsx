'use client';

/**
 * Order detail right rail (spec 01 §3): Other actions ▾, Summary (what the header does not say),
 * Assigned jobs (+ / unassign), Billing charges, Packages & tracking; and the print rows of the
 * Documents panel.
 * Every action is gated by the domain reason (tooltip) and the user's permission.
 */
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Ban,
  ChevronDown,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  History,
  MoreHorizontal,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  ScanBarcode,
  Trash2,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { shipmentCarrierText } from '@/lib/carrier-label';
import { useFormat } from '@/lib/format';
import {
  ORDER_BULK_PERMISSIONS,
  ORDER_COLUMNS,
  ORDER_PERMISSIONS,
} from '@/lib/grid-defs/orders/shipment-orders';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { StatusPill } from '@/components/ui/status-pill';
import { Spinner } from '@/components/ui/spinner';
import { usePermissionSet } from '@/lib/permissions-client';
import { TERMINAL_ORDER_STATUSES } from './order-detail-tabs';
import { TestLabelTag } from '@/components/shipping/test-label-tag';
import { isCustomerPickup } from '@/lib/customer-pickup';
import { toast } from '@/components/ui/toast';
import { DisabledReason, Tooltip } from '@/components/ui/tooltip';
import { ChangeLogDrawer, PrintOptionsModal } from '@/components/shared';
import { OrderJobModal } from '../bulk/order-job-modal';
import {
  bulkToast,
  errorMessage,
  fetchPrintRecords,
  openFiles,
  runBulk,
  runLabels,
  useInvalidateOrders,
  type OrderDetail,
  type OrderRow,
} from '../orders-client';
import {
  CancelOrdersModal,
  GuardModal,
  HoldReasonField,
  SuccessResultDialog,
  type GuardState,
} from '../bulk/order-modals';
import { eligibility } from '../bulk/order-eligibility';
import { SIMPLE_CONFIRM } from '../bulk/order-bulk-menus';
import { ShortStatusPill } from '../orders-columns';
import { RailCard } from '../wizard/order-summary';
import { orderTotals } from '../wizard/order-form-model';

import { CHECKING_PERMISSIONS, useOrderPermissions } from '../use-order-permissions';
import { downloadOrderCharges } from './billing-charges-download';

export function rowFromDetail(d: OrderDetail): OrderRow {
  const o = d.order;
  return {
    id: o.id,
    version: o.version,
    code: o.code,
    status: o.status,
    clientId: o.clientId,
    warehouseId: o.warehouseId,
    jobId: o.jobId,
    retailerId: o.retailerId,
    channel: o.channel,
    isMerged: o.isMerged,
    hasLabel: d.shipments.some((s) => s.labelStatus === 'Active'),
    hasActiveTask: d.hasActiveTask,
    hasSerials: false,
    pickShortStatus: o.pickShortStatus,
    packShortStatus: o.packShortStatus,
    allocatedQuantity: d.lines.reduce((s, l) => s + l.allocatedQuantity, 0),
    tags: d.tags,
    orderDate: o.orderDate,
  };
}

type Pending =
  | 'ship'
  | 'delete'
  | 'cancel'
  | 'jobs'
  | 'hold'
  | 'release'
  | 'duplicate'
  | { kind: 'unassign'; jobId: string; code: string }
  | { kind: 'void'; shipmentId: string; tracking: string }
  | null;

function Row({
  label,
  value,
  action,
}: {
  readonly label: React.ReactNode;
  readonly value: React.ReactNode;
  readonly action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <span className="text-secondary">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-right font-medium text-foreground">
        {value}
        {action}
      </span>
    </div>
  );
}

const BUSY_LABEL: Readonly<Record<string, string>> = {
  label: 'Creating label…',
  hold: 'Putting on hold…',
  release: 'Releasing…',
  duplicate: 'Duplicating…',
};

/** Copies the warehouse name next to it in the page header. */
export function CopyWarehouse({ label }: { readonly label: string }) {
  return (
    <Tooltip content="Copy warehouse">
      <button
        type="button"
        aria-label="Copy warehouse"
        className="rounded p-0.5 text-faint hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
        onClick={() => void navigator.clipboard?.writeText(label).then(() => toast.success('Copied', label))}
      >
        <Copy className="h-3 w-3" aria-hidden />
      </button>
    </Tooltip>
  );
}

export interface OrderDetailRailProps {
  readonly detail: OrderDetail;
  readonly onChanged: () => void;
}

export function OrderActionsMenu({ detail, onChanged }: OrderDetailRailProps) {
  const router = useRouter();
  const invalidate = useInvalidateOrders();
  const perms = useOrderPermissions();
  const [pending, setPending] = React.useState<Pending>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [holdReason, setHoldReason] = React.useState('');
  // Ship preview note: undefined while loading, null = ships in full.
  const [shipNote, setShipNote] = React.useState<string | null | undefined>(undefined);
  const [duplicated, setDuplicated] = React.useState<{ id: string; code: string } | null>(null);
  const o = detail.order;
  const a = detail.actions;
  const gate = (permission: string, reason: string | null | undefined) =>
    perms.reason(permission) ?? reason ?? null;
  /** Disabled items show their reason inline (not only as a tooltip), matching the bulk menus. */
  const why = (reason: string | null, hint?: string) => ({
    disabledReason: reason,
    description: reason && reason !== CHECKING_PERMISSIONS ? reason : hint,
  });
  const row = rowFromDetail(detail);
  const codes = new Map([[o.id, o.code]]);
  // The list's "has label" means an active shipping label; an active return label does not block one.
  const labelRow = {
    ...row,
    hasLabel: detail.shipments.some((s) => s.labelStatus === 'Active' && s.labelType === 'Shipping Label'),
  };

  /** Runs inside the confirm dialog (its button shows progress); a failure keeps the dialog open with the reason. */
  const simple = async (action: 'hold' | 'release', verb: string) => {
    setBusy(action);
    try {
      const reason = holdReason.trim();
      const result = await runBulk(
        action,
        action === 'hold' && reason ? { ids: [o.id], reason } : { ids: [o.id] },
      );
      setHoldReason('');
      bulkToast(result, verb, codes);
      onChanged();
      if (result.failed.length > 0) throw new Error(result.failed[0]?.message ?? 'Action failed');
    } finally {
      setBusy(null);
    }
  };

  const duplicate = async () => {
    setBusy('duplicate');
    try {
      const copy = await apiFetch<{ id: string; code: string }>(`/api/orders/${o.id}/duplicate`, {
        method: 'POST',
      });
      await invalidate();
      setDuplicated(copy);
    } catch (error) {
      toast.error("Couldn't duplicate the order", errorMessage(error));
      throw error;
    } finally {
      setBusy(null);
    }
  };

  /** Same path, permission and eligibility as Shipment orders > Label > Create label (F-34). */
  const createLabel = async () => {
    setBusy('label');
    try {
      const outcome = await runLabels('create', [o.id]);
      bulkToast(outcome, 'labeled', codes);
      openFiles(outcome.fileIds);
      onChanged();
    } catch (error) {
      toast.error('Label operation failed', errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const ship = async () => {
    const result = await apiFetch<{
      succeeded: string[];
      failed: { id: string; code: string; message: string }[];
    }>('/api/ops/shipping/ship', { method: 'POST', body: { ids: [o.id] } });
    const partial = shipNote;
    if (partial && result.failed.length === 0)
      toast.warning(
        'Order partially shipped',
        `${o.code}: ${partial}. It stays in Open orders as Partially Shipped.`,
      );
    else bulkToast(result, 'shipped', codes);
    onChanged();
  };

  const remove = async () => {
    await apiFetch(`/api/orders/${o.id}`, { method: 'DELETE' });
    toast.success('Order deleted', `${o.code} was deleted.`);
    await invalidate();
    router.push('/orders');
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" className="w-full justify-between" aria-busy={busy ? true : undefined}>
            <span className="flex items-center gap-1.5">
              {busy ? (
                <Spinner className="h-3.5 w-3.5" label={BUSY_LABEL[busy] ?? 'Working'} />
              ) : (
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              )}
              {busy ? (BUSY_LABEL[busy] ?? 'Working…') : 'Other actions'}
            </span>
            <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[260px]">
          <DropdownMenuItem
            icon={ScanBarcode}
            {...why(
              busy === 'label'
                ? BUSY_LABEL.label
                : isCustomerPickup(o)
                  ? 'Customer pickup orders need no label. Ship the order when it is picked up.'
                  : gate(ORDER_PERMISSIONS.createLabel, eligibility.createLabel([labelRow])),
              'Buys a label and opens the PDF in a new tab',
            )}
            onSelect={() => void createLabel()}
          >
            Create label
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={Truck}
            {...why(
              gate(
                ORDER_PERMISSIONS.ship,
                a.ship ??
                  (o.status !== 'Ready to Ship'
                    ? `Only Ready to Ship orders can be shipped; this order is ${o.status}.`
                    : null),
              ),
            )}
            onSelect={() => {
              setShipNote(undefined);
              setPending('ship');
              void apiFetch<{ partial: Record<string, string> }>('/api/orders/ship-preview', {
                method: 'POST',
                body: { ids: [o.id] },
              })
                .then((r) => setShipNote(r.partial[o.id] ?? null))
                .catch(() => setShipNote(null));
            }}
          >
            Ship order
          </DropdownMenuItem>
          {o.status === 'On Hold' ? (
            <DropdownMenuItem
              icon={PlayCircle}
              {...why(gate(ORDER_BULK_PERMISSIONS.release, a.release))}
              onSelect={() => setPending('release')}
            >
              Release hold
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              icon={PauseCircle}
              {...why(gate(ORDER_BULK_PERMISSIONS.hold, a.hold))}
              onSelect={() => setPending('hold')}
            >
              Put on hold
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            icon={Copy}
            {...why(gate(ORDER_PERMISSIONS.create, a.duplicate), 'New Open order with the same lines')}
            onSelect={() => setPending('duplicate')}
          >
            Duplicate order
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            icon={Ban}
            destructive
            {...why(gate(ORDER_BULK_PERMISSIONS.cancel, a.cancel))}
            onSelect={() => setPending('cancel')}
          >
            Cancel order
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={Trash2}
            destructive
            {...why(gate(ORDER_PERMISSIONS.delete, a.delete))}
            onSelect={() => setPending('delete')}
          >
            Delete order
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={pending === 'ship'}
        onOpenChange={(v) => !v && setPending(null)}
        variant="info"
        icon={Truck}
        title="Are you sure you want to ship this order?"
        description={
          shipNote === undefined
            ? `${o.code} will be shipped. Checking packed quantities…`
            : shipNote
              ? `${o.code} is only partly packed. ${shipNote}. The packed units ship and the order becomes Partially Shipped and stays in Open orders.`
              : `${o.code} will move to Shipped and canceled orders and its inventory leaves the warehouse.`
        }
        cancelLabel="No"
        confirmLabel="Yes"
        onConfirm={ship}
      />
      <ConfirmDialog
        open={pending === 'delete'}
        onOpenChange={(v) => !v && setPending(null)}
        variant="danger"
        title="Are you sure you want to delete your order?"
        description={`${o.code} leaves every list. The change log keeps a Delete entry.`}
        cancelLabel="No"
        confirmLabel="Yes"
        onConfirm={remove}
      />
      <ConfirmDialog
        open={pending === 'hold'}
        onOpenChange={(v) => !v && setPending(null)}
        variant="info"
        icon={PauseCircle}
        title="Put this order on hold?"
        description={`${o.code} stops in its current step until the hold is released. Allocated stock stays allocated.`}
        cancelLabel="No"
        confirmLabel="Put on hold"
        onConfirm={() => simple('hold', 'put on hold')}
      >
        <HoldReasonField id="detail-hold-reason" value={holdReason} onChange={setHoldReason} />
      </ConfirmDialog>
      <ConfirmDialog
        open={pending === 'release'}
        onOpenChange={(v) => !v && setPending(null)}
        variant="info"
        icon={PlayCircle}
        title="Release the hold on this order?"
        description={`${o.code} returns to the status it had before the hold.`}
        cancelLabel="No"
        confirmLabel="Release hold"
        onConfirm={() => simple('release', 'released')}
      />
      <ConfirmDialog
        open={pending === 'duplicate'}
        onOpenChange={(v) => !v && setPending(null)}
        variant="info"
        icon={Copy}
        title="Duplicate this order?"
        description={`A new Open order is created with the same customer, address, shipping and ${detail.lines.length} ${detail.lines.length === 1 ? 'line' : 'lines'}. ${o.code} is not changed.`}
        cancelLabel="No"
        confirmLabel="Duplicate"
        onConfirm={duplicate}
      />
      <SuccessResultDialog
        open={Boolean(duplicated)}
        onClose={() => setDuplicated(null)}
        title={duplicated ? `${duplicated.code} was created` : 'Order duplicated'}
        description={
          duplicated
            ? `${duplicated.code} is an Open copy of ${o.code}. Its order date is now and its expected shipment date keeps the same lead time. Its change log records where it came from.`
            : ''
        }
        primaryLabel={duplicated ? `Open ${duplicated.code}` : 'Open'}
        onPrimary={() => {
          if (duplicated) router.push(`/orders/${encodeURIComponent(duplicated.code)}`);
        }}
      />
      <CancelOrdersModal
        rows={[row]}
        open={pending === 'cancel'}
        onOpenChange={(v) => setPending(v ? 'cancel' : null)}
        onDone={() => onChanged()}
      />
    </>
  );
}

/**
 * Price, discount, shipping and tax only when they make the total differ from the price; nothing
 * for an order without prices. Store orders carry the shipping and tax the customer paid (F-50).
 */
export function OrderTotals({
  price,
  discount,
  shipping = 0,
  tax = 0,
  total,
}: {
  readonly price: number;
  readonly discount: number;
  readonly shipping?: number;
  readonly tax?: number;
  readonly total: number;
}) {
  const fmt = useFormat();
  if (price === 0 && discount === 0 && shipping === 0 && tax === 0 && total === 0) return null;
  const rows: readonly (readonly [string, number])[] =
    discount === 0 && shipping === 0 && tax === 0
      ? []
      : [
          ['Price', price],
          ...(discount !== 0 ? [['Discount', discount] as const] : []),
          ...(shipping !== 0 ? [['Shipping', shipping] as const] : []),
          ...(tax !== 0 ? [['Tax', tax] as const] : []),
        ];
  return (
    <dl className="flex flex-col gap-1.5 border-t border-border pt-2 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between">
          <dt className="text-secondary">{label}</dt>
          <dd className="tabular-nums">{fmt.money(value, 'USD', 'summary')}</dd>
        </div>
      ))}
      <div className="flex justify-between font-semibold">
        <dt>Total</dt>
        <dd className="tabular-nums">{fmt.money(total, 'USD', 'summary')}</dd>
      </div>
    </dl>
  );
}

const SHORT_ROWS = [
  { field: 'pickShortStatus', action: 'resolve-pick-short', check: eligibility.resolvePickShort },
  { field: 'packShortStatus', action: 'resolve-pack-short', check: eligibility.resolvePackShort },
] as const;

/**
 * Pick Short / Pack Short (F-85): the Shipment orders columns, with their Resolve action, on the
 * order itself. Shown once the order has had a short; "None" on every order would be noise.
 */
export function ShortStatusRows({ detail, onChanged }: OrderDetailRailProps) {
  const perms = useOrderPermissions();
  const [confirm, setConfirm] = React.useState<(typeof SHORT_ROWS)[number] | null>(null);
  const o = detail.order;
  if (o.pickShortStatus === 'None' && o.packShortStatus === 'None') return null;
  const row = rowFromDetail(detail);
  const resolve = async (action: (typeof SHORT_ROWS)[number]['action']) => {
    const result = await runBulk(action, { ids: [o.id] });
    bulkToast(result, 'resolved', new Map([[o.id, o.code]]));
    onChanged();
    if (result.failed.length > 0) throw new Error(result.failed[0]?.message ?? 'Action failed');
  };
  return (
    <>
      {SHORT_ROWS.map((r) => {
        const value = o[r.field];
        const reason = perms.reason(ORDER_BULK_PERMISSIONS[r.action]) ?? r.check([row]);
        const label = ORDER_COLUMNS.find((c) => c.id === r.field)?.label ?? r.field;
        return (
          <Row
            key={r.field}
            label={label}
            value={<ShortStatusPill value={value} />}
            action={
              value === 'Open' ? (
                <DisabledReason reason={reason}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5"
                    aria-label={`${SIMPLE_CONFIRM[r.action].confirm} ${label.toLowerCase()}`}
                    disabled={Boolean(reason)}
                    onClick={() => setConfirm(r)}
                  >
                    {SIMPLE_CONFIRM[r.action].confirm}
                  </Button>
                </DisabledReason>
              ) : null
            }
          />
        );
      })}
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(v) => !v && setConfirm(null)}
        variant="info"
        title={confirm ? SIMPLE_CONFIRM[confirm.action].title(1) : ''}
        description={confirm ? SIMPLE_CONFIRM[confirm.action].description : ''}
        cancelLabel="No"
        confirmLabel={confirm ? SIMPLE_CONFIRM[confirm.action].confirm : 'Yes'}
        onConfirm={() => (confirm ? resolve(confirm.action) : undefined)}
      />
    </>
  );
}

export function SummaryCard({
  detail,
  onChanged,
}: {
  readonly detail: OrderDetail;
  readonly onChanged: () => void;
}) {
  const fmt = useFormat();
  const perms = useOrderPermissions();
  const [logOpen, setLogOpen] = React.useState(false);
  const o = detail.order;
  const t = orderTotals(
    detail.lines.map((l) => ({
      productId: l.productId,
      isKit: l.isKit,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      weightOz: l.weightOz,
    })),
    o.discount,
    { shipping: o.shippingPaid, tax: o.taxAmount },
  );
  const { permissions } = usePermissionSet();
  // Read-only history: the same rule as the grid row kebab (anyone who can see the order).
  const logReason = !perms.ready
    ? CHECKING_PERMISSIONS
    : permissions.has(ORDER_PERMISSIONS.changeLog) || permissions.has(ORDER_PERMISSIONS.view)
      ? null
      : "You don't have permission to view the change log";
  return (
    <RailCard title="Summary">
      <div className="flex flex-col gap-1.5">
        {o.storeOrderNumber ? <Row label="Store order #" value={o.storeOrderNumber} /> : null}
        <Row label="Last update" value={fmt.dateTime(o.updatedAt)} />
        <ShortStatusRows detail={detail} onChanged={onChanged} />
        {detail.masterOrderCode ? (
          <Row
            label="Master order"
            value={
              <Link
                className="text-primary hover:underline"
                href={`/orders/${encodeURIComponent(detail.masterOrderCode)}`}
              >
                {detail.masterOrderCode}
              </Link>
            }
          />
        ) : null}
        {detail.backOrders.length ? (
          <Row
            label="Backorders"
            value={detail.backOrders.map((b) => (
              <Link
                key={b.id}
                className="text-primary hover:underline"
                href={`/orders/${encodeURIComponent(b.code)}`}
              >
                {b.code}
              </Link>
            ))}
          />
        ) : null}
      </div>
      <DisabledReason reason={logReason}>
        <Button
          variant="ghost"
          size="sm"
          className="w-fit"
          onClick={() => setLogOpen(true)}
          disabled={Boolean(logReason)}
        >
          <History className="h-3.5 w-3.5" aria-hidden />
          Show change log
        </Button>
      </DisabledReason>
      <OrderTotals price={t.price} discount={t.discount} shipping={t.shipping} tax={t.tax} total={t.total} />
      <ChangeLogDrawer
        open={logOpen}
        onOpenChange={setLogOpen}
        entityType="shipment_order"
        entityId={o.id}
        entityCode={o.code}
      />
    </RailCard>
  );
}

export function JobsCard({ detail, onChanged }: OrderDetailRailProps) {
  const perms = useOrderPermissions();
  const [modal, setModal] = React.useState(false);
  const [unassign, setUnassign] = React.useState<{ jobId: string; code: string } | null>(null);
  const o = detail.order;
  const terminal = TERMINAL_ORDER_STATUSES.has(o.status);
  const addReason = terminal
    ? `A ${o.status} order can't get a picking job.`
    : (perms.reason(ORDER_PERMISSIONS.jobs) ??
      detail.actions.jobs ??
      (o.jobId ? 'This order already has a picking job. Unassign it first.' : null));
  const removeReason = perms.reason(ORDER_PERMISSIONS.jobs);
  // A closed order that never had a job has nothing to show and nothing to add.
  if (terminal && detail.jobs.length === 0) return null;
  const emptyAdd = detail.jobs.length === 0 && !addReason;
  return (
    <RailCard
      title="Assigned jobs"
      action={
        emptyAdd ? undefined : (
          <DisabledReason reason={addReason}>
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label="Assign a job"
              disabled={Boolean(addReason)}
              onClick={() => setModal(true)}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </DisabledReason>
        )
      }
    >
      {detail.jobs.length === 0 ? (
        <div className="flex flex-col items-center gap-1 rounded-md border border-dashed border-border px-3 py-4 text-center">
          <ClipboardList className="h-5 w-5 text-faint" aria-hidden />
          <p className="text-sm font-semibold text-foreground">No job assigned</p>
          {emptyAdd ? (
            <Button variant="secondary" size="sm" className="mt-1" onClick={() => setModal(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden />
              New picking job
            </Button>
          ) : null}
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {detail.jobs.map((j) => (
            <li key={j.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2">
              <div className="min-w-0 flex-1">
                <Link
                  href={`/jobs/${encodeURIComponent(j.id)}`}
                  className="block truncate text-sm font-semibold text-primary hover:underline"
                >
                  {j.code}
                </Link>
                <span className="block truncate text-xs text-secondary">{j.jobType}</span>
              </div>
              <StatusPill status={j.status} domain="job" size="sm" />
              {j.status === 'Pending' ? (
                <DisabledReason reason={removeReason}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Unassign ${j.code}`}
                    disabled={Boolean(removeReason)}
                    onClick={() => setUnassign({ jobId: j.id, code: j.code })}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </DisabledReason>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <OrderJobModal
        open={modal}
        onOpenChange={setModal}
        orders={[{ id: o.id, code: o.code, status: o.status, warehouseId: o.warehouseId }]}
        onDone={() => onChanged()}
      />
      <ConfirmDialog
        open={Boolean(unassign)}
        onOpenChange={(v) => !v && setUnassign(null)}
        variant="danger"
        title="Unassign this job?"
        description={
          unassign ? `${o.code} will be removed from ${unassign.code} and its allocation released.` : ''
        }
        cancelLabel="No"
        confirmLabel="Yes"
        onConfirm={async () => {
          if (!unassign) return;
          await apiFetch(`/api/orders/${o.id}/jobs/${unassign.jobId}`, { method: 'DELETE' });
          toast.success('Job unassigned', `${o.code} was removed from ${unassign.code}.`);
          onChanged();
        }}
      />
    </RailCard>
  );
}

/** The papers KitStak prints for an order, under the uploaded documents. Only what can be printed now. */
export function OrderPrintouts({ detail }: { readonly detail: OrderDetail }) {
  const perms = useOrderPermissions();
  const [print, setPrint] = React.useState<{
    typeKey: string;
    records: readonly unknown[];
    title: string;
  } | null>(null);
  const [guard, setGuard] = React.useState<GuardState | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const o = detail.order;
  const label = detail.shipments.find((s) => s.labelStatus === 'Active' && s.labelType === 'Shipping Label');
  const hasJob = detail.jobs.length > 0 || Boolean(o.jobId);
  // A released job has active pick tasks; a completed job's list can still be reprinted.
  const pickListReady = hasJob && (detail.hasPickTask || detail.jobs.some((j) => j.status === 'Completed'));
  const cancelled = o.status === 'Cancelled';
  const pickListState = cancelled
    ? 'na'
    : pickListReady
      ? 'ready'
      : TERMINAL_ORDER_STATUSES.has(o.status)
        ? 'na'
        : hasJob
          ? 'unreleased'
          : 'nojob';

  const printType = async (type: 'packing-slip' | 'picking-list', title: string) => {
    setBusy(type);
    try {
      const res = await fetchPrintRecords(type, [o.id]);
      if (res.records.length === 0)
        setGuard({
          title: 'Warning',
          message: res.ineligible[0]?.reason ?? 'Nothing to print for this order.',
        });
      else setPrint({ typeKey: res.typeKey, records: res.records, title });
    } catch (error) {
      toast.error('Print failed', errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const perm = (k: string) => perms.reason(k);
  const iconButton = (
    reason: string | null | undefined,
    ariaLabel: string,
    onClick: () => void,
    working = false,
  ): React.ReactNode => (
    <DisabledReason reason={reason ?? null}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={ariaLabel}
        disabled={working || Boolean(reason)}
        onClick={onClick}
      >
        <Printer className="h-3.5 w-3.5" aria-hidden />
      </Button>
    </DisabledReason>
  );
  const rows = [
    label?.labelFileId ? (
      <Row
        key="label"
        label="Shipment label"
        value={null}
        action={iconButton(perm(ORDER_PERMISSIONS.reprintLabel), 'Reprint shipment label', () =>
          label.labelFileId ? openFiles([label.labelFileId]) : undefined,
        )}
      />
    ) : null,
    cancelled ? null : (
      <Row
        key="slip"
        label="Packing slip"
        value={null}
        action={iconButton(
          perm(ORDER_PERMISSIONS.printPackingSlip),
          'Print packing slip',
          () => void printType('packing-slip', 'Print packing slip'),
          busy === 'packing-slip',
        )}
      />
    ),
    pickListState === 'na' ? null : (
      <Row
        key="pick"
        label="Picking list"
        value={
          pickListState === 'ready' ? null : (
            <span className="text-xs font-normal text-secondary">
              {pickListState === 'unreleased' ? 'After the job is released' : 'Needs a job'}
            </span>
          )
        }
        action={
          pickListState === 'ready'
            ? iconButton(
                perm(ORDER_PERMISSIONS.printPickList),
                'Print picking list',
                () => void printType('picking-list', 'Print picking list'),
                busy === 'picking-list',
              )
            : undefined
        }
      />
    ),
  ].filter(Boolean);
  if (rows.length === 0) return null;

  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3" data-testid="order-printouts">
      {rows}
      <GuardModal state={guard} onClose={() => setGuard(null)} />
      <PrintOptionsModal
        open={Boolean(print)}
        onOpenChange={(v) => !v && setPrint(null)}
        typeKeys={print ? [print.typeKey] : []}
        records={print?.records ?? []}
        clientId={o.clientId}
        title={print?.title ?? 'Print options'}
      />
    </div>
  );
}

export function DocumentsCards({ detail, onChanged }: OrderDetailRailProps) {
  const fmt = useFormat();
  const perms = useOrderPermissions();
  const [voiding, setVoiding] = React.useState<{ shipmentId: string; tracking: string } | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const o = detail.order;
  const perm = (k: string) => perms.reason(k);

  const downloadCharges = async () => {
    setBusy('billing');
    try {
      await downloadOrderCharges(o);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <DisabledReason reason={perm(ORDER_PERMISSIONS.billing)}>
        <Button
          variant="secondary"
          className="w-full"
          onClick={() => void downloadCharges()}
          disabled={busy === 'billing' || Boolean(perm(ORDER_PERMISSIONS.billing))}
        >
          <Download className="h-3.5 w-3.5" aria-hidden />
          Download billing charges
        </Button>
      </DisabledReason>

      {detail.shipments.length > 0 ? (
        <RailCard title="Packages & tracking">
          <ul className="flex flex-col gap-2">
            {detail.shipments.map((s) => (
              <li key={s.id} className="flex flex-col gap-1 rounded-md border border-border px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="truncate font-mono text-xs font-semibold text-foreground"
                    title={s.trackingNumber}
                  >
                    {s.trackingNumber}
                  </span>
                  <StatusPill status={s.labelStatus} size="sm" />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-secondary">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate" title={shipmentCarrierText(s)}>
                      {shipmentCarrierText(s)} · Pkg {s.packageSeq}
                    </span>
                    {s.isSandbox ? <TestLabelTag /> : null}
                  </span>
                  <span className="flex shrink-0 items-center">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Reprint label ${s.trackingNumber}`}
                      disabled={!s.labelFileId}
                      onClick={() => s.labelFileId && openFiles([s.labelFileId])}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                    <DisabledReason
                      reason={
                        s.labelStatus !== 'Active'
                          ? 'Only active labels can be voided'
                          : s.actualShipmentAt
                            ? "Shipped labels can't be voided"
                            : perm(ORDER_PERMISSIONS.voidLabel)
                      }
                    >
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Void label ${s.trackingNumber}`}
                        disabled={
                          s.labelStatus !== 'Active' ||
                          Boolean(s.actualShipmentAt) ||
                          Boolean(perm(ORDER_PERMISSIONS.voidLabel))
                        }
                        onClick={() => setVoiding({ shipmentId: s.id, tracking: s.trackingNumber })}
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </DisabledReason>
                  </span>
                </div>
                <span className="text-2xs text-faint">
                  {fmt.money(s.shippingCost)} · {fmt.dateTime(s.labelCreatedAt)}
                </span>
              </li>
            ))}
          </ul>
        </RailCard>
      ) : null}

      <ConfirmDialog
        open={Boolean(voiding)}
        onOpenChange={(v) => !v && setVoiding(null)}
        variant="danger"
        title="Void this label?"
        description={
          voiding ? `Label ${voiding.tracking} is voided with the carrier and can't be used again.` : ''
        }
        cancelLabel="No"
        confirmLabel="Void label"
        onConfirm={async () => {
          if (!voiding) return;
          await apiFetch('/api/ops/shipping/void', {
            method: 'POST',
            body: { shipmentId: voiding.shipmentId },
          });
          toast.success('Label voided', `${voiding.tracking} was voided.`);
          onChanged();
        }}
      />
    </>
  );
}
