'use client';

/**
 * KitStak Ledger on a bill: "Send to Ledger" on an approved bill, and the line that says which
 * invoice the bill is on ("On invoice INV-1042 · Sent"). Renders nothing when Ledger is not set up
 * for this organization, Ledger is locked, or the person has no Ledger role. A view only Ledger
 * shows the line read only, with no "Send to Ledger" (CR-4, F-127).
 */
import * as React from 'react';
import { Send } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { apiRequest, isApiError } from '@/lib/api-client';
import { useApiQuery } from '@/lib/query-client';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { DisabledReason } from '@/components/ui/tooltip';
import type { BillLedgerDto, SendToLedgerResult } from '@/server/ledger/bridge';

const STATUS_WORDS: Readonly<Record<string, string>> = {
  draft: 'Draft',
  sent: 'Sent',
  partially_paid: 'Partly paid',
  paid: 'Paid',
  void: 'Void',
};

const key = (billId: string) => ['billing-report', billId, 'ledger'] as const;

function useBillLedger(billId: string) {
  return useApiQuery<BillLedgerDto>([...key(billId)], `/api/billing-reports/${billId}/ledger`, {
    staleTime: 15_000,
  });
}

/** The invoice line under the bill header. */
export function BillLedgerLine({ billId }: { readonly billId: string }) {
  const q = useBillLedger(billId);
  const data = q.data?.data;
  if (!data?.available || !data.invoice) return null;
  const invoice = data.invoice;
  return (
    <p className="mt-1 text-sm text-secondary">
      On invoice{' '}
      <a
        className="font-medium text-primary hover:underline"
        href={invoice.url}
        target="_blank"
        rel="noreferrer"
      >
        {invoice.number ?? 'draft'}
      </a>{' '}
      · {STATUS_WORDS[invoice.status] ?? invoice.status}
    </p>
  );
}

/** "Send to Ledger" for an approved bill that is on no invoice yet. */
export function SendToLedgerButton({
  billId,
  approved,
  canSend,
}: {
  readonly billId: string;
  readonly approved: boolean;
  readonly canSend: boolean;
}) {
  const q = useBillLedger(billId);
  const client = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const data = q.data?.data;
  // A view only Ledger takes nothing from here (CR-4, OR-103): the line shows, the button does not.
  if (!approved || !data?.available || data.readOnly) return null;
  const onInvoice = data.invoice !== null;
  const send = async () => {
    setBusy(true);
    try {
      const { data: result } = await apiRequest<SendToLedgerResult>(`/api/billing-reports/${billId}/ledger`, {
        method: 'POST',
      });
      if (result.sent) toast.success('Sent to Ledger', result.message);
      else toast.error('Not sent', result.message);
      window.setTimeout(() => void client.invalidateQueries({ queryKey: [...key(billId)] }), 1500);
    } catch (error) {
      toast.error(
        'Not sent',
        isApiError(error) ? error.message : 'Ledger did not take the bill. Try again in a minute.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <DisabledReason
      reason={
        !canSend
          ? 'You need the right to approve bills to send one to Ledger.'
          : onInvoice
            ? 'This bill is already on a Ledger invoice.'
            : null
      }
    >
      <Button disabled={!canSend || onInvoice || busy} onClick={() => void send()}>
        <Send className="h-4 w-4" />
        {busy ? 'Sending' : 'Send to Ledger'}
      </Button>
    </DisabledReason>
  );
}
