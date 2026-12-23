'use client';
/** Add or change one production line: name, work days, rate, downtime, changeover, variants and days off. */
import { useState } from 'react';
import { shortDate } from '@kitstak/programs-engine';
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  IsoDatePicker,
  cn,
  toast,
} from '@/components/ui';
import type { VariantDTO } from '@/lib/program-types';
import { lineDayCapacity } from '@/lib/production-schedule';
import { saveLineAction } from '@/server/actions/production-lines';
import type { LineDTO, LineDownRangeDTO } from '@/server/domain/programs/lines';
import { WEEKDAY_SHORT, WEEK_ORDER } from '../editors/schedule-model';

type Result<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly error: { readonly message: string; readonly fields?: Record<string, string> };
    };

interface Form {
  name: string;
  ownDays: boolean;
  workingDays: number[];
  rate: string;
  hours: string;
  downtime: string;
  changeover: string;
  variantIds: string[];
  daysOff: string[];
  downRanges: LineDownRangeDTO[];
}

function formFor(line: LineDTO | null, programDays: readonly number[]): Form {
  return {
    name: line?.name ?? '',
    ownDays: Boolean(line?.workingDays),
    workingDays: [...(line?.workingDays ?? programDays)],
    rate: line?.ratePerHour === null || line?.ratePerHour === undefined ? '' : String(line.ratePerHour),
    hours: String(line?.hoursPerDay ?? 8),
    downtime: String(line?.downtimeMinutes ?? 0),
    changeover: String(line?.changeoverMinutes ?? 0),
    variantIds: [...(line?.variantIds ?? [])],
    daysOff: [...(line?.daysOff ?? [])],
    downRanges: [...(line?.downRanges ?? [])],
  };
}

const toNumber = (value: string) => (value.trim() === '' ? NaN : Number(value));

