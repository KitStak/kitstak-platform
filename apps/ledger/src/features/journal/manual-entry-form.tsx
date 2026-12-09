'use client';
/** A manual journal entry (SPEC 4.4 "Manual journal entry", 6 `/journal/new`), and reversing one. */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2 } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import {
  Button,
  ConfirmDialog,
  Field,
  GridSelect,
  IconButton,
  Input,
  IsoDatePicker,
  toast,
} from '@/components/ui';
import { postManualEntryAction, reverseEntryAction } from '@/server/actions/invoices';
import { formatCents, parseMoney } from '@/lib/money';

interface Line {
  readonly key: number;
  readonly accountId: string | undefined;
  readonly debit: string;
  readonly credit: string;
  readonly memo: string;
}

let next = 0;
const blank = (): Line => ({ key: (next += 1), accountId: undefined, debit: '', credit: '', memo: '' });

export function ManualEntryForm({
  accounts,
  today,
}: {
  readonly accounts: readonly { readonly value: string; readonly label: string }[];
  readonly today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [date, setDate] = useState(today);
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<Line[]>(() => [blank(), blank()]);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (index: number, patch: Partial<Line>) =>
    setLines((current) => current.map((line, at) => (at === index ? { ...line, ...patch } : line)));
  const sum = (key: 'debit' | 'credit') =>
    lines.reduce((total, line) => total + (parseMoney(line[key]) ?? BigInt(0)), BigInt(0));
  const debit = sum('debit');
  const credit = sum('credit');
  const balanced = debit === credit && debit > BigInt(0);

  const submit = () =>
    startTransition(async () => {
      setProblem(null);
      const result = await postManualEntryAction({
        date,
        memo,
        lines: lines
          .filter((line) => line.accountId)
          .map((line) => ({
            accountId: line.accountId!,
            debit: line.debit,
            credit: line.credit,
            memo: line.memo || null,
          })),
      });
      if (!result.ok) {
        setProblem(result.error.message);
        return void toast.error(result.error.message);
      }
      toast.success(`${result.data.number} posted`);
      router.push(`/journal/${result.data.number}`);
    });

  return (
    <div className="flex flex-col gap-4" data-testid="manual-entry">
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date" required>
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={date}
                onChange={(value) => setDate(value ?? today)}
                aria-label="Entry date"
              />
            )}
          </Field>
          <Field label="What it is for" required>
            {({ inputId }) => (
              <Input
                id={inputId}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                data-testid="entry-memo"
              />
            )}
          </Field>
        </div>
      </Panel>
      <Panel title="Lines">
        <div className="flex flex-col gap-2">
          {lines.map((line, index) => (
            <div
              key={line.key}
              className="grid grid-cols-[1fr_110px_110px_32px] items-center gap-2"
              data-testid="entry-row"
            >
              <GridSelect
                size="sm"
                value={line.accountId}
                onValueChange={(value) => set(index, { accountId: value })}
                options={accounts}
                placeholder="Pick an account"
                aria-label={`Line ${index + 1} account`}
              />
              <Input
                size="sm"
                inputMode="decimal"
                placeholder="Debit"
                className="text-right tabular-nums"
                value={line.debit}
                onChange={(event) =>
                  set(index, { debit: event.target.value, credit: event.target.value ? '' : line.credit })
                }
                aria-label={`Line ${index + 1} debit`}
              />
              <Input
                size="sm"
                inputMode="decimal"
                placeholder="Credit"
                className="text-right tabular-nums"
                value={line.credit}
                onChange={(event) =>
                  set(index, { credit: event.target.value, debit: event.target.value ? '' : line.debit })
                }
                aria-label={`Line ${index + 1} credit`}
              />
              <IconButton
                label={`Remove line ${index + 1}`}
                icon={<Trash2 aria-hidden />}
                size="sm"
                onClick={() => setLines((current) => current.filter((_, at) => at !== index))}
                disabled={lines.length <= 2}
              />
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => setLines((current) => [...current, blank()])}
            >
              Add a line
            </Button>
            <p
              className={
                balanced ? 'text-sm text-fg-secondary tabular-nums' : 'text-sm text-warning-text tabular-nums'
              }
              data-testid="entry-balance"
            >
              Debits {formatCents(debit)}, credits {formatCents(credit)}
              {balanced
                ? '. It balances.'
                : debit === credit
                  ? '.'
                  : `. Off by ${formatCents(debit > credit ? debit - credit : credit - debit)}.`}
            </p>
          </div>
        </div>
      </Panel>
      {problem ? (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-3 py-2 text-sm text-danger-text"
        >
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => router.push('/journal')}>
          Cancel
        </Button>
        <Button
          onClick={submit}
          loading={pending}
          disabled={!balanced || memo.trim() === ''}
          data-testid="entry-post"
        >
          Post entry
        </Button>
      </div>
    </div>
  );
}

export function ReverseEntryButton({
  id,
  number,
  today,
}: {
  readonly id: string;
  readonly number: string;
  readonly today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Reverse
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Reverse ${number}?`}
        description="Ledger posts a new entry dated today with every line on the other side. The original stays as it is."
        confirmLabel="Reverse"
        loading={pending}
        onConfirm={() =>
          startTransition(async () => {
            const result = await reverseEntryAction({ id, date: today });
            setOpen(false);
            if (!result.ok) return void toast.error(result.error.message);
            toast.success(`${result.data.number} posted`);
            router.push(`/journal/${result.data.number}`);
          })
        }
      />
    </>
  );
}
