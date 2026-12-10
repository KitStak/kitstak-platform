'use client';
/**
 * Collections on one invoice (SPEC 6 `/invoices/[ref]`, 4.5.7, 4.6): write off, open a dispute on a
 * line and resolve it, a promise to pay, payments applied (remove a mistake), and the reminders
 * switch. Every money step says what it does before it posts.
 */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { routes } from '@/lib/routes';
import { useRouter } from 'next/navigation';
import { CalendarCheck, Eraser, Eye, Flag } from 'lucide-react';
import {
  Badge,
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
  IsoDatePicker,
  Switch,
  Textarea,
  toast,
} from '@/components/ui';
import { Panel } from '@/components/layout/page';
import {
  cancelPromiseAction,
  decideWriteOffAction,
  openDisputeAction,
  previewReminderAction,
  resolveDisputeAction,
  reverseWriteOffAction,
  setInvoiceRemindersAction,
  writeOffAction,
} from '@/server/actions/collections';
import type { InvoiceCollections } from '@/server/domain/payment-reads';
import type { InvoiceReminderPreview } from '@/server/domain/reminders';
import { PromiseDialog } from '@/features/collections/follow-up-actions';
import { RowAction } from '@/features/collections/row-action';
import { RemoveApplicationButton } from '@/features/payments/payment-actions';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';

const STATUS_WORDS = { open: 'Open', resolved_credited: 'Credited', resolved_dropped: 'Dropped' } as const;
const PROMISE_WORDS = { pending: 'Waiting', kept: 'Kept', missed: 'Missed', cancelled: 'Cancelled' } as const;

