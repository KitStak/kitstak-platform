'use client';
/**
 * Add or change an expense (SPEC 4.8, 6 `/expenses/new`): the receipt first (the camera on a phone),
 * then the amount, how it was paid, the category and, when it applies, the client or Pulse job, in
 * under 30 seconds. One clear main action: "Send for approval". "Save draft" keeps it to finish
 * later. "Split it" spreads one receipt over several categories or clients; the lines must add up to
 * the receipt and the screen says what is left.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Scissors, Trash2 } from 'lucide-react';
import { Button, Combobox, Field, GridSelect, IconButton, Input, IsoDatePicker, Textarea, ToggleGroup, toast } from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { createExpenseAction, updateExpenseAction } from '@/server/actions/expenses';
import type { AttachmentRow } from '@/server/domain/attachments';
import type { ExpenseDetail, ExpenseFormData } from '@/server/domain/expense-reads';
import { receiptNeeded, receiptRuleWords, splitEvenly, splitLeft } from '@/lib/calc/expenses';
import type { ExpenseKind } from '@/lib/ledger-enums';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';
import { ExpenseReceipts } from './expense-receipts';

interface EditorLine {
  readonly key: string;
  readonly accountId: string | null;
  readonly amount: string;
  readonly customerId: string | null;
  readonly pulseJobId: string | null;
  readonly memo: string;
}

let counter = 0;
const nextKey = () => `e${(counter += 1)}`;
const NONE = '__none__';
const blank = (): EditorLine => ({ key: nextKey(), accountId: null, amount: '', customerId: null, pulseJobId: null, memo: '' });

const cents = (text: string): bigint | null => (text.trim() === '' ? null : parseMoney(text));

function fromDetail(detail: ExpenseDetail): EditorLine[] {
  return detail.lines.map((line) => ({ key: nextKey(), accountId: line.accountId, amount: centsToInput(line.amountCents), customerId: line.customerId, pulseJobId: line.pulseJobId, memo: line.memo ?? '' }));
}

/** Filled in from a card line on Bank ("Make it an expense instead"). */
export interface ExpensePrefill {
  readonly amount?: string;
  readonly spentOn?: string;
  readonly merchant?: string;
  readonly paidFromAccountId?: string;
}

