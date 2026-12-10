'use client';
/**
 * Pay bills (SPEC 6 `/bills/pay`): approved bills by pay date, pick the ones you are paying, pick the
 * bank or card account, and see a running total against Ledger's balance of that account. One step
 * records one payment per vendor for the day. Ledger records payments; it does not move money.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { AlertTriangle, Wallet } from 'lucide-react';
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
  IsoDatePicker,
  toast,
} from '@/components/ui';
import { Panel } from '@/components/layout/page';
import { runPayRunAction } from '@/server/actions/bills';
import type { PayRunData } from '@/server/domain/payables-reads';
import { groupForPayRun } from '@/lib/calc/bills';
import { addDays, formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { billDueWords } from './bill-status';

const ZERO = BigInt(0);
const METHODS = [
  { value: 'check', label: 'Check' },
  { value: 'ach', label: 'ACH' },
  { value: 'wire', label: 'Wire' },
  { value: 'card', label: 'Card' },
  { value: 'cash', label: 'Cash' },
];

type Horizon = 'week' | 'two_weeks' | 'month' | 'all';
const HORIZON_DAYS: Readonly<Record<Exclude<Horizon, 'all'>, number>> = { week: 7, two_weeks: 14, month: 31 };

export function PayRun({ data }: { readonly data: PayRunData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [horizon, setHorizon] = useState<Horizon>('two_weeks');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [accountId, setAccountId] = useState<string | undefined>(
    data.accounts.find((row) => row.kind === 'bank')?.id ?? data.accounts[0]?.id,
  );
  const [paidOn, setPaidOn] = useState<string | null>(data.today);
  const [method, setMethod] = useState('check');
  const [confirming, setConfirming] = useState(false);
  // What the confirm step shows, kept while it closes after the payments are recorded.
  const [shownRun, setShownRun] = useState<{
    readonly total: bigint;
    readonly groups: readonly {
      readonly vendorId: string;
      readonly vendorName: string;
      readonly count: number;
      readonly cents: bigint;
    }[];
  }>({ total: ZERO, groups: [] });
  const [references, setReferences] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const shown = useMemo(
    () =>
      horizon === 'all'
        ? data.bills
        : data.bills.filter((bill) => bill.payDate <= addDays(data.today, HORIZON_DAYS[horizon])),
    [data, horizon],
  );
  const account = data.accounts.find((row) => row.id === accountId) ?? null;
  const chosen = data.bills.filter((bill) => picked[bill.id] !== undefined);
  const amounts = chosen.map((bill) => ({ bill, cents: parseMoney(picked[bill.id] ?? '') }));
  const total = amounts.reduce((sum, row) => sum + (row.cents ?? ZERO), ZERO);
  const bad = amounts.filter(
    (row) => row.cents === null || row.cents <= ZERO || row.cents > BigInt(row.bill.balanceCents),
  );
  const after = account
    ? account.kind === 'bank'
      ? BigInt(account.balanceCents) - total
      : BigInt(account.balanceCents) + total
    : null;
  const groups = groupForPayRun(chosen.map((bill) => ({ ...bill, vendorId: bill.vendorId })));
  const tooEarly = chosen.filter((bill) => paidOn !== null && bill.billDate > paidOn);

  const toggle = (id: string, balance: string, on: boolean) =>
    setPicked((current) => {
      const next = { ...current };
      if (on) next[id] = centsToInput(balance);
      else delete next[id];
      return next;
    });

  const allShownPicked =
    shown.filter((bill) => !bill.cannotPay).every((bill) => picked[bill.id] !== undefined) &&
    shown.some((bill) => !bill.cannotPay);

  const submit = () =>
    start(async () => {
      const result = await runPayRunAction({
        paidOn: paidOn ?? data.today,
        accountId: accountId ?? '',
        method: method as 'check',
        memo: null,
        references: Object.fromEntries(Object.entries(references).filter(([, value]) => value.trim() !== '')),
        items: chosen.map((bill) => ({ billId: bill.id, amount: picked[bill.id] ?? '' })),
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setConfirming(false);
      setPicked({});
      setReferences({});
      toast.success(
        `${result.data.payments.length} ${result.data.payments.length === 1 ? 'payment' : 'payments'} recorded, ${formatCents(result.data.totalCents)}`,
      );
      router.refresh();
    });

  if (data.bills.length === 0) {
    return (
      <Panel>
        <p className="text-sm text-fg-secondary" data-testid="pay-run-empty">
          Nothing is waiting to be paid. Approved bills show here by pay date. Bills still waiting for
          approval are on the Bills page.
        </p>
      </Panel>
    );
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]" data-testid="pay-run">
      <Panel
        title="Bills to pay"
        action={
          <GridSelect
            size="sm"
            value={horizon}
            onValueChange={(value) => setHorizon(value as Horizon)}
            options={[
              { value: 'week', label: 'Due in the next 7 days' },
              { value: 'two_weeks', label: 'Due in the next 14 days' },
              { value: 'month', label: 'Due in the next month' },
              { value: 'all', label: 'Everything approved' },
            ]}
            aria-label="Show bills due"
          />
        }
        bodyClassName="p-0"
      >
        {shown.length === 0 ? (
          <p className="p-4 text-sm text-fg-secondary">
            Nothing is due in that time. Pick a longer time to see the rest.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full table-fixed text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-left text-xs text-fg-muted">
                  <th className="w-11 px-3 py-2 md:w-12 md:px-4">
                    <Checkbox
                      checked={allShownPicked}
                      onCheckedChange={(value) =>
                        shown
                          .filter((bill) => !bill.cannotPay)
                          .forEach((bill) => toggle(bill.id, bill.balanceCents, value === true))
                      }
                      aria-label="Pick every bill shown"
                    />
                  </th>
                  <th className="w-36 px-2 py-2 font-medium max-md:hidden">Pay by</th>
                  <th className="px-2 py-2 font-medium">Vendor and bill</th>
                  <th className="w-32 px-2 py-2 text-right font-medium max-md:hidden">Left to pay</th>
                  <th className="w-28 px-3 py-2 text-right font-medium md:w-40 md:px-4">Paying now</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((bill) => {
                  const on = picked[bill.id] !== undefined;
                  const cents = on ? parseMoney(picked[bill.id] ?? '') : null;
                  const wrong = on && (cents === null || cents <= ZERO || cents > BigInt(bill.balanceCents));
                  return (
                    <tr
                      key={bill.id}
                      className={`border-b border-border-subtle align-top ${on ? 'bg-selected/40' : ''}`}
                      data-testid="pay-run-row"
                    >
                      <td className="px-3 py-2.5 md:px-4">
                        <Checkbox
                          checked={on}
                          disabled={Boolean(bill.cannotPay)}
                          onCheckedChange={(value) => toggle(bill.id, bill.balanceCents, value === true)}
                          aria-label={`Pay ${bill.number ?? 'this bill'}`}
                        />
                      </td>
                      <td className="px-2 py-2.5 whitespace-nowrap max-md:hidden">
                        <span className="tabular-nums">{formatIsoDate(bill.payDate)}</span>
                        <span
                          className={`block text-xs ${bill.daysUntil < 0 ? 'text-warning-text' : 'text-fg-muted'}`}
                        >
                          {billDueWords(-bill.daysUntil)}
                        </span>
                      </td>
                      <td className="px-2 py-2.5">
                        <span className="block font-medium text-fg">{bill.vendorName}</span>
                        <span
                          className={`block text-xs md:hidden ${bill.daysUntil < 0 ? 'text-warning-text' : 'text-fg-muted'}`}
                        >
                          {formatIsoDate(bill.payDate)}, {billDueWords(-bill.daysUntil).toLowerCase()} ·{' '}
                          {formatCents(bill.balanceCents)} left
                        </span>
                        <Link
                          href={`/bills/${encodeURIComponent(bill.number ?? bill.id)}`}
                          className="text-xs text-fg-secondary tabular-nums hover:underline"
                        >
                          {bill.number}
                          {bill.vendorRef ? `, their no. ${bill.vendorRef}` : ''}
                        </Link>
                        {bill.receiptFlag ? (
                          <span className="mt-0.5 flex items-center gap-1 text-xs text-warning-text">
                            <AlertTriangle aria-hidden className="size-3" /> The receipt match flagged a line
                          </span>
                        ) : null}
                        {bill.cannotPay ? (
                          <span className="mt-0.5 block text-xs text-fg-muted">{bill.cannotPay}</span>
                        ) : null}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums max-md:hidden">
                        {formatCents(bill.balanceCents)}
                      </td>
                      <td className="px-3 py-2 md:px-4">
                        {on ? (
                          <Input
                            size="sm"
                            inputMode="decimal"
                            value={picked[bill.id] ?? ''}
                            onChange={(event) =>
                              setPicked((current) => ({ ...current, [bill.id]: event.target.value }))
                            }
                            invalid={wrong}
                            className="text-right tabular-nums"
                            aria-label={`Amount for ${bill.number ?? 'this bill'}`}
                          />
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="flex flex-col gap-4 xl:sticky xl:top-4 xl:self-start">
        <Panel title="Pay from">
          <div className="flex flex-col gap-4">
            <Field
              label="Account"
              required
              hint={
                data.accounts.length === 0
                  ? 'Add a bank account in Settings, Chart of accounts.'
                  : 'The money leaves this account.'
              }
            >
              {({ inputId, describedBy }) => (
                <GridSelect
                  id={inputId}
                  aria-describedby={describedBy}
                  value={accountId}
                  onValueChange={setAccountId}
                  options={data.accounts.map((row) => ({ value: row.id, label: row.label }))}
                  aria-label="Pay from"
                />
              )}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Date paid" required>
                {({ inputId }) => <IsoDatePicker id={inputId} value={paidOn} onChange={setPaidOn} />}
              </Field>
              <Field label="How">
                {({ inputId }) => (
                  <GridSelect
                    id={inputId}
                    value={method}
                    onValueChange={setMethod}
                    options={METHODS}
                    aria-label="How you pay"
                  />
                )}
              </Field>
            </div>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm" data-testid="pay-run-totals">
              <dt className="text-fg-secondary">
                {account?.kind === 'card' ? 'Card balance now' : 'Ledger balance now'}
              </dt>
              <dd className="text-right tabular-nums">
                {account ? formatCents(account.balanceCents) : formatCents(0)}
              </dd>
              <dt className="text-fg-secondary">
                Paying {chosen.length} {chosen.length === 1 ? 'bill' : 'bills'} to {groups.length}{' '}
                {groups.length === 1 ? 'vendor' : 'vendors'}
              </dt>
              <dd className="text-right tabular-nums" data-testid="pay-run-total">
                {formatCents(total)}
              </dd>
              <dt className="font-semibold text-fg">
                {account?.kind === 'card' ? 'Card balance after' : 'Left after'}
              </dt>
              <dd
                className={`text-right font-semibold tabular-nums ${after !== null && account?.kind === 'bank' && after < ZERO ? 'text-danger-text' : ''}`}
              >
                {after === null ? '' : formatCents(after)}
              </dd>
            </dl>
            {after !== null && account?.kind === 'bank' && after < ZERO ? (
              <p className="text-xs text-danger-text">
                This is more than Ledger shows in {account.label}. Check the bank before you pay.
              </p>
            ) : null}
            {bad.length > 0 ? (
              <p className="text-xs text-danger-text">
                Fix the marked amounts: each is above zero and at most what is left on the bill.
              </p>
            ) : null}
            {tooEarly.length > 0 ? (
              <p className="text-xs text-danger-text">
                {tooEarly[0]?.number} is dated after the payment date. Pick a later date.
              </p>
            ) : null}
            <Button
              fullWidth
              leadingIcon={<Wallet aria-hidden />}
              disabled={chosen.length === 0 || bad.length > 0 || tooEarly.length > 0 || !accountId}
              onClick={() => {
                setShownRun({
                  total,
                  groups: groups.map((group) => ({
                    vendorId: group.vendorId,
                    vendorName: group.bills[0]?.vendorName ?? 'Vendor',
                    count: group.bills.length,
                    cents: group.bills.reduce(
                      (acc, bill) => acc + (parseMoney(picked[bill.id] ?? '') ?? ZERO),
                      ZERO,
                    ),
                  })),
                });
                setError(null);
                setConfirming(true);
              }}
              data-testid="pay-run-submit"
            >
              Record {groups.length > 1 ? `${groups.length} payments` : 'payment'}
            </Button>
            <p className="text-xs text-fg-muted">{data.ruleWords}</p>
          </div>
        </Panel>
      </div>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent size="md">
          <DialogHeader
            title={`Record ${shownRun.groups.length === 1 ? 'a payment' : `${shownRun.groups.length} payments`} of ${formatCents(shownRun.total)}?`}
            description={`From ${account?.label ?? 'the account'} on ${formatIsoDate(paidOn ?? data.today)}. ${shownRun.groups.length === 1 ? 'Add the check number or reference if you have one.' : 'One payment per vendor. Add a check number or reference if you have one.'}`}
          />
          <DialogBody>
            <ul className="flex flex-col gap-3 pb-2" data-testid="pay-run-confirm">
              {shownRun.groups.map((group) => (
                <li key={group.vendorId}>
                  <Field
                    label={`${group.vendorName}, ${group.count} ${group.count === 1 ? 'bill' : 'bills'}, ${formatCents(group.cents)}`}
                  >
                    {({ inputId }) => (
                      <Input
                        id={inputId}
                        placeholder={method === 'check' ? 'Check number' : 'Reference'}
                        value={references[group.vendorId] ?? ''}
                        onChange={(event) =>
                          setReferences((current) => ({ ...current, [group.vendorId]: event.target.value }))
                        }
                        maxLength={100}
                      />
                    )}
                  </Field>
                </li>
              ))}
            </ul>
            {error ? (
              <p role="alert" className="pb-2 text-sm font-medium text-danger-text">
                {error}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button loading={pending} onClick={submit} data-testid="pay-run-confirm-submit">
              {shownRun.groups.length === 1 ? 'Record payment' : 'Record payments'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
