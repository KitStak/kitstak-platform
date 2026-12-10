'use client';
/** My work (docs/crew/SPEC.md 6.1 `/me`): my shifts with swap and drop, open shifts to pick up, my requests and notices. */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  CalendarCheck,
  CalendarX,
  Check,
  Hand,
  Hourglass,
  PhoneOff,
  X,
} from 'lucide-react';
import { reportMissedShiftAction } from '@/server/actions/attendance';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  Select,
  toast,
} from '@/components/ui';
import {
  answerSwapAction,
  cancelRequestAction,
  markNoticesReadAction,
  requestDropAction,
  requestPickupAction,
  requestSwapAction,
  swapOptionsAction,
} from '@/server/actions/schedule';
import type { MyShiftDto, MyWorkDto, SwapOptionDto } from '@/server/domain/my-work';
import { hoursLabel, REQUEST_LABELS } from '@/lib/schedule';
import { shortDay } from '@/lib/notices';
import { formatWhen } from '@/lib/dates';
import { useRun } from '@/features/people/bits';
import { describeRequest, requestStatusLabel } from '@/features/schedule/describe-request';

function ShiftLine({ shift, children }: { readonly shift: MyShiftDto; readonly children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-3 py-2" data-testid="my-shift">
      <span className="w-24 text-sm font-medium text-fg">{shortDay(shift.workDate)}</span>
      <span className="text-sm text-fg tabular-nums">{shift.time}</span>
      <span className="text-xs text-fg-secondary">
        {[shift.templateName, shift.areaName, shift.siteName].filter(Boolean).join(' · ')}
      </span>
      <span className="text-xs text-fg-muted tabular-nums">{hoursLabel(shift.paidMinutes)} h</span>
      {shift.pending ? (
        <Badge tone="warning" icon={<Hourglass aria-hidden className="size-3" />}>
          Asked
        </Badge>
      ) : null}
      <span className="ml-auto flex flex-wrap items-center gap-2">{children}</span>
    </li>
  );
}

