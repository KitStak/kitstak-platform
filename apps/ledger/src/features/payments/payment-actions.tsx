'use client';
/** Small forms on a payment and around it: apply a credit later, remove an application, pay a credit back, make or void a deposit, void a payment. */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Ban, Undo2, Wallet } from 'lucide-react';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  GridSelect,
  Input,
  IsoDatePicker,
  Textarea,
  toast,
} from '@/components/ui';
import {
  applyPaymentCreditAction,
  makeDepositAction,
  refundCreditAction,
  removeApplicationAction,
  voidDepositAction,
  voidPaymentAction,
} from '@/server/actions/collections';
import type { OpenInvoiceOption } from '@/server/domain/payment-reads';
import { formatIsoDate } from '@/lib/dates';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/lib/ledger-enums';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { ApplyGrid, type ApplyRow } from './apply-grid';
import { rowsFor } from './payment-form';

const ZERO = BigInt(0);

/** Applies what is left of a payment to the customer's open invoices. */
export function ApplyCreditForm({
  paymentId,
  leftCents,
  invoices,
  today,
  notBefore,
}: {
  readonly paymentId: string;
  readonly leftCents: string;
  readonly invoices: readonly OpenInvoiceOption[];
  readonly today: string;
  readonly notBefore: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [rows, setRows] = useState<ApplyRow[]>(() => rowsFor(invoices, BigInt(leftCents)));
  const [date, setDate] = useState(today < notBefore ? notBefore : today);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const applied = useMemo(
    () => rows.reduce((sum, row) => sum + (parseMoney(row.amount || '0') ?? ZERO), ZERO),
    [rows],
  );
  const left = BigInt(leftCents) - applied;
  if (invoices.length === 0)
    return (
      <p className="text-sm text-fg-secondary">
        This customer has nothing open right now. The credit waits here for their next invoice, or you can pay
        it back.
      </p>
    );
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="apply-credit-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (left < ZERO)
          return setErrors({ applications: `That is ${formatCents(-left)} more than the credit.` });
        startTransition(async () => {
          const result = await applyPaymentCreditAction({
            paymentId,
            appliedOn: date,
            applications: rows
              .filter((row) => row.amount.trim() !== '')
              .map((row) => ({ invoiceId: row.invoice.id, amount: row.amount })),
          });
          if (!result.ok) {
            setErrors({ ...(result.error.fields ?? {}), applications: result.error.message });
            return;
          }
          setErrors({});
          toast.success(`Applied ${formatCents(applied)}`);
          router.refresh();
        });
      }}
    >
      <div className="-mx-4 border-y border-border-subtle">
        <ApplyGrid
          rows={rows}
          errors={errors}
          today={today}
          onChange={(index, value) =>
            setRows((current) => current.map((row, at) => (at === index ? { ...row, amount: value } : row)))
          }
        />
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label="Apply on" hint={`On or after ${formatIsoDate(notBefore)}.`}>
          {({ inputId }) => (
            <IsoDatePicker
              id={inputId}
              value={date}
              min={notBefore}
              onChange={(value) => value && setDate(value)}
            />
          )}
        </Field>
        <div className="flex items-center gap-3">
          <span className="text-sm text-fg-secondary tabular-nums">
            {formatCents(applied)} applied, {formatCents(left < ZERO ? ZERO : left)} left
          </span>
          <Button
            type="submit"
            loading={pending}
            disabled={applied <= ZERO}
            data-testid="apply-credit-submit"
          >
            Apply credit
          </Button>
        </div>
      </div>
      {errors.applications ? (
        <p className="text-xs font-medium text-danger-text" role="alert">
          {errors.applications}
        </p>
      ) : null}
    </form>
  );
}

