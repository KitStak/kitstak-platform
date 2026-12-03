'use client';
/** The recurring invoice template editor (SPEC 4.5.9, 6 `/invoices/recurring/[id]`). */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Pause, Play, Save, Sparkles } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import {
  Button,
  Checkbox,
  Combobox,
  Field,
  GridSelect,
  Input,
  IsoDatePicker,
  Switch,
  Textarea,
  toast,
} from '@/components/ui';
import {
  runRecurringNowAction,
  saveRecurringAction,
  setRecurringActiveAction,
} from '@/server/actions/invoices';
import type { InvoiceEditorLists } from '@/server/domain/invoice-reads';
import type { Cadence } from '@/lib/calc/recurring';
import { routes } from '@/lib/routes';
import { EditorTotals, LinesGrid, blankLine, linesForSave, newLineKey, type EditorLine } from './lines-grid';

export interface RecurringInitial {
  readonly id: string | null;
  readonly version: number | null;
  readonly name: string;
  readonly customerId: string | null;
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
  readonly lines: readonly Omit<EditorLine, 'key'>[];
  readonly sendMode: 'draft' | 'send';
  readonly emailSubject: string;
  readonly emailMessage: string;
}

const SEND_CHOICES = [
  {
    value: 'draft',
    title: 'Make a draft for me to check',
    text: 'Each run lands in Drafts. You look it over and send it.',
  },
  {
    value: 'send',
    title: 'Send it on its own',
    text: 'Each run is numbered and emailed to the customer with the PDF. If it cannot go, it waits in Drafts and Home tells you.',
  },
] as const;

