'use client';
/**
 * The buttons on a bill (SPEC 6 `/bills/[ref]`): approve, send back, send for approval, schedule,
 * record a payment, apply a vendor credit, void, delete a draft, check the receipt match again, and
 * undo a payment or a credit. Everything that posts asks first, in plain words with the amount.
 */
import { useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  Ban,
  CalendarClock,
  CheckCircle2,
  CornerUpLeft,
  RefreshCw,
  Send,
  Trash2,
  Undo2,
  Wallet,
} from 'lucide-react';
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
  IsoDatePicker,
  Textarea,
  toast,
} from '@/components/ui';
import {
  applyVendorCreditAction,
  approveBillAction,
  deleteBillAction,
  recheckBillAction,
  recordBillPaymentAction,
  removeVendorCreditAction,
  requestApprovalAction,
  scheduleBillAction,
  sendBackBillAction,
  voidBillAction,
  voidBillPaymentAction,
} from '@/server/actions/bills';
import type { BillActionData } from '@/server/domain/payables-reads';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

type Result =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: { readonly message: string; readonly fields?: Readonly<Record<string, string>> };
    };

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (work: () => Promise<Result>, done: string, after?: () => void) =>
    start(async () => {
      const result = await work();
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      toast.success(done);
      after?.();
      router.refresh();
    });
  return { pending, run, router };
}

const METHODS = [
  { value: 'check', label: 'Check' },
  { value: 'ach', label: 'ACH' },
  { value: 'wire', label: 'Wire' },
  { value: 'card', label: 'Card' },
  { value: 'cash', label: 'Cash' },
] as const;

