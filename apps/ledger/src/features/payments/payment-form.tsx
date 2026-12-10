'use client';
/**
 * Record payment (SPEC 6 `/payments/new`, 4.6.5): who paid, when, how much and how, where the money
 * went, then the apply grid of their open invoices with the suggested split (oldest due first,
 * disputed amounts last). Whatever is not applied stays as the customer's credit to use later. A
 * confirm step says exactly what will happen before anything posts.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles } from 'lucide-react';
import {
  Button,
  Combobox,
  ConfirmDialog,
  Field,
  GridSelect,
  Input,
  IsoDatePicker,
  Textarea,
  toast,
} from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { openInvoicesAction, recordPaymentAction } from '@/server/actions/collections';
import type { OpenInvoiceOption, PaymentFormData } from '@/server/domain/payment-reads';
import { suggestAllocation } from '@/lib/calc/allocation';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@/lib/ledger-enums';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';
import { ApplyGrid, type ApplyRow } from './apply-grid';

type Errors = Readonly<Record<string, string>>;

const ZERO = BigInt(0);

export function rowsFor(invoices: readonly OpenInvoiceOption[], amount: bigint | null): ApplyRow[] {
  const split = suggestAllocation(
    amount ?? ZERO,
    invoices.map((row) => ({
      id: row.id,
      number: row.number,
      dueDate: row.dueDate,
      balanceCents: BigInt(row.balanceCents),
      disputedCents: BigInt(row.disputedCents),
    })),
  );
  return invoices.map((invoice) => {
    const applied = split.applications.find((app) => app.invoiceId === invoice.id)?.amountCents ?? ZERO;
    return { invoice, amount: applied > ZERO ? centsToInput(applied) : '' };
  });
}

export function PaymentForm({
  data,
  initialCustomerId,
  focusInvoiceId,
}: {
  readonly data: PaymentFormData;
  readonly initialCustomerId: string | null;
  readonly focusInvoiceId: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [loading, startLoading] = useTransition();
  const [customerId, setCustomerId] = useState<string | null>(initialCustomerId);
  const [receivedOn, setReceivedOn] = useState<string>(data.today);
  const [method, setMethod] = useState<PaymentMethod>('check');
  const [reference, setReference] = useState('');
  const focus = data.invoices.find((row) => row.id === focusInvoiceId) ?? null;
  const [amount, setAmount] = useState(() =>
    focus ? centsToInput(BigInt(focus.balanceCents) - BigInt(focus.disputedCents)) : '',
  );
  const [depositTo, setDepositTo] = useState<string | undefined>(data.depositAccounts[0]?.id);
  const [memo, setMemo] = useState('');
  const [invoices, setInvoices] = useState<readonly OpenInvoiceOption[]>(data.invoices);
  // The split typed by the person; null while Ledger suggests it from the amount.
  const [typedRows, setTypedRows] = useState<ApplyRow[] | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [confirming, setConfirming] = useState(false);

  const amountCents = parseMoney(amount);
  const rows = useMemo(() => typedRows ?? rowsFor(invoices, amountCents), [typedRows, invoices, amountCents]);
  const applied = useMemo(
    () => rows.reduce((sum, row) => sum + (parseMoney(row.amount || '0') ?? ZERO), ZERO),
    [rows],
  );
  const left = amountCents === null ? null : amountCents - applied;
  const customer = data.customers.find((row) => row.id === customerId) ?? null;

  const pickCustomer = (id: string | null) => {
    setCustomerId(id);
    setTypedRows(null);
    setErrors({});
    if (!id) {
      setInvoices([]);
      return;
    }
    startLoading(async () => {
      const result = await openInvoicesAction({ customerId: id });
      if (!result.ok) return void toast.error(result.error.message);
      setInvoices(result.data);
    });
  };

  const check = (): boolean => {
    const next: Record<string, string> = {};
    if (!customerId) next.customerId = 'Pick who paid.';
    if (amountCents === null || amountCents <= ZERO) next.amount = 'Type the amount received, like 1,250.00.';
    if (left !== null && left < ZERO)
      next.applications = `The split is ${formatCents(-left)} more than the payment. Lower an amount.`;
    rows.forEach((row, index) => {
      const cents = row.amount.trim() === '' ? ZERO : parseMoney(row.amount);
      if (cents === null || cents < ZERO) next[`applications.${index}.amount`] = 'Type an amount.';
      else if (cents > BigInt(row.invoice.balanceCents))
        next[`applications.${index}.amount`] = `At most ${formatCents(row.invoice.balanceCents)}.`;
      if (cents !== null && cents > ZERO && row.invoice.issueDate > receivedOn)
        next[`applications.${index}.amount`] = 'This invoice is dated after the payment.';
    });
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const save = () =>
    startTransition(async () => {
      const result = await recordPaymentAction({
        customerId: customerId!,
        receivedOn,
        method,
        reference,
        amount,
        depositToAccountId: depositTo ?? null,
        memo,
        applications: rows
          .filter((row) => row.amount.trim() !== '')
          .map((row) => ({ invoiceId: row.invoice.id, amount: row.amount })),
      });
      setConfirming(false);
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        toast.error(result.error.message);
        return;
      }
      toast.success(`${result.data.number} recorded`);
      router.push(`/payments/${encodeURIComponent(result.data.number)}`);
    });

  const appliedCount = rows.filter((row) => (parseMoney(row.amount || '0') ?? ZERO) > ZERO).length;
  const summary =
    amountCents && customer
      ? `${formatCents(amountCents)} from ${customer.name}${appliedCount > 0 ? `, applied to ${appliedCount} ${appliedCount === 1 ? 'invoice' : 'invoices'}` : ''}${left && left > ZERO ? `, ${formatCents(left)} kept as their credit` : ''}.`
      : '';

  return (
    <form
      className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]"
      data-testid="payment-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (check()) setConfirming(true);
      }}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <Panel title="Who paid, and how much">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Customer" required error={errors.customerId}>
              {({ inputId, invalid }) => (
                <Combobox
                  id={inputId}
                  invalid={invalid}
                  value={customerId}
                  onValueChange={pickCustomer}
                  placeholder="Pick a customer"
                  searchPlaceholder="Search customers"
                  emptyMessage="No customer by that name."
                  options={data.customers.map((row) => ({
                    value: row.id,
                    label: row.name,
                    description:
                      row.openCount > 0
                        ? `${formatCents(row.openCents)} open on ${row.openCount} ${row.openCount === 1 ? 'invoice' : 'invoices'}`
                        : 'Nothing open',
                    keywords: [row.code],
                  }))}
                  aria-label="Customer"
                />
              )}
            </Field>
            <Field
              label="Amount received"
              required
              error={errors.amount}
              hint="The full amount on the check or transfer."
            >
              {({ inputId, invalid, describedBy }) => (
                <Input
                  id={inputId}
                  invalid={invalid}
                  aria-describedby={describedBy}
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="0.00"
                  className="text-right tabular-nums"
                  data-testid="payment-amount"
                  autoFocus={Boolean(initialCustomerId)}
                />
              )}
            </Field>
            <Field label="Date received" required error={errors.receivedOn}>
              {({ inputId }) => (
                <IsoDatePicker
                  id={inputId}
                  value={receivedOn}
                  onChange={(value) => value && setReceivedOn(value)}
                />
              )}
            </Field>
            <Field label="How they paid">
              {({ inputId }) => (
                <GridSelect
                  id={inputId}
                  value={method}
                  onValueChange={(value) => setMethod(value as PaymentMethod)}
                  options={PAYMENT_METHODS.map((value) => ({ value, label: PAYMENT_METHOD_LABELS[value] }))}
                  aria-label="How they paid"
                />
              )}
            </Field>
            <Field
              label={method === 'check' ? 'Check number' : 'Reference'}
              hint="Optional. It helps when you match the bank later."
            >
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                  maxLength={100}
                />
              )}
            </Field>
            <Field
              label="Where the money went"
              error={errors.depositTo}
              hint="Most checks wait to be deposited together. Pick the bank when it went straight in."
            >
              {({ inputId, describedBy }) => (
                <GridSelect
                  id={inputId}
                  aria-describedby={describedBy}
                  value={depositTo}
                  onValueChange={setDepositTo}
                  options={data.depositAccounts.map((row) => ({ value: row.id, label: row.label }))}
                  aria-label="Where the money went"
                />
              )}
            </Field>
          </div>
        </Panel>

        <Panel
          title="Apply it to invoices"
          action={
            invoices.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                leadingIcon={<Sparkles aria-hidden />}
                onClick={() => setTypedRows(null)}
              >
                Suggest the split
              </Button>
            ) : null
          }
          bodyClassName="p-0"
        >
          {!customerId ? (
            <p className="p-4 text-sm text-fg-secondary">Pick a customer to see what they owe.</p>
          ) : loading ? (
            <p className="p-4 text-sm text-fg-secondary">Loading their open invoices.</p>
          ) : invoices.length === 0 ? (
            <p className="p-4 text-sm text-fg-secondary">
              {customer?.name ?? 'This customer'} has nothing open. The whole payment is kept as their credit,
              to apply when you send the next invoice.
            </p>
          ) : (
            <ApplyGrid
              rows={rows}
              errors={errors}
              onChange={(index, value) =>
                setTypedRows(rows.map((row, at) => (at === index ? { ...row, amount: value } : row)))
              }
            />
          )}
          {errors.applications ? (
            <p className="px-4 pb-3 text-xs font-medium text-danger-text" role="alert">
              {errors.applications}
            </p>
          ) : null}
        </Panel>

        <Panel title="Note">
          <Field label="Note for your team" hint="Optional. Not sent to the customer.">
            {({ inputId, describedBy }) => (
              <Textarea
                id={inputId}
                aria-describedby={describedBy}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                rows={2}
              />
            )}
          </Field>
        </Panel>
      </div>

      <div className="flex flex-col gap-4 xl:sticky xl:top-4 xl:self-start">
        <Panel title="What happens">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
            <dt className="text-fg-secondary">Received</dt>
            <dd className="text-right tabular-nums">
              {amountCents ? formatCents(amountCents) : formatCents(0)}
            </dd>
            <dt className="text-fg-secondary">Applied to invoices</dt>
            <dd className="text-right tabular-nums" data-testid="applied-total">
              {formatCents(applied)}
            </dd>
            <dt className="font-semibold text-fg">Kept as their credit</dt>
            <dd
              className={`text-right font-semibold tabular-nums ${left !== null && left < ZERO ? 'text-danger-text' : ''}`}
              data-testid="unapplied-total"
            >
              {left === null ? formatCents(0) : formatCents(left)}
            </dd>
          </dl>
          <p className="mt-3 text-xs text-fg-muted">
            A credit shows on the customer and in Collections. Apply it to a later invoice, or pay it back.
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <Button type="submit" fullWidth loading={pending} data-testid="record-payment">
              Record payment
            </Button>
            <Button type="button" variant="ghost" fullWidth onClick={() => router.push(routes.payments())}>
              Cancel
            </Button>
          </div>
        </Panel>
      </div>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Record this payment?"
        description={summary}
        confirmLabel="Record payment"
        loading={pending}
        onConfirm={save}
      />
    </form>
  );
}