/** Removes one application (a mistake): the invoice is due again and the money is a credit. */
export function RemoveApplicationButton({ id, label }: { readonly id: string; readonly label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        leadingIcon={<Undo2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="remove-application"
      >
        Remove
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remove ${label}?`}
        description="Use this to fix a mistake. The invoice is due again and the money becomes the customer's credit, to apply somewhere else or pay back."
        confirmLabel="Remove it"
        destructive
        loading={pending}
        onConfirm={() =>
          startTransition(async () => {
            const result = await removeApplicationAction({ id });
            setOpen(false);
            if (!result.ok) return void toast.error(result.error.message);
            toast.success('Removed. The invoice is due again.');
            router.refresh();
          })
        }
      />
    </>
  );
}

/** Pays a credit back: what is left of a payment, or of a credit note. */
export function RefundButton({
  from,
  leftCents,
  banks,
  today,
  notBefore,
  label,
}: {
  readonly from: { readonly kind: 'payment' | 'credit_note'; readonly id: string };
  readonly leftCents: string;
  readonly banks: readonly { readonly id: string; readonly label: string }[];
  readonly today: string;
  readonly notBefore: string;
  readonly label: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(centsToInput(leftCents));
  const [date, setDate] = useState(today < notBefore ? notBefore : today);
  const [bank, setBank] = useState<string | undefined>(banks[0]?.id);
  const [method, setMethod] = useState<PaymentMethod>('check');
  const [reference, setReference] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<Wallet aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="refund"
      >
        Pay it back
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" data-testid="refund-dialog">
          <DialogHeader
            title={`Pay back ${label}`}
            description={`Record money you sent back to the customer. Up to ${formatCents(leftCents)} is left. Ledger records it; it does not move money.`}
          />
          <DialogBody>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Amount" required error={errors.amount}>
                {({ inputId, invalid }) => (
                  <Input
                    id={inputId}
                    invalid={invalid}
                    inputMode="decimal"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    className="text-right tabular-nums"
                    data-testid="refund-amount"
                  />
                )}
              </Field>
              <Field label="Date" error={errors.refundedOn}>
                {({ inputId }) => (
                  <IsoDatePicker
                    id={inputId}
                    value={date}
                    min={notBefore}
                    onChange={(value) => value && setDate(value)}
                  />
                )}
              </Field>
              <Field label="Paid from" error={errors.bankAccountId}>
                {({ inputId }) => (
                  <GridSelect
                    id={inputId}
                    value={bank}
                    onValueChange={setBank}
                    options={banks.map((row) => ({ value: row.id, label: row.label }))}
                    aria-label="Paid from"
                  />
                )}
              </Field>
              <Field label="How">
                {({ inputId }) => (
                  <GridSelect
                    id={inputId}
                    value={method}
                    onValueChange={(value) => setMethod(value as PaymentMethod)}
                    options={PAYMENT_METHODS.map((value) => ({ value, label: PAYMENT_METHOD_LABELS[value] }))}
                    aria-label="How"
                  />
                )}
              </Field>
              <Field label="Reference" className="sm:col-span-2">
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                    maxLength={100}
                  />
                )}
              </Field>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              data-testid="refund-confirm"
              onClick={() =>
                startTransition(async () => {
                  const result = await refundCreditAction({
                    fromKind: from.kind,
                    fromId: from.id,
                    amount,
                    refundedOn: date,
                    bankAccountId: bank ?? '',
                    method,
                    reference,
                    memo: null,
                  });
                  if (!result.ok) {
                    setErrors({
                      ...(result.error.fields ?? {}),
                      amount: result.error.fields?.amount ?? result.error.message,
                    });
                    return;
                  }
                  setOpen(false);
                  toast.success(`${result.data.number} recorded`);
                  router.refresh();
                })
              }
            >
              Record refund
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface WaitingPayment {
  readonly id: string;
  readonly number: string | null;
  readonly customerName: string;
  readonly receivedOn: string;
  readonly method: PaymentMethod;
  readonly reference: string | null;
  readonly amountCents: string;
}

/** The Deposits tab form: tick the payments that went to the bank together, as they show on the statement. */
export function DepositForm({
  waiting,
  banks,
  feeAccounts,
  today,
}: {
  readonly waiting: readonly WaitingPayment[];
  readonly banks: readonly { readonly id: string; readonly label: string }[];
  readonly feeAccounts: readonly { readonly id: string; readonly label: string }[];
  readonly today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(waiting.map((row) => row.id)));
  const [date, setDate] = useState(today);
  const [bank, setBank] = useState<string | undefined>(banks[0]?.id);
  const [fee, setFee] = useState('');
  const [feeAccount, setFeeAccount] = useState<string | undefined>(feeAccounts[0]?.id);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const total = waiting
    .filter((row) => picked.has(row.id))
    .reduce((sum, row) => sum + BigInt(row.amountCents), ZERO);
  const feeCents = fee.trim() === '' ? ZERO : (parseMoney(fee) ?? ZERO);
  const toggle = (id: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  if (waiting.length === 0)
    return (
      <p className="text-sm text-fg-secondary">
        Nothing is waiting to go to the bank. When you record a payment you still have in hand, it shows here
        until you take it to the bank.
      </p>
    );
  return (
    <form
      className="flex flex-col gap-4"
      data-testid="deposit-form"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await makeDepositAction({
            paymentIds: [...picked],
            depositedOn: date,
            bankAccountId: bank ?? '',
            fee,
            feeAccountId: feeCents > ZERO ? (feeAccount ?? null) : null,
            memo: null,
          });
          if (!result.ok) {
            setErrors({ ...(result.error.fields ?? {}), form: result.error.message });
            return;
          }
          setErrors({});
          toast.success(`Deposit of ${formatCents(total - feeCents)} recorded`);
          router.refresh();
        });
      }}
    >
      <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
        {waiting.map((row) => (
          <li key={row.id} className="flex items-center gap-3 px-3 py-2">
            <Checkbox
              checked={picked.has(row.id)}
              onCheckedChange={(value) => toggle(row.id, value === true)}
              aria-label={`Include ${row.number ?? 'payment'}`}
            />
            <div className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-fg">
                {row.customerName}{' '}
                <span className="whitespace-nowrap text-fg-muted tabular-nums">{row.number}</span>
              </span>
              <span className="block text-xs text-fg-muted">
                {formatIsoDate(row.receivedOn)} · {PAYMENT_METHOD_LABELS[row.method]}
                {row.reference ? ` ${row.reference}` : ''}
              </span>
            </div>
            <span className="text-sm tabular-nums">{formatCents(row.amountCents)}</span>
          </li>
        ))}
      </ul>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Deposited on" error={errors.depositedOn}>
          {({ inputId }) => (
            <IsoDatePicker id={inputId} value={date} onChange={(value) => value && setDate(value)} />
          )}
        </Field>
        <Field label="Into" error={errors.bankAccountId}>
          {({ inputId }) => (
            <GridSelect
              id={inputId}
              value={bank}
              onValueChange={setBank}
              options={banks.map((row) => ({ value: row.id, label: row.label }))}
              aria-label="Into"
            />
          )}
        </Field>
        <Field label="Fee taken by the bank or card company" hint="Optional." error={errors.fee}>
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              inputMode="decimal"
              value={fee}
              onChange={(event) => setFee(event.target.value)}
              placeholder="0.00"
              className="text-right tabular-nums"
            />
          )}
        </Field>
        {feeCents > ZERO ? (
          <Field label="Fee goes to" error={errors.feeAccountId}>
            {({ inputId }) => (
              <GridSelect
                id={inputId}
                value={feeAccount}
                onValueChange={setFeeAccount}
                options={feeAccounts.map((row) => ({ value: row.id, label: row.label }))}
                aria-label="Fee goes to"
              />
            )}
          </Field>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-secondary">
          {picked.size} {picked.size === 1 ? 'payment' : 'payments'},{' '}
          <strong className="text-fg tabular-nums">{formatCents(total)}</strong>
          {feeCents > ZERO ? (
            <>
              {' '}
              less {formatCents(feeCents)} fee:{' '}
              <strong className="text-fg tabular-nums">{formatCents(total - feeCents)}</strong> into the bank
            </>
          ) : null}
        </p>
        <Button type="submit" loading={pending} disabled={picked.size === 0} data-testid="deposit-submit">
          Record deposit
        </Button>
      </div>
      {errors.form ? (
        <p className="text-xs font-medium text-danger-text" role="alert">
          {errors.form}
        </p>
      ) : null}
    </form>
  );
}

/**
 * Void a payment received or a deposit: a reason, then the money comes back out of the books.
 * A payment's invoices are owed again; a deposit's payments wait to be deposited again.
 */
export function VoidMoneyButton({
  what,
  id,
  label,
  description,
  size = 'md',
}: {
  readonly what: 'payment' | 'deposit';
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly size?: 'md' | 'xs';
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button
        variant={size === 'xs' ? 'ghost' : 'danger-ghost'}
        size={size === 'xs' ? 'xs' : undefined}
        leadingIcon={<Ban aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid={`void-${what}`}
      >
        Void
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" data-testid={`void-${what}-dialog`}>
          <DialogHeader title={`Void ${label}?`} description={description} />
          <DialogBody>
            <Field
              label="Why"
              required
              error={error}
              hint={
                what === 'payment'
                  ? 'For example: Check bounced, or Put on the wrong customer.'
                  : 'For example: Recorded twice, or The bank sent it back.'
              }
            >
              {({ inputId, invalid }) => (
                <Textarea
                  id={inputId}
                  invalid={invalid}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={500}
                  data-testid={`void-${what}-reason`}
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              loading={pending}
              data-testid={`void-${what}-confirm`}
              onClick={() =>
                startTransition(async () => {
                  const result =
                    what === 'payment'
                      ? await voidPaymentAction({ id, reason })
                      : await voidDepositAction({ id, reason });
                  if (!result.ok) {
                    setError(result.error.fields?.reason ?? result.error.message);
                    return;
                  }
                  setOpen(false);
                  setReason('');
                  setError(null);
                  toast.success(
                    what === 'payment'
                      ? `${label} is void. Its invoices are owed again.`
                      : 'Deposit voided. Its payments wait to be deposited again.',
                  );
                  router.refresh();
                })
              }
            >
              Void it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
