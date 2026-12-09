'use client';
/**
 * Ask for time off (docs/crew/SPEC.md 4.8). Used three ways: a person in My work asks for themselves;
 * a supervisor enters it for someone on Time off or the person page, and may approve it in the same
 * step. As the form fills in, Crew shows exactly what it uses: the work days and hours (from the
 * schedule), the balance before and after, the shifts it would clear, and anything that stops it.
 */
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarCheck, CalendarOff, Send } from 'lucide-react';
import {
  Button,
  Checkbox,
  Combobox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  IsoDatePicker,
  Select,
  Textarea,
  ToggleGroup,
} from '@/components/ui';
import { previewTimeOffAction, requestTimeOffAction } from '@/server/actions/attendance';
import type { TimeOffPreview } from '@/server/domain/time-off';
import type { TimeOffTypeDto } from '@/server/domain/time-off-balances';
import { useRun } from '@/features/people/bits';
import { addDays, formatDate } from '@/lib/dates';
import { shortDay } from '@/lib/notices';
import { balanceText, hoursToMinutes } from '@/lib/time-off';
import { hoursText } from '@/lib/time/round';

export interface AskDialogProps {
  readonly types: readonly TimeOffTypeDto[];
  readonly today: string;
  /** Fixed person (the person page). Leave out with `people` to pick one, or with neither to ask for yourself. */
  readonly personId?: string | null;
  readonly personName?: string | null;
  readonly people?: readonly { readonly id: string; readonly name: string; readonly number: string }[];
  /** A supervisor entering it for someone. */
  readonly forSomeone?: boolean;
  readonly onClose: () => void;
}

