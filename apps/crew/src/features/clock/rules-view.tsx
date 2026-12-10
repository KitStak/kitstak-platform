'use client';
/**
 * Labor rules per site (docs/crew/SPEC.md 4.3 to 4.5, 6.1 `/settings/rules`): the rules in force in
 * plain sentences, the history, and a form that starts from a preset (Federal, California) or your
 * own, with rounding that never goes against the worker, grace times, overtime and meal break checks,
 * an effective date, and a live "this week under these rules" preview for one person.
 */
import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Check, Gavel, Plus, Scale, Trash2 } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import {
  Badge,
  Button,
  Checkbox,
  Field,
  IconButton,
  Input,
  IsoDatePicker,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  ToggleGroup,
} from '@/components/ui';
import { previewRulesAction, saveRulesAction } from '@/server/actions/clock';
import type { RulesPreview, SiteRulesDto } from '@/server/domain/labor-rules';
import { formatDate } from '@/lib/dates';
import { hoursText } from '@/lib/time/round';
import {
  describeRules,
  PRESET_DESCRIPTIONS,
  PRESET_LABELS,
  PRESET_RULES,
  ROUNDING_DESCRIPTIONS,
  ROUNDING_LABELS,
  type BreakRule,
  type RoundIncrement,
  type RoundingMode,
  type RulePreset,
  type RuleSet,
} from '@/lib/time/presets';
import { useRun } from '@/features/people/bits';

/** Hours typed on the form (`8`, `7.5`) as minutes, or null when blank. */
const toMinutes = (text: string): number | null =>
  text.trim() === '' ? null : Math.round(Number(text) * 60);
const toHoursText = (minutes: number | null): string =>
  minutes === null ? '' : String(Math.round((minutes / 60) * 100) / 100);

