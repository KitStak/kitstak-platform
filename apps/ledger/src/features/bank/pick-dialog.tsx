'use client';
/**
 * Pick another (SPEC 4.9, 6): every suggestion for one line, then the records near it to pick
 * yourself. Records must add up to the line exactly. Payments waiting to be deposited may add up to
 * more than the bank got: the gap is the deposit's fee, made in the same step.
 */
import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check } from 'lucide-react';
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  GridSelect,
  Input,
  Spinner,
  toast,
} from '@/components/ui';
import { confirmMatchAction, lineOptionsAction } from '@/server/actions/bank';
import type { BankLineDto, LineOptions } from '@/server/domain/bank-reads';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents } from '@/lib/money';
import { choiceInput } from './choice';
import { directionWords, lineAmount } from './words';

const TYPE_WORDS: Readonly<Record<string, string>> = {
  payment: 'Payment',
  refund: 'Refund',
  deposit: 'Deposit',
  bill_payment: 'Bill payment',
  reimbursement_payment: 'Paying people back',
  expense: 'Card expense',
  transfer: 'Transfer',
};

export function PickDialog({ line, onClose }: { readonly line: BankLineDto; readonly onClose: () => void }) {
  const router = useRouter();
  const [data, setData] = useState<LineOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [records, setRecords] = useState<ReadonlySet<string>>(new Set());
  const [payments, setPayments] = useState<ReadonlySet<string>>(new Set());
  const [feeAccountId, setFeeAccountId] = useState<string | undefined>(undefined);
  const [pending, start] = useTransition();
  const target = BigInt(line.amountCents);

  useEffect(() => {
    let live = true;
    void lineOptionsAction({ lineId: line.id }).then((result) => {
      if (!live) return;
      if (!result.ok) setError(result.error.message);
      else {
        setData(result.data);
        setFeeAccountId(result.data.feeAccountId ?? result.data.expenseAccounts[0]?.id);
      }
    });
    return () => {
      live = false;
    };
  }, [line.id]);

  const needle = q.trim().toLowerCase();
  const shownRecords = useMemo(
    () =>
      (data?.records ?? []).filter(
        (row) =>
          !needle ||
          row.label.toLowerCase().includes(needle) ||
          centsToInput(row.amountCents).includes(needle),
      ),
    [data, needle],
  );
  const shownWaiting = useMemo(
    () =>
      (data?.waiting ?? []).filter(
        (row) =>
          !needle ||
          row.label.toLowerCase().includes(needle) ||
          centsToInput(row.amountCents).includes(needle),
      ),
    [data, needle],
  );
  const recordSum = (data?.records ?? [])
    .filter((row) => records.has(`${row.type}:${row.id}`))
    .reduce((sum, row) => sum + BigInt(row.amountCents), BigInt(0));
  const paymentSum = (data?.waiting ?? [])
    .filter((row) => payments.has(row.id))
    .reduce((sum, row) => sum + BigInt(row.amountCents), BigInt(0));
  const fee = paymentSum - target;

  const done = (message: string) => {
    toast.success(message);
    onClose();
    router.refresh();
  };

  const run = (choice: Parameters<typeof confirmMatchAction>[0]['choice'], message: string) =>
    start(async () => {
      const result = await confirmMatchAction({ lineId: line.id, choice });
      if (!result.ok) return void toast.error(result.error.message);
      done(message);
    });

  const toggle = (set: ReadonlySet<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg">
        <DialogHeader
          title="Pick what this line is"
          description={`${formatIsoDate(line.postedOn)}, ${line.description}. ${directionWords(line.amountCents)} ${lineAmount(line.amountCents)}.`}
        />
        <DialogBody className="flex flex-col gap-4">
          {error ? <p className="text-sm text-danger-text">{error}</p> : null}
          {!data && !error ? (
            <div className="flex items-center gap-2 py-6 text-sm text-fg-secondary">
              <Spinner /> Looking for records near this date
            </div>
          ) : null}
          {data ? (
            <>
              {data.suggestions.length > 0 ? (
                <section aria-label="Suggestions">
                  <h3 className="mb-2 text-sm font-semibold text-fg">Same amount</h3>
                  <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
                    {data.suggestions.map((suggestion) => (
                      <li
                        key={suggestion.key}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                        data-testid="pick-suggestion"
                      >
                        <span className="min-w-0">
                          <span className="block font-medium text-fg">{suggestion.title}</span>
                          {suggestion.parts.map((part) => (
                            <span key={part} className="block truncate text-xs text-fg-secondary">
                              {part}
                            </span>
                          ))}
                          <span className="block text-2xs text-fg-muted">
                            {suggestion.reasons.join(', ')}
                          </span>
                        </span>
                        <Button
                          size="sm"
                          leadingIcon={<Check aria-hidden />}
                          loading={pending}
                          onClick={() => run(choiceInput(suggestion.choice), `Matched: ${suggestion.title}`)}
                        >
                          Match
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                <p className="rounded-lg bg-muted px-3 py-2 text-sm text-fg-secondary">
                  Nothing in Ledger has exactly this amount near this date. Pick records below that add up to
                  it, or close this and create it from the line.
                </p>
              )}
              <Field label="Find a record">
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    value={q}
                    onChange={(event) => setQ(event.target.value)}
                    placeholder="Number, name or amount"
                  />
                )}
              </Field>
              <section aria-label="Records near this date">
                <h3 className="mb-2 text-sm font-semibold text-fg">
                  {target > BigInt(0) ? 'Money in' : 'Money out'} recorded in Ledger, 30 days either side
                </h3>
                {shownRecords.length === 0 ? (
                  <p className="text-sm text-fg-muted">None that is not matched already.</p>
                ) : (
                  <ul className="max-h-64 divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle">
                    {shownRecords.map((row) => {
                      const key = `${row.type}:${row.id}`;
                      return (
                        <li key={key}>
                          <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-hover">
                            <Checkbox
                              checked={records.has(key)}
                              onCheckedChange={(value) =>
                                setRecords((current) => toggle(current, key, value === true))
                              }
                              aria-label={`Pick ${row.label}`}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-fg">{row.label}</span>
                              <span className="text-xs text-fg-muted">
                                {TYPE_WORDS[row.type] ?? row.type}, {formatIsoDate(row.date)}
                              </span>
                            </span>
                            <span className="shrink-0 tabular-nums">{lineAmount(row.amountCents)}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {records.size > 0 ? (
                  <div
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm"
                    aria-live="polite"
                  >
                    <span className={recordSum === target ? 'text-success-text' : 'text-fg-secondary'}>
                      Picked {lineAmount(recordSum)} of {lineAmount(target)}
                      {recordSum !== target
                        ? `, ${formatCents(recordSum > target ? recordSum - target : target - recordSum)} ${recordSum > target === target > BigInt(0) ? 'too much' : 'to go'}`
                        : ', the same'}
                    </span>
                    <Button
                      size="sm"
                      disabled={recordSum !== target}
                      loading={pending}
                      onClick={() => {
                        const items = (data.records ?? [])
                          .filter((row) => records.has(`${row.type}:${row.id}`))
                          .map((row) => ({ type: row.type, id: row.id }));
                        run(
                          { kind: 'records', items },
                          `Matched ${items.length} ${items.length === 1 ? 'record' : 'records'}`,
                        );
                      }}
                    >
                      Match these
                    </Button>
                  </div>
                ) : null}
              </section>
              {data.line.accountKind === 'bank' && target > BigInt(0) ? (
                <section aria-label="Payments waiting to be deposited">
                  <h3 className="mb-1 text-sm font-semibold text-fg">Payments waiting to be deposited</h3>
                  <p className="mb-2 text-xs text-fg-muted">
                    Pick the payments that went to the bank together. If the bank got less, the difference is
                    the card or bank fee.
                  </p>
                  {shownWaiting.length === 0 ? (
                    <p className="text-sm text-fg-muted">No payment is waiting to be deposited.</p>
                  ) : (
                    <ul className="max-h-56 divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle">
                      {shownWaiting.map((row) => (
                        <li key={row.id}>
                          <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-hover">
                            <Checkbox
                              checked={payments.has(row.id)}
                              onCheckedChange={(value) =>
                                setPayments((current) => toggle(current, row.id, value === true))
                              }
                              aria-label={`Pick ${row.label}`}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-fg">{row.label}</span>
                              <span className="text-xs text-fg-muted">{formatIsoDate(row.date)}</span>
                            </span>
                            <span className="shrink-0 tabular-nums">{formatCents(row.amountCents)}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                  {payments.size > 0 ? (
                    <div className="mt-2 flex flex-col gap-2 text-sm" aria-live="polite">
                      <span className={fee >= BigInt(0) ? 'text-fg' : 'text-fg-secondary'}>
                        Payments {formatCents(paymentSum)}. The bank got {formatCents(target)}.{' '}
                        {fee > BigInt(0)
                          ? `The ${formatCents(fee)} gap is recorded as a fee.`
                          : fee === BigInt(0)
                            ? 'Exactly the same.'
                            : `Pick ${formatCents(-fee)} more.`}
                      </span>
                      {fee > BigInt(0) ? (
                        <Field label="Fee account">
                          {({ inputId }) => (
                            <GridSelect
                              id={inputId}
                              value={feeAccountId}
                              onValueChange={setFeeAccountId}
                              options={data.expenseAccounts.map((row) => ({
                                value: row.id,
                                label: row.label,
                              }))}
                              aria-label="Fee account"
                            />
                          )}
                        </Field>
                      ) : null}
                      <Button
                        size="sm"
                        className="self-end"
                        disabled={fee < BigInt(0)}
                        loading={pending}
                        onClick={() =>
                          run(
                            {
                              kind: 'payments',
                              paymentIds: [...payments],
                              fee: centsToInput(fee),
                              feeAccountId: fee > BigInt(0) ? (feeAccountId ?? null) : null,
                            },
                            'Deposit made and matched',
                          )
                        }
                      >
                        {fee > BigInt(0)
                          ? `Deposit them with a ${formatCents(fee)} fee`
                          : 'Deposit them and match'}
                      </Button>
                    </div>
                  ) : null}
                </section>
              ) : null}
            </>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