function SwapDialog({ shift, onClose }: { readonly shift: MyShiftDto; readonly onClose: () => void }) {
  const { run, pending } = useRun();
  const [options, setOptions] = useState<SwapOptionDto[] | null>(null);
  const [pick, setPick] = useState<string>('');
  const [note, setNote] = useState('');
  useEffect(() => {
    void swapOptionsAction({ shiftId: shift.id }).then((result) => {
      if (result.ok) setOptions(result.data);
      else {
        toast.error('Could not load shifts', result.error.message);
        onClose();
      }
    });
  }, [shift.id, onClose]);
  const chosen = options?.find((option) => `${option.shiftId}|${option.personId}` === pick);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="sm">
        <DialogHeader
          title="Ask to swap"
          description={`Your shift: ${shortDay(shift.workDate)}, ${shift.time}. Your coworker says yes first, then your supervisor approves it.`}
        />
        <DialogBody className="flex flex-col gap-3">
          {options === null ? (
            <p className="text-sm text-fg-muted">Loading shifts...</p>
          ) : options.length === 0 ? (
            <p className="text-sm text-fg-muted">
              No coworker shifts to swap with in the next two weeks. Coworkers need a Crew login to say yes.
            </p>
          ) : (
            <Field label="Swap with">
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={pick || undefined}
                  onValueChange={setPick}
                  placeholder="Pick a coworker shift"
                  options={options.map((option) => ({
                    value: `${option.shiftId}|${option.personId}`,
                    label: `${option.personName}: ${shortDay(option.workDate)}, ${option.time}`,
                  }))}
                />
              )}
            </Field>
          )}
          <Field label="Note (optional)">
            {({ inputId }) => (
              <Input id={inputId} value={note} onChange={(event) => setNote(event.target.value)} />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button
            loading={pending === 'swap'}
            disabled={!chosen}
            onClick={async () => {
              if (
                chosen &&
                (await run(
                  'swap',
                  () =>
                    requestSwapAction({
                      shiftId: shift.id,
                      toShiftId: chosen.shiftId,
                      toPersonId: chosen.personId,
                      note: note || null,
                    }),
                  { success: 'Swap asked for. Your coworker answers first.' },
                ))
              )
                onClose();
            }}
          >
            Ask to swap
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MissDialog({ shift, onClose }: { readonly shift: MyShiftDto; readonly onClose: () => void }) {
  const { run, pending } = useRun();
  const [note, setNote] = useState('');
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="sm" data-testid="miss-dialog">
        <DialogHeader
          title="Tell your supervisor you will miss this shift"
          description={`${shortDay(shift.workDate)}, ${shift.time}. They get a notice right away, and it counts as called out, not a no show.`}
        />
        <DialogBody>
          <Field label="Why (optional)">
            {({ inputId }) => (
              <Input
                id={inputId}
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Like: I am sick"
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={pending === 'miss'}
            leadingIcon={<PhoneOff aria-hidden />}
            onClick={async () => {
              if (
                await run('miss', () => reportMissedShiftAction({ shiftId: shift.id, note: note || null }), {
                  success: 'Your supervisor was told',
                  failure: 'Could not tell your supervisor',
                })
              )
                onClose();
            }}
            data-testid="miss-save"
          >
            Tell my supervisor
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MeView({
  work,
  calledOut = [],
}: {
  readonly work: MyWorkDto;
  readonly calledOut?: readonly string[];
}) {
  const { run, pending } = useRun();
  const [swapping, setSwapping] = useState<MyShiftDto | null>(null);
  const [missing, setMissing] = useState<MyShiftDto | null>(null);
  const told = new Set(calledOut);
  const closeSwap = useCallback(() => setSwapping(null), []);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="My next shifts" className="lg:col-span-2">
        {work.shifts.length === 0 ? (
          <Teach
            testId="me-no-shifts"
            icon={CalendarCheck}
            title="No shifts yet"
            why="When your supervisor publishes a week, your shifts show here and you get a notice."
            size="sm"
          />
        ) : (
          <ul className="divide-y divide-border-subtle">
            {work.shifts.map((shift) => (
              <ShiftLine key={shift.id} shift={shift}>
                {told.has(shift.id) ? (
                  <Badge tone="info" icon={<PhoneOff aria-hidden className="size-3" />}>
                    You said you will miss it
                  </Badge>
                ) : shift.pending ? null : (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      leadingIcon={<PhoneOff aria-hidden />}
                      onClick={() => setMissing(shift)}
                      data-testid="miss-shift"
                    >
                      I will miss it
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      leadingIcon={<ArrowLeftRight aria-hidden />}
                      onClick={() => setSwapping(shift)}
                    >
                      Swap
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      leadingIcon={<CalendarX aria-hidden />}
                      loading={pending === `drop-${shift.id}`}
                      onClick={() =>
                        void run(`drop-${shift.id}`, () => requestDropAction({ shiftId: shift.id }), {
                          success: 'Drop asked for',
                          failure: 'Could not ask',
                        })
                      }
                    >
                      Drop
                    </Button>
                  </>
                )}
              </ShiftLine>
            ))}
          </ul>
        )}
      </Panel>

      {work.asks.length > 0 ? (
        <Panel title="Swaps coworkers asked for" className="lg:col-span-2">
          <ul className="divide-y divide-border-subtle" data-testid="swap-asks">
            {work.asks.map((request) => (
              <li
                key={request.id}
                className="flex flex-wrap items-center gap-2 py-2 text-sm"
                data-testid="swap-ask"
              >
                <span className="text-fg">{describeRequest(request)}</span>
                {request.note ? <span className="text-fg-secondary">Their note: {request.note}</span> : null}
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  {request.peerAnswer === 'agreed' ? (
                    <Badge tone="success">You said yes. Your supervisor decides next.</Badge>
                  ) : (
                    <Button
                      size="sm"
                      leadingIcon={<Check aria-hidden />}
                      loading={pending === `yes-${request.id}`}
                      onClick={() =>
                        void run(
                          `yes-${request.id}`,
                          () => answerSwapAction({ requestId: request.id, agree: true }),
                          {
                            success: 'You said yes. Your supervisor decides next.',
                            failure: 'Could not answer',
                          },
                        )
                      }
                      data-testid="swap-yes"
                    >
                      Yes, swap
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    leadingIcon={<X aria-hidden />}
                    loading={pending === `no-${request.id}`}
                    onClick={() =>
                      void run(
                        `no-${request.id}`,
                        () => answerSwapAction({ requestId: request.id, agree: false }),
                        { success: 'You said no', failure: 'Could not answer' },
                      )
                    }
                    data-testid="swap-no"
                  >
                    {request.peerAnswer === 'agreed' ? 'Take it back' : 'No'}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Panel title="Open shifts I can pick up">
        {work.open.length === 0 ? (
          <p className="text-sm text-fg-muted">No open shifts at your site right now.</p>
        ) : (
          <ul className="divide-y divide-border-subtle" data-testid="open-shifts">
            {work.open.map((shift) => (
              <ShiftLine key={shift.id} shift={shift}>
                {shift.warnings.length > 0 ? (
                  <span className="flex items-center gap-1 text-xs text-warning-text">
                    <AlertTriangle aria-hidden className="size-3.5" />
                    {shift.warnings.map((warning) => warning.text).join(' ')}
                  </span>
                ) : null}
                {shift.pending ? null : (
                  <Button
                    size="sm"
                    leadingIcon={<Hand aria-hidden />}
                    loading={pending === `pick-${shift.id}`}
                    onClick={() =>
                      void run(`pick-${shift.id}`, () => requestPickupAction({ shiftId: shift.id }), {
                        success: 'Pickup asked for. Your supervisor will decide.',
                        failure: 'Could not ask',
                      })
                    }
                    data-testid="pick-up"
                  >
                    Pick up
                  </Button>
                )}
              </ShiftLine>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="My requests">
        {work.requests.length === 0 ? (
          <p className="text-sm text-fg-muted">You have not asked for anything lately.</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {work.requests.map((request) => (
              <li
                key={request.id}
                className="flex flex-wrap items-center gap-2 py-2 text-sm"
                data-testid="my-request"
              >
                <Badge
                  tone={
                    request.status === 'approved'
                      ? 'success'
                      : request.status === 'pending'
                        ? 'warning'
                        : 'neutral'
                  }
                >{`${REQUEST_LABELS[request.kind]}: ${requestStatusLabel(request)}`}</Badge>
                <span className="text-fg">{describeRequest(request)}</span>
                {request.decisionNote ? (
                  <span className="text-fg-secondary">Note: {request.decisionNote}</span>
                ) : null}
                {request.status === 'pending' ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    loading={pending === `cancel-${request.id}`}
                    onClick={() =>
                      void run(`cancel-${request.id}`, () => cancelRequestAction({ requestId: request.id }), {
                        success: 'Request cancelled',
                      })
                    }
                  >
                    Cancel
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title={`Notices${work.unread > 0 ? ` (${work.unread} new)` : ''}`}
        action={
          work.unread > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Bell aria-hidden />}
              loading={pending === 'read'}
              onClick={() => void run('read', () => markNoticesReadAction({}))}
            >
              Mark all read
            </Button>
          ) : null
        }
      >
        {work.notices.length === 0 ? (
          <p className="text-sm text-fg-muted">No notices yet.</p>
        ) : (
          <ul className="divide-y divide-border-subtle" data-testid="my-notices">
            {work.notices.map((notice) => (
              <li key={notice.id} className="py-2">
                <p className="text-sm font-medium text-fg">
                  {notice.read ? null : (
                    <span className="mr-1.5 inline-block size-2 rounded-full bg-primary" aria-label="New" />
                  )}
                  {notice.title}
                </p>
                <p className="text-sm text-fg-secondary">{notice.body}</p>
                <p className="text-xs text-fg-muted">{formatWhen(notice.createdAt)}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {swapping ? <SwapDialog shift={swapping} onClose={closeSwap} /> : null}
      {missing ? <MissDialog shift={missing} onClose={() => setMissing(null)} /> : null}
    </div>
  );
}
