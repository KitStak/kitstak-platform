'use client';
/**
 * "Changed in WMS after sending" under Connected apps (F-119): each sent invoice whose warehouse bill
 * changed after it was sent, with the bill number and what changed. Ledger never changes a sent
 * invoice; a person sends the credit note or the new invoice, then marks the change handled here.
 */
import { useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, toast } from '@/components/ui';
import { markWmsChangeHandledAction } from '@/server/actions/integrations';
import { formatIsoDate } from '@/lib/dates';
import { routes } from '@/lib/routes';

export interface WmsChangeRow {
  readonly invoiceId: string;
  readonly invoiceNumber: string | null;
  readonly customerName: string;
  readonly billNumber: string | null;
  readonly text: string;
  readonly flaggedOn: string | null;
}

function HandledButton({ invoiceId, label }: { readonly invoiceId: string; readonly label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={pending}
      data-testid={`wms-change-handled-${invoiceId}`}
      onClick={() =>
        startTransition(async () => {
          const result = await markWmsChangeHandledAction({ invoiceId });
          if (!result.ok) {
            toast.error(result.error.message);
            return;
          }
          toast.success(`${label} is marked handled.`);
          router.refresh();
        })
      }
    >
      Mark handled
    </Button>
  );
}

export function WmsChanges({
  rows,
  canHandle,
}: {
  readonly rows: readonly WmsChangeRow[];
  readonly canHandle: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" id="wms-changes" aria-labelledby="wms-changes-title">
      <h3 id="wms-changes-title" className="text-sm font-semibold text-fg">
        Changed in WMS after sending
      </h3>
      <ul className="divide-y divide-border-subtle" data-testid="wms-changes">
        {rows.map((row) => {
          const label = row.invoiceNumber ?? 'This invoice';
          return (
            <li key={row.invoiceId} className="flex flex-wrap items-start justify-between gap-3 py-2">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-sm font-medium text-fg">
                  <Link href={routes.invoice(row.invoiceNumber ?? row.invoiceId)} className="underline">
                    {label}
                  </Link>
                  {` · ${row.customerName}`}
                  {row.billNumber ? ` · WMS bill ${row.billNumber}` : ''}
                  {row.flaggedOn ? ` · ${formatIsoDate(row.flaggedOn)}` : ''}
                </p>
                <p className="text-sm text-fg-secondary">{row.text}</p>
              </div>
              {canHandle ? <HandledButton invoiceId={row.invoiceId} label={label} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
