'use client';
/**
 * The interactive parts of `/close/[month]` (SPEC 4.10, 4.11): "I checked this" on a warning, the
 * accrual review, the month's own tasks, Close (with the confirm step and the Ledger loader) and
 * Reopen with a reason. Every write goes through a server action; the page refreshes after it.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, ListPlus, Lock, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { ProjectsTaskDialog, type ProjectsChoices } from '@/features/projects/projects-task-dialog';
import { makeCloseTaskInProjectsAction } from '@/server/actions/integrations';
import { BrandLoader } from '@/components/ledger/brand-loader';
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  IconButton,
  Input,
  IsoDatePicker,
  Select,
  Textarea,
  toast,
} from '@/components/ui';
import {
  addCloseTaskAction,
  closeMonthAction,
  reopenMonthAction,
  removeCloseTaskAction,
  saveAccrualReviewAction,
  setCloseTaskDoneAction,
  tickCloseStepAction,
} from '@/server/actions/close';
import { planAccrual } from '@/lib/calc/accrual';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';

/* ------------------------------------------------------------------ tick */

export function StepTick({
  month,
  stepKey,
  ticked,
  disabled,
}: {
  readonly month: string;
  readonly stepKey: string;
  readonly ticked: boolean;
  readonly disabled: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Checkbox
      checked={ticked}
      disabled={disabled || pending}
      label="I checked this"
      data-testid={`tick-${stepKey}`}
      onCheckedChange={(value) =>
        start(async () => {
          const result = await tickCloseStepAction({ month, key: stepKey, checked: value === true });
          if (!result.ok) return void toast.error(result.error.message);
          router.refresh();
        })
      }
    />
  );
}

/* ------------------------------------------------------------------ accrual */

interface ReviewRow {
  readonly key: number;
  readonly customerId: string;
  readonly label: string;
  readonly earned: string;
  readonly billed: string;
}

const OTHER = '__other';

