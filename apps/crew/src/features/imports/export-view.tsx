'use client';
/** The People export with site and status filters (docs/crew/SPEC.md 6.1 `/export`). */
import { useState } from 'react';
import { Download } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Field, IsoDatePicker, Select, type SelectOption } from '@/components/ui';
import { STATUS_LABELS } from '@/features/people/labels';

const ALL = '__all__';

export function PeopleExport({
  sites,
  canSeePay,
  canSeePrivate,
}: {
  readonly sites: readonly SelectOption[];
  readonly canSeePay: boolean;
  readonly canSeePrivate: boolean;
}) {
  const [site, setSite] = useState(ALL);
  const [status, setStatus] = useState('current');
  const params = new URLSearchParams();
  if (site !== ALL) params.set('site', site);
  if (status !== 'current') params.set('status', status);
  const href = `/api/v1/export/people.csv${params.size > 0 ? `?${params.toString()}` : ''}`;
  return (
    <Panel title="People">
      <p className="mb-3 text-sm text-fg-secondary">
        The People file in the same columns as its import template, so you can change it in Excel and import
        it back.
        {canSeePay ? '' : ' Pay columns are for payroll, so they are left out.'}
        {canSeePrivate ? '' : ' Emergency contacts are left out.'} Badges are never in a file: Crew keeps only
        a hash.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Site" className="w-56">
          {({ inputId }) => (
            <Select
              id={inputId}
              value={site}
              onValueChange={setSite}
              options={[{ value: ALL, label: 'Every site' }, ...sites]}
            />
          )}
        </Field>
        <Field label="Status" className="w-56">
          {({ inputId }) => (
            <Select
              id={inputId}
              value={status}
              onValueChange={setStatus}
              options={[
                { value: 'current', label: 'Active and on leave' },
                ...Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
                { value: 'all', label: 'Every status' },
              ]}
            />
          )}
        </Field>
        <a
          href={href}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-fg hover:bg-primary-hover"
          data-testid="export-people"
        >
          <Download aria-hidden className="size-4" />
          Download people.csv
        </a>
      </div>
    </Panel>
  );
}

/** Hours and punches from approved weeks (docs/crew/SPEC.md 7: `hours.csv` and `punches.csv`, export only). */
export function HoursExport({
  sites,
  canSeePay,
  today,
}: {
  readonly sites: readonly SelectOption[];
  readonly canSeePay: boolean;
  readonly today: string;
}) {
  const [site, setSite] = useState(ALL);
  const [from, setFrom] = useState(() => {
    const [y, m, d] = today.split('-').map(Number) as [number, number, number];
    return new Date(Date.UTC(y, m - 1, d - 28)).toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(today);
  const params = new URLSearchParams();
  if (site !== ALL) params.set('site', site);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.size > 0 ? `?${params.toString()}` : '';
  const link =
    'inline-flex h-8 items-center gap-1.5 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg hover:bg-muted';
  return (
    <Panel title="Hours and punches">
      <p className="mb-3 text-sm text-fg-secondary">
        From approved weeks only, so the numbers never change under you. Hours come one row per person and
        week; punches show the real and the rounded time of each tap.
        {canSeePay ? '' : ' The pay type column is for payroll, so it is left out.'} To send hours to payroll,
        use the Payroll export on Time: it keeps a log.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Site" className="w-56">
          {({ inputId }) => (
            <Select
              id={inputId}
              value={site}
              onValueChange={setSite}
              options={[{ value: ALL, label: 'Every site' }, ...sites]}
            />
          )}
        </Field>
        <Field label="From" className="w-44">
          {({ inputId }) => (
            <IsoDatePicker
              id={inputId}
              value={from || null}
              max={to}
              onChange={(value) => setFrom(value ?? '')}
            />
          )}
        </Field>
        <Field label="To" className="w-44">
          {({ inputId }) => (
            <IsoDatePicker id={inputId} value={to} max={today} onChange={(value) => setTo(value ?? today)} />
          )}
        </Field>
        <a href={`/api/v1/export/hours.csv${qs}`} className={link} data-testid="export-hours">
          <Download aria-hidden className="size-4" />
          hours.csv
        </a>
        <a href={`/api/v1/export/punches.csv${qs}`} className={link} data-testid="export-punches">
          <Download aria-hidden className="size-4" />
          punches.csv
        </a>
      </div>
    </Panel>
  );
}

/** Certifications and skills in their import template columns (SPEC 7), so they round trip through Excel. */
export function SkillsExport({ sites }: { readonly sites: readonly SelectOption[] }) {
  const [site, setSite] = useState(ALL);
  const query = site !== ALL ? `?site=${encodeURIComponent(site)}` : '';
  const link =
    'inline-flex h-8 items-center gap-1.5 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg hover:bg-muted';
  return (
    <Panel title="Certifications, skills and plan inputs">
      <p className="mb-3 text-sm text-fg-secondary">
        Every card, every skill level and every piece of planned work, in the same columns as their import
        templates. Change them in Excel and import them back on Import.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Site" className="w-56">
          {({ inputId }) => (
            <Select
              id={inputId}
              value={site}
              onValueChange={setSite}
              options={[{ value: ALL, label: 'Every site' }, ...sites]}
            />
          )}
        </Field>
        <a
          href={`/api/v1/export/certifications.csv${query}`}
          className={link}
          data-testid="export-certifications"
        >
          <Download aria-hidden className="size-4" />
          certifications.csv
        </a>
        <a href={`/api/v1/export/skills.csv${query}`} className={link} data-testid="export-skills">
          <Download aria-hidden className="size-4" />
          skills.csv
        </a>
        <a href={`/api/v1/export/plan_inputs.csv${query}`} className={link} data-testid="export-plan-inputs">
          <Download aria-hidden className="size-4" />
          plan_inputs.csv
        </a>
      </div>
    </Panel>
  );
}