export function ExpenseEditor({ data, existing, prefill }: { readonly data: ExpenseFormData; readonly existing: ExpenseDetail | null; readonly prefill?: ExpensePrefill }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [files, setFiles] = useState<readonly AttachmentRow[]>(existing?.files ?? []);
  const [amount, setAmount] = useState(existing ? centsToInput(existing.amountCents) : (prefill?.amount ?? ''));
  const [kind, setKind] = useState<ExpenseKind>(existing?.kind ?? (data.cards.some((card) => card.kind === 'card') ? 'card' : 'reimbursement'));
  const [cardId, setCardId] = useState<string | null>(existing?.paidFrom?.id ?? data.cards.find((card) => card.id === prefill?.paidFromAccountId)?.id ?? data.cards.find((card) => card.kind === 'card')?.id ?? data.cards[0]?.id ?? null);
  const [merchant, setMerchant] = useState(existing?.merchant ?? prefill?.merchant ?? '');
  const [spentOn, setSpentOn] = useState(existing?.spentOn ?? prefill?.spentOn ?? data.today);
  const [memo, setMemo] = useState(existing?.memo ?? '');
  const [lines, setLines] = useState<EditorLine[]>(() => (existing && existing.lines.length > 0 ? fromDetail(existing) : [blank()]));
  const [split, setSplit] = useState(lines.length > 1);
  const [approverId, setApproverId] = useState<string | null>(existing?.approval.approverId ?? data.defaultApproverId);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const total = cents(amount);
  const lineCents = useMemo(() => lines.map((line) => cents(line.amount)), [lines]);
  const left = total === null ? null : splitLeft(total, lineCents);
  const limit = BigInt(data.receiptLimitCents);
  const needsReceipt = total !== null && receiptNeeded(total, limit);
  const ruleWords = receiptRuleWords(limit, formatCents);

  const set = (index: number, patch: Partial<EditorLine>) => setLines((current) => current.map((line, at) => (at === index ? { ...line, ...patch } : line)));

  const pickJob = (index: number, jobId: string | null) => {
    const job = data.jobs.find((row) => row.id === jobId);
    set(index, { pulseJobId: jobId, ...(job?.customerId ? { customerId: job.customerId } : {}) });
  };

  const turnSplitOn = () => {
    setSplit(true);
    const first = lines[0] ?? blank();
    const shares = total !== null && total > BigInt(0) ? splitEvenly(total, 2) : null;
    setLines([
      { ...first, amount: shares ? centsToInput(shares[0]!) : first.amount },
      { ...blank(), amount: shares ? centsToInput(shares[1]!) : '' },
    ]);
  };

  const turnSplitOff = () => {
    setSplit(false);
    setLines((current) => [{ ...(current[0] ?? blank()) }]);
  };

  const payloadLines = () =>
    (split ? lines : lines.slice(0, 1)).map((line) => ({
      accountId: line.accountId ?? '',
      amount: split ? line.amount : amount,
      customerId: line.customerId,
      pulseJobId: line.pulseJobId,
      memo: line.memo,
    }));

  const check = (submit: boolean): boolean => {
    const next: Record<string, string> = {};
    if (total === null || total < BigInt(0)) next.amount = 'Type the amount on the receipt, like 86.40.';
    if (submit && total !== null && total === BigInt(0)) next.amount = 'Type an amount above zero.';
    if (kind === 'card' && !cardId) next.paidFromAccountId = 'Pick the card you paid with.';
    (split ? lines : lines.slice(0, 1)).forEach((line, index) => {
      if (!line.accountId) next[`lines.${index}.accountId`] = 'Pick what it was for.';
      if (split && cents(line.amount) === null) next[`lines.${index}.amount`] = 'Type an amount.';
    });
    if (split && left !== null && left !== BigInt(0)) next.lines = left > BigInt(0) ? `${formatCents(left)} is not on a line yet.` : `The lines are ${formatCents(-left)} over the receipt.`;
    if (submit && needsReceipt && files.length === 0) next.receipt = `${ruleWords} Take a photo of it first.`;
    if (submit && !approverId) next.approverId = 'Pick who approves it.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const save = (submit: boolean) => {
    if (!check(submit)) {
      toast.error('Some fields need another look.');
      return;
    }
    startTransition(async () => {
      const payload = {
        kind,
        spentOn,
        merchant,
        paidFromAccountId: kind === 'card' ? cardId : null,
        amount,
        memo,
        lines: payloadLines(),
        attachmentIds: files.map((file) => file.id),
        submit,
        approverId,
      };
      const result = existing ? await updateExpenseAction({ ...payload, id: existing.id, version: existing.version }) : await createExpenseAction(payload);
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        toast.error(result.error.message);
        return;
      }
      toast.success(submit ? `${result.data.number} sent for approval` : `${result.data.number} saved as a draft`);
      router.push(routes.expense(result.data.number || result.data.id));
      router.refresh();
    });
  };

  const categoryOptions = data.categories.map((row) => ({ value: row.id, label: row.label, description: row.group }));
  const customerOptions = [{ value: NONE, label: 'No client' }, ...data.customers.map((row) => ({ value: row.id, label: row.name }))];
  const jobOptions = [{ value: NONE, label: 'No job' }, ...data.jobs.map((row) => ({ value: row.id, label: `${row.number} ${row.name}`, description: row.clientName ?? undefined }))];
  const cardOptions = data.cards.map((row) => ({ value: row.id, label: row.kind === 'card' ? row.label : `${row.label} (bank)` }));

  const tagFields = (line: EditorLine, index: number) => (
    <div className="grid gap-3 sm:grid-cols-2">
      {data.pulseConnected ? (
        <Field label="Job in Pulse" hint="Optional. It counts as cost on that job.">
          {({ inputId, describedBy }) => (
            <Combobox id={inputId} aria-describedby={describedBy} value={line.pulseJobId ?? NONE} onValueChange={(value) => pickJob(index, value === NONE ? null : value)} placeholder="No job" searchPlaceholder="Search jobs" emptyMessage="No open job by that name." options={jobOptions} aria-label={`Line ${index + 1} job`} />
          )}
        </Field>
      ) : null}
      <Field label="For a client" hint={data.pulseConnected ? 'Optional. Picking a job fills this in.' : 'Optional. It counts as cost for that client.'}>
        {({ inputId, describedBy }) => <GridSelect id={inputId} aria-describedby={describedBy} value={line.customerId ?? NONE} onValueChange={(value) => set(index, { customerId: value === NONE ? null : value })} options={customerOptions} aria-label={`Line ${index + 1} client`} />}
      </Field>
    </div>
  );

  return (
    <form
      className="grid gap-4 lg:grid-cols-[minmax(280px,400px)_minmax(0,1fr)]"
      data-testid="expense-editor"
      onSubmit={(event) => {
        event.preventDefault();
        save(true);
      }}
    >
      <div className="flex flex-col gap-4 lg:sticky lg:top-4 lg:self-start">
        <Panel title="1. The receipt">
          <ExpenseReceipts expenseId={existing?.id ?? null} files={files} onChange={setFiles} canChange needed={needsReceipt ? ruleWords : null} />
          {errors.receipt ? (
            <p role="alert" className="mt-2 text-xs font-medium text-danger-text">
              {errors.receipt}
            </p>
          ) : null}
        </Panel>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        {existing?.approval.rejected ? (
          <div role="status" className="rounded-lg border border-danger/40 bg-danger-subtle px-4 py-3 text-sm text-danger-text" data-testid="expense-sent-back">
            <strong>Sent back{existing.approval.rejected.byName ? ` by ${existing.approval.rejected.byName}` : ''}:</strong> {existing.approval.rejected.note}
          </div>
        ) : null}
        <Panel title="2. How much, and how you paid">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Amount on the receipt" required error={errors.amount}>
              {({ inputId, invalid }) => (
                <Input id={inputId} invalid={invalid} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" className="h-11 text-right text-lg font-semibold tabular-nums" data-testid="expense-amount" />
              )}
            </Field>
            <Field label="Day you spent it" required error={errors.spentOn}>
              {({ inputId }) => <IsoDatePicker id={inputId} value={spentOn} max={data.today} onChange={(value) => value && setSpentOn(value)} />}
            </Field>
            <div className="sm:col-span-2">
              <ToggleGroup
                label="How did you pay?"
                value={kind}
                onValueChange={(value) => setKind(value)}
                options={[
                  { value: 'card', label: 'Company card', disabled: data.cards.length === 0 },
                  { value: 'reimbursement', label: 'My own money' },
                ]}
              />
              <p className="mt-1.5 text-xs text-fg-muted">
                {kind === 'card' ? 'The company already paid. Ledger records it on the card.' : 'You paid. After it is approved, the company pays you back.'}
              </p>
            </div>
            {kind === 'card' ? (
              <Field label="Which card" required error={errors.paidFromAccountId}>
                {({ inputId, invalid }) => <GridSelect id={inputId} invalid={invalid} value={cardId ?? undefined} onValueChange={setCardId} options={cardOptions} placeholder="Pick a card" aria-label="Which card" />}
              </Field>
            ) : null}
            <Field label="Where" hint="The store or company on the receipt." className={kind === 'card' ? '' : 'sm:col-span-2'}>
              {({ inputId, describedBy }) => <Input id={inputId} aria-describedby={describedBy} value={merchant} onChange={(event) => setMerchant(event.target.value)} placeholder="Home Depot" maxLength={120} data-testid="expense-merchant" />}
            </Field>
          </div>
        </Panel>

        <Panel
          title="3. What it was for"
          action={
            split ? (
              <Button type="button" variant="ghost" size="sm" onClick={turnSplitOff}>
                One category
              </Button>
            ) : (
              <Button type="button" variant="ghost" size="sm" leadingIcon={<Scissors aria-hidden />} onClick={turnSplitOn} data-testid="expense-split">
                Split it
              </Button>
            )
          }
          bodyClassName={split ? 'p-0' : undefined}
        >
          {!split ? (
            <div className="flex flex-col gap-4">
              <Field label="Category" required error={errors['lines.0.accountId']}>
                {({ inputId, invalid }) => (
                  <Combobox id={inputId} invalid={invalid} value={lines[0]?.accountId ?? null} onValueChange={(value) => set(0, { accountId: value })} placeholder="Supplies, fuel, meals" searchPlaceholder="Search categories" emptyMessage="No category by that name." options={categoryOptions} aria-label="Category" />
                )}
              </Field>
              {lines[0] ? tagFields(lines[0], 0) : null}
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border-subtle" data-testid="expense-lines">
                {lines.map((line, index) => (
                  <li key={line.key} className="flex flex-col gap-3 p-4" data-testid="expense-line">
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,0.8fr)_auto]">
                      <Field label="Category" required error={errors[`lines.${index}.accountId`]}>
                        {({ inputId, invalid }) => (
                          <Combobox id={inputId} invalid={invalid} value={line.accountId} onValueChange={(value) => set(index, { accountId: value })} placeholder="What it was for" searchPlaceholder="Search categories" emptyMessage="No category by that name." options={categoryOptions} aria-label={`Line ${index + 1} category`} />
                        )}
                      </Field>
                      <Field label="Amount" required error={errors[`lines.${index}.amount`]}>
                        {({ inputId, invalid }) => <Input id={inputId} invalid={invalid} inputMode="decimal" value={line.amount} onChange={(event) => set(index, { amount: event.target.value })} placeholder="0.00" className="text-right tabular-nums" data-testid={`expense-line-${index}-amount`} />}
                      </Field>
                      <div className="flex items-end justify-end">
                        <IconButton label={`Remove line ${index + 1}`} icon={<Trash2 aria-hidden />} onClick={() => setLines((current) => current.filter((_, at) => at !== index))} disabled={lines.length <= 2} />
                      </div>
                    </div>
                    {tagFields(line, index)}
                    <Field label="Note for this line">
                      {({ inputId }) => <Input id={inputId} value={line.memo} onChange={(event) => set(index, { memo: event.target.value })} maxLength={500} placeholder="Optional" />}
                    </Field>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle p-4">
                <Button type="button" variant="secondary" size="sm" leadingIcon={<Plus aria-hidden />} onClick={() => setLines((current) => [...current, { ...blank(), amount: left !== null && left > BigInt(0) ? centsToInput(left) : '' }])} data-testid="expense-add-line">
                  Add a line
                </Button>
                <p className={`text-sm font-medium tabular-nums ${left !== null && left !== BigInt(0) ? 'text-warning-text' : 'text-success-text'}`} data-testid="expense-left" aria-live="polite">
                  {left === null ? 'Type the amount first' : left === BigInt(0) ? 'Every cent is on a line' : left > BigInt(0) ? `${formatCents(left)} left to put on a line` : `${formatCents(-left)} over the receipt`}
                </p>
              </div>
              {errors.lines ? (
                <p className="px-4 pb-3 text-xs font-medium text-danger-text" role="alert">
                  {errors.lines}
                </p>
              ) : null}
            </>
          )}
          <div className={split ? 'border-t border-border-subtle p-4' : 'mt-4'}>
            <Field label="Note for your approver" hint="Optional. Like who was at the lunch, or why it was needed.">
              {({ inputId, describedBy }) => <Textarea id={inputId} aria-describedby={describedBy} value={memo} onChange={(event) => setMemo(event.target.value)} rows={2} maxLength={2000} />}
            </Field>
          </div>
        </Panel>

        <Panel title="4. Send it">
          <div className="flex flex-col gap-4">
            {data.approvers.length === 0 ? (
              <p className="text-sm text-warning-text" role="status">
                Nobody can approve expenses yet. Ask an admin to give someone the approver role. You can save a draft now.
              </p>
            ) : (
              <Field label="Who approves it" required error={errors.approverId} hint={data.ruleWords}>
                {({ inputId, describedBy, invalid }) => (
                  <GridSelect id={inputId} invalid={invalid} aria-describedby={describedBy} value={approverId ?? undefined} onValueChange={setApproverId} placeholder="Pick an approver" options={data.approvers.map((row) => ({ value: row.userId, label: row.name }))} aria-label="Who approves it" />
                )}
              </Field>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <p className="text-sm text-fg-secondary">
                {total === null ? 'Type the amount on the receipt.' : <>Total <strong className="text-fg tabular-nums">{formatCents(total)}</strong>{kind === 'reimbursement' ? ', paid back to you once approved' : ', on the company card'}</>}
              </p>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button type="button" variant="ghost" onClick={() => router.push(existing ? routes.expense(existing.number ?? existing.id) : routes.expenses())}>
                  Cancel
                </Button>
                <Button type="button" variant="secondary" onClick={() => save(false)} loading={pending} data-testid="expense-save-draft">
                  Save draft
                </Button>
                <Button type="submit" loading={pending} disabled={data.approvers.length === 0} data-testid="expense-submit">
                  Send for approval
                </Button>
              </div>
            </div>
          </div>
        </Panel>
      </div>
    </form>
  );
}