export function LineDialog({
  programKey,
  line,
  open,
  onOpenChange,
  variants,
  programDays,
  unit,
  onSaved,
}: {
  readonly programKey: string;
  readonly line: LineDTO | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly variants: readonly VariantDTO[];
  readonly programDays: readonly number[];
  readonly unit: string;
  readonly onSaved: () => void;
}) {
  const [form, setForm] = useState<Form>(() => formFor(line, programDays));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState<{ from: string | null; to: string | null; reason: string }>({
    from: null,
    to: null,
    reason: '',
  });
  const set = (patch: Partial<Form>) => setForm((prev) => ({ ...prev, ...patch }));

  const rate = form.rate.trim() === '' ? null : toNumber(form.rate);
  const hours = toNumber(form.hours);
  const downtime = toNumber(form.downtime);
  const changeover = toNumber(form.changeover);
  const preview =
    rate !== null && rate > 0 && hours > 0 && downtime >= 0
      ? lineDayCapacity({
          id: 'preview',
          name: form.name,
          workingDays: null,
          daysOff: [],
          downRanges: [],
          ratePerHour: rate,
          hoursPerDay: hours,
          downtimeMinutes: downtime,
          changeoverMinutes: changeover >= 0 ? changeover : 0,
          variantIds: [],
        })
      : null;

  async function save() {
    setBusy(true);
    setErrors({});
    const result = (await saveLineAction({
      key: programKey,
      target: line ? { id: line.id, version: line.version } : undefined,
      line: {
        name: form.name,
        workingDays: form.ownDays ? form.workingDays : null,
        daysOff: form.daysOff,
        downRanges: form.downRanges,
        ratePerHour: rate,
        hoursPerDay: hours,
        downtimeMinutes: downtime,
        changeoverMinutes: changeover,
        variantIds: form.variantIds,
      },
    })) as Result<LineDTO>;
    setBusy(false);
    if (!result.ok) {
      setErrors(result.error.fields ?? {});
      toast.error("Couldn't save the line", result.error.message);
      return;
    }
    toast.success(`Saved ${result.data.name}`);
    onSaved();
    onOpenChange(false);
  }

  const numberField = (
    label: string,
    field: 'rate' | 'hours' | 'downtime' | 'changeover',
    error?: string,
  ) => (
    <Field label={label} error={error}>
      {({ inputId }) => (
        <Input
          id={inputId}
          inputMode="decimal"
          value={form[field]}
          onChange={(event) => set({ [field]: event.target.value } as Partial<Form>)}
          className="tabular-nums"
        />
      )}
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader title={line ? `Edit ${line.name}` : 'Add a line'} />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void save();
          }}
        >
          <DialogBody className="space-y-5">
            <Field label="Line name" error={errors.name}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  value={form.name}
                  maxLength={80}
                  autoFocus
                  onChange={(event) => set({ name: event.target.value })}
                />
              )}
            </Field>

            <div className="space-y-2">
              <Checkbox
                label="Use its own work days"
                checked={form.ownDays}
                onCheckedChange={(value) => set({ ownDays: value === true })}
              />
              {form.ownDays && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Work days">
                  {WEEK_ORDER.map((day) => {
                    const on = form.workingDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          set({
                            workingDays: on
                              ? form.workingDays.filter((d) => d !== day)
                              : [...form.workingDays, day],
                          })
                        }
                        className={cn(
                          'h-8 min-w-11 rounded-md border bg-panel px-2 text-xs outline-none focus-visible:outline-2 focus-visible:outline-focus',
                          on
                            ? 'border-primary font-semibold text-fg'
                            : 'border-border-default font-medium text-fg-secondary hover:border-border-strong',
                        )}
                      >
                        {WEEKDAY_SHORT[day]}
                      </button>
                    );
                  })}
                </div>
              )}
              {errors.workingDays && <p className="text-xs text-danger-text">{errors.workingDays}</p>}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {numberField(`Standard rate (${unit} per hour)`, 'rate', errors.ratePerHour)}
              {numberField('Hours a day', 'hours', errors.hoursPerDay)}
              {numberField('Downtime a day (minutes)', 'downtime', errors.downtimeMinutes)}
              {numberField('Changeover (minutes)', 'changeover', errors.changeoverMinutes)}
            </div>
            <p className="text-sm text-fg-secondary tabular-nums">
              {preview === null
                ? 'A day · Not set'
                : `A day · About ${preview.toLocaleString('en-US', { maximumFractionDigits: 1 })} ${unit}`}
            </p>

            {variants.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-fg">Variants it can build</legend>
                <p className="text-xs text-fg-muted">Leave all unchecked if it can build every variant.</p>
                <div className="grid max-h-48 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {variants.map((variant) => (
                    <Checkbox
                      key={variant.id}
                      label={variant.name}
                      checked={form.variantIds.includes(variant.id)}
                      onCheckedChange={(value) =>
                        set({
                          variantIds:
                            value === true
                              ? [...form.variantIds, variant.id]
                              : form.variantIds.filter((id) => id !== variant.id),
                        })
                      }
                    />
                  ))}
                </div>
              </fieldset>
            )}

            <div className="space-y-2">
              <span className="text-sm font-medium text-fg">Days off</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {[...form.daysOff].sort().map((day) => (
                  <span
                    key={day}
                    className="inline-flex items-center gap-1 rounded-md border border-border-subtle py-0.5 pr-1 pl-2 text-xs text-fg tabular-nums"
                  >
                    {shortDate(day)} {day.slice(0, 4)}
                    <button
                      type="button"
                      className="px-1 text-fg-muted hover:text-fg"
                      aria-label={`Remove ${shortDate(day)}`}
                      onClick={() => set({ daysOff: form.daysOff.filter((d) => d !== day) })}
                    >
                      Remove
                    </button>
                  </span>
                ))}
                <span className="w-40">
                  <IsoDatePicker
                    value={null}
                    onChange={(day) => {
                      if (day && !form.daysOff.includes(day)) set({ daysOff: [...form.daysOff, day] });
                    }}
                    placeholder="Add a day off"
                    aria-label="Add a day off"
                  />
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-fg">Down for repairs</span>
              {form.downRanges.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {form.downRanges.map((r, index) => (
                    <li key={`${r.from}-${r.to}-${index}`} className="flex items-center gap-2 tabular-nums">
                      <span>
                        {shortDate(r.from)} to {shortDate(r.to)}
                        {r.reason ? ` · ${r.reason}` : ''}
                      </span>
                      <button
                        type="button"
                        className="text-xs text-fg-muted hover:text-fg"
                        onClick={() => set({ downRanges: form.downRanges.filter((_, i) => i !== index) })}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <span className="w-36">
                  <IsoDatePicker
                    value={range.from}
                    onChange={(from) => setRange((prev) => ({ ...prev, from }))}
                    placeholder="From"
                    aria-label="Down from"
                  />
                </span>
                <span className="w-36">
                  <IsoDatePicker
                    value={range.to}
                    onChange={(to) => setRange((prev) => ({ ...prev, to }))}
                    placeholder="To"
                    aria-label="Down to"
                  />
                </span>
                <Input
                  className="w-48"
                  placeholder="Reason"
                  aria-label="Reason"
                  maxLength={120}
                  value={range.reason}
                  onChange={(event) => setRange((prev) => ({ ...prev, reason: event.target.value }))}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!range.from || !range.to || range.from > range.to}
                  onClick={() => {
                    if (!range.from || !range.to) return;
                    set({
                      downRanges: [
                        ...form.downRanges,
                        { from: range.from, to: range.to, reason: range.reason.trim() || null },
                      ],
                    });
                    setRange({ from: null, to: null, reason: '' });
                  }}
                >
                  Add
                </Button>
              </div>
              {errors.downRanges && <p className="text-xs text-danger-text">{errors.downRanges}</p>}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || form.name.trim() === ''}>
              {line ? 'Save' : 'Add line'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
