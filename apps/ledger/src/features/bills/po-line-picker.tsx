'use client';
/**
 * Point a bill line at a WMS purchase order line (SPEC 4.7.2), so the approver sees whether the bill
 * asks for more than the warehouse received, or a higher price than the order. Shown only when the
 * workspace has WMS. Search by order code, vendor, SKU or product name.
 */
import { useEffect, useState, useTransition } from 'react';
import { Dialog, DialogBody, DialogContent, DialogHeader, SearchInput } from '@/components/ui';
import { searchPoLinesAction } from '@/server/actions/bills';
import type { PoLineOption } from '@/server/domain/wms-purchase-orders';
import { formatCents } from '@/lib/money';

export function PoLinePicker({
  open,
  onOpenChange,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (option: PoLineOption) => void;
}) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<readonly PoLineOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      startLoading(async () => {
        const result = await searchPoLinesAction({ q });
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setError(null);
        setRows(result.data);
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [open, q]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader
          title="Match to a purchase order"
          description="Pick the warehouse order line this bill line is for. Ledger compares what was billed with what arrived."
        />
        <DialogBody>
          <div className="flex flex-col gap-3 pb-4">
            <SearchInput
              value={q}
              onValueChange={setQ}
              placeholder="Order code, vendor, SKU or product"
              aria-label="Search purchase orders"
              autoFocus
            />
            {error ? <p className="text-sm text-danger-text">{error}</p> : null}
            {!loading && rows.length === 0 && !error ? (
              <p className="text-sm text-fg-secondary">
                No purchase order lines match. The warehouse may not have this order yet.
              </p>
            ) : null}
            <ul
              className="flex max-h-[420px] flex-col divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle"
              aria-busy={loading}
              data-testid="po-line-results"
            >
              {rows.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => onPick(row)}
                    className="flex w-full flex-col gap-0.5 px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <span className="flex justify-between gap-3 text-sm">
                      <span className="font-medium text-fg">
                        {row.poCode} <span className="text-fg-secondary">{row.sku}</span>
                      </span>
                      <span className="text-fg-secondary tabular-nums">
                        {row.unitCostCents ? `${formatCents(row.unitCostCents)} each` : ''}
                      </span>
                    </span>
                    <span className="text-xs text-fg-muted">
                      {row.productName ?? 'Product'} · {row.vendorName ?? 'Vendor'} · ordered {row.orderedQty}
                      , received {row.receivedQty}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
