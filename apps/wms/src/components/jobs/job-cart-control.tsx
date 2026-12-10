'use client';

/**
 * "Put on a cart" on the job page (F-96). Picks a mobile cart in the job's warehouse and calls the
 * same put-to-cart endpoint as the Mobile Carts page and the mobile app (POST
 * /api/mobile-carts/[id]/job): the job is linked to the cart and each of its orders gets a cell.
 */
import * as React from 'react';
import { ShoppingCart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { DisabledReason } from '@/components/ui/tooltip';
import { apiFetch } from '@/lib/api-client';
import { useApiQuery } from '@/lib/query-client';
import { usePermissionSet } from './use-permissions';
import { errorMessage } from './jobs-client';
import {
  CART_WRITE_PERMISSIONS,
  canTakeCart,
  cartOptionsForJob,
  type CartJobFacts,
  type CartRowLite,
} from './job-cart-model';

interface AssignResult {
  readonly cartCode: string;
  readonly jobCode: string;
  readonly assignments: readonly { readonly orderCode: string; readonly display: string }[];
}

function CartDialog({
  job,
  warehouseId,
  onClose,
  onDone,
}: {
  readonly job: CartJobFacts & { readonly code: string };
  readonly warehouseId: string;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [cartId, setCartId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const carts = useApiQuery<readonly CartRowLite[]>(
    ['mobile-carts', 'for-job', warehouseId],
    '/api/mobile-carts',
    {
      query: { 'f.warehouseId': `in:${warehouseId}`, ps: 300, sort: 'code' },
      staleTime: 0,
    },
  );
  const options = cartOptionsForJob(carts.data?.data ?? [], job);
  const submit = async () => {
    if (!cartId) {
      setError('Choose a cart');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<AssignResult>(`/api/mobile-carts/${cartId}/job`, {
        method: 'POST',
        body: { jobId: job.id },
      });
      const first = r.assignments
        .slice(0, 3)
        .map((a) => `${a.orderCode} to ${a.display}`)
        .join(', ');
      toast.success(
        `${r.jobCode} is on cart ${r.cartCode}`,
        r.assignments.length > 0
          ? `${r.assignments.length} order${r.assignments.length === 1 ? '' : 's'} placed: ${first}${r.assignments.length > 3 ? ' and more' : ''}`
          : 'Every order already has a cell.',
      );
      onDone();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
    >
      <DialogContent size="md">
        <DialogHeader
          title={`Put ${job.code} on a mobile cart`}
          description="Each order of the job gets a cell on the cart (A01 first), the same as on the mobile app."
        />
        <DialogBody className="grid gap-3">
          <label className="grid gap-1 text-xs font-medium text-body" htmlFor="job-cart">
            Mobile cart
            <Select
              id="job-cart"
              value={cartId}
              onChange={setCartId}
              disabled={busy || carts.isError}
              placeholder={
                carts.isPending
                  ? 'Loading carts…'
                  : options.length === 0
                    ? 'No mobile cart in this warehouse'
                    : 'Choose a cart'
              }
              options={options}
            />
          </label>
          {carts.isError ? (
            <p role="alert" className="text-xs text-danger">
              Couldn&apos;t load the carts: {carts.error.message}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy || !cartId}>
            Put on cart
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The cart code, or "None" with a "Put on a cart" action for an open picking job. */
export function JobCartControl({
  job,
  cartCode,
  warehouseId,
  onChanged,
}: {
  readonly job: CartJobFacts & { readonly code: string };
  readonly cartCode: string | null;
  readonly warehouseId: string;
  readonly onChanged: () => void;
}) {
  const { permissions } = usePermissionSet();
  const [open, setOpen] = React.useState(false);
  if (cartCode) return <>{cartCode}</>;
  if (!canTakeCart(job)) return <>None</>;
  const allowed = CART_WRITE_PERMISSIONS.some((p) => permissions.has(p));
  return (
    <span className="inline-flex items-center gap-2">
      None
      <DisabledReason reason={allowed ? null : 'You need permission to assign jobs or edit mobile carts'}>
        <Button size="sm" variant="secondary" disabled={!allowed} onClick={() => setOpen(true)}>
          <ShoppingCart className="h-3.5 w-3.5" aria-hidden />
          Put on a cart
        </Button>
      </DisabledReason>
      {open ? (
        <CartDialog job={job} warehouseId={warehouseId} onClose={() => setOpen(false)} onDone={onChanged} />
      ) : null}
    </span>
  );
}