export function AccrualReview({
  month,
  monthEndLabel,
  nextDayLabel,
  customers,
  initial,
  canEdit,
}: {
  readonly month: string;
  readonly monthEndLabel: string;
  readonly nextDayLabel: string;
  readonly customers: readonly { readonly id: string; readonly name: string }[];
  readonly initial: readonly {
    readonly customerId: string | null;
    readonly label: string;
    readonly earnedCents: string;
    readonly billedCents: string;
  }[];
  readonly canEdit: boolean;
}) {
  const router = useRouter();
  const [rows, setRows] = useState<ReviewRow[]>(() =>
    initial.length > 0
      ? initial.map((row, index) => ({
          key: index,
          customerId: row.customerId ?? OTHER,
          label: row.label,
          earned: centsToInput(row.earnedCents),
          billed: centsToInput(row.billedCents),
        }))
      : [],
  );
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const names = useMemo(
    () => new Map(customers.map((customer) => [customer.id, customer.name])),
    [customers],
  );
  const plan = planAccrual(
    rows.map((row) => ({
      customerId: row.customerId === OTHER ? null : row.customerId,
      label: row.label,
      earnedCents: parseMoney(row.earned || '0') ?? BigInt(0),
      billedCents: parseMoney(row.billed || '0') ?? BigInt(0),
    })),
  );
  const update = (key: number, patch: Partial<ReviewRow>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const options = [
    ...customers.map((customer) => ({ value: customer.id, label: customer.name })),
    { value: OTHER, label: 'Other work, no customer' },
  ];

  const save = () =>
    start(async () => {
      const result = await saveAccrualReviewAction({
        month,
        note: note.trim() || null,
        rows: rows.map((row) => ({
          customerId: row.customerId === OTHER ? null : row.customerId,
          label:
            row.customerId === OTHER ? row.label || 'Other work' : (names.get(row.customerId) ?? row.label),
          earned: row.earned,
          billed: row.billed,
        })),
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        return void toast.error(result.error.message);
      }
      setErrors({});
      toast.success(
        BigInt(result.data.totalCents) > BigInt(0)
          ? `Saved. ${formatCents(result.data.totalCents)} will be booked when the month closes.`
          : 'Saved. Nothing to book this month.',
      );
      router.refresh();
    });

  if (!canEdit) {
    return (
      <div className="flex flex-col gap-3" data-testid="accrual-review">
        {plan.lines.length === 0 ? (
          <p className="text-sm text-fg-secondary">
            No work was listed as done but not billed yet for this month.
          </p>
        ) : (
          <dl className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm">
            {plan.lines.map((line) => (
              <div
                key={`${line.customerId ?? ''}${line.label}`}
                className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2"
              >
                <dt className="font-medium text-fg">{line.label || 'Other work'}</dt>
                <dd className="text-fg-secondary tabular-nums">
                  {formatCents(line.earnedCents)} done, {formatCents(line.billedCents)} invoiced,{' '}
                  <span className="font-semibold text-fg">
                    {line.gapCents < BigInt(0)
                      ? `billed ahead by ${formatCents(-line.gapCents)}`
                      : `${formatCents(line.gapCents)} not billed yet`}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-lg bg-muted px-4 py-3">
          <span className="text-sm text-fg-secondary">
            Booked on {monthEndLabel}, reversed on {nextDayLabel}
          </span>
          <span className="text-xl font-semibold tabular-nums text-fg" data-testid="accrual-total">
            {formatCents(plan.totalCents)}
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="accrual-review">
      <p className="text-sm text-fg-secondary">
        Work you did this month but have not invoiced yet still counts as income for the month. List each
        customer with what the work was worth and what you invoiced through {monthEndLabel}. Ledger books the
        difference on {monthEndLabel} and takes it back on {nextDayLabel}, so it is never counted twice. No
        work like that? Save with no rows.
      </p>
      {rows.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {rows.map((row, index) => {
            const line = plan.lines[index];
            const gap = line?.gapCents ?? BigInt(0);
            return (
              <li
                key={row.key}
                className="grid gap-2 rounded-lg border border-border-subtle p-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
                data-testid="accrual-row"
              >
                <Field label="Customer">
                  {({ inputId }) => (
                    <div className="flex flex-col gap-2">
                      <Select
                        id={inputId}
                        value={row.customerId}
                        onValueChange={(value) =>
                          update(row.key, {
                            customerId: value,
                            label: value === OTHER ? row.label : (names.get(value) ?? ''),
                          })
                        }
                        options={options}
                        disabled={!canEdit}
                        placeholder="Pick a customer"
                      />
                      {row.customerId === OTHER ? (
                        <Input
                          aria-label="What the work was"
                          value={row.label}
                          onChange={(event) => update(row.key, { label: event.target.value })}
                          placeholder="Rush kitting for a walk in"
                          disabled={!canEdit}
                          maxLength={120}
                        />
                      ) : null}
                    </div>
                  )}
                </Field>
                <Field label="Work done" error={errors[`rows.${index}.earned`]}>
                  {({ inputId }) => (
                    <Input
                      id={inputId}
                      value={row.earned}
                      onChange={(event) => update(row.key, { earned: event.target.value })}
                      inputMode="decimal"
                      className="tabular-nums"
                      placeholder="12,500.00"
                      disabled={!canEdit}
                      data-testid="accrual-earned"
                    />
                  )}
                </Field>
                <Field label="Invoiced" error={errors[`rows.${index}.billed`]}>
                  {({ inputId }) => (
                    <Input
                      id={inputId}
                      value={row.billed}
                      onChange={(event) => update(row.key, { billed: event.target.value })}
                      inputMode="decimal"
                      className="tabular-nums"
                      placeholder="9,000.00"
                      disabled={!canEdit}
                      data-testid="accrual-billed"
                    />
                  )}
                </Field>
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-fg-secondary">Not billed yet</span>
                  <span
                    className={`flex h-9 items-center text-base font-semibold tabular-nums ${gap > BigInt(0) ? 'text-fg' : gap < BigInt(0) ? 'text-warning-text' : 'text-fg-muted'}`}
                  >
                    {gap < BigInt(0) ? `Billed ahead by ${formatCents(-gap)}` : formatCents(gap)}
                  </span>
                </div>
                {canEdit ? (
                  <IconButton
                    label="Remove this row"
                    icon={<Trash2 aria-hidden />}
                    variant="ghost"
                    onClick={() => setRows((current) => current.filter((other) => other.key !== row.key))}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {canEdit ? (
        <Button
          variant="secondary"
          leadingIcon={<Plus aria-hidden />}
          className="self-start"
          onClick={() =>
            setRows((current) => [
              ...current,
              {
                key: Date.now(),
                customerId: customers[0]?.id ?? OTHER,
                label: customers[0]?.name ?? '',
                earned: '',
                billed: '',
              },
            ])
          }
          data-testid="accrual-add"
        >
          Add a customer
        </Button>
      ) : null}
      <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-lg bg-muted px-4 py-3">
        <span className="text-sm text-fg-secondary">Booked when the month closes</span>
        <span className="text-xl font-semibold tabular-nums text-fg" data-testid="accrual-total">
          {formatCents(plan.totalCents)}
        </span>
      </div>
      {plan.billedAhead.length > 0 ? (
        <p className="text-sm text-warning-text" role="status">
          Invoiced ahead of the work: {plan.billedAhead.map((line) => line.label || 'Other work').join(', ')}{' '}
          ({formatCents(plan.billedAheadCents)}). Ledger never books that; look at it with the customer.
        </p>
      ) : null}
      {canEdit ? (
        <>
          <Field label="Note (optional)">
            {({ inputId }) => (
              <Textarea
                id={inputId}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                maxLength={500}
                placeholder="From the job sheets and Pulse hours"
              />
            )}
          </Field>
          <Button onClick={save} loading={pending} className="self-start" data-testid="accrual-save">
            Save the review
          </Button>
        </>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ tasks */

export interface TaskView {
  readonly id: string;
  readonly title: string;
  readonly ownerId: string | null;
  readonly ownerName: string | null;
  readonly dueDate: string | null;
  readonly doneAt: string | null;
  readonly doneByName: string | null;
  readonly fromTemplate: boolean;
  readonly pmTaskId?: string | null;
}

/** A close task's Projects task, by Projects task id. */
export type ProjectsTaskLinks = Readonly<Record<string, { readonly key: string; readonly url: string }>>;

export function TaskList({
  month,
  tasks,
  me,
  canClose,
  locked,
  people,
  projects = null,
  projectsLinks = {},
}: {
  readonly month: string;
  readonly tasks: readonly TaskView[];
  readonly me: string;
  readonly canClose: boolean;
  readonly locked: boolean;
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** Null when KitStak Projects is not set up here: no Projects buttons. */
  readonly projects?: ProjectsChoices | null;
  readonly projectsLinks?: ProjectsTaskLinks;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const [toProjects, setToProjects] = useState<TaskView | null>(null);
  const run = (work: () => Promise<{ ok: boolean; error?: { message: string } }>, done?: string) =>
    start(async () => {
      const result = await work();
      if (!result.ok) return void toast.error(result.error?.message ?? 'That did not work.');
      if (done) toast.success(done);
      router.refresh();
    });
  return (
    <div className="flex flex-col gap-3">
      {tasks.length === 0 ? (
        <p className="text-sm text-fg-secondary">
          No tasks of your own for this month. Add the jobs your shop does every month end (send the owner the
          numbers, count the petty cash) in Settings, Close checklist, and they show up here each month with
          an owner and a due day.
        </p>
      ) : (
        <ul className="divide-y divide-border-subtle" data-testid="close-tasks">
          {tasks.map((task) => {
            const mine = task.ownerId === me;
            const canTick = !locked && (mine || canClose);
            return (
              <li key={task.id} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
                <Checkbox
                  checked={task.doneAt !== null}
                  disabled={!canTick || pending}
                  onCheckedChange={(value) =>
                    run(() => setCloseTaskDoneAction({ id: task.id, done: value === true }))
                  }
                  label={
                    <span className={task.doneAt ? 'text-fg-secondary line-through' : 'text-fg'}>
                      {task.title}
                    </span>
                  }
                  description={[
                    task.ownerName ? `For ${task.ownerName}${mine ? ' (you)' : ''}` : 'Anyone who closes',
                    task.dueDate ? `due ${formatIsoDate(task.dueDate)}` : null,
                    task.doneAt
                      ? `done${task.doneByName ? ` by ${task.doneByName}` : ''} on ${formatIsoDate(task.doneAt.slice(0, 10))}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  data-testid="close-task"
                />
                {task.pmTaskId && projectsLinks[task.pmTaskId] ? (
                  <a
                    href={projectsLinks[task.pmTaskId]?.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sm font-medium text-fg-link hover:underline"
                    data-testid="close-task-projects"
                  >
                    In Projects: {projectsLinks[task.pmTaskId]?.key}
                    <ArrowUpRight aria-hidden className="size-3.5" />
                  </a>
                ) : projects && canClose && !locked && !task.pmTaskId && !task.doneAt ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<ListPlus aria-hidden />}
                    onClick={() => setToProjects(task)}
                    data-testid="close-task-to-projects"
                  >
                    Make a Projects task
                  </Button>
                ) : null}
                {!task.fromTemplate && canClose && !locked ? (
                  <IconButton
                    label={`Remove ${task.title}`}
                    icon={<Trash2 aria-hidden />}
                    variant="ghost"
                    size="sm"
                    onClick={() => run(() => removeCloseTaskAction({ id: task.id }), 'Task removed')}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {canClose && !locked ? (
        <Button
          variant="secondary"
          size="sm"
          leadingIcon={<Plus aria-hidden />}
          className="self-start"
          onClick={() => setAdding(true)}
          data-testid="add-close-task"
        >
          Add a task for this month
        </Button>
      ) : null}
      <AddTaskDialog open={adding} onOpenChange={setAdding} month={month} people={people} />
      {projects && toProjects ? (
        <ProjectsTaskDialog
          key={toProjects.id}
          open
          onOpenChange={(open) => (open ? null : setToProjects(null))}
          choices={projects}
          heading="Make a Projects task"
          description="The task shows up in KitStak Projects with a link back to this close."
          initialTitle={toProjects.title}
          initialAssigneeId={toProjects.ownerId}
          initialDueDate={toProjects.dueDate}
          submit={(input) => makeCloseTaskInProjectsAction({ closeTaskId: toProjects.id, ...input })}
        />
      ) : null}
    </div>
  );
}

function AddTaskDialog({
  open,
  onOpenChange,
  month,
  people,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly month: string;
  readonly people: readonly { readonly id: string; readonly name: string }[];
}) {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState('');
  const [due, setDue] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await addCloseTaskAction({ month, title, ownerId: owner || null, dueDate: due });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Task added');
      setTitle('');
      setOwner('');
      setDue(null);
      onOpenChange(false);
      router.refresh();
    });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title="Add a task for this month"
          description="Only for this month. For every month, add it in Settings, Close checklist."
        />
        <DialogBody>
          <div className="flex flex-col gap-3">
            <Field label="Task" required>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={160}
                  placeholder="Count the petty cash"
                  autoFocus
                />
              )}
            </Field>
            <Field label="Who does it">
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={owner || undefined}
                  onValueChange={setOwner}
                  options={people.map((person) => ({ value: person.id, label: person.name }))}
                  placeholder="Anyone who closes"
                />
              )}
            </Field>
            <Field label="Due">
              {({ inputId }) => <IsoDatePicker id={inputId} value={due} onChange={setDue} />}
            </Field>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} loading={pending} disabled={!title.trim()}>
            Add task
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ close and reopen */

export function CloseMonthButton({
  month,
  label,
  ready,
  accrualWords,
  waiting,
}: {
  readonly month: string;
  readonly label: string;
  readonly ready: boolean;
  readonly accrualWords: string;
  readonly waiting: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const close = () =>
    start(async () => {
      const result = await closeMonthAction({ month });
      if (!result.ok) {
        setOpen(false);
        return void toast.error(result.error.message);
      }
      setOpen(false);
      toast.success(`${label} is closed. Its numbers are locked in.`);
      router.refresh();
    });
  return (
    <>
      <Button
        leadingIcon={<Lock aria-hidden />}
        disabled={!ready}
        onClick={() => setOpen(true)}
        data-testid="close-month"
        title={ready ? undefined : `${waiting} ${waiting === 1 ? 'step is' : 'steps are'} still open`}
      >
        Close {label}
      </Button>
      <Dialog open={open} onOpenChange={(value) => !pending && setOpen(value)}>
        <DialogContent size="sm" role="alertdialog">
          {pending ? (
            <div className="flex flex-col items-center gap-3 py-10" aria-live="polite">
              <BrandLoader label={`Closing ${label}`} />
              <p className="text-sm text-fg-secondary">
                Checking every step, booking the accrual and saving the month&apos;s reports.
              </p>
            </div>
          ) : (
            <>
              <DialogHeader
                title={`Close ${label}?`}
                description="Nothing dated in the month can change after this: no new invoices, bills, payments or entries, and no edits. A later payment can still pay an older invoice."
              />
              <DialogBody>
                <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-fg-secondary">
                  <li>{accrualWords}</li>
                  <li>
                    Ledger saves the trial balance, profit and loss, balance sheet and aging as they stand, in
                    the close pack.
                  </li>
                  <li>Only the owner can reopen it, with a reason.</li>
                </ul>
              </DialogBody>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button leadingIcon={<Lock aria-hidden />} onClick={close} data-testid="confirm-close">
                  Close the month
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ReopenMonthButton({ month, label }: { readonly month: string; readonly label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const result = await reopenMonthAction({ month, reason });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(`${label} is open again. Close it again when it is fixed.`);
      setOpen(false);
      setReason('');
      router.refresh();
    });
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<RotateCcw aria-hidden />}
        onClick={() => setOpen(true)}
        data-testid="reopen-month"
      >
        Reopen
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title={`Reopen ${label}?`}
            description="People can change what is dated in the month again until it closes again. The accrual stays in the books; the next close replaces it. Your reason is kept in the audit log."
          />
          <DialogBody>
            <Field label="Why" required>
              {({ inputId }) => (
                <Textarea
                  id={inputId}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={3}
                  maxLength={500}
                  placeholder="A vendor bill for October came in late"
                  data-testid="reopen-reason"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={run}
              loading={pending}
              disabled={reason.trim().length < 3}
              data-testid="confirm-reopen"
            >
              Reopen {label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
