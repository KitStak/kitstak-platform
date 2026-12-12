'use client';
/**
 * Repeating company costs (docs/integration/OVERHEAD.md O5): rent, insurance and other costs that
 * come back every month. The 15 minute check makes one company cost a month for each, dated on its
 * day. With KitStak Ledger connected, Ledger's recurring bills do this job, so adding is hidden.
 */
import { useState } from 'react';
import { CalendarClock, Pause, Pencil, Play, Plus, Repeat2 } from 'lucide-react';
import {
  Badge,
  Button,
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
  toast,
} from '@/components/ui';
import { centsText, readMoney } from '@/features/costs/ledger-kit';
import { COMPANY_COST_CATEGORIES } from '@/lib/constants';
import { takeoverMonth } from '@/lib/overhead';
import { shortDate } from '@/lib/profit/calendar';
import type { CompanyCostCategoryKey, OverheadDTO, RecurringCostDTO } from '@/lib/types';
import { saveRecurringCostAction, setRecurringCostActiveAction } from '@/server/actions/overhead';
import { categoryLabel, money, monthLabel, runDayLabel } from './overhead-format';

interface Site {
  readonly id: string;
  readonly name: string;
}

interface Draft {
  readonly id: string | null;
  readonly version: number | null;
  readonly category: CompanyCostCategoryKey;
  readonly amount: string;
  readonly vendor: string;
  readonly note: string;
  readonly day: string;
  readonly startsOn: string | null;
  readonly endsOn: string | null;
  readonly siteId: string | null;
}

type FieldName =
  'category' | 'amount' | 'day' | 'startsOn' | 'endsOn' | 'siteId' | 'vendor' | 'note' | 'form';

const LAST_DAY = 'last';
const DAY_OPTIONS = [
  { value: LAST_DAY, label: 'Last day of the month' },
  ...Array.from({ length: 28 }, (_, index) => ({ value: String(index + 1), label: `Day ${index + 1}` })),
];

const toDraft = (row: RecurringCostDTO): Draft => ({
  id: row.id,
  version: row.version,
  category: row.category,
  amount: centsText(row.amountCents),
  vendor: row.vendor ?? '',
  note: row.note ?? '',
  day: row.dayOfMonth === null ? LAST_DAY : String(row.dayOfMonth),
  startsOn: row.startsOn,
  endsOn: row.endsOn,
  siteId: row.siteId,
});

function statusOf(
  row: RecurringCostDTO,
  today: string,
): { label: string; tone: 'success' | 'neutral' | 'warning' } {
  if (row.endsOn && row.endsOn < today && row.nextRunDate === null)
    return { label: 'Ended', tone: 'neutral' };
  if (!row.active) return { label: 'Paused', tone: 'warning' };
  return { label: 'Active', tone: 'success' };
}

