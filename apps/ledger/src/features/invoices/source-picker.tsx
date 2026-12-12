'use client';

/**
 * The "From WMS" and "From Pulse" pickers of New invoice (docs/ledger/SPEC.md 9.3, 9.4). Each row
 * drafts an invoice with one click and opens it; the amounts come from the source app.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@/components/ui';
import { formatCents } from '@/lib/money';
import { formatIsoDate } from '@/lib/dates';
import { routes } from '@/lib/routes';
import { draftFromPulseAction, draftFromWmsBillAction } from '@/server/actions/integrations';

export interface WmsBillRow {
  readonly id: string;
  readonly billNumber: string | null;
  readonly clientName: string | null;
  readonly periodEnd: string;
  readonly totalCents: string;
  /** Exported to accounting from WMS: invoiced there, so it has no action here (F-125). */
  readonly exported: boolean;
}

export interface PulseCustomerRow {
  readonly customerId: string;
  readonly customerName: string;
  readonly jobs: readonly {
    readonly jobId: string;
    readonly label: string;
    readonly notBilledCents: string;
    readonly program: string | null;
  }[];
}

function useDraft() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const run = (
    key: string,
    act: () => Promise<{ ok: true; data: string } | { ok: false; error: { message: string } }>,
  ) => {
    setBusy(key);
    start(async () => {
      const result = await act();
      setBusy(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Draft invoice made. Check it and send it.');
      router.push(routes.invoice(result.data));
    });
  };
  return { pending, busy, run };
}

export function WmsBillPicker({ bills }: { readonly bills: readonly WmsBillRow[] }) {
  const { pending, busy, run } = useDraft();
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Bill</TableHeaderCell>
          <TableHeaderCell>Customer</TableHeaderCell>
          <TableHeaderCell>Period ends</TableHeaderCell>
          <TableHeaderCell numeric>Total</TableHeaderCell>
          <TableHeaderCell>
            <span className="sr-only">Draft or where it is invoiced</span>
          </TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {bills.map((bill) => (
          <TableRow key={bill.id}>
            <TableCell className="tabular-nums">{bill.billNumber ?? 'No number'}</TableCell>
            <TableCell>{bill.clientName ?? 'Not a customer here yet'}</TableCell>
            <TableCell>{formatIsoDate(bill.periodEnd)}</TableCell>
            <TableCell numeric>{formatCents(BigInt(bill.totalCents))}</TableCell>
            <TableCell className="text-right">
              {bill.exported ? (
                <span className="text-sm text-fg-muted" data-testid="wms-bill-exported">
                  Exported to accounting
                </span>
              ) : (
                <Button
                  size="sm"
                  disabled={pending || !bill.clientName}
                  onClick={() => run(bill.id, () => draftFromWmsBillAction({ billId: bill.id }))}
                >
                  {busy === bill.id ? 'Drafting' : 'Draft invoice'}
                </Button>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function PulseWorkPicker({ customers }: { readonly customers: readonly PulseCustomerRow[] }) {
  const { pending, busy, run } = useDraft();
  return (
    <div className="flex flex-col gap-6">
      {customers.map((customer) => {
        const billable = customer.jobs.filter((job) => job.program === null);
        const total = billable.reduce((sum, job) => sum + BigInt(job.notBilledCents), BigInt(0));
        return (
          <section
            key={customer.customerId}
            className="rounded-lg border border-border-subtle bg-surface p-4"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-fg">{customer.customerName}</h2>
              <Button
                size="sm"
                disabled={pending || billable.length === 0}
                onClick={() =>
                  run(customer.customerId, () =>
                    draftFromPulseAction({
                      customerId: customer.customerId,
                      jobIds: billable.map((job) => job.jobId),
                    }),
                  )
                }
              >
                {busy === customer.customerId ? 'Drafting' : `Draft invoice for ${formatCents(total)}`}
              </Button>
            </div>
            <ul className="flex flex-col gap-1 text-sm">
              {customer.jobs.map((job) => (
                <li key={job.jobId} className="flex flex-wrap justify-between gap-2">
                  <span className="text-fg">{job.label}</span>
                  {job.program ? (
                    <span className="text-fg-muted">
                      This job bills through program {job.program}. Invoice it from the program.
                    </span>
                  ) : (
                    <span className="tabular-nums text-fg">{formatCents(BigInt(job.notBilledCents))}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
