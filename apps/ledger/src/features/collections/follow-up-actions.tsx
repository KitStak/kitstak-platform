'use client';
/**
 * The follow up actions on a customer (SPEC 6 `/collections`, `/customers/[id]`): send a reminder
 * now, add a promise to pay, write a call note, email the statement. Each says what it will do first.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarCheck, FileText, ListPlus, Mail, MessageSquarePlus, MoreHorizontal } from 'lucide-react';
import { useProjectsChoices } from '@/features/projects/projects-choices';
import { ProjectsTaskDialog } from '@/features/projects/projects-task-dialog';
import { makeFollowUpTaskAction } from '@/server/actions/integrations';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  IconButton,
  Input,
  IsoDatePicker,
  Textarea,
  toast,
} from '@/components/ui';
import {
  addCollectionNoteAction,
  emailStatementAction,
  makePromiseAction,
  sendReminderNowAction,
} from '@/server/actions/collections';
import { addDays, formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';

export interface FollowUpInvoice {
  readonly id: string;
  readonly number: string | null;
  readonly balanceCents: string;
  readonly daysPastDue: number;
}

export interface FollowUpCustomer {
  readonly customerId: string;
  readonly name: string;
  readonly billingEmails: readonly string[];
  readonly invoices: readonly FollowUpInvoice[];
}

type Open = 'reminder' | 'promise' | 'note' | 'statement' | 'task' | null;

export function FollowUpActions({
  customer,
  today,
  compact = false,
  asOf,
}: {
  readonly customer: FollowUpCustomer;
  readonly today: string;
  readonly compact?: boolean;
  readonly asOf?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [pending, startTransition] = useTransition();
  const late = customer.invoices.filter(
    (row) => row.daysPastDue >= -3 && BigInt(row.balanceCents) > BigInt(0),
  );
  const noEmail = customer.billingEmails.length === 0;
  const projects = useProjectsChoices();
  // The task is about the oldest open invoice (most days past due first).
  const taskInvoice =
    [...customer.invoices].filter((row) => row.number).sort((a, b) => b.daysPastDue - a.daysPastDue)[0] ??
    null;

  const run = (work: () => Promise<{ ok: boolean; message?: string }>) =>
    startTransition(async () => {
      const result = await work();
      if (result.ok) {
        setOpen(null);
        router.refresh();
      }
    });

  const remind = () =>
    run(async () => {
      const result = await sendReminderNowAction({ customerId: customer.customerId });
      if (!result.ok) {
        toast.error(result.error.message);
        return { ok: false };
      }
      toast.success(
        `Reminder sent to ${customer.billingEmails.join(', ')} for ${result.data.invoices} ${result.data.invoices === 1 ? 'invoice' : 'invoices'}`,
      );
      return { ok: true };
    });

  const statement = () =>
    run(async () => {
      const result = await emailStatementAction({ customerId: customer.customerId, asOf: asOf ?? null });
      if (!result.ok) {
        toast.error(result.error.message);
        return { ok: false };
      }
      toast.success(
        result.data.status === 'queued'
          ? `Statement kept on this server for ${result.data.to.join(', ')} (no mail service set up here)`
          : `Statement sent to ${result.data.to.join(', ')}`,
      );
      return { ok: true };
    });

  const statementHref = `/api/v1/customers/${customer.customerId}/statement${asOf ? `?asOf=${asOf}` : ''}`;

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="follow-up-actions">
      {compact ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label={`Follow up with ${customer.name}`}
              icon={<MoreHorizontal aria-hidden />}
              size="sm"
              data-testid="follow-up-menu"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuItem
              icon={<Mail aria-hidden />}
              disabled={noEmail || late.length === 0}
              onSelect={() => setOpen('reminder')}
            >
              Send a reminder now
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<CalendarCheck aria-hidden />}
              disabled={customer.invoices.length === 0}
              onSelect={() => setOpen('promise')}
            >
              Add a promise to pay
            </DropdownMenuItem>
            <DropdownMenuItem icon={<MessageSquarePlus aria-hidden />} onSelect={() => setOpen('note')}>
              Write a call note
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<FileText aria-hidden />}
              onSelect={() => window.open(statementHref, '_blank', 'noopener')}
            >
              Open the statement PDF
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<Mail aria-hidden />}
              disabled={noEmail}
              onSelect={() => setOpen('statement')}
            >
              Email the statement
            </DropdownMenuItem>
            {projects && taskInvoice ? (
              <DropdownMenuItem icon={<ListPlus aria-hidden />} onSelect={() => setOpen('task')}>
                Make a task in Projects
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <>
          <Button
            size="sm"
            leadingIcon={<Mail aria-hidden />}
            disabled={noEmail || late.length === 0}
            onClick={() => setOpen('reminder')}
            data-testid="send-reminder"
          >
            Send a reminder now
          </Button>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<CalendarCheck aria-hidden />}
            disabled={customer.invoices.length === 0}
            onClick={() => setOpen('promise')}
            data-testid="add-promise"
          >
            Add a promise
          </Button>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<MessageSquarePlus aria-hidden />}
            onClick={() => setOpen('note')}
            data-testid="add-note"
          >
            Call note
          </Button>
          <a
            href={statementHref}
            target="_blank"
            rel="noopener"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border-input bg-panel px-2.5 text-xs font-medium text-fg no-underline hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
            data-testid="statement-pdf"
          >
            <FileText aria-hidden className="size-4" />
            Statement PDF
          </a>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Mail aria-hidden />}
            disabled={noEmail}
            onClick={() => setOpen('statement')}
            data-testid="email-statement"
          >
            Email statement
          </Button>
          {projects && taskInvoice ? (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<ListPlus aria-hidden />}
              onClick={() => setOpen('task')}
              data-testid="make-task"
            >
              Make a task
            </Button>
          ) : null}
        </>
      )}
      {noEmail && !compact ? (
        <span className="text-xs text-fg-muted">Add an invoice email on the customer to send reminders.</span>
      ) : null}

      <ConfirmDialog
        open={open === 'reminder'}
        onOpenChange={(value) => setOpen(value ? 'reminder' : null)}
        title={`Remind ${customer.name}?`}
        description={`One email to ${customer.billingEmails.join(', ')} listing ${late.length} ${late.length === 1 ? 'invoice' : 'invoices'} (${late.map((row) => row.number).join(', ')}), each with a link to view and download it. Amounts in dispute are left out.`}
        confirmLabel="Send reminder"
        loading={pending}
        onConfirm={remind}
      />
      <ConfirmDialog
        open={open === 'statement'}
        onOpenChange={(value) => setOpen(value ? 'statement' : null)}
        title={`Email the statement to ${customer.name}?`}
        description={`It goes to ${customer.billingEmails.join(', ')} with the PDF attached, listing every open invoice and credit as of ${formatIsoDate(asOf ?? today)}.`}
        confirmLabel="Email statement"
        loading={pending}
        onConfirm={statement}
      />
      <PromiseDialog
        open={open === 'promise'}
        onOpenChange={(value) => setOpen(value ? 'promise' : null)}
        customer={customer}
        today={today}
      />
      {projects && taskInvoice && open === 'task' ? (
        <ProjectsTaskDialog
          open
          onOpenChange={(value) => setOpen(value ? 'task' : null)}
          choices={projects}
          heading={`Make a task about ${taskInvoice.number}`}
          description={`A KitStak Projects task to follow up with ${customer.name}, linked to invoice ${taskInvoice.number}. No amount goes with it.`}
          initialTitle={`Follow up with ${customer.name} on ${taskInvoice.number}`}
          initialDueDate={today}
          submit={(input) => makeFollowUpTaskAction({ invoiceId: taskInvoice.id, ...input })}
        />
      ) : null}
      <NoteDialog
        open={open === 'note'}
        onOpenChange={(value) => setOpen(value ? 'note' : null)}
        customer={customer}
      />
    </div>
  );
}

export function PromiseDialog({
  open,
  onOpenChange,
  customer,
  today,
  preselected,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly customer: FollowUpCustomer;
  readonly today: string;
  readonly preselected?: readonly string[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(preselected ?? customer.invoices.filter((row) => row.daysPastDue > 0).map((row) => row.id)),
  );
  const [date, setDate] = useState(addDays(today, 7));
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const total = customer.invoices
    .filter((row) => picked.has(row.id))
    .reduce((sum, row) => sum + BigInt(row.balanceCents), BigInt(0));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="promise-dialog">
        <DialogHeader
          title={`${customer.name} promises to pay`}
          description="Reminders for these invoices pause until the date. If the money is not in a couple of days after it, Ledger tells you and reminders start again."
        />
        <DialogBody>
          <div className="flex flex-col gap-4">
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-xs font-medium text-fg-secondary">Invoices</legend>
              {customer.invoices.map((row) => (
                <label key={row.id} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-hover">
                  <Checkbox
                    checked={picked.has(row.id)}
                    onCheckedChange={(value) =>
                      setPicked((current) => {
                        const next = new Set(current);
                        if (value === true) next.add(row.id);
                        else next.delete(row.id);
                        return next;
                      })
                    }
                  />
                  <span className="flex-1 text-sm tabular-nums">{row.number}</span>
                  <span className="text-xs text-fg-muted">
                    {row.daysPastDue > 0 ? `${row.daysPastDue} days late` : 'Not due yet'}
                  </span>
                  <span className="w-24 text-right text-sm tabular-nums">
                    {formatCents(row.balanceCents)}
                  </span>
                </label>
              ))}
              {errors.invoiceIds ? (
                <span className="text-2xs font-medium text-danger-text">{errors.invoiceIds}</span>
              ) : null}
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="They will pay by" required error={errors.promisedDate}>
                {({ inputId }) => (
                  <IsoDatePicker
                    id={inputId}
                    value={date}
                    min={today}
                    onChange={(value) => value && setDate(value)}
                  />
                )}
              </Field>
              <Field
                label="Amount"
                hint={`Leave empty for all of it (${formatCents(total)}).`}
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
                    placeholder={formatCents(total)}
                    className="text-right tabular-nums"
                  />
                )}
              </Field>
            </div>
            <Field label="What they said" hint="Optional.">
              {({ inputId, describedBy }) => (
                <Textarea
                  id={inputId}
                  aria-describedby={describedBy}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={2}
                />
              )}
            </Field>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={pending}
            disabled={picked.size === 0}
            data-testid="promise-save"
            onClick={() =>
              startTransition(async () => {
                const result = await makePromiseAction({
                  customerId: customer.customerId,
                  invoiceIds: [...picked],
                  promisedDate: date,
                  amount,
                  note,
                });
                if (!result.ok) {
                  setErrors({
                    ...(result.error.fields ?? {}),
                    invoiceIds:
                      result.error.fields?.invoiceIds ?? (result.error.fields ? '' : result.error.message),
                  });
                  return;
                }
                onOpenChange(false);
                toast.success(`Promise saved. Reminders pause until ${formatIsoDate(date)}.`);
                router.refresh();
              })
            }
          >
            Save promise
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NoteDialog({
  open,
  onOpenChange,
  customer,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly customer: FollowUpCustomer;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" data-testid="note-dialog">
        <DialogHeader
          title={`Call note for ${customer.name}`}
          description="Who you spoke with and what they said. It stays on the customer's collections history."
        />
        <DialogBody>
          <Field label="Note" required error={error}>
            {({ inputId, invalid }) => (
              <Textarea
                id={inputId}
                invalid={invalid}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={4}
                autoFocus
                data-testid="note-text"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={pending}
            data-testid="note-save"
            onClick={() =>
              startTransition(async () => {
                const result = await addCollectionNoteAction({ customerId: customer.customerId, note });
                if (!result.ok) return setError(result.error.fields?.note ?? result.error.message);
                setNote('');
                setError(null);
                onOpenChange(false);
                toast.success('Note saved');
                router.refresh();
              })
            }
          >
            Save note
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
