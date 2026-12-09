'use client';
/** Dialogs of the week grid: add people for the week, add one shift, publish, and the override reason. */
import { useEffect, useMemo, useState } from 'react';
import { Send } from 'lucide-react';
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
  Select,
  Textarea,
  toast,
} from '@/components/ui';
import {
  assignCrewAction,
  createShiftAction,
  fillOpenSpotsAction,
  publishPreviewAction,
  publishWeekAction,
} from '@/server/actions/schedule';
import { fillGapAction } from '@/server/actions/plan';
import type { PublishPreview } from '@/server/domain/publish';
import type { ScheduleWeekDto } from '@/server/domain/schedule';
import { formatDate } from '@/lib/dates';
import { formatTimeOfDay, weekdayOf } from '@/lib/time/zone';
import { shortDay } from '@/lib/notices';
import { useRun } from '@/features/people/bits';
import type { PersonOption } from './schedule-view';

/** Put a crew on one template's shifts for the days picked (the fast way to build a week). */
export function AddCrewDialog({
  open,
  onOpenChange,
  week,
  pickable,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly week: ScheduleWeekDto;
  readonly pickable: readonly PersonOption[];
}) {
  const { run, pending } = useRun();
  const [templateId, setTemplateId] = useState<string>(week.templates[0]?.id ?? '');
  const template = week.templates.find((entry) => entry.id === templateId);
  const templateDays = useMemo(
    () => week.dates.filter((date) => template?.weekdays.includes(weekdayOf(date))),
    [template, week.dates],
  );
  // null = every day of the template, until someone unticks one.
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  const days = picked ?? templateDays;
  const [people, setPeople] = useState<string[]>([]);
  const scheduled = new Set(week.shifts.flatMap((shift) => shift.assignments.map((chip) => chip.personId)));
  const notYet = pickable.filter((person) => !scheduled.has(person.value)).map((person) => person.value);
  const save = async () => {
    const result = await run('save', () =>
      assignCrewAction({
        siteId: week.site.id,
        weekStart: week.weekStart,
        templateId,
        personIds: people,
        dates: [...days],
      }),
    );
    if (!result) return;
    const extra = [
      result.alreadyOn > 0 ? `${result.alreadyOn} already on` : '',
      result.needReason > 0 ? `${result.needReason} need a reason, so they were left off` : '',
      result.withWarnings > 0 ? `${result.withWarnings} with warnings` : '',
    ]
      .filter(Boolean)
      .join(', ');
    toast.success(
      `${result.assigned} ${result.assigned === 1 ? 'shift' : 'shifts'} filled`,
      extra || undefined,
    );
    setPeople([]);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader
          title="Add people for the week"
          description="Pick a shift template and the people who work it. Crew puts them on every day you pick and adds slots as needed."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Shift">
            {({ inputId }) => (
              <Select
                id={inputId}
                value={templateId}
                onValueChange={(value) => {
                  setTemplateId(value);
                  setPicked(null);
                }}
                options={week.templates.map((entry) => ({
                  value: entry.id,
                  label: `${entry.name} (${formatTimeOfDay(entry.startTime)} to ${formatTimeOfDay(entry.endTime)})`,
                }))}
                data-testid="crew-template"
              />
            )}
          </Field>
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-sm font-medium text-fg">Days</legend>
            {week.dates.map((date) => (
              <Checkbox
                key={date}
                label={shortDay(date)}
                disabled={!templateDays.includes(date)}
                checked={days.includes(date)}
                onCheckedChange={(on) =>
                  setPicked(on === true ? [...days, date] : days.filter((entry) => entry !== date))
                }
              />
            ))}
          </fieldset>
          <Field label="People" hint={`${people.length} picked.`}>
            {({ inputId }) => (
              <Combobox
                id={inputId}
                multiple
                aria-label="People"
                options={pickable.map((person) => ({
                  value: person.value,
                  label: person.label,
                  description: [person.number, person.areaName].filter(Boolean).join(' · '),
                }))}
                value={people}
                onValueChange={setPeople}
                placeholder="Pick people"
                searchPlaceholder="Name or number"
              />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setPeople(notYet)}
              disabled={notYet.length === 0}
              data-testid="crew-pick-unscheduled"
            >
              Everyone not on a shift yet ({notYet.length})
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPeople([])} disabled={people.length === 0}>
              Clear
            </Button>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button
            loading={pending === 'save'}
            disabled={!templateId || people.length === 0 || days.length === 0}
            onClick={() => void save()}
            data-testid="crew-save"
          >
            Add {people.length} {people.length === 1 ? 'person' : 'people'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One shift on one day, from a template or typed times. */
export function AddShiftDialog({
  open,
  onOpenChange,
  week,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly week: ScheduleWeekDto;
}) {
  const { run, pending, fields } = useRun();
  const [workDate, setWorkDate] = useState(week.dates[1] ?? week.weekStart);
  const [templateId, setTemplateId] = useState<string>('');
  const [startTime, setStartTime] = useState('06:00');
  const [endTime, setEndTime] = useState('14:30');
  const [unpaid, setUnpaid] = useState('30');
  const [headcount, setHeadcount] = useState('1');
  const save = async () => {
    const typed = !templateId;
    const done = await run(
      'save',
      () =>
        createShiftAction({
          siteId: week.site.id,
          workDate,
          templateId: templateId || null,
          startTime: typed ? startTime : null,
          endTime: typed ? endTime : null,
          unpaidBreakMinutes: typed ? Number(unpaid) : null,
          headcount: Number(headcount) || 1,
        }),
      { success: 'Shift added' },
    );
    if (done) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title="Add a shift"
          description="One shift on one day. Use a template, or type the times."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Day">
            {({ inputId }) => (
              <Select
                id={inputId}
                value={workDate}
                onValueChange={setWorkDate}
                options={week.dates.map((date) => ({ value: date, label: shortDay(date) }))}
              />
            )}
          </Field>
          <Field label="Template">
            {({ inputId }) => (
              <Select
                id={inputId}
                value={templateId || '__typed__'}
                onValueChange={(value) => setTemplateId(value === '__typed__' ? '' : value)}
                options={[
                  { value: '__typed__', label: 'Type the times' },
                  ...week.templates.map((entry) => ({ value: entry.id, label: entry.name })),
                ]}
              />
            )}
          </Field>
          {templateId ? null : (
            <div className="grid grid-cols-3 gap-2">
              <Field label="Start" error={fields.startTime ?? null}>
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    type="time"
                    value={startTime}
                    onChange={(event) => setStartTime(event.target.value)}
                  />
                )}
              </Field>
              <Field label="End" error={fields.endTime ?? null}>
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    type="time"
                    value={endTime}
                    onChange={(event) => setEndTime(event.target.value)}
                  />
                )}
              </Field>
              <Field label="Unpaid break" hint="Minutes" error={fields.unpaidBreakMinutes ?? null}>
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    inputMode="numeric"
                    value={unpaid}
                    onChange={(event) => setUnpaid(event.target.value)}
                  />
                )}
              </Field>
            </div>
          )}
          <Field label="People needed" error={fields.headcount ?? null}>
            {({ inputId }) => (
              <Input
                id={inputId}
                inputMode="numeric"
                value={headcount}
                onChange={(event) => setHeadcount(event.target.value)}
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button loading={pending === 'save'} onClick={() => void save()}>
            Add shift
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Counts what changes, then publishes (or sends the changes) and tells people. */
export function PublishDialog({
  open,
  onOpenChange,
  week,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly week: ScheduleWeekDto;
}) {
  const { run, pending } = useRun();
  const [preview, setPreview] = useState<PublishPreview | null>(null);
  useEffect(() => {
    if (!open) return;
    void publishPreviewAction({ siteId: week.site.id, weekStart: week.weekStart }).then((result) => {
      if (result.ok) setPreview(result.data);
      else toast.error('Could not count the changes', result.error.message);
    });
  }, [open, week.site.id, week.weekStart, week.state.version]);
  const publish = async () => {
    const result = await run('publish', () =>
      publishWeekAction({
        siteId: week.site.id,
        weekStart: week.weekStart,
        version: week.state.exists ? week.state.version : null,
      }),
    );
    if (!result) return;
    toast.success(
      result.unchanged ? 'Nothing new to send' : preview?.firstPublish ? 'Week published' : 'Changes sent',
      result.unchanged
        ? 'Everyone already has this week.'
        : `${result.told} ${result.told === 1 ? 'person' : 'people'} told. ${result.notices} in app, ${result.emails} ${result.emails === 1 ? 'email' : 'emails'} queued.`,
    );
    onOpenChange(false);
  };
  const first = preview?.firstPublish ?? week.state.publishCount === 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title={first ? `Publish the week of ${formatDate(week.weekStart)}?` : 'Send the changes?'}
          description={
            first
              ? 'Everyone on the schedule gets a notice in Crew, and an email when they have one.'
              : 'People keep seeing the week as it was last sent until you send. Only the people whose shifts changed get a notice.'
          }
        />
        <DialogBody>
          {preview ? (
            <ul className="flex flex-col gap-1 text-sm text-fg" data-testid="publish-preview">
              <li>
                {preview.shifts} {preview.shifts === 1 ? 'shift' : 'shifts'}, {preview.people}{' '}
                {preview.people === 1 ? 'person' : 'people'} on them
              </li>
              {preview.openSlots > 0 ? (
                <li>
                  {preview.openSlots} open {preview.openSlots === 1 ? 'slot' : 'slots'} still to fill. People
                  can ask to pick them up.
                </li>
              ) : null}
              <li>
                {preview.toTell} {preview.toTell === 1 ? 'person' : 'people'} will be told
                {preview.removed > 0 ? `, ${preview.removed} of them because they came off the week` : ''}.
              </li>
              {preview.upToDate ? (
                <li className="text-fg-secondary">
                  Nothing changed since the last publish. Nobody will be told again.
                </li>
              ) : null}
            </ul>
          ) : (
            <p className="text-sm text-fg-muted">Counting what changes...</p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Not yet
          </Button>
          <Button
            leadingIcon={<Send aria-hidden />}
            loading={pending === 'publish'}
            disabled={!preview}
            onClick={() => void publish()}
            data-testid="publish-confirm"
          >
            {first ? 'Publish' : 'Send changes'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface ReasonAsk {
  readonly shiftId: string;
  readonly personId: string;
  readonly message: string;
}

/** A not cleared person: say why they go on the shift anyway (SPEC 4.10 choice). */
export function ReasonDialog({
  ask,
  onClose,
  onSubmit,
}: {
  readonly ask: ReasonAsk | null;
  readonly onClose: () => void;
  readonly onSubmit: (reason: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  return (
    <Dialog open={ask !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="sm">
        <DialogHeader title="This person needs a reason" description={ask?.message} />
        <DialogBody>
          <Field label="Why are you putting them on anyway?" required>
            {({ inputId }) => (
              <Textarea
                id={inputId}
                value={text}
                onChange={(event) => setText(event.target.value)}
                rows={3}
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button
            disabled={text.trim().length < 3}
            onClick={() => {
              const reason = text.trim();
              setText('');
              void onSubmit(reason);
            }}
          >
            Put them on
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Fill the gap" from the labor plan (docs/crew/SPEC.md 6.1): open slots for the people short on one day,
 * on the site's default shift (or one picked here). Opened from `/plan`, or from the plan row under the grid.
 */
export function FillGapDialog({
  open,
  onOpenChange,
  week,
  date,
  slots: startSlots,
  needed,
  scheduled,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly week: ScheduleWeekDto;
  readonly date: string;
  readonly slots: number;
  readonly needed: number | null;
  readonly scheduled: number | null;
}) {
  const { run, pending, fields } = useRun();
  const firstTemplate =
    week.templates.find((entry) => entry.isDefault && entry.weekdays.includes(weekdayOf(date))) ??
    week.templates.find((entry) => entry.isDefault) ??
    week.templates[0];
  const [templateId, setTemplateId] = useState(firstTemplate?.id ?? '');
  const [slots, setSlots] = useState(String(startSlots));
  const template = week.templates.find((entry) => entry.id === templateId);
  const onDay = week.shifts.find(
    (shift) => shift.workDate === date && shift.templateId === templateId && shift.status === 'active',
  );
  const count = Number(slots);
  const save = async (thenFill: boolean) => {
    const done = await run(
      thenFill ? 'fill-people' : 'fill',
      () =>
        fillGapAction({ siteId: week.site.id, workDate: date, slots: count, templateId: templateId || null }),
      {
        success: thenFill ? undefined : `${count} open ${count === 1 ? 'spot' : 'spots'} added`,
        refresh: !thenFill,
      },
    );
    if (!done) return;
    if (thenFill) {
      const filled = await run('fill-people', () =>
        fillOpenSpotsAction({ siteId: week.site.id, weekStart: week.weekStart, date }),
      );
      if (filled) {
        if (filled.filled === 0)
          toast.info(
            `${count} open ${count === 1 ? 'spot' : 'spots'} added`,
            'Nobody free fits them. Put people on them by hand, or offer them to your crew.',
          );
        else
          toast.success(
            `${filled.filled} ${filled.filled === 1 ? 'person' : 'people'} put on`,
            filled.stillOpen > 0
              ? `${filled.stillOpen} still open: nobody free fits them.`
              : 'The gap is filled.',
          );
      }
    }
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title="Fill the gap"
          description={`${shortDay(date)}${needed !== null && scheduled !== null ? `: the plan needs ${needed} people and ${scheduled} are on the schedule` : ''}. Add open spots now. Crew can fill them with free people (no time off, inside their hours, cleared), or you put people on them by hand.`}
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Shift" error={fields.templateId ?? null}>
            {({ inputId }) => (
              <Select
                id={inputId}
                value={templateId}
                onValueChange={setTemplateId}
                options={week.templates.map((entry) => ({
                  value: entry.id,
                  label: `${entry.name} (${formatTimeOfDay(entry.startTime)} to ${formatTimeOfDay(entry.endTime)})${entry.isDefault ? ', default' : ''}`,
                }))}
                data-testid="fill-template"
              />
            )}
          </Field>
          <Field label="Open spots to add" error={fields.slots ?? null}>
            {({ inputId }) => (
              <Input
                id={inputId}
                inputMode="numeric"
                value={slots}
                onChange={(event) => setSlots(event.target.value)}
                data-testid="fill-slots"
              />
            )}
          </Field>
          <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-fg-secondary" aria-live="polite">
            {onDay
              ? `The ${template?.name ?? ''} shift that day goes from ${onDay.headcount} to ${onDay.headcount + (Number.isInteger(count) ? count : 0)} people, with ${onDay.openSlots + (Number.isInteger(count) ? count : 0)} open.`
              : `A new ${template?.name ?? ''} shift is added that day with ${Number.isInteger(count) ? count : 0} open ${count === 1 ? 'spot' : 'spots'}.`}
            {week.state.status === 'published'
              ? ' The week is published, so it shows "Changed since publish" until you send the changes.'
              : ''}
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            loading={pending === 'fill'}
            disabled={pending !== null || !templateId || !Number.isInteger(count) || count < 1}
            onClick={() => void save(false)}
            data-testid="fill-save"
          >
            Add {Number.isInteger(count) && count > 0 ? count : ''} open {count === 1 ? 'spot' : 'spots'}
          </Button>
          <Button
            loading={pending === 'fill-people'}
            disabled={pending !== null || !templateId || !Number.isInteger(count) || count < 1}
            onClick={() => void save(true)}
            data-testid="fill-save-people"
          >
            Add and fill with free people
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