export function ApproveButton({
  id,
  label,
  amount,
  billDate,
  kind,
}: {
  readonly id: string;
  readonly label: string;
  readonly amount: string;
  readonly billDate: string;
  readonly kind: 'bill' | 'vendor_credit';
}) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        leadingIcon={<CheckCircle2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-approve"
      >
        Approve
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Approve ${label}?`}
        description={
          kind === 'bill'
            ? `${formatCents(amount)} counts as money you owe from ${formatIsoDate(billDate)}. It moves to Bills to pay.`
            : `${formatCents(amount)} comes off what you owe this vendor, from ${formatIsoDate(billDate)}. Apply it to their bills next.`
        }
        confirmLabel="Approve"
        loading={pending}
        onConfirm={() =>
          run(
            () => approveBillAction({ id }),
            `${label} approved`,
            () => setOpen(false),
          )
        }
      />
    </>
  );
}

function NoteDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  confirm,
  destructive,
  pending,
  onSubmit,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly label: string;
  readonly confirm: string;
  readonly destructive?: boolean;
  readonly pending: boolean;
  readonly onSubmit: (note: string) => void;
  readonly children?: ReactNode;
}) {
  const [note, setNote] = useState('');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader title={title} description={description} />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (note.trim()) onSubmit(note.trim());
          }}
        >
          <DialogBody>
            <div className="flex flex-col gap-3 pb-2">
              {children}
              <Field label={label} required>
                {({ inputId }) => (
                  <Textarea
                    id={inputId}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    rows={3}
                    autoFocus
                    maxLength={1000}
                    data-testid="note-input"
                  />
                )}
              </Field>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant={destructive ? 'danger' : 'primary'}
              loading={pending}
              disabled={!note.trim()}
              data-testid="note-submit"
            >
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SendBackButton({
  id,
  label,
  enteredBy,
}: {
  readonly id: string;
  readonly label: string;
  readonly enteredBy: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<CornerUpLeft aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-send-back"
      >
        Send back
      </Button>
      <NoteDialog
        open={open}
        onOpenChange={setOpen}
        title={`Send ${label} back?`}
        description={`${enteredBy ?? 'Whoever entered it'} gets your note and can fix it. Nothing is posted.`}
        label="What needs to change"
        confirm="Send back"
        pending={pending}
        onSubmit={(note) =>
          run(
            () => sendBackBillAction({ id, note }),
            `${label} sent back`,
            () => setOpen(false),
          )
        }
      />
    </>
  );
}

export function RequestApprovalButton({
  id,
  label,
  approvers,
  current,
}: {
  readonly id: string;
  readonly label: string;
  readonly approvers: readonly { readonly userId: string; readonly name: string }[];
  readonly current: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [approverId, setApproverId] = useState<string | undefined>(current ?? approvers[0]?.userId);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        leadingIcon={<Send aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-request-approval"
      >
        Send for approval
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title={`Send ${label} for approval`}
            description="They get a notification and see it at the top of their Bills."
          />
          <DialogBody>
            <div className="pb-2">
              <Field label="Who approves it" required>
                {({ inputId }) => (
                  <GridSelect
                    id={inputId}
                    value={approverId}
                    onValueChange={setApproverId}
                    options={approvers.map((row) => ({ value: row.userId, label: row.name }))}
                    placeholder="Pick an approver"
                    aria-label="Who approves it"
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
              disabled={!approverId}
              onClick={() =>
                run(
                  () => requestApprovalAction({ id, approverId: approverId ?? null }),
                  `${label} sent for approval`,
                  () => setOpen(false),
                )
              }
            >
              Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ScheduleButton({
  id,
  label,
  payOn,
  today,
  dueDate,
}: {
  readonly id: string;
  readonly label: string;
  readonly payOn: string | null;
  readonly today: string;
  readonly dueDate: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState<string | null>(payOn ?? (dueDate && dueDate > today ? dueDate : today));
  const { pending, run } = useRun();
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<CalendarClock aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-schedule"
      >
        {payOn ? 'Change pay date' : 'Schedule'}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title={`When will you pay ${label}?`}
            description="It shows on Pay bills on that day. Ledger records the payment when you make it; it does not move money."
          />
          <DialogBody>
            <div className="pb-2">
              <Field label="Pay on" required hint={dueDate ? `Due ${formatIsoDate(dueDate)}.` : undefined}>
                {({ inputId, describedBy }) => (
                  <IsoDatePicker
                    id={inputId}
                    aria-describedby={describedBy}
                    value={date}
                    onChange={setDate}
                  />
                )}
              </Field>
            </div>
          </DialogBody>
          <DialogFooter>
            {payOn ? (
              <Button
                variant="ghost"
                loading={pending}
                onClick={() =>
                  run(
                    () => scheduleBillAction({ id, payOn: null }),
                    'Pay date cleared',
                    () => setOpen(false),
                  )
                }
              >
                Clear the date
              </Button>
            ) : null}
            <Button
              loading={pending}
              disabled={!date}
              onClick={() =>
                run(
                  () => scheduleBillAction({ id, payOn: date }),
                  `${label} scheduled`,
                  () => setOpen(false),
                )
              }
              data-testid="bill-schedule-save"
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RecordBillPaymentButton({
  bill,
  accounts,
  today,
}: {
  readonly bill: {
    readonly id: string;
    readonly label: string;
    readonly vendorId: string;
    readonly vendorName: string;
    readonly balanceCents: string;
    readonly billDate: string;
  };
  readonly accounts: BillActionData['accounts'];
  readonly today: string;
}) {
  const [open, setOpen] = useState(false);
  const [accountId, setAccountId] = useState<string | undefined>(
    accounts.find((row) => row.kind === 'bank')?.id ?? accounts[0]?.id,
  );
  const [method, setMethod] = useState<string>('check');
  const [paidOn, setPaidOn] = useState<string | null>(today < bill.billDate ? bill.billDate : today);
  const [amount, setAmount] = useState(centsToInput(bill.balanceCents));
  const [reference, setReference] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const router = useRouter();
  const [pending, start] = useTransition();
  const account = accounts.find((row) => row.id === accountId);
  return (
    <>
      <Button
        leadingIcon={<Wallet aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-record-payment"
      >
        Record payment
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md">
          <DialogHeader
            title={`Record a payment to ${bill.vendorName}`}
            description={`For ${bill.label}, ${formatCents(bill.balanceCents)} left to pay. Ledger records it; it does not move money.`}
          />
          <form
            onSubmit={(event) => {
              event.preventDefault();
              start(async () => {
                const result = await recordBillPaymentAction({
                  vendorId: bill.vendorId,
                  paidOn: paidOn ?? today,
                  accountId: accountId ?? '',
                  method: method as 'check',
                  reference,
                  memo: null,
                  applications: [{ billId: bill.id, amount }],
                });
                if (!result.ok) {
                  setErrors({ ...(result.error.fields ?? {}), form: result.error.message });
                  return;
                }
                toast.success(`${result.data.number} recorded`);
                setOpen(false);
                router.refresh();
              });
            }}
          >
            <DialogBody>
              <div className="grid gap-4 pb-2 sm:grid-cols-2">
                <Field
                  label="Paid from"
                  required
                  error={errors.accountId}
                  hint={
                    account
                      ? `Ledger balance ${formatCents(account.balanceCents)}.`
                      : 'Add a bank account in Settings, Chart of accounts.'
                  }
                >
                  {({ inputId, describedBy }) => (
                    <GridSelect
                      id={inputId}
                      aria-describedby={describedBy}
                      value={accountId}
                      onValueChange={setAccountId}
                      options={accounts.map((row) => ({ value: row.id, label: row.label }))}
                      aria-label="Paid from"
                    />
                  )}
                </Field>
                <Field label="Amount" required error={errors.amount ?? errors['applications.0.amount']}>
                  {({ inputId, invalid }) => (
                    <Input
                      id={inputId}
                      invalid={invalid}
                      inputMode="decimal"
                      value={amount}
                      onChange={(event) => setAmount(event.target.value)}
                      className="text-right tabular-nums"
                      data-testid="bill-payment-amount"
                    />
                  )}
                </Field>
                <Field label="Date paid" required>
                  {({ inputId }) => (
                    <IsoDatePicker id={inputId} value={paidOn} min={bill.billDate} onChange={setPaidOn} />
                  )}
                </Field>
                <Field label="How you paid">
                  {({ inputId }) => (
                    <GridSelect
                      id={inputId}
                      value={method}
                      onValueChange={setMethod}
                      options={METHODS.map((row) => ({ value: row.value, label: row.label }))}
                      aria-label="How you paid"
                    />
                  )}
                </Field>
                <Field
                  label={method === 'check' ? 'Check number' : 'Reference'}
                  hint="Optional. It helps when you match the bank later."
                  className="sm:col-span-2"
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
              </div>
              {errors.form ? (
                <p role="alert" className="pb-2 text-sm font-medium text-danger-text">
                  {errors.form}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} data-testid="bill-payment-save">
                Record payment
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ApplyCreditForm({
  creditId,
  partners,
  mode,
  leftCents,
}: {
  readonly creditId: string | null;
  readonly partners: BillActionData['partners'];
  readonly mode: 'credit' | 'bill';
  readonly leftCents: string;
}) {
  const [partnerId, setPartnerId] = useState<string | undefined>(partners[0]?.id);
  const partner = partners.find((row) => row.id === partnerId);
  const max = partner
    ? BigInt(partner.balanceCents) < BigInt(leftCents)
      ? partner.balanceCents
      : leftCents
    : leftCents;
  const [amount, setAmount] = useState(centsToInput(max));
  const { pending, run } = useRun();
  if (partners.length === 0)
    return (
      <p className="text-sm text-fg-secondary">
        {mode === 'credit'
          ? 'This vendor has no open bill to apply it to yet. It waits here.'
          : 'This vendor has no credit to use.'}
      </p>
    );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!partnerId) return;
        run(
          () =>
            applyVendorCreditAction(
              mode === 'credit'
                ? { creditId: creditId!, billId: partnerId, amount }
                : { creditId: partnerId, billId: creditId!, amount },
            ),
          'Credit applied',
        );
      }}
      data-testid="apply-vendor-credit"
    >
      <Field label={mode === 'credit' ? 'Apply to' : 'Use the credit'}>
        {({ inputId }) => (
          <GridSelect
            id={inputId}
            value={partnerId}
            onValueChange={(value) => {
              setPartnerId(value);
              const next = partners.find((row) => row.id === value);
              if (next)
                setAmount(
                  centsToInput(BigInt(next.balanceCents) < BigInt(leftCents) ? next.balanceCents : leftCents),
                );
            }}
            options={partners.map((row) => ({
              value: row.id,
              label: `${row.number ?? 'Draft'}${row.vendorRef ? ` (${row.vendorRef})` : ''}, ${formatCents(row.balanceCents)} left`,
            }))}
            aria-label={mode === 'credit' ? 'Apply to' : 'Use the credit'}
          />
        )}
      </Field>
      <div className="flex items-end gap-2">
        <Field label="Amount" className="flex-1">
          {({ inputId }) => (
            <Input
              id={inputId}
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className="text-right tabular-nums"
            />
          )}
        </Field>
        <Button type="submit" loading={pending}>
          Apply
        </Button>
      </div>
    </form>
  );
}

export function VoidBillButton({ id, label }: { readonly id: string; readonly label: string }) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        variant="ghost"
        leadingIcon={<Ban aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-void"
      >
        Void
      </Button>
      <NoteDialog
        open={open}
        onOpenChange={setOpen}
        title={`Void ${label}?`}
        description="It stops counting as money you owe. A reversing entry is posted on its date. This cannot be undone."
        label="Why"
        confirm="Void it"
        destructive
        pending={pending}
        onSubmit={(reason) =>
          run(
            () => voidBillAction({ id, reason }),
            `${label} voided`,
            () => setOpen(false),
          )
        }
      />
    </>
  );
}

export function DeleteDraftButton({ id, label }: { readonly id: string; readonly label: string }) {
  const [open, setOpen] = useState(false);
  const { pending, run, router } = useRun();
  return (
    <>
      <Button
        variant="ghost"
        leadingIcon={<Trash2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-delete"
      >
        Delete draft
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${label}?`}
        description="The draft goes away. It never counted as money you owe."
        confirmLabel="Delete"
        destructive
        loading={pending}
        onConfirm={() =>
          run(
            () => deleteBillAction({ id }),
            `${label} deleted`,
            () => router.push(routes.bills()),
          )
        }
      />
    </>
  );
}