export function AskDialog({
  types,
  today,
  personId,
  personName,
  people,
  forSomeone = false,
  onClose,
}: AskDialogProps) {
  const { run, pending, fields } = useRun();
  const [who, setWho] = useState<string | null>(personId ?? null);
  const [typeId, setTypeId] = useState<string>(types[0]?.id ?? '');
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [mode, setMode] = useState<'full' | 'hours'>('full');
  const [hours, setHours] = useState('4');
  const [reason, setReason] = useState('');
  const [approveNow, setApproveNow] = useState(forSomeone);
  const [clearShifts, setClearShifts] = useState(true);
  const [result, setResult] = useState<{
    readonly key: string;
    readonly preview: TimeOffPreview | null;
    readonly error: string | null;
  } | null>(null);

  const minutesPerDay = mode === 'hours' ? hoursToMinutes(hours) : null;
  const lastDay = end && start && end >= start ? end : start;
  const ready = Boolean(
    typeId &&
    start &&
    lastDay &&
    (!forSomeone || who) &&
    (mode === 'full' || (minutesPerDay !== null && minutesPerDay >= 15)),
  );
  const input = useMemo(
    () =>
      ready
        ? { personId: forSomeone ? who : null, typeId, startDate: start!, endDate: lastDay!, minutesPerDay }
        : null,
    [ready, forSomeone, who, typeId, start, lastDay, minutesPerDay],
  );

  const key = input ? JSON.stringify(input) : '';
  useEffect(() => {
    if (!input) return;
    let live = true;
    const asked = JSON.stringify(input);
    const timer = window.setTimeout(() => {
      void previewTimeOffAction(input).then((answer) => {
        if (!live) return;
        setResult(
          answer.ok
            ? { key: asked, preview: answer.data, error: null }
            : { key: asked, preview: null, error: answer.error.message },
        );
      });
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [input]);
  const current = result && result.key === key ? result : null;
  const preview = current?.preview ?? null;
  const previewError = current?.error ?? null;

  const type = types.find((entry) => entry.id === typeId);
  const blocked = Boolean(
    preview && (preview.overlaps > 0 || (approveNow && preview.lockedWeeks.length > 0)),
  );
  const save = async () => {
    if (!input) return;
    const done = await run(
      'ask',
      () =>
        requestTimeOffAction({
          ...input,
          reason: reason || null,
          approveNow: forSomeone && approveNow,
          clearShifts: clearShifts && mode === 'full',
        }),
      {
        success:
          forSomeone && approveNow
            ? 'Time off approved'
            : forSomeone
              ? 'Time off entered. It waits for a decision.'
              : 'Asked. Your supervisor will decide.',
        failure: 'That did not save',
      },
    );
    if (done) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="md" data-testid="ask-dialog">
        <DialogHeader
          title={forSomeone ? 'Enter time off' : 'Ask for time off'}
          description={
            forSomeone
              ? `${personName ?? 'Pick a person'}. Crew works out the hours from their schedule.`
              : 'Pick the days. Crew works out the hours from your schedule, and your supervisor decides.'
          }
        />
        <DialogBody className="flex flex-col gap-4">
          {forSomeone && !personId && people ? (
            <Field label="Who" required error={fields.personId ?? null}>
              {({ inputId }) => (
                <Combobox
                  id={inputId}
                  value={who}
                  onValueChange={setWho}
                  placeholder="Pick a person"
                  searchPlaceholder="Name or number"
                  options={people.map((person) => ({
                    value: person.id,
                    label: person.name,
                    description: person.number,
                    keywords: [person.number],
                  }))}
                />
              )}
            </Field>
          ) : null}
          <Field label="Kind of time off" required error={fields.typeId ?? null}>
            {({ inputId }) => (
              <Select
                id={inputId}
                value={typeId}
                onValueChange={setTypeId}
                options={types.map((entry) => ({
                  value: entry.id,
                  label: entry.name,
                  description: `${entry.paid ? 'Paid' : 'Unpaid'}${entry.usesBalance ? ', uses a balance' : ''}`,
                }))}
                data-testid="ask-type"
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="First day off" required error={fields.startDate ?? null}>
              {({ inputId }) => (
                <IsoDatePicker
                  id={inputId}
                  value={start}
                  min={forSomeone ? addDays(today, -60) : addDays(today, -14)}
                  onChange={(value) => {
                    setStart(value);
                    if (value && (!end || end < value)) setEnd(value);
                  }}
                  aria-label="First day off"
                />
              )}
            </Field>
            <Field
              label="Last day off"
              required
              hint="The same day for one day off."
              error={fields.endDate ?? null}
            >
              {({ inputId }) => (
                <IsoDatePicker
                  id={inputId}
                  value={end}
                  onChange={setEnd}
                  min={start}
                  aria-label="Last day off"
                />
              )}
            </Field>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <ToggleGroup
              label="How long each day"
              value={mode}
              onValueChange={setMode}
              options={[
                { value: 'full', label: 'Full days' },
                { value: 'hours', label: 'Some hours' },
              ]}
            />
            {mode === 'hours' ? (
              <Field label="Hours each day" error={fields.minutesPerDay ?? null} className="w-32">
                {({ inputId, invalid }) => (
                  <Input
                    id={inputId}
                    inputMode="decimal"
                    invalid={invalid}
                    value={hours}
                    onChange={(event) => setHours(event.target.value)}
                  />
                )}
              </Field>
            ) : null}
          </div>
          <Field label={forSomeone ? 'Note (optional)' : 'Anything your supervisor should know (optional)'}>
            {({ inputId }) => (
              <Textarea
                id={inputId}
                rows={2}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            )}
          </Field>

          <PreviewBox preview={preview} error={previewError} usesBalance={type?.usesBalance ?? false} />

          {forSomeone ? (
            <div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-sunken p-3">
              <Checkbox
                label="Approve it now"
                description="You decide time off for this person. Leave it off to let it wait on the Time off page."
                checked={approveNow}
                onCheckedChange={(on) => setApproveNow(on === true)}
              />
              {preview && preview.shifts.length > 0 && mode === 'full' ? (
                <Checkbox
                  label={`Take them off ${preview.shifts.length === 1 ? 'the shift' : `the ${preview.shifts.length} shifts`} on those days`}
                  description="The slots stay open so you can fill them."
                  checked={clearShifts}
                  onCheckedChange={(on) => setClearShifts(on === true)}
                />
              ) : null}
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'ask'}
            disabled={!ready || blocked}
            onClick={() => void save()}
            leadingIcon={forSomeone && approveNow ? <CalendarCheck aria-hidden /> : <Send aria-hidden />}
            data-testid="ask-save"
          >
            {forSomeone ? (approveNow ? 'Save and approve' : 'Save') : 'Ask for it'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PreviewBox({
  preview,
  error,
  usesBalance,
}: {
  readonly preview: TimeOffPreview | null;
  readonly error: string | null;
  readonly usesBalance: boolean;
}) {
  if (error) {
    return (
      <p
        className="flex items-start gap-2 rounded-lg border border-warning/45 bg-warning-subtle px-3 py-2 text-sm text-warning-text"
        role="alert"
      >
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        {error}
      </p>
    );
  }
  if (!preview)
    return (
      <p className="rounded-lg border border-dashed border-border-default px-3 py-2 text-sm text-fg-muted">
        Pick the days to see the hours it uses.
      </p>
    );
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-panel px-3 py-2 text-sm"
      data-testid="ask-preview"
      aria-live="polite"
    >
      <p className="flex items-center gap-2 font-medium text-fg">
        <CalendarOff aria-hidden className="size-4 text-icon" />
        {preview.days.length === 0
          ? 'No work days in that range, so it uses no hours.'
          : `${preview.days.length} work ${preview.days.length === 1 ? 'day' : 'days'}, ${hoursText(preview.totalMinutes)} hours`}
      </p>
      {preview.days.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {preview.days.slice(0, 14).map((day) => (
            <li
              key={day.date}
              className="rounded-md bg-sunken px-1.5 py-0.5 text-xs text-fg-secondary tabular-nums"
            >
              {shortDay(day.date)}: {hoursText(day.minutes)}
              {day.fromShift ? '' : ' (no shift yet)'}
            </li>
          ))}
          {preview.days.length > 14 ? (
            <li className="text-xs text-fg-muted">and {preview.days.length - 14} more</li>
          ) : null}
        </ul>
      ) : null}
      {usesBalance && preview.balanceBefore !== null && preview.balanceAfter !== null ? (
        <p
          className={preview.balanceAfter < 0 ? 'font-medium text-warning-text' : 'text-fg-secondary'}
          data-testid="ask-balance"
        >
          Balance: {balanceText(preview.balanceBefore)} now, {balanceText(preview.balanceAfter)} after.
          {preview.balanceAfter < 0 ? ' That goes below zero. A supervisor can still approve it.' : ''}
        </p>
      ) : null}
      {preview.shifts.length > 0 ? (
        <p className="text-fg-secondary">
          On the schedule those days:{' '}
          {preview.shifts.map((shift) => `${shortDay(shift.workDate)} ${shift.time}`).join(', ')}.
        </p>
      ) : null}
      {preview.overlaps > 0 ? (
        <p className="font-medium text-warning-text">
          Time off is already asked for or approved on some of those days. Cancel that one first.
        </p>
      ) : null}
      {preview.lockedWeeks.length > 0 ? (
        <p className="font-medium text-warning-text">
          The week of {formatDate(preview.lockedWeeks[0]!)} is approved for payroll. Payroll must reopen it
          before this can be approved.
        </p>
      ) : null}
    </div>
  );
}
