'use client';
/**
 * The recurring bill editor (`/bills/recurring/[id]`, `/bills/recurring/new`): vendor, how often,
 * the first run, an end, terms, a note and the lines. Each run makes a draft bill for someone to
 * check and approve; nothing is approved, paid or emailed on its own.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Pause, Play, Plus, Save, Sparkles, Trash2 } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import {
  Button,
  Checkbox,
  Combobox,
  Field,
  GridSelect,
  IconButton,
  Input,
  IsoDatePicker,
  Textarea,
  toast,
} from '@/components/ui';
import {
  runRecurringBillsNowAction,
  saveRecurringBillAction,
  setRecurringBillActiveAction,
} from '@/server/actions/recurring-bills';
import type { BillFormData } from '@/server/domain/bill-reads';
import type { Cadence } from '@/lib/calc/recurring';
import { formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';

export interface RecurringBillInitial {
  readonly id: string | null;
  readonly version: number | null;
  readonly name: string;
  readonly vendorId: string | null;
  readonly cadence: Cadence;
  readonly weekday: number | null;
  readonly dayOfMonth: number | null;
  readonly lastDay: boolean;
  readonly monthOfQuarter: number | null;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly termsId: string | null;
  readonly memo: string;
  readonly active: boolean;
  readonly lines: readonly {
    readonly description: string;
    readonly accountId: string | null;
    readonly amount: string;
  }[];
}

interface EditorLine {
  readonly key: string;
  readonly description: string;
  readonly accountId: string | null;
  readonly amount: string;
}

let counter = 0;
const nextKey = () => `r${(counter += 1)}`;
const NONE = '__none__';
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_OPTIONS = Array.from({ length: 28 }, (_, index) => ({
  value: String(index + 1),
  label: `Day ${index + 1}`,
}));

export function RecurringBillEditor({
  initial,
  data,
}: {
  readonly initial: RecurringBillInitial;
  readonly data: BillFormData;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(initial.name);
  const [vendorId, setVendorId] = useState<string | null>(initial.vendorId);
  const [cadence, setCadence] = useState<Cadence>(initial.cadence);
  const [weekday, setWeekday] = useState<number>(initial.weekday ?? 1);
  const [dayOfMonth, setDayOfMonth] = useState<number>(initial.dayOfMonth ?? 1);
  const [lastDay, setLastDay] = useState(initial.lastDay);
  const [monthOfQuarter, setMonthOfQuarter] = useState<number>(initial.monthOfQuarter ?? 1);
  const [startDate, setStartDate] = useState(initial.startDate);
  const [endDate, setEndDate] = useState<string | null>(initial.endDate);
  const [termsId, setTermsId] = useState<string | null>(initial.termsId);
  const [memo, setMemo] = useState(initial.memo);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    initial.lines.length > 0
      ? initial.lines.map((line) => ({ ...line, key: nextKey() }))
      : [{ key: nextKey(), description: '', accountId: null, amount: '' }],
  );
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const accountOptions = data.accounts.map((row) => ({
    value: row.id,
    label: row.label,
    description: row.group,
  }));
  const total = useMemo(
    () => lines.reduce((sum, line) => sum + (parseMoney(line.amount) ?? BigInt(0)), BigInt(0)),
    [lines],
  );

  const set = (index: number, patch: Partial<EditorLine>) =>
    setLines((current) => current.map((line, at) => (at === index ? { ...line, ...patch } : line)));

  const pickVendor = (id: string | null) => {
    setVendorId(id);
    const vendor = data.vendors.find((row) => row.id === id);
    if (!vendor) return;
    if (vendor.termsId && !initial.id) setTermsId(vendor.termsId);
    if (vendor.defaultAccountId)
      setLines((current) =>
        current.map((line) => (line.accountId ? line : { ...line, accountId: vendor.defaultAccountId })),
      );
  };

  const save = () =>
    startTransition(async () => {
      setErrors({});
      setProblem(null);
      const result = await saveRecurringBillAction({
        id: initial.id,
        version: initial.version,
        vendorId: vendorId ?? '',
        name,
        cadence,
        weekday: cadence === 'weekly' ? weekday : null,
        dayOfMonth: cadence === 'weekly' || lastDay ? null : dayOfMonth,
        lastDay: cadence !== 'weekly' && lastDay,
        monthOfQuarter: cadence === 'quarterly' ? monthOfQuarter : null,
        startDate,
        endDate,
        termsId,
        memo: memo || null,
        lines: lines.map((line) => ({
          description: line.description,
          accountId: line.accountId ?? '',
          amount: line.amount,
        })),
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        setProblem(result.error.message);
        return void toast.error(result.error.message);
      }
      toast.success('Recurring bill saved');
      if (!initial.id) router.replace(routes.recurringBill(result.data.id));
      router.refresh();
    });

  const toggle = () =>
    startTransition(async () => {
      if (!initial.id) return;
      const result = await setRecurringBillActiveAction({ id: initial.id, active: !initial.active });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(initial.active ? 'Paused. No draft bills are made until you resume it.' : 'Resumed');
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-4" data-testid="recurring-bill-editor">
      <Panel>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Field label="Name" required error={errors.name ?? null}>
            {({ inputId, invalid }) => (
              <Input
                id={inputId}
                invalid={invalid}
                value={name}
                maxLength={200}
                onChange={(event) => setName(event.target.value)}
                placeholder="Shop rent"
                data-testid="recurring-bill-name"
              />
            )}
          </Field>
          <Field label="Vendor" required error={errors.vendorId ?? null}>
            {({ inputId, invalid }) => (
              <Combobox
                id={inputId}
                invalid={invalid}
                value={vendorId}
                onValueChange={pickVendor}
                placeholder="Pick a vendor"
                searchPlaceholder="Search vendors"
                emptyMessage="No vendor by that name. Add it on the Vendors page."
                options={data.vendors.map((row) => ({ value: row.id, label: row.name }))}
                aria-label="Vendor"
              />
            )}
          </Field>
          <Field label="How often">
            {({ inputId }) => (
              <GridSelect
                id={inputId}
                value={cadence}
                onValueChange={(value) => setCadence(value as Cadence)}
                options={[
                  { value: 'weekly', label: 'Every week' },
                  { value: 'monthly', label: 'Every month' },
                  { value: 'quarterly', label: 'Every quarter' },
                ]}
                aria-label="How often"
              />
            )}
          </Field>
          {cadence === 'weekly' ? (
            <Field label="On" error={errors.cadence ?? null}>
              {({ inputId }) => (
                <GridSelect
                  id={inputId}
                  value={String(weekday)}
                  onValueChange={(value) => setWeekday(Number(value))}
                  options={WEEKDAYS.map((day, index) => ({ value: String(index), label: day }))}
                  aria-label="Weekday"
                />
              )}
            </Field>
          ) : (
            <div className="flex flex-col gap-2">
              {cadence === 'quarterly' ? (
                <Field label="Month of the quarter">
                  {({ inputId }) => (
                    <GridSelect
                      id={inputId}
                      value={String(monthOfQuarter)}
                      onValueChange={(value) => setMonthOfQuarter(Number(value))}
                      options={[
                        { value: '1', label: 'First (Jan, Apr, Jul, Oct)' },
                        { value: '2', label: 'Second (Feb, May, Aug, Nov)' },
                        { value: '3', label: 'Third (Mar, Jun, Sep, Dec)' },
                      ]}
                      aria-label="Month of the quarter"
                    />
                  )}
                </Field>
              ) : null}
              <Field label="Day" error={errors.cadence ?? null}>
                {({ inputId }) => (
                  <GridSelect
                    id={inputId}
                    value={String(dayOfMonth)}
                    onValueChange={(value) => setDayOfMonth(Number(value))}
                    options={DAY_OPTIONS}
                    disabled={lastDay}
                    aria-label="Day of the month"
                  />
                )}
              </Field>
              <Checkbox
                checked={lastDay}
                onCheckedChange={(next) => setLastDay(next === true)}
                label="The last day of the month"
              />
            </div>
          )}
          <Field label="First run on or after" required error={errors.startDate ?? null}>
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={startDate}
                onChange={(value) => setStartDate(value ?? startDate)}
                aria-label="First run"
              />
            )}
          </Field>
          <Field label="Stop after" hint="Leave it blank to keep going." error={errors.endDate ?? null}>
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={endDate}
                onChange={setEndDate}
                clearable
                aria-label="End date"
                placeholder="No end"
              />
            )}
          </Field>
          <Field label="Terms" error={errors.termsId ?? null}>
            {({ inputId }) => (
              <GridSelect
                id={inputId}
                value={termsId ?? NONE}
                onValueChange={(value) => setTermsId(value === NONE ? null : value)}
                options={[
                  { value: NONE, label: 'Vendor or workspace default' },
                  ...data.terms.map((row) => ({ value: row.id, label: row.name })),
                ]}
                aria-label="Terms"
              />
            )}
          </Field>
        </div>
      </Panel>
      <Panel title="What it is for" bodyClassName="p-0">
        <ul className="divide-y divide-border-subtle" data-testid="recurring-bill-lines">
          {lines.map((line, index) => (
            <li
              key={line.key}
              className="grid gap-3 p-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.7fr)_auto]"
            >
              <Field label="Description">
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    value={line.description}
                    maxLength={500}
                    onChange={(event) => set(index, { description: event.target.value })}
                    placeholder="Shop rent"
                    data-testid={`recurring-bill-line-${index}-description`}
                  />
                )}
              </Field>
              <Field label="Account" required error={errors[`lines.${index}.accountId`] ?? null}>
                {({ inputId, invalid }) => (
                  <Combobox
                    id={inputId}
                    invalid={invalid}
                    value={line.accountId}
                    onValueChange={(value) => set(index, { accountId: value })}
                    placeholder="What it is for"
                    searchPlaceholder="Search accounts"
                    emptyMessage="No account by that name."
                    options={accountOptions}
                    aria-label={`Line ${index + 1} account`}
                  />
                )}
              </Field>
              <Field label="Amount" required error={errors[`lines.${index}.amount`] ?? null}>
                {({ inputId, invalid }) => (
                  <Input
                    id={inputId}
                    invalid={invalid}
                    inputMode="decimal"
                    value={line.amount}
                    onChange={(event) => set(index, { amount: event.target.value })}
                    placeholder="0.00"
                    className="text-right tabular-nums"
                    data-testid={`recurring-bill-line-${index}-amount`}
                  />
                )}
              </Field>
              <div className="flex items-end justify-end">
                <IconButton
                  label={`Remove line ${index + 1}`}
                  icon={<Trash2 aria-hidden />}
                  onClick={() => setLines((current) => current.filter((_, at) => at !== index))}
                  disabled={lines.length === 1}
                />
              </div>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle p-4">
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={<Plus aria-hidden />}
            onClick={() =>
              setLines((current) => [
                ...current,
                {
                  key: nextKey(),
                  description: '',
                  accountId: current[current.length - 1]?.accountId ?? null,
                  amount: '',
                },
              ])
            }
          >
            Add a line
          </Button>
          <p className="text-sm font-medium text-fg tabular-nums" data-testid="recurring-bill-total">
            Each bill {formatCents(total)}
          </p>
        </div>
        {errors.lines ? <p className="px-4 pb-4 text-sm text-danger-text">{errors.lines}</p> : null}
      </Panel>
      <Panel>
        <Field label="Note on each bill">
          {({ inputId }) => (
            <Textarea
              id={inputId}
              value={memo}
              maxLength={2000}
              onChange={(event) => setMemo(event.target.value)}
            />
          )}
        </Field>
      </Panel>
      <p className="text-sm text-fg-secondary">
        On each run date Ledger makes a draft bill dated that day. Someone checks it and approves it like any
        bill. Nothing is approved, paid or emailed on its own.
      </p>
      {problem ? (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-3 py-2 text-sm text-danger-text"
        >
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => router.push(routes.recurringBills())}>
          Back
        </Button>
        {initial.id ? (
          <Button
            variant="secondary"
            leadingIcon={initial.active ? <Pause aria-hidden /> : <Play aria-hidden />}
            onClick={toggle}
            loading={pending}
          >
            {initial.active ? 'Pause' : 'Resume'}
          </Button>
        ) : null}
        <Button
          leadingIcon={<Save aria-hidden />}
          onClick={save}
          loading={pending}
          data-testid="recurring-bill-save"
        >
          Save
        </Button>
      </div>
    </div>
  );
}

/** "Make due bills now": the same run the scheduler does, for today. Running it twice makes nothing new. */
export function RunRecurringBillsButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="secondary"
      leadingIcon={<Sparkles aria-hidden />}
      loading={pending}
      data-testid="run-recurring-bills"
      onClick={() =>
        startTransition(async () => {
          const result = await runRecurringBillsNowAction();
          if (!result.ok) return void toast.error(result.error.message);
          const { made, closedMonth, failed, pulseCounted } = result.data;
          toast.success(
            made === 0
              ? 'Nothing is due today. Every run due is already made.'
              : `${made} draft ${made === 1 ? 'bill' : 'bills'} made. Check and approve ${made === 1 ? 'it' : 'them'} on Bills.`,
          );
          if (failed > 0)
            toast.error(
              `${failed} recurring ${failed === 1 ? 'bill' : 'bills'} could not run. Open ${failed === 1 ? 'it' : 'them'} and check the vendor and accounts.`,
            );
          if (closedMonth > 0)
            toast.info(
              `${closedMonth} ${closedMonth === 1 ? 'run was' : 'runs were'} dated in a closed month and skipped.`,
            );
          if (pulseCounted > 0)
            toast.info(
              `${pulseCounted} ${pulseCounted === 1 ? 'draft is' : 'drafts are'} for a month Pulse already counted with its own repeating cost. Open ${pulseCounted === 1 ? 'it' : 'them'} before you approve, so nothing counts twice.`,
            );
          router.refresh();
        })
      }
    >
      Make due bills now
    </Button>
  );
}
