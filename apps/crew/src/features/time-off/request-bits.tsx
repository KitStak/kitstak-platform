'use client';
/** Pieces shared by the time off screens: the status badge, the date words, decide and cancel dialogs. */
import { useState } from 'react';
import { CalendarCheck, CalendarX, X } from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Textarea,
  type BadgeTone,
} from '@/components/ui';
import { cancelTimeOffAction, decideTimeOffAction } from '@/server/actions/attendance';
import type { PendingDto, TimeOffRequestDto } from '@/server/domain/time-off-reads';
import { useRun } from '@/features/people/bits';
import { formatDate } from '@/lib/dates';
import { shortDay } from '@/lib/notices';
import { balanceText, rangeText, TIME_OFF_STATUS_LABELS, type TimeOffStatus } from '@/lib/time-off';
import { hoursText } from '@/lib/time/round';

export const STATUS_TONE: Readonly<Record<TimeOffStatus, BadgeTone>> = {
  pending: 'warning',
  approved: 'success',
  declined: 'danger',
  cancelled: 'neutral',
};

export function StatusBadge({ status }: { readonly status: TimeOffStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{TIME_OFF_STATUS_LABELS[status]}</Badge>;
}

export const whenText = (request: Pick<TimeOffRequestDto, 'startDate' | 'endDate'>) =>
  rangeText(request.startDate, request.endDate, shortDay);

export function hoursWords(
  request: Pick<TimeOffRequestDto, 'totalMinutes' | 'days' | 'minutesPerDay'>,
): string {
  const days = request.days.length;
  const part =
    request.minutesPerDay && days > 1
      ? `, ${hoursText(request.minutesPerDay)} h a day`
      : request.minutesPerDay
        ? ', part of the day'
        : '';
  return days === 0
    ? 'No work days'
    : `${days} work ${days === 1 ? 'day' : 'days'}, ${hoursText(request.totalMinutes)} h${part}`;
}

export function TypeDot({ color }: { readonly color: string | null }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ background: color ?? 'var(--color-border-strong)' }}
    />
  );
}

export function DecideDialog({
  request,
  approve,
  onClose,
}: {
  readonly request: PendingDto;
  readonly approve: boolean;
  readonly onClose: () => void;
}) {
  const { run, pending, fields } = useRun();
  const [note, setNote] = useState('');
  // Part of a day off keeps the shift: they still work the rest of it.
  const [clear, setClear] = useState(request.minutesPerDay === null);
  const save = async () => {
    const done = await run(
      'decide',
      () =>
        decideTimeOffAction({
          requestId: request.id,
          approve,
          note: note || null,
          clearShifts: clear,
          version: request.version,
        }),
      { success: approve ? 'Time off approved' : 'Time off declined', failure: 'That did not save' },
    );
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="decide-dialog">
        <DialogHeader
          title={approve ? `Approve ${request.name}'s time off?` : `Decline ${request.name}'s time off?`}
          description={`${request.typeName}, ${whenText(request)}. ${hoursWords(request)}.`}
        />
        <DialogBody className="flex flex-col gap-3">
          {approve &&
          request.usesBalance &&
          request.balanceBefore !== null &&
          request.balanceAfter !== null ? (
            <p
              className={
                request.balanceAfter < 0
                  ? 'text-sm font-medium text-warning-text'
                  : 'text-sm text-fg-secondary'
              }
            >
              {request.typeName} balance: {balanceText(request.balanceBefore)} now,{' '}
              {balanceText(request.balanceAfter)} after.
            </p>
          ) : null}
          {approve && request.lockedWeeks.length > 0 ? (
            <p className="text-sm font-medium text-warning-text">
              The week of {formatDate(request.lockedWeeks[0]!)} is approved for payroll. Ask payroll to reopen
              it first.
            </p>
          ) : null}
          {approve && request.shifts.length > 0 ? (
            <Checkbox
              label={`Take ${request.name} off ${request.shifts.length === 1 ? 'this shift' : `these ${request.shifts.length} shifts`}`}
              description={`${request.shifts.map((shift) => `${shortDay(shift.workDate)} ${shift.time}`).join(', ')}. The slots stay open so you can fill them.`}
              checked={clear}
              onCheckedChange={(on) => setClear(on === true)}
            />
          ) : null}
          <Field
            label={approve ? 'Note to them (optional)' : 'Why'}
            required={!approve}
            error={fields.note ?? null}
            hint={approve ? undefined : 'They see this, so say what they can do instead.'}
          >
            {({ inputId, invalid }) => (
              <Textarea
                id={inputId}
                invalid={invalid}
                rows={2}
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                data-testid="decide-note"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={approve ? 'primary' : 'danger'}
            loading={pending === 'decide'}
            disabled={(!approve && note.trim().length < 3) || (approve && request.lockedWeeks.length > 0)}
            onClick={() => void save()}
            leadingIcon={approve ? <CalendarCheck aria-hidden /> : <CalendarX aria-hidden />}
            data-testid="decide-save"
          >
            {approve ? 'Approve' : 'Decline'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CancelDialog({
  request,
  own,
  onClose,
}: {
  readonly request: TimeOffRequestDto;
  readonly own: boolean;
  readonly onClose: () => void;
}) {
  const { run, pending } = useRun();
  const [reason, setReason] = useState('');
  const needsReason = request.status === 'approved' && !own;
  const save = async () => {
    const done = await run(
      'cancel',
      () => cancelTimeOffAction({ requestId: request.id, reason: reason || null }),
      { success: 'Time off cancelled', failure: 'Could not cancel' },
    );
    if (done) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm" data-testid="cancel-dialog">
        <DialogHeader
          title="Cancel this time off?"
          description={`${request.typeName}, ${whenText(request)}.${request.status === 'approved' && request.usesBalance ? ' The hours go back to the balance.' : ''}${request.clearedShifts > 0 ? ' Shifts it cleared stay open; put people back on the schedule if needed.' : ''}`}
        />
        <DialogBody>
          <Field label={needsReason ? 'Why' : 'Why (optional)'} required={needsReason}>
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
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Keep it
          </Button>
          <Button
            variant="danger"
            loading={pending === 'cancel'}
            disabled={needsReason && reason.trim().length < 3}
            onClick={() => void save()}
            leadingIcon={<X aria-hidden />}
            data-testid="cancel-save"
          >
            Cancel the time off
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
