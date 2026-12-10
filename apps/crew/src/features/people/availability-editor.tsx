'use client';
/**
 * When a person can work, day by day (polish round 3). The same editor serves the worker on `/me`
 * and the supervisor on the person page. Each day is "Not given", "Any time", "These hours" or
 * "Cannot work". Nothing given on every day means free any time.
 */
import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Badge, Button, Field, Input, IsoDatePicker, Select } from '@/components/ui';
import { setAvailabilityAction } from '@/server/actions/schedule';
import { minuteLabel, WEEKDAY_NAMES, type Availability } from '@/lib/availability';
import { useRun } from './bits';

type Mode = 'none' | 'any' | 'hours' | 'off';
interface Row {
  readonly mode: Mode;
  readonly from: string;
  readonly to: string;
}

const MODES = [
  { value: 'none', label: 'Not given' },
  { value: 'any', label: 'Any time' },
  { value: 'hours', label: 'These hours' },
  { value: 'off', label: 'Cannot work' },
] as const;

/** Monday first, the way people say their week. */
const ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

const toClock = (minute: number | null, fallback: string): string =>
  minute === null
    ? fallback
    : minute >= 1440
      ? '23:59'
      : `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
function toMinute(clock: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) return null;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return minute === 1439 ? 1440 : minute;
}

function rowsFrom(availability: Availability): Record<number, Row> {
  const out: Record<number, Row> = {};
  for (const weekday of ORDER) {
    const day = availability.days.find((entry) => entry.weekday === weekday);
    const mode: Mode = !day ? 'none' : !day.available ? 'off' : day.fromMinute === null ? 'any' : 'hours';
    out[weekday] = {
      mode,
      from: toClock(day?.fromMinute ?? null, '06:00'),
      to: toClock(day?.toMinute ?? null, '14:30'),
    };
  }
  return out;
}

export function AvailabilityEditor({
  personId,
  availability,
  self,
  today,
}: {
  readonly personId: string;
  readonly availability: Availability;
  readonly self: boolean;
  readonly today: string;
}) {
  const { run, pending, fields } = useRun();
  const [rows, setRows] = useState<Record<number, Row>>(() => rowsFrom(availability));
  const [until, setUntil] = useState<string | null>(availability.until);
  const given = ORDER.filter((weekday) => rows[weekday]!.mode !== 'none');
  const change = (weekday: number, patch: Partial<Row>) =>
    setRows((current) => ({ ...current, [weekday]: { ...current[weekday]!, ...patch } }));

  const save = () =>
    run(
      'save',
      () =>
        setAvailabilityAction({
          personId,
          until: given.length > 0 ? until : null,
          days: given.map((weekday) => {
            const row = rows[weekday]!;
            const hours = row.mode === 'hours';
            return {
              weekday,
              available: row.mode !== 'off',
              fromMinute: hours ? toMinute(row.from) : null,
              toMinute: hours ? toMinute(row.to) : null,
            };
          }),
        }),
      { success: self ? 'Your hours are saved' : 'Hours saved' },
    );

  return (
    <Panel
      title={self ? 'When I can work' : 'When they can work'}
      action={
        given.length === 0 ? (
          <Badge tone="neutral">Free any time</Badge>
        ) : (
          <Badge tone="info">
            {given.length} {given.length === 1 ? 'day' : 'days'} given
          </Badge>
        )
      }
    >
      <div className="flex flex-col gap-3" data-testid="availability-editor">
        <p className="flex items-start gap-2 text-sm text-fg-secondary">
          <CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-icon" />
          {self
            ? 'Tell your supervisor which days and hours you can work. The schedule warns them before putting you on a shift outside these.'
            : 'The schedule puts people who are free first, warns before a shift outside these hours, and the one click fill skips them.'}
        </p>
        <ul className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle">
          {ORDER.map((weekday) => {
            const row = rows[weekday]!;
            const name = WEEKDAY_NAMES[weekday];
            return (
              <li
                key={weekday}
                className="flex flex-wrap items-center gap-2 px-3 py-2"
                data-testid="availability-day"
                data-weekday={weekday}
              >
                <span className="w-24 text-sm font-medium text-fg">{name}</span>
                <div className="w-36">
                  <Select
                    size="sm"
                    aria-label={`${name}: can they work`}
                    value={row.mode}
                    onValueChange={(mode) => change(weekday, { mode: mode as Mode })}
                    options={MODES}
                  />
                </div>
                {row.mode === 'hours' ? (
                  <span className="flex flex-wrap items-center gap-1 text-sm text-fg-secondary">
                    <Input
                      type="time"
                      aria-label={`${name} from`}
                      className="w-32"
                      value={row.from}
                      onChange={(event) => change(weekday, { from: event.target.value })}
                    />
                    to
                    <Input
                      type="time"
                      aria-label={`${name} to`}
                      className="w-32"
                      value={row.to}
                      onChange={(event) => change(weekday, { to: event.target.value })}
                    />
                  </span>
                ) : null}
                {fields[`day${weekday}`] ? (
                  <span className="text-xs text-danger-text">{fields[`day${weekday}`]}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Field
            label="Until (optional)"
            hint="The last day these hours hold. Leave empty for no end."
            error={fields.until ?? null}
          >
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={until}
                onChange={setUntil}
                min={today}
                disabled={given.length === 0}
              />
            )}
          </Field>
          <Button onClick={() => void save()} loading={pending === 'save'} data-testid="availability-save">
            Save hours
          </Button>
        </div>
        {given.length > 0 ? (
          <p className="text-xs text-fg-muted">
            {given
              .map((weekday) => {
                const row = rows[weekday]!;
                const from = toMinute(row.from);
                const to = toMinute(row.to);
                return row.mode === 'off'
                  ? `${WEEKDAY_NAMES[weekday]} off`
                  : row.mode === 'any'
                    ? `${WEEKDAY_NAMES[weekday]} any time`
                    : `${WEEKDAY_NAMES[weekday]} ${from === null ? '' : minuteLabel(from)} to ${to === null ? '' : minuteLabel(to)}`;
              })
              .join(', ')}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
