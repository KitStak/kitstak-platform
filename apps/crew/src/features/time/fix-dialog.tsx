'use client';
/**
 * Fix a time card (docs/crew/SPEC.md 4.6 and 6.1 `/time/[personId]`): add a missing punch, change a
 * punch's time, kind or area, or remove a wrong one. Every fix needs a reason from the picker and a
 * few words, and keeps the original punch: the time card shows it struck through with the fix beside it.
 */
import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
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
  Select,
  Textarea,
} from '@/components/ui';
import { editPunchAction } from '@/server/actions/time';
import { useRun } from '@/features/people/bits';
import { formatDate } from '@/lib/dates';
import {
  EDIT_REASON_CODES,
  EDIT_REASON_LABELS,
  suggestedPunch,
  suggestedReason,
  type EditKind,
  type EditReasonCode,
} from '@/lib/time/edits';

export type FixPunchKind = 'in' | 'out' | 'break_start' | 'break_end' | 'switch';

export interface FixTarget {
  readonly personId: string;
  readonly personName: string;
  readonly workDate: string;
  readonly action: EditKind;
  /** The punch to change or remove. */
  readonly punch?: {
    readonly id: string;
    readonly kind: FixPunchKind;
    readonly breakKind: string | null;
    readonly label: string;
    readonly time: string;
    readonly clock24: string;
    readonly areaId: string | null;
    readonly nextDay: boolean;
  } | null;
  /** The exception being fixed, to preselect the punch and reason. */
  readonly exception?: string | null;
  /** A time to start from (`HH:MM`), like the shift end. */
  readonly suggestedTime?: string | null;
  readonly addKind?: FixPunchKind | null;
  /** A reason to preselect, when the caller knows better than the exception (the today board). */
  readonly reasonCode?: EditReasonCode | null;
}

const KIND_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: 'in', label: 'Clock in' },
  { value: 'out', label: 'Clock out' },
  { value: 'break_start:meal', label: 'Start meal break' },
  { value: 'break_start:rest', label: 'Start rest break' },
  { value: 'break_end', label: 'End break' },
  { value: 'switch', label: 'Switch area' },
];

const kindValue = (kind: FixPunchKind, breakKind: string | null | undefined) =>
  kind === 'break_start' ? `break_start:${breakKind === 'rest' ? 'rest' : 'meal'}` : kind;

export function FixDialog({
  target,
  areas,
  onClose,
}: {
  readonly target: FixTarget | null;
  readonly areas: readonly { readonly id: string; readonly name: string }[];
  readonly onClose: () => void;
}) {
  if (!target) return null;
  return (
    <FixForm
      key={`${target.action}:${target.punch?.id ?? target.workDate}`}
      target={target}
      areas={areas}
      onClose={onClose}
    />
  );
}