export function RecheckButton({ id }: { readonly id: string }) {
  const { pending, run } = useRun();
  return (
    <Button
      variant="ghost"
      size="sm"
      leadingIcon={<RefreshCw aria-hidden />}
      loading={pending}
      onClick={() => run(() => recheckBillAction({ id }), 'Checked again')}
    >
      Check again
    </Button>
  );
}

export function UndoApplicationButton({
  applicationId,
  paymentId,
  kind,
  label,
}: {
  readonly applicationId: string;
  readonly paymentId: string;
  readonly kind: 'payment' | 'credit';
  readonly label: string;
}) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  if (kind === 'credit') {
    return (
      <>
        <Button variant="ghost" size="xs" leadingIcon={<Undo2 aria-hidden />} onClick={() => setOpen(true)}>
          Remove
        </Button>
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title="Take this credit off?"
          description={`${label}. The bill is owed again and the credit can be used elsewhere.`}
          confirmLabel="Remove"
          loading={pending}
          onConfirm={() =>
            run(
              () => removeVendorCreditAction({ applicationId }),
              'Credit removed',
              () => setOpen(false),
            )
          }
        />
      </>
    );
  }
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        leadingIcon={<Undo2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="bill-payment-void"
      >
        Void payment
      </Button>
      <NoteDialog
        open={open}
        onOpenChange={setOpen}
        title={`Void ${label}?`}
        description="Use this when a payment was recorded by mistake. The bills it paid are owed again, and a reversing entry is posted on its date."
        label="Why"
        confirm="Void payment"
        destructive
        pending={pending}
        onSubmit={(reason) =>
          run(
            () => voidBillPaymentAction({ id: paymentId, reason }),
            'Payment voided',
            () => setOpen(false),
          )
        }
      />
    </>
  );
}
