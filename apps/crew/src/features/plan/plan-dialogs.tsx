'use client';
/**
 * The labor plan dialogs (docs/crew/SPEC.md 4.9, 6.1 `/plan`, `/plan/paces`): add or change work for a day,
 * a target pace, new work coming, the percent of time not on a job and the temp rate. Each one shows the
 * numbers it will make before anything is saved.
 */
import { useShell } from '@/features/shell/shell-context';
import { useMemo, useState } from 'react';
import {
  Button,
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
} from '@/components/ui';
import {
  indirectFromPulseAction,
  savePaceAction,
  savePlanInputAction,
  saveSignalAction,
  setIndirectPercentAction,
  setTempRateAction,
} from '@/server/actions/plan';
import {
  ACTIVITY_LABELS,
  ACTIVITY_UNITS,
  calcPlanDay,
  hours100Text,
  PLAN_ACTIVITIES,
  readDecimal,
  type PlanActivity,
} from '@/lib/plan';
import { formatDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { useRun } from '@/features/people/bits';
import type { PlanInputDto } from '@/server/domain/plan-core';

const activityOptions = PLAN_ACTIVITIES.map((activity) => ({
  value: activity,
  label: ACTIVITY_LABELS[activity],
}));

/* Work for a day ---------------------------------------------------------------------------------- */

export function InputDialog({
  open,
  onOpenChange,
  siteId,
  siteName,
  date,
  dates,
  editing,
  lookupPace,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly siteId: string;
  readonly siteName: string;
  readonly date: string;
  /** Days the row may go on. */
  readonly dates: readonly string[];
  readonly editing: PlanInputDto | null;
  /** The pace the plan would look up for an activity on a day, for the preview (null when there is none). */
  readonly lookupPace: (
    activity: PlanActivity,
    date: string,
  ) => { readonly pace: string | null; readonly words: string };
}) {
  const { run, pending, fields } = useRun();
  const [workDate, setWorkDate] = useState(editing ? date : date);
  const [label, setLabel] = useState(editing?.label ?? '');
  const [activity, setActivity] = useState<PlanActivity>(editing?.activity ?? 'kit_build');
  const [units, setUnits] = useState(editing ? editing.unitsText.replace(/,/g, '') : '');
  const [unitLabel, setUnitLabel] = useState(editing?.unitLabel ?? '');
  const [pace, setPace] = useState(editing?.rowPace ? String(Number(editing.rowPace)) : '');
  const [setup, setSetup] = useState(editing ? String(Number(editing.setupHours)) : '');
  const [note, setNote] = useState(editing?.note ?? '');
  const looked = lookupPace(activity, workDate);
  const usedPace = pace.trim() !== '' ? pace.trim() : looked.pace;
  const preview = useMemo(() => {
    const u = readDecimal(units || '0', { places: 3, min: 0 });
    const s = readDecimal(setup || '0', { places: 2, min: 0 });
    const p = usedPace ? readDecimal(usedPace, { places: 3, above: 0 }) : null;
    if (!u.ok || !s.ok || (p && !p.ok)) return null;
    const result = calcPlanDay({
      inputs: [{ key: 'row', units: u.value, pace: p && p.ok ? p.value : null, setupHours: s.value }],
      indirectHours: '0',
      indirectBp: 0,
      shiftMinutes: null,
      peopleScheduled: 0,
      tempRateCents: null,
    });
    return result;
  }, [units, setup, usedPace]);
  const locked = new Set(editing?.lockedFields ?? []);
  const unitWord = unitLabel.trim() || ACTIVITY_UNITS[activity];
  const save = async () => {
    const done = await run(
      'save',
      () =>
        savePlanInputAction({
          id: editing?.id ?? null,
          siteId,
          workDate,
          label,
          activity,
          unitLabel: unitLabel.trim() || null,
          units,
          unitsPerLaborHour: pace.trim() === '' ? null : pace,
          setupHours: setup.trim() === '' ? '0' : setup,
          note: note.trim() || null,
          version: editing?.version ?? null,
        }),
      { success: editing ? 'Work changed' : 'Work added to the plan' },
    );
    if (done) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader
          title={editing ? 'Change this work' : 'Add work to the plan'}
          description={`Work planned at ${siteName}. Crew turns it into hours, then into people, with the target pace.`}
        />
        <DialogBody className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Day" error={fields.workDate ?? null}>
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={workDate}
                  disabled={locked.has('work_date')}
                  onValueChange={setWorkDate}
                  options={(dates.includes(workDate) ? dates : [workDate, ...dates]).map((entry) => ({
                    value: entry,
                    label: formatDate(entry),
                  }))}
                  data-testid="input-day"
                />
              )}
            </Field>
            <Field label="Kind of work" error={fields.activity ?? null}>
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={activity}
                  onValueChange={(value) => setActivity(value as PlanActivity)}
                  options={activityOptions}
                  data-testid="input-activity"
                />
              )}
            </Field>
          </div>
          <Field
            label="What is the work"
            hint='Like "Kit A100 holiday sets" or "Acme inbound trailer".'
            error={fields.label ?? null}
          >
            {({ inputId, describedBy }) => (
              <Input
                id={inputId}
                aria-describedby={describedBy}
                value={label}
                disabled={locked.has('label')}
                onChange={(event) => setLabel(event.target.value)}
                maxLength={120}
                data-testid="input-label"
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="How many" error={fields.units ?? null}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  inputMode="decimal"
                  value={units}
                  disabled={locked.has('units')}
                  onChange={(event) => setUnits(event.target.value)}
                  placeholder="1200"
                  data-testid="input-units"
                />
              )}
            </Field>
            <Field label="Of what" hint="kits, cartons, lines" error={fields.unitLabel ?? null}>
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={unitLabel}
                  onChange={(event) => setUnitLabel(event.target.value)}
                  placeholder={ACTIVITY_UNITS[activity]}
                  maxLength={30}
                />
              )}
            </Field>
            <Field label="Setup hours" hint="Changeover, line setup" error={fields.setupHours ?? null}>
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  inputMode="decimal"
                  value={setup}
                  onChange={(event) => setSetup(event.target.value)}
                  placeholder="0"
                  data-testid="input-setup"
                />
              )}
            </Field>
          </div>
          <Field
            label={`Target pace: ${unitWord} one person does in an hour`}
            hint={
              pace.trim() === ''
                ? looked.pace
                  ? `Leave empty to use ${Number(looked.pace)} an hour (${looked.words}).`
                  : 'No pace on file for this work. Type one here, or add one under Target paces.'
                : 'Typed here, so this row uses it instead of the site pace.'
            }
            error={fields.unitsPerLaborHour ?? null}
          >
            {({ inputId, describedBy }) => (
              <Input
                id={inputId}
                aria-describedby={describedBy}
                inputMode="decimal"
                value={pace}
                onChange={(event) => setPace(event.target.value)}
                placeholder={looked.pace ? String(Number(looked.pace)) : 'Like 16'}
                data-testid="input-pace"
              />
            )}
          </Field>
          <Field label="Note" error={fields.note ?? null}>
            {({ inputId }) => (
              <Textarea
                id={inputId}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                maxLength={500}
              />
            )}
          </Field>
          <p
            className="rounded-lg bg-sunken px-3 py-2 text-sm text-fg-secondary"
            data-testid="input-preview"
            aria-live="polite"
          >
            {preview === null
              ? 'Check the numbers above.'
              : preview.missingPace.length > 0
                ? `No pace yet, so this work is listed but left out of the hours. ${preview.setupHours100 > 0 ? `The ${hours100Text(preview.setupHours100)} setup hours still count.` : ''}`
                : `That is ${hours100Text(preview.directHours100)} hours of work${preview.setupHours100 > 0 ? ` plus ${hours100Text(preview.setupHours100)} setup` : ''}, ${hours100Text(preview.hoursNeeded100)} hours in all.`}
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={label.trim() === '' || units.trim() === ''}
            onClick={() => void save()}
            data-testid="input-save"
          >
            {editing ? 'Save changes' : 'Add to the plan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* A target pace ----------------------------------------------------------------------------------- */

export interface PaceEdit {
  readonly id: string;
  readonly siteId: string | null;
  readonly activity: PlanActivity;
  readonly unitLabel: string;
  readonly unitsPerLaborHour: string;
  readonly effectiveFrom: string;
  readonly note: string | null;
  readonly version: number;
}

export function PaceDialog({
  open,
  onOpenChange,
  sites,
  today,
  editing,
  allSites,
  startSiteId,
  startActivity,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sites: readonly { readonly id: string; readonly name: string }[];
  readonly today: string;
  readonly editing: PaceEdit | null;
  /** May the reader set a pace for every site. */
  readonly allSites: boolean;
  readonly startSiteId?: string | null;
  readonly startActivity?: PlanActivity | null;
}) {
  const { run, pending, fields } = useRun();
  const ALL = '__all__';
  const [siteId, setSiteId] = useState<string>(
    editing ? (editing.siteId ?? ALL) : (startSiteId ?? sites[0]?.id ?? ALL),
  );
  const [activity, setActivity] = useState<PlanActivity>(editing?.activity ?? startActivity ?? 'kit_build');
  const [unitLabel, setUnitLabel] = useState(
    editing?.unitLabel ?? ACTIVITY_UNITS[startActivity ?? 'kit_build'],
  );
  const [pace, setPace] = useState(editing ? String(Number(editing.unitsPerLaborHour)) : '');
  const [from, setFrom] = useState<string | null>(editing?.effectiveFrom ?? today);
  const [note, setNote] = useState(editing?.note ?? '');
  const save = async () => {
    const done = await run(
      'save',
      () =>
        savePaceAction({
          id: editing?.id ?? null,
          siteId: siteId === ALL ? null : siteId,
          activity,
          unitLabel,
          unitsPerLaborHour: pace,
          effectiveFrom: from ?? today,
          note: note.trim() || null,
          version: editing?.version ?? null,
        }),
      { success: editing ? 'Pace changed' : 'Pace saved' },
    );
    if (done) onOpenChange(false);
  };
  const siteOptions = [
    ...(allSites || siteId === ALL ? [{ value: ALL, label: 'All sites' }] : []),
    ...sites.map((site) => ({ value: site.id, label: site.name })),
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title={editing ? 'Change this pace' : 'Add a target pace'}
          description="How much one person does in one hour of work. The plan divides the work by it to get hours."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Site" hint="A site pace wins over the all sites pace." error={fields.siteId ?? null}>
            {({ inputId, describedBy }) => (
              <Select
                id={inputId}
                aria-describedby={describedBy}
                value={siteId}
                onValueChange={setSiteId}
                options={siteOptions}
                data-testid="pace-site"
              />
            )}
          </Field>
          <Field label="Kind of work" error={fields.activity ?? null}>
            {({ inputId }) => (
              <Select
                id={inputId}
                value={activity}
                onValueChange={(value) => {
                  const next = value as PlanActivity;
                  if (unitLabel === ACTIVITY_UNITS[activity]) setUnitLabel(ACTIVITY_UNITS[next]);
                  setActivity(next);
                }}
                options={activityOptions}
                data-testid="pace-activity"
              />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Per labor hour" error={fields.unitsPerLaborHour ?? null}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  inputMode="decimal"
                  value={pace}
                  onChange={(event) => setPace(event.target.value)}
                  placeholder="16"
                  data-testid="pace-value"
                />
              )}
            </Field>
            <Field label="Of what" error={fields.unitLabel ?? null}>
              {({ inputId }) => (
                <Input
                  id={inputId}
                  value={unitLabel}
                  onChange={(event) => setUnitLabel(event.target.value)}
                  maxLength={30}
                />
              )}
            </Field>
          </div>
          <Field
            label="Starts on"
            hint="Days before this keep the pace they had, so old plans keep their numbers."
            error={fields.effectiveFrom ?? null}
          >
            {({ inputId, describedBy }) => (
              <IsoDatePicker id={inputId} aria-describedby={describedBy} value={from} onChange={setFrom} />
            )}
          </Field>
          <Field label="Note" error={fields.note ?? null}>
            {({ inputId }) => (
              <Textarea
                id={inputId}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                maxLength={500}
                placeholder="Where the number came from"
              />
            )}
          </Field>
          {pace.trim() !== '' && Number(pace) > 0 ? (
            <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-fg-secondary" aria-live="polite">
              1,000 {unitLabel || 'units'} at {Number(pace)} an hour is{' '}
              {hours100Text(
                calcPlanDay({
                  inputs: [{ key: 'x', units: '1000', pace: String(Number(pace)), setupHours: '0' }],
                  indirectHours: '0',
                  indirectBp: 0,
                  shiftMinutes: null,
                  peopleScheduled: 0,
                  tempRateCents: null,
                }).hoursNeeded100,
              )}{' '}
              hours of work.
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={pace.trim() === '' || !from}
            onClick={() => void save()}
            data-testid="pace-save"
          >
            {editing ? 'Save changes' : 'Save pace'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* New work coming --------------------------------------------------------------------------------- */

export interface SignalEdit {
  readonly id: string;
  readonly title: string;
  readonly startDate: string;
  readonly peoplePerDay: string | null;
  readonly siteId: string | null;
  readonly note: string | null;
  readonly fromCrm: boolean;
  readonly version: number;
}

export function SignalDialog({
  open,
  onOpenChange,
  sites,
  today,
  editing,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sites: readonly { readonly id: string; readonly name: string }[];
  readonly today: string;
  readonly editing: SignalEdit | null;
}) {
  const { run, pending, fields } = useRun();
  const ANY = '__any__';
  const [title, setTitle] = useState(editing?.title ?? '');
  const [start, setStart] = useState<string | null>(editing?.startDate ?? null);
  const [people, setPeople] = useState(editing?.peoplePerDay ? String(Number(editing.peoplePerDay)) : '');
  const [siteId, setSiteId] = useState(editing?.siteId ?? ANY);
  const [note, setNote] = useState(editing?.note ?? '');
  const save = async () => {
    const done = await run(
      'save',
      () =>
        saveSignalAction({
          id: editing?.id ?? null,
          title,
          startDate: start ?? today,
          peoplePerDay: people.trim() === '' ? null : people,
          siteId: siteId === ANY ? null : siteId,
          note: note.trim() || null,
          version: editing?.version ?? null,
        }),
      { success: editing ? 'New work changed' : 'New work added' },
    );
    if (done) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title={editing ? 'Change new work coming' : 'Add new work coming'}
          description="A program or customer that starts soon. Type how many more people it needs each day, so hiring can start early."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="What is starting" error={fields.title ?? null}>
            {({ inputId }) => (
              <Input
                id={inputId}
                value={title}
                disabled={editing?.fromCrm}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={160}
                placeholder="Acme holiday kits"
                data-testid="signal-title"
              />
            )}
          </Field>
          <Field label="Starts on" error={fields.startDate ?? null}>
            {({ inputId }) => (
              <IsoDatePicker
                id={inputId}
                value={start}
                onChange={setStart}
                min={editing?.fromCrm ? undefined : today}
                disabled={editing?.fromCrm}
              />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="More people per day"
              hint="Leave empty if you do not know yet."
              error={fields.peoplePerDay ?? null}
            >
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  inputMode="decimal"
                  value={people}
                  onChange={(event) => setPeople(event.target.value)}
                  placeholder="6"
                  data-testid="signal-people"
                />
              )}
            </Field>
            <Field label="Site" error={fields.siteId ?? null}>
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={siteId}
                  onValueChange={setSiteId}
                  options={[
                    { value: ANY, label: 'Not decided' },
                    ...sites.map((site) => ({ value: site.id, label: site.name })),
                  ]}
                />
              )}
            </Field>
          </div>
          <Field label="Note" error={fields.note ?? null}>
            {({ inputId }) => (
              <Textarea
                id={inputId}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                maxLength={500}
              />
            )}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={title.trim() === '' || !start}
            onClick={() => void save()}
            data-testid="signal-save"
          >
            {editing ? 'Save changes' : 'Add new work'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* How the plan counts: percent of time not on a job, and the temp rate ---------------------------- */

export function IndirectDialog({
  open,
  onOpenChange,
  bp,
  pulseConnected = false,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly bp: number;
  readonly pulseConnected?: boolean;
}) {
  const { run, pending, fields } = useRun();
  const [percent, setPercent] = useState(String(bp / 100));
  const [fromPulse, setFromPulse] = useState<string | null>(null);
  const save = async () => {
    const done = await run('save', () => setIndirectPercentAction({ percent }), {
      success: 'Time not on a job saved',
    });
    if (done) onOpenChange(false);
  };
  const fillFromPulse = async () => {
    const answer = await run('pulse', () => indirectFromPulseAction(), {
      failure: 'Could not read Pulse',
      refresh: false,
    });
    if (!answer) return;
    if (!answer.available) {
      setFromPulse('Pulse did not answer just now. Type the percent, or try again in a minute.');
      return;
    }
    if (answer.percent === null) {
      setFromPulse(
        `Pulse has no paid hours from ${formatDate(answer.from)} to ${formatDate(answer.to)}, so there is nothing to work from yet.`,
      );
      return;
    }
    setPercent(answer.percent);
    setFromPulse(
      `From Pulse, ${formatDate(answer.from)} to ${formatDate(answer.to)}: ${Number(answer.notOnJobHours).toFixed(2)} of ${Number(answer.paidHours).toFixed(2)} paid hours were not on a job. Save to use it.`,
    );
  };
  const shown = Number(percent);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title="Time not on a job"
          description="Meetings, cleanup, waiting on stock. The plan adds this share of the work hours to each day, unless a day has its own hours typed."
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Percent of work hours" error={fields.percent ?? null}>
            {({ inputId }) => (
              <Input
                id={inputId}
                inputMode="decimal"
                value={percent}
                onChange={(event) => setPercent(event.target.value)}
                data-testid="indirect-percent"
              />
            )}
          </Field>
          {pulseConnected ? (
            <div className="flex flex-col items-start gap-1">
              <Button
                variant="secondary"
                size="sm"
                loading={pending === 'pulse'}
                onClick={() => void fillFromPulse()}
                data-testid="indirect-last-90"
              >
                Use my last 90 days
              </Button>
              <p className="text-xs text-fg-muted" data-testid="indirect-last-90-note">
                {fromPulse ??
                  'Fills the percent from what Pulse logged over the last 90 days. Nothing changes until you save.'}
              </p>
            </div>
          ) : null}
          {Number.isFinite(shown) && shown >= 0 ? (
            <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-fg-secondary">
              A day with 100 hours of work gets {shown.toFixed(2)} more hours.
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={pending === 'save'} onClick={() => void save()} data-testid="indirect-save">
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TempRateDialog({
  open,
  onOpenChange,
  classes,
  current,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly classes: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly wageCents: number | null;
  }[];
  readonly current: { readonly classId: string; readonly cents: number } | null;
}) {
  const { modules } = useShell();
  const { run, pending, fields } = useRun();
  const first =
    current?.classId ?? classes.find((row) => row.kind === 'temp_agency')?.id ?? classes[0]?.id ?? '';
  const [classId, setClassId] = useState(first);
  const picked = classes.find((row) => row.id === classId);
  const [wage, setWage] = useState(
    current
      ? (current.cents / 100).toFixed(2)
      : picked?.wageCents !== null && picked?.wageCents !== undefined
        ? (picked.wageCents / 100).toFixed(2)
        : '',
  );
  const cents = readDecimal(wage, { places: 2, min: 0 });
  const save = async () => {
    const done = await run('save', () => setTempRateAction({ classId, wage }), {
      success: 'Temp rate saved',
    });
    if (done) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader
          title="What a temp costs"
          description={`The plan prices people short at this hourly wage. It is the wage only, not the real cost with the agency fee.${modules.pulse ? ' Pulse gives the real cost.' : ''}`}
        />
        <DialogBody className="flex flex-col gap-3">
          <Field label="Labor class for temps" error={fields.classId ?? null}>
            {({ inputId }) => (
              <Select
                id={inputId}
                value={classId}
                onValueChange={(value) => {
                  setClassId(value);
                  const next = classes.find((row) => row.id === value);
                  if (next?.wageCents !== null && next?.wageCents !== undefined)
                    setWage((next.wageCents / 100).toFixed(2));
                }}
                options={classes.map((row) => ({
                  value: row.id,
                  label: `${row.name}${row.kind === 'temp_agency' ? ' (temp agency)' : ''}`,
                }))}
              />
            )}
          </Field>
          <Field label="Hourly wage" error={fields.wage ?? null}>
            {({ inputId }) => (
              <Input
                id={inputId}
                inputMode="decimal"
                value={wage}
                onChange={(event) => setWage(event.target.value)}
                placeholder="19.50"
                data-testid="temp-wage"
              />
            )}
          </Field>
          {cents.ok ? (
            <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-fg-secondary">
              3 people short on an 8 hour shift would cost about{' '}
              {formatCents(Math.round(Number(cents.value) * 100) * 24)} that day.
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={pending === 'save'}
            disabled={!classId || !cents.ok}
            onClick={() => void save()}
            data-testid="temp-save"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