function FixForm({
  target,
  areas,
  onClose,
}: {
  readonly target: FixTarget;
  readonly areas: readonly { readonly id: string; readonly name: string }[];
  readonly onClose: () => void;
}) {
  const { run, pending, fields } = useRun();
  const startPunch = target.punch ?? null;
  const startKind = startPunch ? startPunch.kind : (target.addKind ?? suggestedPunch(target.exception));
  const [kind, setKind] = useState(() => kindValue(startKind, startPunch?.breakKind));
  const [time, setTime] = useState(() => (startPunch ? startPunch.clock24 : (target.suggestedTime ?? '')));
  const [nextDay, setNextDay] = useState(() => startPunch?.nextDay ?? false);
  const [areaId, setAreaId] = useState(() => startPunch?.areaId ?? '');
  const [reasonCode, setReasonCode] = useState<EditReasonCode>(
    () =>
      target.reasonCode ??
      (target.action === 'void' ? 'duplicate' : suggestedReason(target.exception, startKind)),
  );
  const [reason, setReason] = useState('');

  const isVoid = target.action === 'void';
  const [punchKind, breakKind] = kind.split(':') as [FixPunchKind, string | undefined];
  const showArea = !isVoid && (punchKind === 'in' || punchKind === 'switch') && areas.length > 0;
  const title = isVoid
    ? 'Remove this punch'
    : target.action === 'change'
      ? 'Change this punch'
      : 'Add a missing punch';
  const description = isVoid
    ? `${target.punch?.label ?? 'Punch'} at ${target.punch?.time ?? ''} on ${formatDate(target.workDate)}. The punch stays on record, struck through, with your reason.`
    : target.action === 'change'
      ? `${target.punch?.label ?? 'Punch'} at ${target.punch?.time ?? ''} on ${formatDate(target.workDate)}. The old time stays on record, struck through.`
      : `${target.personName}, ${formatDate(target.workDate)}. Crew never guesses a punch: you add it, with a reason.`;

  const save = async () => {
    const done = await run(
      'fix',
      () =>
        editPunchAction({
          personId: target.personId,
          workDate: target.workDate,
          action: target.action,
          punchId: target.punch?.id ?? null,
          kind: isVoid ? null : punchKind,
          breakKind: punchKind === 'break_start' ? (breakKind === 'rest' ? 'rest' : 'meal') : null,
          time: isVoid ? null : time,
          nextDay,
          ...(showArea ? { areaId: areaId || null } : {}),
          reasonCode,
          reason,
        }),
      {
        success: isVoid ? 'Punch removed' : target.action === 'change' ? 'Punch changed' : 'Punch added',
        failure: 'That fix did not save',
      },
    );
    if (done) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="md" data-testid="fix-dialog">
        <DialogHeader title={title} description={description} />
        <DialogBody className="flex flex-col gap-4">
          {!isVoid ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Punch" required>
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={kind}
                    onValueChange={setKind}
                    options={KIND_OPTIONS}
                    data-testid="fix-kind"
                  />
                )}
              </Field>
              <Field label="Time on the site clock" required error={fields.time ?? null}>
                {({ inputId, invalid }) => (
                  <Input
                    id={inputId}
                    type="time"
                    invalid={invalid}
                    value={time}
                    onChange={(event) => setTime(event.target.value)}
                    data-testid="fix-time"
                  />
                )}
              </Field>
            </div>
          ) : null}
          {!isVoid ? (
            <Checkbox
              label="This time is the next morning"
              description="For a night shift that ended after midnight. The hours still count on the day the shift started."
              checked={nextDay}
              onCheckedChange={(on) => setNextDay(on === true)}
            />
          ) : null}
          {showArea ? (
            <Field label="Area">
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={areaId || 'none'}
                  onValueChange={(value) => setAreaId(value === 'none' ? '' : value)}
                  options={[
                    { value: 'none', label: 'No area' },
                    ...areas.map((area) => ({ value: area.id, label: area.name })),
                  ]}
                />
              )}
            </Field>
          ) : null}
          <Field label="Why" required error={fields.reasonCode ?? null}>
            {({ inputId }) => (
              <Select
                id={inputId}
                value={reasonCode}
                onValueChange={(value) => setReasonCode(value as EditReasonCode)}
                options={EDIT_REASON_CODES.map((code) => ({ value: code, label: EDIT_REASON_LABELS[code] }))}
                data-testid="fix-reason-code"
              />
            )}
          </Field>
          <Field
            label="What happened"
            required
            hint="A few words payroll can read later, like: Left at 3:30, the lead saw it."
            error={fields.reason ?? null}
          >
            {({ inputId, invalid }) => (
              <Textarea
                id={inputId}
                invalid={invalid}
                rows={2}
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                data-testid="fix-reason"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={isVoid ? 'danger' : 'primary'}
            loading={pending === 'fix'}
            disabled={reason.trim().length < 3 || (!isVoid && !time)}
            onClick={() => void save()}
            data-testid="fix-save"
            leadingIcon={
              isVoid ? (
                <Trash2 aria-hidden />
              ) : target.action === 'change' ? (
                <Pencil aria-hidden />
              ) : (
                <Plus aria-hidden />
              )
            }
          >
            {isVoid ? 'Remove the punch' : target.action === 'change' ? 'Save the change' : 'Add the punch'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
