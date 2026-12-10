'use client';
/**
 * Pay people back (SPEC 4.8, 6 `/expenses`: "Pay reimbursements (pick several, one bank payment)").
 * Approved expenses people paid with their own money, grouped by person. Pick some (or a whole person
 * at once), pick the account the money leaves from, then record one payment. Ledger records it; it
 * does not move money. Owed to people goes down by exactly the total.
 */
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Wallet } from 'lucide-react';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Field,
  GridSelect,
  Input,
  IsoDatePicker,
  toast,
} from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { payReimbursementsAction } from '@/server/actions/expenses';
import type { PayBackData } from '@/server/domain/expense-reads';
import { payeesOf } from '@/lib/calc/expenses';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

const METHODS = [
  { value: 'ach', label: 'ACH or direct deposit' },
  { value: 'check', label: 'Check' },
  { value: 'wire', label: 'Wire' },
  { value: 'card', label: 'Card' },
  { value: 'cash', label: 'Cash' },
] as const;

export function PayBackForm({
  data,
  preselect,
}: {
  readonly data: PayBackData;
  readonly preselect: readonly string[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(preselect.filter((id) => data.expenses.some((row) => row.id === id))),
  );
  const [accountId, setAccountId] = useState<string | undefined>(
    data.accounts.find((row) => row.kind === 'bank')?.id ?? data.accounts[0]?.id,
  );
  const [paidOn, setPaidOn] = useState<string | null>(data.today);
  const [method, setMethod] = useState<string>('ach');
  const [reference, setReference] = useState('');
  const [confirming, setConfirming] = useState(false);

  const people = useMemo(() => {
    const groups = new Map<string, { name: string; rows: PayBackData['expenses'][number][] }>();
    for (const row of data.expenses) {
      const key = row.personId ?? 'nobody';
      const found = groups.get(key);
      if (found) found.rows.push(row);
      else groups.set(key, { name: row.personName ?? 'Someone who left', rows: [row] });
    }
    return [...groups.entries()].map(([key, value]) => ({ key, ...value }));
  }, [data.expenses]);

  const chosen = data.expenses.filter((row) => picked.has(row.id));
  const total = chosen.reduce((sum, row) => sum + BigInt(row.amountCents), BigInt(0));
  const payees = payeesOf(
    chosen.map((row) => ({
      personId: row.personId,
      personName: row.personName,
      amountCents: BigInt(row.amountCents),
    })),
  );
  const latest = chosen.reduce((max, row) => (row.spentOn > max ? row.spentOn : max), '');
  const account = data.accounts.find((row) => row.id === accountId);

  const toggle = (id: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  if (data.expenses.length === 0) return null;

  const record = () =>
    start(async () => {
      const result = await payReimbursementsAction({
        expenseIds: [...picked],
        paidOn: paidOn ?? data.today,
        accountId: accountId ?? '',
        method: method as 'ach',
        reference,
        memo: null,
      });
      if (!result.ok) {
        toast.error(result.error.message);
        setConfirming(false);
        return;
      }
      toast.success(`${result.data.number} recorded: ${formatCents(result.data.amountCents)} paid back`);
      setConfirming(false);
      setPicked(new Set());
      router.refresh();
    });

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]" data-testid="pay-back">
      <div className="flex min-w-0 flex-col gap-4">
        {people.map((person) => {
          const all = person.rows.every((row) => picked.has(row.id));
          const owed = person.rows.reduce((sum, row) => sum + BigInt(row.amountCents), BigInt(0));
          return (
            <Panel
              key={person.key}
              title={
                <span className="flex items-center gap-3">
                  <Checkbox
                    checked={all}
                    onCheckedChange={(value) => person.rows.forEach((row) => toggle(row.id, value === true))}
                    aria-label={`Pick everything owed to ${person.name}`}
                  />
                  {person.name}
                </span>
              }
              action={<span className="text-sm font-semibold tabular-nums text-fg">{formatCents(owed)}</span>}
              bodyClassName="p-0"
            >
              <ul className="divide-y divide-border-subtle">
                {person.rows.map((row) => (
                  <li
                    key={row.id}
                    className="flex items-center gap-3 px-4 py-2.5 text-sm"
                    data-testid="payback-row"
                  >
                    <Checkbox
                      checked={picked.has(row.id)}
                      onCheckedChange={(value) => toggle(row.id, value === true)}
                      aria-label={`Pay back ${row.number ?? 'this expense'}`}
                    />
                    <span className="min-w-0 flex-1">
                      <Link
                        href={routes.expense(row.number ?? row.id)}
                        className="font-medium text-fg tabular-nums hover:underline"
                      >
                        {row.number}
                      </Link>
                      <span className="block truncate text-xs text-fg-muted">
                        {[row.merchant, row.category, formatIsoDate(row.spentOn)].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">{formatCents(row.amountCents)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          );
        })}
      </div>
      <div className="lg:sticky lg:top-4 lg:self-start">
        <Panel title="One payment">
          <div className="flex flex-col gap-4">
            <Field
              label="Paid from"
              required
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
                  options={data.accounts.map((row) => ({ value: row.id, label: row.label }))}
                  aria-label="Paid from"
                />
              )}
            </Field>
            <Field
              label="Day you paid"
              required
              hint={latest ? `On or after ${formatIsoDate(latest)}, the newest expense picked.` : undefined}
            >
              {({ inputId, describedBy }) => (
                <IsoDatePicker
                  id={inputId}
                  aria-describedby={describedBy}
                  value={paidOn}
                  min={latest || null}
                  onChange={setPaidOn}
                />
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
            <div
              className="rounded-lg border border-border-subtle bg-muted px-3 py-2.5 text-sm"
              aria-live="polite"
              data-testid="payback-total"
            >
              {chosen.length === 0 ? (
                <span className="text-fg-secondary">Pick the expenses you are paying back.</span>
              ) : (
                <>
                  <span className="block text-lg font-semibold tabular-nums text-fg">
                    {formatCents(total)}
                  </span>
                  <span className="text-fg-secondary">
                    {chosen.length} {chosen.length === 1 ? 'expense' : 'expenses'} for{' '}
                    {payees.map((row) => row.personName).join(', ')}
                  </span>
                </>
              )}
            </div>
            <Button
              leadingIcon={<Wallet aria-hidden />}
              disabled={chosen.length === 0 || !accountId || !paidOn}
              onClick={() => setConfirming(true)}
              data-testid="payback-record"
            >
              Record the payment
            </Button>
          </div>
        </Panel>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Record one payment of ${formatCents(total)}?`}
        description={`For ${chosen.length} ${chosen.length === 1 ? 'expense' : 'expenses'} (${payees.map((row) => `${row.personName} ${formatCents(row.totalCents)}`).join(', ')}), from ${account?.label ?? 'the bank'} on ${formatIsoDate(paidOn ?? data.today)}. Owed to people goes down by the same amount. Ledger does not move the money.`}
        confirmLabel="Record payment"
        loading={pending}
        onConfirm={record}
      />
    </div>
  );
}
