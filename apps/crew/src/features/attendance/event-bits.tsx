'use client';
/** Pieces shared by `/attendance` and the person Attendance tab: one event row, and the excuse, void and called out dialogs. */
import { useState } from 'react';
import Link from 'next/link';
import {
  AlarmClock,
  Ban,
  CheckCircle2,
  DoorOpen,
  PhoneOff,
  RotateCcw,
  ShieldCheck,
  UserX,
} from 'lucide-react';
import {
  Badge,
  Button,
  Combobox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  IsoDatePicker,
  Textarea,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { excuseEventAction, markCalledOutAction, voidEventAction } from '@/server/actions/attendance';
import type { AttendanceEventDto } from '@/server/domain/attendance';
import { useRun } from '@/features/people/bits';
import { shortDay } from '@/lib/notices';
import { routes } from '@/lib/routes';
import { ATTENDANCE_TONE, type AttendanceKind } from '@/lib/time/attendance';

export const KIND_ICON: Readonly<Record<AttendanceKind, typeof AlarmClock>> = {
  late: AlarmClock,
  early_out: DoorOpen,
  no_call_no_show: UserX,
  called_out: PhoneOff,
};

export function EventRow({
  event,
  canEdit,
  showPerson = true,
  onAct,
}: {
  readonly event: AttendanceEventDto;
  readonly canEdit: boolean;
  readonly showPerson?: boolean;
  readonly onAct: (event: AttendanceEventDto, act: 'excuse' | 'unexcuse' | 'void') => void;
}) {
  const Icon = KIND_ICON[event.kind];
  return (
    <li
      className={cn(
        'flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center',
        (event.excused || event.voided) && 'opacity-80',
      )}
      data-testid="attendance-event"
      data-kind={event.kind}
    >
      <span
        aria-hidden
        className={cn(
          'hidden size-9 shrink-0 items-center justify-center rounded-lg sm:flex',
          event.kind === 'no_call_no_show'
            ? 'bg-danger-subtle text-danger-text'
            : event.kind === 'called_out'
              ? 'bg-info-subtle text-info-text'
              : 'bg-warning-subtle text-warning-text',
        )}
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {showPerson ? (
            <Link
              href={`${routes.person(event.personId)}?tab=attendance`}
              className="font-medium text-fg hover:underline"
            >
              {event.name}
            </Link>
          ) : null}
          <Badge tone={event.voided ? 'neutral' : ATTENDANCE_TONE[event.kind]}>{event.label}</Badge>
          <span className={cn('text-sm', event.voided ? 'text-fg-muted line-through' : 'text-fg')}>
            {event.description}
          </span>
          {event.excused ? (
            <Badge tone="success" icon={<ShieldCheck aria-hidden className="size-3" />}>
              Excused
            </Badge>
          ) : null}
          {event.voided ? <Badge>Voided</Badge> : null}
        </p>
        <p className="mt-0.5 text-xs text-fg-secondary">
          {shortDay(event.workDate)}
          {event.shiftText ? `, shift ${event.shiftText}` : ''} · {event.siteName}
          {showPerson ? ` · ${event.number}` : ''}
          {event.source === 'manual' && event.enteredBy ? ` · entered by ${event.enteredBy}` : ''}
        </p>
        {event.note ? <p className="mt-0.5 text-xs text-fg-secondary">Note: {event.note}</p> : null}
        {event.excused && event.excuseReason ? (
          <p className="mt-0.5 text-xs text-success-text">
            Excused by {event.excusedBy ?? 'a supervisor'}: {event.excuseReason}
          </p>
        ) : null}
        {event.voided && event.voidReason ? (
          <p className="mt-0.5 text-xs text-fg-muted">
            Voided by {event.voidedBy ?? 'a supervisor'}: {event.voidReason}
          </p>
        ) : null}
      </div>
      {canEdit && !event.voided ? (
        <div className="flex shrink-0 flex-wrap gap-2">
          {event.kind !== 'called_out' ? (
            event.excused ? (
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<RotateCcw aria-hidden />}
                onClick={() => onAct(event, 'unexcuse')}
              >
                Take back excuse
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<CheckCircle2 aria-hidden />}
                onClick={() => onAct(event, 'excuse')}
                data-testid="excuse-event"
              >
                Excuse
              </Button>
            )
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Ban aria-hidden />}
            onClick={() => onAct(event, 'void')}
            data-testid="void-event"
          >
            {event.kind === 'called_out' ? 'Remove' : 'Void'}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export function EventDialog({
  event,
  act,
  onClose,
}: {
  readonly event: AttendanceEventDto;
  readonly act: 'excuse' | 'unexcuse' | 'void';
  readonly onClose: () => void;
}) {
  const { run, pending, fields } = useRun();
  const [reason, setReason] = useState('');
  const title =
    act === 'excuse'
      ? 'Excuse this?'
      : act === 'unexcuse'
        ? 'Take back the excuse?'
        : event.kind === 'called_out'
          ? 'Remove this called out?'
          : 'Void this event?';
  const description =
    act === 'excuse'
      ? `${event.name}, ${event.description.toLowerCase()} on ${shortDay(event.workDate)}. It stays on record, marked excused, and stops counting.`
      : act === 'unexcuse'
        ? `${event.name}, ${shortDay(event.workDate)}. It counts again.`
        : `${event.name}, ${shortDay(event.workDate)}. Use this when it is wrong. It stays on record, struck through, and Crew never makes it again.`;
  const save = async () => {
    const done = await run<unknown>(
      'act',
      () =>
        act === 'void'
          ? voidEventAction({ eventId: event.id, reason, version: event.version })
          : excuseEventAction({
              eventId: event.id,
              excused: act === 'excuse',
              reason: act === 'excuse' ? reason : null,
              version: event.version,
            }),
      {
        success: act === 'excuse' ? 'Excused' : act === 'unexcuse' ? 'The excuse is taken back' : 'Voided',
        failure: 'That did not save',
      },
    );
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="event-dialog">
        <DialogHeader title={title} description={description} />
        {act !== 'unexcuse' ? (
          <DialogBody>
            <Field
              label="Why"
              required
              error={fields.reason ?? null}
              hint={
                act === 'excuse'
                  ? 'Like: doctor note, or the bus broke down.'
                  : 'Like: the tablet clock was wrong that morning.'
              }
            >
              {({ inputId, invalid }) => (
                <Textarea
                  id={inputId}
                  invalid={invalid}
                  rows={2}
                  maxLength={500}
                  value={reason}
                  onChange={(change) => setReason(change.target.value)}
                  data-testid="event-reason"
                />
              )}
            </Field>
          </DialogBody>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={act === 'void' ? 'danger' : 'primary'}
            loading={pending === 'act'}
            disabled={act !== 'unexcuse' && reason.trim().length < 3}
            onClick={() => void save()}
            data-testid="event-save"
          >
            {act === 'excuse'
              ? 'Excuse it'
              : act === 'unexcuse'
                ? 'Take it back'
                : event.kind === 'called_out'
                  ? 'Remove it'
                  : 'Void it'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Mark someone as called out: they told you they will miss a shift. */
export function CalledOutDialog({
  people,
  today,
  personId,
  personName,
  date,
  onClose,
}: {
  readonly people?: readonly { readonly id: string; readonly name: string; readonly number: string }[];
  readonly today: string;
  readonly personId?: string | null;
  readonly personName?: string | null;
  readonly date?: string | null;
  readonly onClose: () => void;
}) {
  const { run, pending } = useRun();
  const [who, setWho] = useState<string | null>(personId ?? null);
  const [day, setDay] = useState<string | null>(date ?? today);
  const [note, setNote] = useState('');
  const save = async () => {
    if (!who || !day) return;
    const done = await run(
      'called',
      () => markCalledOutAction({ personId: who, workDate: day, note: note || null }),
      { success: 'Marked as called out', failure: 'That did not save' },
    );
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="called-out-dialog">
        <DialogHeader
          title="Mark as called out"
          description={`${personName ?? 'Someone'} told you they will miss their shift. It is kept on their record and stops a no call, no show.`}
        />
        <DialogBody className="flex flex-col gap-3">
          {!personId && people ? (
            <Field label="Who" required>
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
          {!date ? (
            <Field label="Day of the shift" required>
              {({ inputId }) => (
                <IsoDatePicker id={inputId} value={day} onChange={setDay} aria-label="Day of the shift" />
              )}
            </Field>
          ) : null}
          <Field label="What they said (optional)">
            {({ inputId }) => (
              <Input
                id={inputId}
                maxLength={500}
                value={note}
                onChange={(change) => setNote(change.target.value)}
                placeholder="Like: sick, called at 5:40 AM"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'called'}
            disabled={!who || !day}
            onClick={() => void save()}
            leadingIcon={<PhoneOff aria-hidden />}
            data-testid="called-out-save"
          >
            Mark called out
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