const NONE = '__none__';
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function RecurringEditor({
  initial,
  lists,
}: {
  readonly initial: RecurringInitial;
  readonly lists: InvoiceEditorLists;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(initial.name);
  const [customerId, setCustomerId] = useState<string | null>(initial.customerId);
  const [cadence, setCadence] = useState<Cadence>(initial.cadence);
  const [weekday, setWeekday] = useState<number>(initial.weekday ?? 1);
  const [dayOfMonth, setDayOfMonth] = useState<number>(initial.dayOfMonth ?? 1);
  const [lastDay, setLastDay] = useState(initial.lastDay);
  const [monthOfQuarter, setMonthOfQuarter] = useState<number>(initial.monthOfQuarter ?? 1);
  const [startDate, setStartDate] = useState(initial.startDate);
  const [endDate, setEndDate] = useState<string | null>(initial.endDate);
  const [termsId, setTermsId] = useState<string | null>(initial.termsId);
  const [memo, setMemo] = useState(initial.memo);
  const [sendMode, setSendMode] = useState<'draft' | 'send'>(initial.sendMode);
  const [emailSubject, setEmailSubject] = useState(initial.emailSubject);
  const [emailMessage, setEmailMessage] = useState(initial.emailMessage);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    initial.lines.length > 0 ? initial.lines.map((line) => ({ ...line, key: newLineKey() })) : [blankLine()],
  );
  const [showAccounts, setShowAccounts] = useState(false);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const customer = lists.customers.find((row) => row.id === customerId) ?? null;

  const save = () =>
    startTransition(async () => {
      setErrors({});
      setProblem(null);
      const result = await saveRecurringAction({
        id: initial.id,
        version: initial.version,
        customerId: customerId ?? '',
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
        lines: linesForSave(lines, lists),
        sendMode,
        emailSubject: emailSubject || null,
        emailMessage: emailMessage || null,
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        setProblem(result.error.message);
        return void toast.error(result.error.message);
      }
      toast.success('Recurring invoice saved');
      if (!initial.id) router.replace(`/invoices/recurring/${result.data.id}`);
      router.refresh();
    });

  const toggle = () =>
    startTransition(async () => {
      if (!initial.id) return;
      const result = await setRecurringActiveAction({ id: initial.id, active: !initial.active });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(initial.active ? 'Paused. Nothing is made or sent until you resume it.' : 'Resumed');
      router.refresh();
    });

  const dayOptions = Array.from({ length: 28 }, (_, index) => ({
    value: String(index + 1),
    label: `Day ${index + 1}`,
  }));
  return (
    <div className="flex flex-col gap-4" data-testid="recurring-editor">
      <Panel>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Field label="Name" required error={errors.name ?? null}>
            {({ inputId, invalid }) => (
              <Input
                id={inputId}
                invalid={invalid}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Monthly storage minimum"
                data-testid="recurring-name"
              />
            )}
          </Field>
          <Field label="Customer" required error={errors.customerId ?? null}>
            {({ inputId }) => (
              <Combobox
                id={inputId}
                value={customerId}
                onValueChange={(id) => {
                  setCustomerId(id);
                  const next = lists.customers.find((row) => row.id === id);
                  if (next && !initial.id) setTermsId(next.termsId);
                }}
                options={lists.customers.map((row) => ({
                  value: row.id,
                  label: row.name,
                  keywords: [row.code],
                }))}
                placeholder="Pick a customer"
                aria-label="Customer"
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
            <Field label="On">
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
                    options={dayOptions}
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
          <Field label="Terms">
            {({ inputId }) => (
              <GridSelect
                id={inputId}
                value={termsId ?? NONE}
                onValueChange={(value) => setTermsId(value === NONE ? null : value)}
                options={[
                  { value: NONE, label: 'Customer or workspace default' },
                  ...lists.terms.map((row) => ({ value: row.id, label: row.name })),
                ]}
                aria-label="Terms"
              />
            )}
          </Field>
        </div>
      </Panel>
      <Panel
        title="Lines"
        action={
          <Switch checked={showAccounts} onCheckedChange={setShowAccounts} label="Show accounts" size="sm" />
        }
      >
        <LinesGrid
          lines={lines}
          lists={lists}
          onChange={setLines}
          showAccounts={showAccounts}
          taxExempt={customer?.taxExempt ?? false}
          defaultRateId={customer?.defaultTaxRateId ?? null}
          errors={errors}
        />
        <div className="mt-4">
          <EditorTotals lines={lines} lists={lists} />
        </div>
      </Panel>
      <Panel>
        <Field label="Note on each invoice">
          {({ inputId }) => (
            <Textarea id={inputId} value={memo} onChange={(event) => setMemo(event.target.value)} />
          )}
        </Field>
      </Panel>
      <Panel title="When it runs">
        <div className="flex flex-col gap-4">
          <div
            role="radiogroup"
            aria-label="When it runs"
            className="grid gap-2 md:grid-cols-2"
            data-testid="recurring-send-mode"
          >
            {SEND_CHOICES.map((choice) => (
              <button
                key={choice.value}
                type="button"
                role="radio"
                aria-checked={sendMode === choice.value}
                onClick={() => setSendMode(choice.value)}
                data-testid={`recurring-send-${choice.value}`}
                className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-panel p-3 text-left transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-focus aria-checked:border-primary aria-checked:bg-primary-subtle"
              >
                <span className="text-sm font-semibold text-fg">{choice.title}</span>
                <span className="text-sm text-fg-secondary">{choice.text}</span>
              </button>
            ))}
          </div>
          {errors.sendMode ? <p className="text-sm text-danger-text">{errors.sendMode}</p> : null}
          {sendMode === 'send' ? (
            <div className="grid gap-4">
              {customer && customer.billingEmails.length === 0 ? (
                <p className="text-sm text-warning-text">
                  {customer.name} has no invoice email yet. Add one on the customer first.
                </p>
              ) : null}
              <Field
                label="Email subject"
                hint="Leave it blank for: Invoice INV-1042 from your shop."
                error={errors.emailSubject ?? null}
              >
                {({ inputId, invalid }) => (
                  <Input
                    id={inputId}
                    invalid={invalid}
                    value={emailSubject}
                    maxLength={200}
                    onChange={(event) => setEmailSubject(event.target.value)}
                    data-testid="recurring-email-subject"
                  />
                )}
              </Field>
              <Field
                label="Message"
                hint="Shown under the greeting, above the invoice facts."
                error={errors.emailMessage ?? null}
              >
                {({ inputId, invalid }) => (
                  <Textarea
                    id={inputId}
                    invalid={invalid}
                    value={emailMessage}
                    maxLength={4000}
                    onChange={(event) => setEmailMessage(event.target.value)}
                    data-testid="recurring-email-message"
                  />
                )}
              </Field>
            </div>
          ) : null}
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
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => router.push(routes.recurring())}>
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
          data-testid="recurring-save"
        >
          Save
        </Button>
      </div>
    </div>
  );
}

/** "Make due drafts now": the same run the scheduler does, for today. Running it twice makes nothing new. */
export function RunRecurringButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="secondary"
      leadingIcon={<Sparkles aria-hidden />}
      loading={pending}
      data-testid="run-recurring"
      onClick={() =>
        startTransition(async () => {
          const result = await runRecurringNowAction();
          if (!result.ok) return void toast.error(result.error.message);
          const { made, closedMonth, failed, sent, sendFailed } = result.data;
          const drafts = made - sent;
          toast.success(
            made === 0
              ? 'Nothing is due today. Every run due is already made.'
              : [
                  sent > 0 ? `${sent} sent on ${sent === 1 ? 'its' : 'their'} own` : null,
                  drafts > 0
                    ? `${drafts} ${drafts === 1 ? 'draft' : 'drafts'} made. Check them in Drafts, then send`
                    : null,
                ]
                  .filter(Boolean)
                  .join('. ') + '.',
          );
          if (sendFailed > 0)
            toast.error(
              `${sendFailed} ${sendFailed === 1 ? 'invoice' : 'invoices'} could not send on ${sendFailed === 1 ? 'its' : 'their'} own and ${sendFailed === 1 ? 'waits' : 'wait'} in Drafts.`,
            );
          if (failed > 0)
            toast.error(
              `${failed} recurring ${failed === 1 ? 'invoice' : 'invoices'} could not run. Open ${failed === 1 ? 'it' : 'them'} and check the customer and accounts.`,
            );
          if (closedMonth > 0)
            toast.info(
              `${closedMonth} ${closedMonth === 1 ? 'run came' : 'runs came'} in after the month was closed and ${closedMonth === 1 ? 'was' : 'were'} skipped.`,
            );
          router.refresh();
        })
      }
    >
      Make due drafts now
    </Button>
  );
}