function RulesForm({ site, canEdit }: { readonly site: SiteRulesDto; readonly canEdit: boolean }) {
  const current = site.rows.find((row) => row.inForce)?.rules ?? PRESET_RULES.federal;
  const { run, pending, fields } = useRun();
  const [preset, setPreset] = useState<RulePreset>(current.preset);
  const [rounding, setRounding] = useState<RoundingMode>(current.roundingMode);
  const [increment, setIncrement] = useState<RoundIncrement>(current.roundIncrementMinutes ?? 15);
  const [lateGrace, setLateGrace] = useState(String(current.lateGraceMinutes));
  const [earlyGrace, setEarlyGrace] = useState(String(current.earlyOutGraceMinutes));
  const [shortBreak, setShortBreak] = useState(String(current.shortBreakPaidUnderMinutes));
  const [weekly, setWeekly] = useState(toHoursText(current.otWeeklyMinutes));
  const [daily, setDaily] = useState(toHoursText(current.otDailyMinutes));
  const [double, setDouble] = useState(toHoursText(current.dtDailyMinutes));
  const [seventh, setSeventh] = useState(current.seventhDayRule);
  const [breaks, setBreaks] = useState<BreakRule[]>([...current.breaks]);
  const [from, setFrom] = useState<string | null>(site.weekStart);
  const [note, setNote] = useState('');
  const [personId, setPersonId] = useState<string>(site.people[0]?.id ?? '');
  const [preview, setPreview] = useState<RulesPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const rules: RuleSet = useMemo(
    () => ({
      preset,
      roundingMode: rounding,
      roundIncrementMinutes: rounding === 'exact' ? null : increment,
      lateGraceMinutes: Number(lateGrace) || 0,
      earlyOutGraceMinutes: Number(earlyGrace) || 0,
      shortBreakPaidUnderMinutes: Number(shortBreak) || 0,
      otWeeklyMinutes: toMinutes(weekly),
      otDailyMinutes: toMinutes(daily),
      dtDailyMinutes: toMinutes(double),
      seventhDayRule: seventh,
      breaks,
    }),
    [preset, rounding, increment, lateGrace, earlyGrace, shortBreak, weekly, daily, double, seventh, breaks],
  );

  const applyPreset = (next: RulePreset) => {
    setPreset(next);
    if (next === 'custom') return;
    const base = PRESET_RULES[next];
    setWeekly(toHoursText(base.otWeeklyMinutes));
    setDaily(toHoursText(base.otDailyMinutes));
    setDouble(toHoursText(base.dtDailyMinutes));
    setSeventh(base.seventhDayRule);
    setBreaks([...base.breaks]);
  };
  // Changing an overtime or break field by hand makes the rules your own.
  const custom =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      setter(value);
      setPreset('custom');
    };

  useEffect(() => {
    if (!personId) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void previewRulesAction({ siteId: site.siteId, personId, rules }).then((result) => {
        if (!live) return;
        if (result.ok) {
          setPreview(result.data);
          setPreviewError(null);
        } else setPreviewError(result.error.message);
      });
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [personId, rules, site.siteId]);

  const save = () => {
    if (!from) return;
    void run(
      'save',
      () => saveRulesAction({ siteId: site.siteId, effectiveFrom: from, note: note || null, rules }),
      { success: 'Labor rules saved. Time cards were rebuilt.' },
    );
  };

  const number = (
    label: string,
    value: string,
    set: (value: string) => void,
    hint: string,
    key: string,
    unit = 'min',
  ) => (
    <Field label={label} hint={hint} error={fields[key] ?? null}>
      {({ inputId, invalid }) => (
        <div className="flex items-center gap-2">
          <Input
            id={inputId}
            invalid={invalid}
            inputMode="decimal"
            value={value}
            disabled={!canEdit}
            onChange={(event) => set(event.target.value.replace(/[^\d.]/g, ''))}
            className="w-24"
          />
          <span className="text-sm text-fg-muted">{unit}</span>
        </div>
      )}
    </Field>
  );

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <div className="flex flex-col gap-4">
        <Panel title="Start from">
          <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Preset">
            {(['federal', 'california', 'custom'] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={preset === key}
                disabled={!canEdit}
                onClick={() => applyPreset(key)}
                className="flex flex-col items-start gap-1 rounded-xl border border-border-subtle bg-panel p-3 text-left transition-colors hover:border-border-strong hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus aria-checked:border-primary aria-checked:bg-primary-subtle disabled:opacity-60"
                data-testid={`preset-${key}`}
              >
                <span className="flex items-center gap-2 text-sm font-semibold text-fg">
                  {preset === key ? (
                    <Check aria-hidden className="size-4 text-primary-text" />
                  ) : (
                    <Scale aria-hidden className="size-4 text-icon" />
                  )}
                  {PRESET_LABELS[key]}
                </span>
                <span className="text-xs text-fg-secondary">{PRESET_DESCRIPTIONS[key]}</span>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title="Rounding">
          <div className="flex flex-col gap-3">
            <ToggleGroup
              label="Rounding"
              value={rounding}
              onValueChange={(value) => canEdit && setRounding(value)}
              options={(['exact', 'nearest', 'worker_favor'] as const).map((value) => ({
                value,
                label: ROUNDING_LABELS[value],
              }))}
            />
            <p className="text-sm text-fg-secondary">
              {ROUNDING_DESCRIPTIONS[rounding]} Only clock in and clock out round. Breaks are always exact,
              and the real time is always kept beside the rounded one.
            </p>
            {rounding !== 'exact' ? (
              <Field label="Step">
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={String(increment)}
                    disabled={!canEdit}
                    onValueChange={(value) => setIncrement(Number(value) as RoundIncrement)}
                    options={[5, 6, 10, 15].map((step) => ({
                      value: String(step),
                      label: `${step} minutes`,
                    }))}
                  />
                )}
              </Field>
            ) : null}
          </div>
        </Panel>

        <Panel title="Overtime">
          <div className="grid gap-4 sm:grid-cols-3">
            {number(
              'Weekly overtime after',
              weekly,
              custom(setWeekly),
              'Blank means none.',
              'otWeeklyMinutes',
              'hours',
            )}
            {number(
              'Daily overtime after',
              daily,
              custom(setDaily),
              'Blank means none.',
              'otDailyMinutes',
              'hours',
            )}
            {number(
              'Double time after',
              double,
              custom(setDouble),
              'Hours in a day. Blank means none.',
              'dtDailyMinutes',
              'hours',
            )}
          </div>
          <div className="mt-4">
            <Checkbox
              label="Seventh day rule"
              description="The seventh day worked in a row: the first 8 hours are overtime and the rest double time."
              checked={seventh}
              disabled={!canEdit}
              onCheckedChange={(on) => custom(setSeventh)(on === true)}
            />
          </div>
          <p className="mt-3 text-xs text-fg-muted">
            Crew splits the minutes. Pay rates and multipliers stay in payroll and Pulse.
          </p>
        </Panel>

        <Panel title="Grace times and breaks">
          <div className="grid gap-4 sm:grid-cols-3">
            {number(
              'Late after',
              lateGrace,
              setLateGrace,
              'Grace minutes past the shift start. Never changes pay.',
              'lateGraceMinutes',
            )}
            {number(
              'Early out before',
              earlyGrace,
              setEarlyGrace,
              'Grace minutes before the shift end.',
              'earlyOutGraceMinutes',
            )}
            {number(
              'Short breaks are paid under',
              shortBreak,
              setShortBreak,
              'A meal shorter than this is paid.',
              'shortBreakPaidUnderMinutes',
            )}
          </div>
          <div className="mt-5 flex flex-col gap-2">
            <p className="text-sm font-medium text-fg">Break checks</p>
            {breaks.length === 0 ? (
              <p className="text-sm text-fg-muted">
                No break checks. Crew never takes a meal out of anyone&apos;s time on its own.
              </p>
            ) : null}
            <ul className="flex flex-col gap-2">
              {breaks.map((rule, index) => (
                <li
                  key={`${rule.kind}-${index}`}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle p-2 text-sm text-fg"
                >
                  <Select
                    aria-label="Kind"
                    value={rule.kind}
                    disabled={!canEdit}
                    onValueChange={(value) =>
                      custom(setBreaks)(
                        breaks.map((entry, at) =>
                          at === index
                            ? { ...entry, kind: value === 'rest' ? 'rest' : 'meal', paid: value === 'rest' }
                            : entry,
                        ),
                      )
                    }
                    options={[
                      { value: 'meal', label: 'Meal' },
                      { value: 'rest', label: 'Rest' },
                    ]}
                  />
                  <span>number</span>
                  <Input
                    aria-label="Which break"
                    className="w-14"
                    inputMode="numeric"
                    value={String(rule.nth)}
                    disabled={!canEdit}
                    onChange={(event) =>
                      custom(setBreaks)(
                        breaks.map((entry, at) =>
                          at === index
                            ? { ...entry, nth: Number(event.target.value.replace(/\D/g, '')) || 1 }
                            : entry,
                        ),
                      )
                    }
                  />
                  <span>of at least</span>
                  <Input
                    aria-label="Minutes long"
                    className="w-16"
                    inputMode="numeric"
                    value={String(rule.minMinutes)}
                    disabled={!canEdit}
                    onChange={(event) =>
                      custom(setBreaks)(
                        breaks.map((entry, at) =>
                          at === index
                            ? { ...entry, minMinutes: Number(event.target.value.replace(/\D/g, '')) || 1 }
                            : entry,
                        ),
                      )
                    }
                  />
                  <span>min, by</span>
                  <Input
                    aria-label="Hours worked"
                    className="w-16"
                    inputMode="decimal"
                    value={toHoursText(rule.afterWorkedMinutes)}
                    disabled={!canEdit}
                    onChange={(event) =>
                      custom(setBreaks)(
                        breaks.map((entry, at) =>
                          at === index
                            ? {
                                ...entry,
                                afterWorkedMinutes: toMinutes(event.target.value.replace(/[^\d.]/g, '')) ?? 0,
                              }
                            : entry,
                        ),
                      )
                    }
                  />
                  <span>hours worked</span>
                  <Checkbox
                    label="Check it"
                    checked={rule.checked}
                    disabled={!canEdit}
                    onCheckedChange={(on) =>
                      custom(setBreaks)(
                        breaks.map((entry, at) =>
                          at === index ? { ...entry, checked: on === true } : entry,
                        ),
                      )
                    }
                  />
                  {canEdit ? (
                    <IconButton
                      label="Remove this break check"
                      icon={<Trash2 aria-hidden />}
                      onClick={() => custom(setBreaks)(breaks.filter((_, at) => at !== index))}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
            {canEdit ? (
              <Button
                size="sm"
                variant="secondary"
                className="self-start"
                leadingIcon={<Plus aria-hidden />}
                onClick={() =>
                  custom(setBreaks)([
                    ...breaks,
                    {
                      kind: 'meal',
                      nth: breaks.filter((rule) => rule.kind === 'meal').length + 1,
                      afterWorkedMinutes: 300,
                      minMinutes: 30,
                      paid: false,
                      checked: true,
                    },
                  ])
                }
              >
                Add a break check
              </Button>
            ) : null}
          </div>
        </Panel>

        {canEdit ? (
          <Panel title="When these rules start">
            <div className="grid gap-4 sm:grid-cols-[14rem_minmax(0,1fr)] sm:items-end">
              <Field
                label="Starting the week of"
                hint="Rules always cover whole weeks."
                error={fields.effectiveFrom ?? null}
              >
                {() => <IsoDatePicker value={from} onChange={setFrom} />}
              </Field>
              <Field label="Note" hint="Why the rules changed, for the audit log.">
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    value={note}
                    maxLength={300}
                    onChange={(event) => setNote(event.target.value)}
                  />
                )}
              </Field>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
              <p className="text-sm text-fg-secondary">
                Saving rebuilds every time card at {site.siteName} from that week on.
              </p>
              <Button
                size="lg"
                leadingIcon={<Gavel aria-hidden />}
                loading={pending === 'save'}
                disabled={!from}
                onClick={save}
                data-testid="rules-save"
              >
                Save labor rules
              </Button>
            </div>
          </Panel>
        ) : null}
      </div>

      <aside className="flex flex-col gap-4 xl:sticky xl:top-20 xl:self-start">
        <Panel title="In plain words">
          <ul className="flex flex-col gap-1.5 text-sm text-fg">
            {describeRules(rules).map((sentence) => (
              <li key={sentence} className="flex gap-2">
                <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success-text" />
                {sentence}
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="This week under these rules">
          {site.people.length === 0 ? (
            <p className="text-sm text-fg-muted">
              Nobody at {site.siteName} has punched in the last two weeks. The preview fills in once people
              clock in.
            </p>
          ) : (
            <div className="flex flex-col gap-3" data-testid="rules-preview">
              <Field label="Person">
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={personId}
                    onValueChange={setPersonId}
                    options={site.people.map((person) => ({ value: person.id, label: person.name }))}
                  />
                )}
              </Field>
              {previewError ? <p className="text-sm text-danger-text">{previewError}</p> : null}
              {preview ? (
                <>
                  <Table>
                    <TableHead>
                      <TableRow>
                        <TableHeaderCell>Day</TableHeaderCell>
                        <TableHeaderCell numeric>Worked</TableHeaderCell>
                        <TableHeaderCell numeric>Reg</TableHeaderCell>
                        <TableHeaderCell numeric>OT</TableHeaderCell>
                        <TableHeaderCell numeric>DT</TableHeaderCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {preview.days.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="text-fg-muted">
                            No punches this week yet.
                          </TableCell>
                        </TableRow>
                      ) : (
                        preview.days.map((day) => (
                          <TableRow key={day.date}>
                            <TableCell>
                              <span className="block">
                                {new Intl.DateTimeFormat('en-US', {
                                  weekday: 'short',
                                  month: 'short',
                                  day: 'numeric',
                                  timeZone: 'UTC',
                                }).format(new Date(`${day.date}T12:00:00Z`))}
                              </span>
                              {day.exceptions.length > 0 ? (
                                <span className="block text-xs text-warning-text">
                                  {day.exceptions.map((entry) => entry.label).join(', ')}
                                </span>
                              ) : null}
                            </TableCell>
                            <TableCell numeric>{hoursText(day.workedMinutes)}</TableCell>
                            <TableCell numeric>{hoursText(day.regularMinutes)}</TableCell>
                            <TableCell numeric>{hoursText(day.otMinutes)}</TableCell>
                            <TableCell numeric>{hoursText(day.dtMinutes)}</TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {(
                      [
                        ['Regular', preview.regularMinutes, preview.now.regularMinutes],
                        ['Overtime', preview.otMinutes, preview.now.otMinutes],
                        ['Double', preview.dtMinutes, preview.now.dtMinutes],
                      ] as const
                    ).map(([label, next, now]) => (
                      <div key={label} className="rounded-lg bg-sunken p-2">
                        <p className="text-xs text-fg-muted">{label}</p>
                        <p className="text-lg font-semibold text-fg tabular-nums">{hoursText(next)}</p>
                        {next !== now ? (
                          <p className="text-xs text-fg-secondary tabular-nums">now {hoursText(now)}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          )}
        </Panel>
        <Panel title="History">
          {site.rows.length === 0 ? (
            <p className="text-sm text-fg-muted">
              No rules saved yet. Crew uses the Federal rules until you save.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {site.rows.map((row) => (
                <li
                  key={row.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-border-subtle p-2"
                >
                  <span>
                    <span className="flex items-center gap-1.5 text-sm font-medium text-fg">
                      <CalendarClock aria-hidden className="size-4 text-icon" />
                      From {formatDate(row.effectiveFrom)}
                    </span>
                    <span className="block text-xs text-fg-secondary">
                      {PRESET_LABELS[row.rules.preset]}
                      {row.note ? `: ${row.note}` : ''}
                    </span>
                  </span>
                  {row.inForce ? (
                    <Badge tone="success">In force</Badge>
                  ) : row.effectiveFrom > site.weekStart ? (
                    <Badge tone="info">Coming</Badge>
                  ) : (
                    <Badge tone="neutral">Past</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </aside>
    </div>
  );
}

export function RulesView({
  sites,
  canEdit,
}: {
  readonly sites: readonly SiteRulesDto[];
  readonly canEdit: boolean;
}) {
  const [siteId, setSiteId] = useState(sites[0]?.siteId ?? '');
  const site = sites.find((entry) => entry.siteId === siteId) ?? sites[0];
  if (!site) {
    return (
      <Panel>
        <Teach
          icon={Scale}
          title="Add a site first"
          why="Labor rules belong to a site, because overtime laws follow where people work."
        />
      </Panel>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {sites.length > 1 ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-fg">Site</span>
          <ToggleGroup
            label="Site"
            value={site.siteId}
            onValueChange={setSiteId}
            options={sites.map((entry) => ({ value: entry.siteId, label: entry.siteName }))}
          />
        </div>
      ) : null}
      {!canEdit ? (
        <p className="rounded-lg bg-info-subtle px-3 py-2 text-sm text-info-text">
          You can read these rules. An admin of your workspace can change them.
        </p>
      ) : null}
      <RulesForm key={site.siteId} site={site} canEdit={canEdit} />
    </div>
  );
}
