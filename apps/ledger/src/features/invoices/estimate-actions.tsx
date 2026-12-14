'use client';
/** The buttons on a sent estimate: turn it into an invoice, or note the customer's answer. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check, FileOutput, X } from 'lucide-react';
import { Button, ConfirmDialog, Field, Textarea, toast } from '@/components/ui';
import {
  collectPricingAction,
  decideEstimateAction,
  turnEstimateIntoInvoiceAction,
} from '@/server/actions/estimates';
import { routes } from '@/lib/routes';
import type { EstimateShownStatus } from '@/lib/calc/estimate-status';

export function EstimateActions({
  pricingPending,
  id,
  number,
  status,
  totalWords,
}: {
  readonly pricingPending?: boolean;
  readonly id: string;
  readonly number: string;
  readonly status: EstimateShownStatus;
  readonly totalWords: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<'invoice' | 'accepted' | 'declined' | null>(null);
  // An accepted estimate is turned down only on purpose: the button says it changes their answer.
  const changing = status === 'accepted';
  const [note, setNote] = useState('');

  const toInvoice = () =>
    startTransition(async () => {
      const result = await turnEstimateIntoInvoiceAction({ id });
      setConfirm(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(`A draft invoice was made from ${number}. Check it, then send it.`);
      router.push(routes.invoice(result.data.invoiceId));
    });

  const decide = (decision: 'accepted' | 'declined') =>
    startTransition(async () => {
      const result = await decideEstimateAction({ id, decision, note: note || null });
      setConfirm(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(decision === 'accepted' ? `${number} marked accepted` : `${number} marked declined`);
      router.refresh();
    });

  const canInvoice = status === 'sent' || status === 'accepted' || status === 'expired';
  return (
    <div className="flex flex-wrap gap-2">
      {pricingPending ? (
        <Button
          variant="secondary"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await collectPricingAction({ id });
              if (!result.ok) return void toast.error(result.error.message);
              const { outcome } = result.data;
              if (outcome === 'delivered') toast.success('CRM quote approval recorded.');
              else if (outcome === 'parked') toast.error('Check the delivery in Portal settings.');
              else if (outcome === 'retry')
                toast.error('Check the accepted amount and customer before retrying.');
              else toast.error('No approval is available to collect.');
              router.refresh();
            })
          }
        >
          Record CRM approval
        </Button>
      ) : null}

      {status === 'sent' || status === 'expired' || status === 'declined' ? (
        <Button
          variant="secondary"
          leadingIcon={<Check aria-hidden />}
          onClick={() => setConfirm('accepted')}
          disabled={pending}
          data-testid="estimate-mark-accepted"
        >
          Mark accepted
        </Button>
      ) : null}
      {status === 'sent' || status === 'expired' ? (
        <Button
          variant="secondary"
          leadingIcon={<X aria-hidden />}
          onClick={() => setConfirm('declined')}
          disabled={pending}
          data-testid="estimate-mark-declined"
        >
          Mark declined
        </Button>
      ) : null}
      {changing ? (
        <Button
          variant="ghost"
          onClick={() => setConfirm('declined')}
          disabled={pending}
          data-testid="estimate-change-declined"
        >
          Change to turned down
        </Button>
      ) : null}
      {canInvoice ? (
        <Button
          leadingIcon={<FileOutput aria-hidden />}
          onClick={() => setConfirm('invoice')}
          loading={pending}
          data-testid="estimate-to-invoice"
        >
          Turn into invoice
        </Button>
      ) : null}
      <ConfirmDialog
        open={confirm === 'invoice'}
        onOpenChange={(open) => setConfirm(open ? 'invoice' : null)}
        title={`Turn ${number} into an invoice for ${totalWords}?`}
        description="Ledger makes a draft invoice with the same customer and lines, dated today. Nothing is sent and nothing is in the books until you send the invoice."
        confirmLabel="Make the invoice"
        loading={pending}
        onConfirm={toInvoice}
      />
      <ConfirmDialog
        open={confirm === 'accepted' || confirm === 'declined'}
        onOpenChange={(open) => setConfirm(open ? confirm : null)}
        title={
          confirm === 'accepted'
            ? `Did the customer say yes to ${number}?`
            : changing
              ? `Change ${number} from accepted to turned down?`
              : `Did the customer turn down ${number}?`
        }
        description={
          changing && confirm === 'declined'
            ? 'The customer accepted this estimate. Change it only if they told you they changed their mind. It can no longer be turned into an invoice until it is accepted again.'
            : 'Use this when they told you by phone or in person. The view link then shows their answer.'
        }
        confirmLabel={
          confirm === 'accepted' ? 'Mark accepted' : changing ? 'Change to turned down' : 'Mark declined'
        }
        destructive={changing && confirm === 'declined'}
        loading={pending}
        onConfirm={() => decide(confirm === 'declined' ? 'declined' : 'accepted')}
      >
        <Field label="Note" hint="Optional, only your team sees it.">
          {({ inputId }) => (
            <Textarea id={inputId} value={note} onChange={(event) => setNote(event.target.value)} />
          )}
        </Field>
      </ConfirmDialog>
    </div>
  );
}