/** Write off part or all of what is left (4.5.7). Above the limit it waits for an owner or admin. */
export function WriteOffButton({
  invoiceId,
  number,
  balanceCents,
  limitCents,
  canApprove,
  accounts,
  today,
  notBefore,
}: {
  readonly invoiceId: string;
  readonly number: string;
  readonly balanceCents: string;
  readonly limitCents: string;
  readonly canApprove: boolean;
  readonly accounts: readonly { readonly id: string; readonly label: string }[];
  readonly today: string;
  readonly notBefore: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(centsToInput(balanceCents));
  const [date, setDate] = useState(today < notBefore ? notBefore : today);
  const [account, setAccount] = useState<string | undefined>(accounts[0]?.id);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const cents = parseMoney(amount);
  const waits = cents !== null && cents > BigInt(limitCents) && !canApprove;
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<Eraser aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="write-off"
      >
        Write off
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" data-testid="write-off-dialog">
          <DialogHeader
            title={`Write off ${number}?`}
            description={`Use this when you will not collect it. It counts as bad debt, sales tax included. ${formatCents(balanceCents)} is left.`}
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
                    data-testid="write-off-amount"
                  />
                )}
              </Field>
              <Field label="Date" error={errors.date}>
                {({ inputId }) => (
                  <IsoDatePicker
                    id={inputId}
                    value={date}
                    min={notBefore}
                    onChange={(value) => value && setDate(value)}
                  />
                )}
              </Field>
              <Field label="Counts as" className="sm:col-span-2">
                {({ inputId }) => (
                  <GridSelect
                    id={inputId}
                    value={account}
                    onValueChange={setAccount}
                    options={accounts.map((row) => ({ value: row.id, label: row.label }))}
                    aria-label="Counts as"
                  />
                )}
              </Field>
              <Field label="Why" required error={errors.reason} className="sm:col-span-2">
                {({ inputId, invalid }) => (
                  <Textarea
                    id={inputId}
                    invalid={invalid}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    rows={2}
                    data-testid="write-off-reason"
                  />
                )}
              </Field>
            </div>
            {waits ? (
              <p className="mt-3 rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning-text">
                This is above your write off limit of {formatCents(limitCents)}, so it waits for an owner or
                admin to approve it.
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              loading={pending}
              data-testid="write-off-confirm"
              onClick={() =>
                startTransition(async () => {
                  const result = await writeOffAction({
                    invoiceId,
                    amount,
                    date,
                    accountId: account ?? null,
                    reason,
                  });
                  if (!result.ok)
                    return setErrors({
                      ...(result.error.fields ?? {}),
                      amount:
                        result.error.fields?.amount ?? (result.error.fields ? '' : result.error.message),
                    });
                  setOpen(false);
                  toast.success(
                    result.data.waiting ? 'Sent for approval' : `Wrote off ${formatCents(cents ?? 0)}`,
                  );
                  router.refresh();
                })
              }
            >
              {waits ? 'Ask for approval' : 'Write off'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "Open a dispute" on one line (4.6.4): the rest of the invoice stays due. */
export function DisputeLineButton({
  lineId,
  description,
  lineTotalCents,
}: {
  readonly lineId: string;
  readonly description: string;
  readonly lineTotalCents: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(centsToInput(lineTotalCents));
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        leadingIcon={<Flag aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="open-dispute"
      >
        Dispute
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" data-testid="dispute-dialog">
          <DialogHeader
            title="The customer disputes this line"
            description={`${description}. The amount stays on the invoice, but reminders ask only for the rest until you resolve it.`}
          />
          <DialogBody>
            <div className="flex flex-col gap-3">
              <Field
                label="Amount in dispute"
                hint={`At most ${formatCents(lineTotalCents)}, the line with its tax.`}
                error={errors.amount}
              >
                {({ inputId, describedBy, invalid }) => (
                  <Input
                    id={inputId}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    inputMode="decimal"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    className="text-right tabular-nums"
                  />
                )}
              </Field>
              <Field label="What they say" required error={errors.reason}>
                {({ inputId, invalid }) => (
                  <Textarea
                    id={inputId}
                    invalid={invalid}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    rows={3}
                    data-testid="dispute-reason"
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
              data-testid="dispute-save"
              onClick={() =>
                startTransition(async () => {
                  const result = await openDisputeAction({ invoiceLineId: lineId, amount, reason });
                  if (!result.ok)
                    return setErrors({
                      ...(result.error.fields ?? {}),
                      reason:
                        result.error.fields?.reason ?? (result.error.fields ? '' : result.error.message),
                    });
                  setOpen(false);
                  toast.success('Dispute opened. Reminders now ask for the rest.');
                  router.refresh();
                })
              }
            >
              Open dispute
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ResolveDispute({
  id,
  amountCents,
  description,
}: {
  readonly id: string;
  readonly amountCents: string;
  readonly description: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<'credit' | 'drop' | null>(null);
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(centsToInput(amountCents));
  const [error, setError] = useState<string | null>(null);
  const resolve = (outcome: 'credit' | 'drop') =>
    startTransition(async () => {
      const result = await resolveDisputeAction({ id, outcome, amount });
      if (!result.ok) return setError(result.error.fields?.amount ?? result.error.message);
      setOpen(null);
      toast.success(
        outcome === 'credit'
          ? `${result.data.creditNoteNumber} issued and applied`
          : 'Dispute dropped. The amount is due again.',
      );
      router.refresh();
    });
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="xs" onClick={() => setOpen('credit')} data-testid="resolve-credit">
        Credit it
      </Button>
      <Button size="xs" variant="secondary" onClick={() => setOpen('drop')} data-testid="resolve-drop">
        Drop it
      </Button>
      <Dialog open={open === 'credit'} onOpenChange={(value) => setOpen(value ? 'credit' : null)}>
        <DialogContent size="sm">
          <DialogHeader
            title="Settle with a credit note"
            description={`Ledger issues a credit note for the agreed amount on ${description} and applies it to this invoice, in one step.`}
          />
          <DialogBody>
            <Field label="Agreed credit" error={error} hint={`At most ${formatCents(amountCents)}.`}>
              {({ inputId, describedBy, invalid }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  className="text-right tabular-nums"
                  data-testid="resolve-amount"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(null)}>
              Cancel
            </Button>
            <Button loading={pending} onClick={() => resolve('credit')} data-testid="resolve-credit-confirm">
              Issue credit note
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={open === 'drop'}
        onOpenChange={(value) => setOpen(value ? 'drop' : null)}
        title="Drop this dispute?"
        description="The customer agreed to pay it after all. The amount is due again and reminders ask for it."
        confirmLabel="Drop dispute"
        loading={pending}
        onConfirm={() => resolve('drop')}
      />
    </div>
  );
}

/** "Preview the reminder": the email this invoice's next reminder would be, with today's numbers. Amounts in dispute are left out. */
function ReminderPreviewButton({
  invoiceId,
  number,
}: {
  readonly invoiceId: string;
  readonly number: string;
}) {
  const [open, setOpen] = useState(false);
  const [loading, startLoading] = useTransition();
  const [preview, setPreview] = useState<InvoiceReminderPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const show = () => {
    setOpen(true);
    setError(null);
    startLoading(async () => {
      const result = await previewReminderAction({ invoiceId });
      if (!result.ok) return setError(result.error.message);
      setPreview(result.data);
    });
  };
  const disputed = preview ? BigInt(preview.disputedCents) : BigInt(0);
  return (
    <>
      <Button
        size="xs"
        variant="ghost"
        leadingIcon={<Eye aria-hidden />}
        onClick={show}
        data-testid="reminder-preview-open"
      >
        Preview the reminder
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" data-testid="invoice-reminder-preview">
          <DialogHeader
            title={`The reminder for ${number}`}
            description="What the customer gets if a reminder goes out today. Nothing is sent from here."
          />
          <DialogBody>
            {error ? (
              <p className="text-sm font-medium text-danger-text" role="alert">
                {error}
              </p>
            ) : !preview || loading ? (
              <p className="text-sm text-fg-secondary">Getting today&apos;s numbers.</p>
            ) : (
              <div className="flex flex-col gap-3">
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-fg-secondary">To</dt>
                  <dd className="min-w-0 break-words">
                    {preview.to.length > 0 ? preview.to.join(', ') : 'No invoice email on this customer yet'}
                  </dd>
                  <dt className="text-fg-secondary">Subject</dt>
                  <dd className="min-w-0 font-medium break-words">{preview.subject}</dd>
                  <dt className="text-fg-secondary">Asks for</dt>
                  <dd className="font-semibold tabular-nums" data-testid="reminder-ask">
                    {formatCents(preview.askCents)}
                  </dd>
                </dl>
                {disputed > BigInt(0) ? (
                  <p
                    className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning-text"
                    data-testid="reminder-dispute-note"
                  >
                    {formatCents(disputed)} is in dispute, so the reminder leaves it out and asks only for the
                    rest of the {formatCents(preview.balanceCents)} left.
                  </p>
                ) : null}
                <pre
                  className="max-h-72 overflow-auto rounded-lg border border-border-subtle bg-sunken p-3 font-sans text-sm whitespace-pre-wrap text-fg-secondary"
                  data-testid="reminder-text"
                >
                  {preview.text}
                </pre>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface InvoiceCollectionsProps {
  readonly invoiceId: string;
  readonly customerId: string;
  readonly number: string;
  readonly open: boolean;
  readonly balanceCents: string;
  readonly daysPastDue: number;
  readonly data: InvoiceCollections;
  readonly today: string;
  readonly canRecord: boolean;
  readonly canManage: boolean;
  readonly canApprove: boolean;
  readonly billingEmails: readonly string[];
  readonly customerName: string;
}

/** The collections panels on an invoice. */
export function InvoiceCollectionsPanels(props: InvoiceCollectionsProps) {
  const { data } = props;
  const router = useRouter();
  const [promise, setPromise] = useState(false);
  const [toggling, startToggle] = useTransition();
  const disputed = BigInt(data.disputedCents);
  const undisputed = BigInt(props.balanceCents) - disputed;
  return (
    <>
      {props.open ? (
        <Panel
          title="Getting paid"
          action={
            props.canManage ? (
              <Button
                size="xs"
                variant="ghost"
                leadingIcon={<CalendarCheck aria-hidden />}
                onClick={() => setPromise(true)}
                data-testid="invoice-promise"
              >
                Promise to pay
              </Button>
            ) : null
          }
        >
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm" data-testid="getting-paid">
            <dt className="text-fg-secondary">Left to pay</dt>
            <dd className="text-right tabular-nums">{formatCents(props.balanceCents)}</dd>
            {disputed > BigInt(0) ? (
              <>
                <dt className="text-fg-secondary">In dispute</dt>
                <dd className="text-right text-warning-text tabular-nums">{formatCents(disputed)}</dd>
                <dt className="font-medium text-fg">Reminders ask for</dt>
                <dd className="text-right font-medium tabular-nums">
                  {formatCents(undisputed > BigInt(0) ? undisputed : BigInt(0))}
                </dd>
              </>
            ) : null}
          </dl>
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-border-subtle pt-3">
            <Switch
              label="Payment reminders"
              description={
                !data.customerRemindersOn
                  ? `Off for ${props.customerName}, so none go out for this invoice. Turn them on for the customer first.`
                  : !data.remindersOn
                    ? 'Off for this invoice, so none go out.'
                    : data.remindersSent > 0
                      ? `On. ${data.remindersSent} sent so far.`
                      : 'On. None sent yet.'
              }
              checked={data.customerRemindersOn && data.remindersOn}
              disabled={!props.canManage || toggling || !data.customerRemindersOn}
              onCheckedChange={(on) =>
                startToggle(async () => {
                  const result = await setInvoiceRemindersAction({ invoiceId: props.invoiceId, on });
                  if (!result.ok) return void toast.error(result.error.message);
                  toast.success(on ? 'Reminders on for this invoice' : 'Reminders off for this invoice');
                  router.refresh();
                })
              }
              data-testid="invoice-reminders"
            />
            {!data.customerRemindersOn && props.canManage ? (
              <Link
                href={routes.customer(props.customerId)}
                className="shrink-0 text-sm text-fg-link underline"
                data-testid="invoice-reminders-customer"
              >
                Open {props.customerName}
              </Link>
            ) : null}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            {props.canRecord ? (
              <Link
                href={`/payments/new?customer=${props.customerId}&invoice=${props.invoiceId}`}
                className="inline-flex text-sm text-fg-link underline"
                data-testid="record-payment-link"
              >
                Record a payment for {props.number}
              </Link>
            ) : (
              <span />
            )}
            <ReminderPreviewButton invoiceId={props.invoiceId} number={props.number} />
          </div>
        </Panel>
      ) : null}

      {data.payments.length > 0 ? (
        <Panel title="Payments">
          <ul className="flex flex-col gap-2 text-sm" data-testid="invoice-payments">
            {data.payments.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3">
                <Link
                  href={`/payments/${encodeURIComponent(row.paymentNumber ?? row.paymentId)}`}
                  className="underline tabular-nums"
                >
                  {row.paymentNumber}
                </Link>
                <span className="flex items-center gap-2 tabular-nums">
                  {formatCents(row.amountCents)} on {formatIsoDate(row.appliedOn)}
                  {props.canRecord && !row.monthClosed ? (
                    <RemoveApplicationButton
                      id={row.id}
                      label={`${formatCents(row.amountCents)} from ${row.paymentNumber}`}
                    />
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {data.disputes.length > 0 ? (
        <Panel title="Disputes">
          <ul className="flex flex-col gap-3" data-testid="invoice-disputes">
            {data.disputes.map((row) => (
              <li key={row.id} className="flex flex-col gap-1.5 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{row.lineDescription}</span>
                  <Badge tone={row.status === 'open' ? 'warning' : 'neutral'}>
                    {STATUS_WORDS[row.status]}
                  </Badge>
                </div>
                <span className="text-xs text-fg-secondary">
                  {formatCents(row.amountCents)} since {formatIsoDate(row.openedOn)}: {row.reason}
                  {row.creditNoteNumber ? ` · ${row.creditNoteNumber}` : ''}
                </span>
                {row.status === 'open' && props.canManage ? (
                  <ResolveDispute
                    id={row.id}
                    amountCents={row.amountCents}
                    description={row.lineDescription}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {data.writeOffs.length > 0 ? (
        <Panel title="Write offs">
          <ul className="flex flex-col gap-3" data-testid="invoice-write-offs">
            {data.writeOffs.map((row) => (
              <li key={row.id} className="flex flex-col gap-1.5 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="tabular-nums">
                    {formatCents(row.amountCents)} on {formatIsoDate(row.date)}
                  </span>
                  <Badge
                    tone={
                      row.status === 'waiting_approval'
                        ? 'warning'
                        : row.status === 'posted'
                          ? 'info'
                          : 'neutral'
                    }
                  >
                    {row.status === 'waiting_approval'
                      ? 'Waiting for approval'
                      : row.status === 'posted'
                        ? 'Written off'
                        : 'Undone'}
                  </Badge>
                </div>
                <span className="text-xs text-fg-secondary">
                  {row.reason} · {row.accountName}
                </span>
                {props.canApprove && row.status === 'waiting_approval' ? (
                  <div className="flex gap-2">
                    <RowAction
                      label="Approve"
                      confirm="Approve this write off?"
                      description={`${formatCents(row.amountCents)} counts as bad debt and comes off the invoice.`}
                      run={() => decideWriteOffAction({ id: row.id, approve: true })}
                      testId="approve-write-off"
                    />
                    <RowAction
                      label="Turn down"
                      confirm="Turn down this write off?"
                      description="Nothing is written off. The invoice stays due."
                      run={() => decideWriteOffAction({ id: row.id, approve: false })}
                      destructive
                    />
                  </div>
                ) : null}
                {props.canApprove && row.status === 'posted' && !row.monthClosed ? (
                  <RowAction
                    label="Undo"
                    confirm="Undo this write off?"
                    description="The amount is due again. Ledger posts the reversing entry on the write off date."
                    run={() => reverseWriteOffAction({ id: row.id })}
                    destructive
                    testId="undo-write-off"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {data.promises.length > 0 ? (
        <Panel title="Promises to pay">
          <ul className="flex flex-col gap-2 text-sm" data-testid="invoice-promises">
            {data.promises.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-2">
                <span>
                  By {formatIsoDate(row.promisedDate)}
                  {row.amountCents ? `, ${formatCents(row.amountCents)}` : ', all of it'}
                  {row.note ? <span className="block text-xs text-fg-muted">{row.note}</span> : null}
                </span>
                <span className="flex items-center gap-2">
                  <Badge
                    tone={
                      row.status === 'missed'
                        ? 'danger'
                        : row.status === 'kept'
                          ? 'success'
                          : row.status === 'pending'
                            ? 'info'
                            : 'neutral'
                    }
                  >
                    {PROMISE_WORDS[row.status]}
                  </Badge>
                  {row.status === 'pending' && props.canManage ? (
                    <RowAction
                      label="Cancel"
                      confirm="Cancel this promise?"
                      description="Reminders start again for its invoices."
                      run={() => cancelPromiseAction({ id: row.id })}
                      destructive
                    />
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {promise ? (
        <PromiseDialog
          open={promise}
          onOpenChange={setPromise}
          today={props.today}
          preselected={[props.invoiceId]}
          customer={{
            customerId: props.customerId,
            name: props.customerName,
            billingEmails: props.billingEmails,
            invoices: [
              {
                id: props.invoiceId,
                number: props.number,
                balanceCents: props.balanceCents,
                daysPastDue: props.daysPastDue,
              },
            ],
          }}
        />
      ) : null}
    </>
  );
}
