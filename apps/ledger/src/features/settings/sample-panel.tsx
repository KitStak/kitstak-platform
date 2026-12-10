'use client';
/** Settings, Sample data (SPEC 11): load a small set of books to try Ledger on, then clear it in one step. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button, ConfirmDialog, toast } from '@/components/ui';
import { clearSampleAction, loadSampleAction } from '@/server/actions/settings';

export interface SamplePanelProps {
  readonly loaded: boolean;
  readonly loadedOn: string | null;
  readonly invoices: number;
  readonly bills: number;
  readonly payments: number;
  readonly canManage: boolean;
}

export function SamplePanel({ loaded, loadedOn, invoices, bills, payments, canManage }: SamplePanelProps) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const load = () =>
    start(async () => {
      const result = await loadSampleAction();
      if (!result.ok) {
        toast.error("Couldn't load the sample", result.error.message);
        return;
      }
      toast.success('Sample loaded', 'Look for (sample) after each name. Clear it here when you are done.');
      router.refresh();
    });
  const clear = () =>
    start(async () => {
      const result = await clearSampleAction();
      setConfirming(false);
      if (!result.ok) {
        toast.error("Couldn't clear the sample", result.error.message);
        return;
      }
      toast.success('Sample cleared', 'Your own books are just as they were.');
      router.refresh();
    });
  return (
    <div className="flex flex-col gap-4" data-testid="sample-panel" data-loaded={loaded}>
      {loaded ? (
        <p className="text-sm text-fg" data-testid="sample-state">
          Sample loaded{loadedOn ? ` on ${loadedOn}` : ''}: {invoices} invoices, {payments} payment, {bills}{' '}
          bills and a bank statement. Every sample name ends in (sample).
        </p>
      ) : (
        <p className="text-sm text-fg-secondary">
          Try Ledger with made up books: 3 customers, 6 invoices, a payment, 2 vendors, 4 bills and a short
          bank statement. Sample rows are marked, stay out of QuickBooks, and clear in one step without
          touching your own work.
        </p>
      )}
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          {loaded ? (
            <Button
              variant="danger"
              onClick={() => setConfirming(true)}
              loading={pending}
              data-testid="sample-clear"
            >
              Clear sample data
            </Button>
          ) : (
            <Button onClick={load} loading={pending} data-testid="sample-load">
              Load sample data
            </Button>
          )}
        </div>
      ) : (
        <p className="text-sm text-fg-muted">Only an owner or admin can load or clear the sample.</p>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Clear the sample data?"
        description="Every sample customer, vendor, invoice, bill, payment and bank line goes away, with its entries. Your own work stays as it is. The audit log keeps a note that the sample was cleared."
        confirmLabel="Clear sample data"
        destructive
        loading={pending}
        onConfirm={clear}
      />
    </div>
  );
}
