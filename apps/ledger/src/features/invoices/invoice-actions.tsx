'use client';
/** The action bar and small forms of a sent invoice or credit note (SPEC 6 `/invoices/[ref]`). */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Ban, Copy, Link2, Mail, MinusCircle } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  GridSelect,
  Input,
  Textarea,
  toast,
} from '@/components/ui';
import {
  applyCreditNoteAction,
  copyLinkAction,
  creditLineAction,
  resendInvoiceAction,
  voidInvoiceAction,
} from '@/server/actions/invoices';
import { centsToInput, formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

export function InvoiceActions({
  id,
  number,
  kind,
  canWrite,
  canResend,
  canVoid,
  sendTo,
  emailed = true,
}: {
  readonly id: string;
  readonly number: string;
  readonly kind: 'invoice' | 'credit_note';
  readonly canWrite: boolean;
  readonly canResend: boolean;
  readonly canVoid: boolean;
  readonly sendTo: string;
  /** False when Ledger never emailed it (marked sent by hand or brought in): the button then says Email it. */
  readonly emailed?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [dialog, setDialog] = useState<'resend' | 'void' | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const word = kind === 'invoice' ? 'invoice' : 'credit note';

  const copyLink = () =>
    startTransition(async () => {
      const result = await copyLinkAction({ id });
      if (!result.ok) return void toast.error(result.error.message);
      try {
        await navigator.clipboard.writeText(result.data.link);
        toast.success('View link copied. It works for 365 days.');
      } catch {
        window.prompt('Copy the view link', result.data.link);
      }
    });

  const resend = () =>
    startTransition(async () => {
      const result = await resendInvoiceAction({ id });
      setDialog(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(`${number} sent again to ${sendTo}`);
      router.refresh();
    });

  const voidIt = () =>
    startTransition(async () => {
      const result = await voidInvoiceAction({ id, reason });
      if (!result.ok) {
        setReasonError(result.error.fields?.reason ?? result.error.message);
        return;
      }
      setDialog(null);
      toast.success(`${number} is void`);
      router.refresh();
    });

  return (
    <div className="flex flex-wrap gap-2" data-testid="invoice-actions">
      <a
        href={`/api/v1/invoices/${id}/pdf?download=1`}
        className="inline-flex h-8 items-center gap-2 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg no-underline hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
        data-testid="download-pdf"
      >
        Download PDF
      </a>
      {canWrite ? (
        <>
          <Button
            variant="secondary"
            leadingIcon={<Link2 aria-hidden />}
            onClick={copyLink}
            loading={pending}
            data-testid="copy-link"
          >
            Copy link
          </Button>
          {canResend ? (
            <Button
              variant="secondary"
              leadingIcon={<Mail aria-hidden />}
              onClick={() => setDialog('resend')}
              disabled={sendTo === ''}
              data-testid="resend"
            >
              {emailed ? 'Resend' : 'Email it'}
            </Button>
          ) : null}
          {kind === 'invoice' ? (
            <Button
              variant="secondary"
              leadingIcon={<Copy aria-hidden />}
              onClick={() => router.push(`${routes.newInvoice()}?copy=${encodeURIComponent(id)}`)}
            >
              Copy as new
            </Button>
          ) : null}
          {canVoid ? (
            <Button
              variant="danger"
              leadingIcon={<Ban aria-hidden />}
              onClick={() => setDialog('void')}
              data-testid="void"
            >
              Void
            </Button>
          ) : null}
        </>
      ) : null}
      <ConfirmDialog
        open={dialog === 'resend'}
        onOpenChange={(open) => setDialog(open ? 'resend' : null)}
        title={emailed ? `Send ${number} again?` : `Email ${number}?`}
        description={`It goes to ${sendTo} with the PDF and a new view link. Older links keep working for another 365 days.`}
        confirmLabel={emailed ? 'Send again' : 'Send it'}
        loading={pending}
        onConfirm={resend}
      />
      <Dialog open={dialog === 'void'} onOpenChange={(open) => setDialog(open ? 'void' : null)}>
        <DialogContent size="sm" data-testid="void-dialog">
          <DialogHeader
            title={`Void ${number}?`}
            description={`The ${word} keeps its number and shows a Void stamp. Ledger posts the reversing entry on its date. This cannot be undone.`}
          />
          <DialogBody>
            <Field label="Why is it void?" required error={reasonError}>
              {({ inputId, invalid }) => (
                <Textarea
                  id={inputId}
                  invalid={invalid}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  data-testid="void-reason"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(null)}>
              Keep it
            </Button>
            <Button variant="danger" onClick={voidIt} loading={pending} data-testid="void-confirm">
              Void {word}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** "Credit a line": makes a draft credit note with this line's quantity, price and tax rate. */
export function CreditLineButton({
  invoiceId,
  lineId,
}: {
  readonly invoiceId: string;
  readonly lineId: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="ghost"
      size="xs"
      leadingIcon={<MinusCircle aria-hidden />}
      loading={pending}
      data-testid="credit-line"
      onClick={() =>
        startTransition(async () => {
          const result = await creditLineAction({ invoiceId, lineId });
          if (!result.ok) return void toast.error(result.error.message);
          toast.success('Draft credit note made. Check it, then issue it.');
          router.push(routes.invoice(result.data.id));
        })
      }
    >
      Credit a line
    </Button>
  );
}

/** Applies an open credit note to one of the customer's open invoices. */
export function ApplyCreditForm({
  creditNoteId,
  balanceCents,
  invoices,
}: {
  readonly creditNoteId: string;
  readonly balanceCents: string;
  readonly invoices: readonly {
    readonly id: string;
    readonly number: string;
    readonly balanceCents: string;
  }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [invoiceId, setInvoiceId] = useState<string | undefined>(invoices[0]?.id);
  const target = invoices.find((row) => row.id === invoiceId);
  const suggested = target
    ? BigInt(target.balanceCents) < BigInt(balanceCents)
      ? target.balanceCents
      : balanceCents
    : balanceCents;
  const [amount, setAmount] = useState(() => centsToInput(suggested));
  const [error, setError] = useState<string | null>(null);
  if (invoices.length === 0)
    return <p className="text-sm text-fg-secondary">This customer has no open invoice to apply it to yet.</p>;
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      data-testid="apply-credit"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invoiceId) return;
        startTransition(async () => {
          const result = await applyCreditNoteAction({ creditNoteId, invoiceId, amount });
          if (!result.ok) return setError(result.error.fields?.amount ?? result.error.message);
          setError(null);
          toast.success(`Applied ${amount} to ${target?.number ?? 'the invoice'}`);
          router.refresh();
        });
      }}
    >
      <Field label="Invoice">
        {({ inputId }) => (
          <GridSelect
            id={inputId}
            value={invoiceId}
            onValueChange={(value) => {
              setInvoiceId(value);
              const next = invoices.find((row) => row.id === value);
              if (next)
                setAmount(
                  centsToInput(
                    BigInt(next.balanceCents) < BigInt(balanceCents) ? next.balanceCents : balanceCents,
                  ),
                );
            }}
            options={invoices.map((row) => ({
              value: row.id,
              label: `${row.number}, ${formatCents(row.balanceCents)} open`,
            }))}
            aria-label="Invoice"
          />
        )}
      </Field>
      <Field label="Amount" error={error}>
        {({ inputId, invalid }) => (
          <Input
            id={inputId}
            invalid={invalid}
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="w-32 text-right tabular-nums"
            data-testid="apply-amount"
          />
        )}
      </Field>
      <Button type="submit" loading={pending} data-testid="apply-submit">
        Apply credit
      </Button>
    </form>
  );
}
