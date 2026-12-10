'use client';
/**
 * The buttons on an expense (SPEC 6 `/expenses/[id]`): send for approval, take back, delete a draft,
 * approve, send back with a note, void, pay this one back, and void a payment to people. Everything
 * that posts asks first, in plain words with the amount.
 */
import { useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Ban, CheckCircle2, CornerUpLeft, Send, Trash2, Undo2, Wallet } from 'lucide-react';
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
  Textarea,
  toast,
} from '@/components/ui';
import {
  approveExpenseAction,
  deleteExpenseAction,
  rejectExpenseAction,
  submitExpenseAction,
  voidExpenseAction,
  voidReimbursementPaymentAction,
  withdrawExpenseAction,
} from '@/server/actions/expenses';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

type Result = { readonly ok: true } | { readonly ok: false; readonly error: { readonly message: string } };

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

export function SubmitExpenseButton({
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
  const [approverId, setApproverId] = useState<string | undefined>(
    current && approvers.some((row) => row.userId === current)
      ? current
      : approvers.length === 1
        ? approvers[0]!.userId
        : undefined,
  );
  const { pending, run } = useRun();
  return (
    <>
      <Button leadingIcon={<Send aria-hidden />} onClick={() => setOpen(true)} data-testid="expense-send">
        Send for approval
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title={`Send ${label} for approval`}
            description="They get a notification and see it at the top of their Expenses."
          />
          <DialogBody>
            <div className="pb-2">
              {approvers.length === 0 ? (
                <p className="text-sm text-warning-text">
                  Nobody can approve expenses yet. Ask an admin to give someone the approver role.
                </p>
              ) : (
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
              )}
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
                  () => submitExpenseAction({ id, approverId: approverId ?? null }),
                  `${label} sent for approval`,
                  () => setOpen(false),
                )
              }
              data-testid="expense-send-confirm"
            >
              Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function WithdrawExpenseButton({ id, label }: { readonly id: string; readonly label: string }) {
  const { pending, run } = useRun();
  return (
    <Button
      variant="secondary"
      leadingIcon={<Undo2 aria-hidden />}
      loading={pending}
      onClick={() => run(() => withdrawExpenseAction({ id }), `${label} is back with you to change`)}
      data-testid="expense-withdraw"
    >
      Take it back to change
    </Button>
  );
}

export function DeleteExpenseButton({ id, label }: { readonly id: string; readonly label: string }) {
  const [open, setOpen] = useState(false);
  const { pending, run, router } = useRun();
  return (
    <>
      <Button
        variant="ghost"
        leadingIcon={<Trash2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="expense-delete"
      >
        Delete
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${label}?`}
        description="It goes away with its receipts. It never counted for anything."
        confirmLabel="Delete"
        destructive
        loading={pending}
        onConfirm={() =>
          run(
            () => deleteExpenseAction({ id }),
            `${label} deleted`,
            () => router.push(routes.expenses()),
          )
        }
      />
    </>
  );
}

export function ApproveExpenseButton({
  id,
  label,
  amount,
  spentOn,
  kind,
  person,
}: {
  readonly id: string;
  readonly label: string;
  readonly amount: string;
  readonly spentOn: string;
  readonly kind: 'card' | 'reimbursement';
  readonly person: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        leadingIcon={<CheckCircle2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="expense-approve"
      >
        Approve
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Approve ${label} for ${formatCents(amount)}?`}
        description={
          kind === 'card'
            ? `It counts as spent on ${formatIsoDate(spentOn)}, on the company card.`
            : `It counts as spent on ${formatIsoDate(spentOn)}, and ${person ?? 'the person'} is owed ${formatCents(amount)} until they are paid back.`
        }
        confirmLabel="Approve"
        loading={pending}
        onConfirm={() =>
          run(
            () => approveExpenseAction({ id }),
            `${label} approved`,
            () => setOpen(false),
          )
        }
      />
    </>
  );
}

export function RejectExpenseButton({
  id,
  label,
  person,
}: {
  readonly id: string;
  readonly label: string;
  readonly person: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<CornerUpLeft aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="expense-reject"
      >
        Send back
      </Button>
      <NoteDialog
        open={open}
        onOpenChange={setOpen}
        title={`Send ${label} back?`}
        description={`${person ?? 'They'} get your note and can fix it and send it again. Nothing is recorded.`}
        label="What needs to change"
        confirm="Send back"
        pending={pending}
        onSubmit={(note) =>
          run(
            () => rejectExpenseAction({ id, note }),
            `${label} sent back`,
            () => setOpen(false),
          )
        }
      />
    </>
  );
}

export function VoidExpenseButton({ id, label }: { readonly id: string; readonly label: string }) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        variant="ghost"
        leadingIcon={<Ban aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="expense-void"
      >
        Void
      </Button>
      <NoteDialog
        open={open}
        onOpenChange={setOpen}
        title={`Void ${label}?`}
        description="Use this when it was approved by mistake. It stops counting, and a reversing entry is posted on its date. This cannot be undone."
        label="Why"
        confirm="Void it"
        destructive
        pending={pending}
        onSubmit={(reason) =>
          run(
            () => voidExpenseAction({ id, reason }),
            `${label} voided`,
            () => setOpen(false),
          )
        }
      />
    </>
  );
}

export function PayThisBackLink({ id }: { readonly id: string }) {
  const router = useRouter();
  return (
    <Button
      leadingIcon={<Wallet aria-hidden />}
      onClick={() => router.push(`${routes.payExpenses()}?pick=${encodeURIComponent(id)}`)}
      data-testid="expense-pay-back"
    >
      Pay it back
    </Button>
  );
}

export function VoidPayBackButton({ id, label }: { readonly id: string; readonly label: string }) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        leadingIcon={<Undo2 aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="payback-void"
      >
        Void
      </Button>
      <NoteDialog
        open={open}
        onOpenChange={setOpen}
        title={`Void ${label}?`}
        description="Use this when a payment was recorded by mistake. The expenses it paid are owed again, and a reversing entry is posted on its date."
        label="Why"
        confirm="Void payment"
        destructive
        pending={pending}
        onSubmit={(reason) =>
          run(
            () => voidReimbursementPaymentAction({ id, reason }),
            'Payment voided',
            () => setOpen(false),
          )
        }
      />
    </>
  );
}