export function RecurringPanel({
  data,
  sites,
  canManage,
  onChanged,
}: {
  readonly data: OverheadDTO;
  readonly sites: readonly Site[];
  readonly canManage: boolean;
  readonly onChanged: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canAdd = canManage && !data.ledgerConnected;
  const blank: Draft = {
    id: null,
    version: null,
    category: 'rent',
    amount: '',
    vendor: '',
    note: '',
    day: '1',
    startsOn: data.today,
    endsOn: null,
    siteId: null,
  };

  const setActive = async (row: RecurringCostDTO, active: boolean) => {
    setBusy(row.id);
    try {
      const result = await setRecurringCostActiveAction({ id: row.id, active, version: row.version });
      if (!result.ok) {
        toast.error(active ? "Couldn't start it again" : "Couldn't pause it", result.error.message);
        return;
      }
      await onChanged();
      const name = `${categoryLabel(row.category)}${row.vendor ? `, ${row.vendor}` : ''}`;
      toast.undo(active ? 'Repeating cost started again' : 'Repeating cost paused', {
        description: active
          ? `${name}. Missed months are made on the next check.`
          : `${name}. No new costs are made until you start it again.`,
        onUndo: async () => {
          const back = await setRecurringCostActiveAction({
            id: row.id,
            active: !active,
            version: result.data.version,
          });
          if (!back.ok) throw new Error(back.error.message);
          await onChanged();
        },
      });
    } catch {
      toast.error('Check your connection and try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby="overhead-repeating"
      className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-panel p-4 shadow-xs"
      data-testid="overhead-repeating"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="overhead-repeating" className="text-md font-semibold text-fg">
            Repeating costs
          </h2>
          <p className="text-sm text-fg-secondary">
            Costs that come back every month, like rent or insurance. Pulse adds each one as a company cost on
            its day.
          </p>
        </div>
        {canAdd ? (
          <Button
            leadingIcon={<Plus aria-hidden />}
            onClick={() => setDraft(blank)}
            data-testid="overhead-repeating-add"
          >
            Add a repeating cost
          </Button>
        ) : null}
      </header>

      {data.ledgerConnected ? (
        <p
          className="flex items-start gap-2 rounded-lg border border-border-subtle bg-sunken px-3 py-2.5 text-sm text-fg-secondary"
          data-testid="overhead-ledger-note"
        >
          <Repeat2 aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
          <span>
            KitStak Ledger is connected, so its recurring bills now make your repeating costs and send them
            here. Pulse makes none of its own, so nothing counts twice. Set them up in Ledger under Bills,
            then Recurring.
          </span>
        </p>
      ) : null}

      {data.recurring.length === 0 ? (
        data.ledgerConnected ? null : (
          <div
            className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border-subtle px-4 py-4 text-sm text-fg-secondary"
            data-testid="overhead-repeating-empty"
          >
            <p>
              <span className="font-medium text-fg">No repeating costs yet.</span> Add your rent once, with
              the day it is due, and Pulse adds it every month from then on. Months that are closed are
              skipped.
            </p>
            {!canManage ? <p className="text-xs text-fg-muted">A manager sets these up.</p> : null}
          </div>
        )
      ) : (
        <ul className="flex flex-col divide-y divide-border-subtle" data-testid="overhead-repeating-list">
          {data.recurring.map((row) => {
            const status = statusOf(row, data.today);
            const ended = status.label === 'Ended';
            return (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5"
                data-testid="overhead-repeating-row"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                    {categoryLabel(row.category)}
                    {row.vendor ? <span className="font-normal text-fg-secondary">{row.vendor}</span> : null}
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
                    <span>{runDayLabel(row.dayOfMonth)}</span>
                    <span>
                      From {shortDate(row.startsOn)}
                      {row.endsOn ? ` to ${shortDate(row.endsOn)}` : ''}
                    </span>
                    {row.lastMadeMonth ? (
                      <span>Last made for {monthLabel(row.lastMadeMonth)}</span>
                    ) : (
                      <span>None made yet</span>
                    )}
                    {row.active && row.nextRunDate ? (
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock aria-hidden className="size-3.5" />
                        {row.nextRunDate <= data.today
                          ? 'Made on the next check'
                          : `Next on ${shortDate(row.nextRunDate)}`}
                      </span>
                    ) : null}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm font-semibold text-fg tabular-nums">
                    {money(row.amountCents, row.moneyHidden)}
                  </span>
                  {canManage && !ended ? (
                    <>
                      {!data.ledgerConnected ? (
                        <IconButton
                          label={`Change the repeating ${categoryLabel(row.category).toLowerCase()} cost`}
                          variant="ghost"
                          size="sm"
                          icon={<Pencil aria-hidden />}
                          onClick={() => setDraft(toDraft(row))}
                          data-testid="overhead-repeating-edit"
                        />
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={busy === row.id}
                        leadingIcon={row.active ? <Pause aria-hidden /> : <Play aria-hidden />}
                        onClick={() => void setActive(row, !row.active)}
                        data-testid="overhead-repeating-toggle"
                      >
                        {row.active ? 'Pause' : 'Start again'}
                      </Button>
                    </>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {draft ? (
        <RecurringDialog
          key={draft.id ?? 'new'}
          start={draft}
          sites={sites}
          today={data.today}
          pulseSince={data.repeatsPulseSince}
          onClose={() => setDraft(null)}
          onSaved={async (saved, wasNew) => {
            setDraft(null);
            await onChanged();
            toast.success(
              wasNew ? 'Repeating cost added' : 'Repeating cost changed',
              saved.nextRunDate
                ? saved.nextRunDate <= data.today
                  ? 'Pulse adds the months that are due on the next check, within 15 minutes.'
                  : `The next one is made on ${shortDate(saved.nextRunDate)}.`
                : undefined,
            );
          }}
        />
      ) : null}
    </section>
  );
}

function RecurringDialog({
  start,
  sites,
  today,
  pulseSince,
  onClose,
  onSaved,
}: {
  readonly start: Draft;
  readonly sites: readonly Site[];
  readonly today: string;
  /** The day Pulse took the repeating costs back from KitStak Ledger (F-130), or null. */
  readonly pulseSince: string | null;
  readonly onClose: () => void;
  readonly onSaved: (saved: RecurringCostDTO, wasNew: boolean) => Promise<void>;
}) {
  const [draft, setDraft] = useState(start);
  const [error, setError] = useState<{ field: FieldName; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const editing = start.id !== null;
  const takeover = takeoverMonth(pulseSince);
  const errorFor = (field: FieldName) => (error?.field === field ? error.message : null);
  const update = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setError(null);
  };

  const submit = async () => {
    const amountCents = readMoney(draft.amount);
    if (amountCents === null || amountCents <= 0)
      return setError({ field: 'amount', message: 'Type the amount each month, like 2500.' });
    if (!draft.startsOn) return setError({ field: 'startsOn', message: 'Pick the first day it counts.' });
    if (draft.endsOn && draft.endsOn < draft.startsOn)
      return setError({ field: 'endsOn', message: 'The last day must be on or after the first day.' });
    setSaving(true);
    setError(null);
    try {
      const result = await saveRecurringCostAction({
        id: draft.id,
        version: draft.version,
        category: draft.category,
        amountCents,
        vendor: draft.vendor.trim() || null,
        note: draft.note.trim() || null,
        dayOfMonth: draft.day === LAST_DAY ? null : Number(draft.day),
        startsOn: draft.startsOn,
        endsOn: draft.endsOn,
        siteId: draft.siteId,
      });
      if (!result.ok) {
        const fields = result.error.fields ?? {};
        const field = (
          ['amount', 'category', 'day', 'startsOn', 'endsOn', 'siteId', 'vendor', 'note'] as const
        ).find((name) => fields[name === 'amount' ? 'amountCents' : name === 'day' ? 'dayOfMonth' : name]);
        setError({ field: field ?? 'form', message: result.error.message });
        return;
      }
      await onSaved(result.data, !editing);
    } catch {
      setError({ field: 'form', message: 'Check your connection and try again.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent size="md" data-testid="overhead-repeating-dialog">
        <DialogHeader
          title={editing ? 'Change this repeating cost' : 'Add a repeating cost'}
          description="Pulse adds it as a company cost once a month, on the day you pick. A change counts from the next cost it makes."
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogBody className="flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="What for" required error={errorFor('category')}>
                {({ inputId, invalid }) => (
                  <Select
                    id={inputId}
                    value={draft.category}
                    invalid={invalid}
                    onValueChange={(value) => update({ category: value as CompanyCostCategoryKey })}
                    options={COMPANY_COST_CATEGORIES.map((value) => ({ value, label: categoryLabel(value) }))}
                  />
                )}
              </Field>
              <Field label="Amount each month" required error={errorFor('amount')} hint="In dollars.">
                {({ inputId, describedBy, invalid }) => (
                  <Input
                    id={inputId}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    inputMode="decimal"
                    autoFocus
                    value={draft.amount}
                    onChange={(event) => update({ amount: event.target.value })}
                    placeholder="2500"
                    data-testid="overhead-repeating-amount"
                  />
                )}
              </Field>
            </div>
            <Field
              label="Paid to"
              error={errorFor('vendor')}
              hint="Optional, like the landlord or the insurance company."
            >
              {({ inputId, describedBy, invalid }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  value={draft.vendor}
                  onChange={(event) => update({ vendor: event.target.value })}
                  maxLength={200}
                />
              )}
            </Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Day of the month" error={errorFor('day')}>
                {({ inputId, invalid }) => (
                  <Select
                    id={inputId}
                    value={draft.day}
                    invalid={invalid}
                    onValueChange={(value) => update({ day: value })}
                    options={DAY_OPTIONS}
                  />
                )}
              </Field>
              <Field label="First day it counts" required error={errorFor('startsOn')}>
                {({ inputId }) => (
                  <IsoDatePicker
                    id={inputId}
                    value={draft.startsOn}
                    onChange={(value) => update({ startsOn: value })}
                  />
                )}
              </Field>
              <Field label="Last day it counts" error={errorFor('endsOn')} hint="Leave empty to keep going.">
                {({ inputId }) => (
                  <IsoDatePicker
                    id={inputId}
                    value={draft.endsOn}
                    onChange={(value) => update({ endsOn: value })}
                    clearable
                  />
                )}
              </Field>
            </div>
            {sites.length > 1 ? (
              <Field
                label="Site"
                error={errorFor('siteId')}
                hint="Optional. Leave it on the whole company unless the cost belongs to one site."
              >
                {({ inputId, describedBy }) => (
                  <Select
                    id={inputId}
                    aria-describedby={describedBy}
                    value={draft.siteId ?? 'company'}
                    onValueChange={(value) => update({ siteId: value === 'company' ? null : value })}
                    options={[
                      { value: 'company', label: 'The whole company' },
                      ...sites.map((site) => ({ value: site.id, label: site.name })),
                    ]}
                  />
                )}
              </Field>
            ) : null}
            <Field label="Note" error={errorFor('note')}>
              {({ inputId, invalid }) => (
                <Input
                  id={inputId}
                  invalid={invalid}
                  value={draft.note}
                  onChange={(event) => update({ note: event.target.value })}
                  maxLength={1000}
                />
              )}
            </Field>
            {draft.startsOn && draft.startsOn < today && !editing ? (
              <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-fg-secondary">
                {takeover && draft.startsOn < takeover
                  ? `The first day is before ${monthLabel(takeover)}, when Pulse took the repeating costs back from KitStak Ledger. Pulse adds the months from ${monthLabel(takeover)} on, up to 12 at a time, and leaves ${monthLabel(takeover)} out if Ledger already counted this kind of cost there. Closed months are skipped.`
                  : 'The first day is in the past, so Pulse also adds the months since then, up to 12 at a time. Closed months are skipped.'}
              </p>
            ) : null}
            {error?.field === 'form' ? (
              <p role="alert" className="text-sm text-danger-text">
                {error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={saving} data-testid="overhead-repeating-save">
              {editing ? 'Save changes' : 'Add repeating cost'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
