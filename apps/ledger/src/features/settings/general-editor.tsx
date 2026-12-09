'use client';
/**
 * Settings, General (SPEC 6): the name and address printed on invoices, the payment instructions
 * at their foot, the time zone that decides "today", the working days reminders go out on, and
 * the KitStak footer on PDFs.
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Checkbox, Combobox, Field, Input, Switch, Textarea, toast } from '@/components/ui';
import { saveGeneralSettingsAction } from '@/server/actions/settings';
import type { GeneralSettings } from '@/server/domain/general-settings';
import { LogoPicker } from './logo-picker';

const DAYS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 0, label: 'Sun' },
];

const FALLBACK_ZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'UTC',
];

function zoneOptions(current: string): readonly { readonly value: string; readonly label: string }[] {
  let zones: readonly string[] = FALLBACK_ZONES;
  try {
    const all = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.(
      'timeZone',
    );
    if (all && all.length > 0) zones = all;
  } catch {
    zones = FALLBACK_ZONES;
  }
  return [...new Set([current, ...zones])].map((zone) => ({ value: zone, label: zone.replace(/_/g, ' ') }));
}

export function GeneralEditor({
  settings,
  canManage,
}: {
  readonly settings: GeneralSettings;
  readonly canManage: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(settings.companyName ?? '');
  const [line1, setLine1] = useState(settings.address?.line1 ?? '');
  const [city, setCity] = useState(settings.address?.city ?? '');
  const [region, setRegion] = useState(settings.address?.region ?? '');
  const [postal, setPostal] = useState(settings.address?.postalCode ?? '');
  const [country, setCountry] = useState(settings.address?.country ?? '');
  const [remit, setRemit] = useState(settings.remitText ?? '');
  const [zone, setZone] = useState(settings.timezone);
  const [days, setDays] = useState<readonly number[]>(settings.workingDays);
  const [footer, setFooter] = useState(settings.pdfFooterEnabled);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const zones = useMemo(() => zoneOptions(settings.timezone), [settings.timezone]);
  const toggleDay = (day: number, on: boolean) =>
    setDays((current) =>
      on ? [...current.filter((value) => value !== day), day] : current.filter((value) => value !== day),
    );
  const submit = () =>
    start(async () => {
      const result = await saveGeneralSettingsAction({
        companyName: name,
        address: { line1, city, region, postalCode: postal, country },
        remitText: remit,
        timezone: zone,
        workingDays: [...days],
        pdfFooterEnabled: footer,
        version: settings.version,
      });
      if (!result.ok) {
        setErrors(result.error.fields ?? {});
        toast.error("Couldn't save General", result.error.message);
        if (result.error.code === 'CONFLICT') router.refresh();
        return;
      }
      setErrors({});
      toast.success('General saved');
      router.refresh();
    });
  return (
    <form
      className="flex flex-col gap-6"
      data-testid="general-editor"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium text-fg">Logo</h3>
        <LogoPicker url={settings.logoUrl} canManage={canManage} />
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Company name on invoices"
          hint={`Empty uses your workspace name, ${settings.orgName}.`}
          error={errors.companyName}
          className="sm:col-span-2"
        >
          {({ inputId, describedBy, invalid }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              invalid={invalid}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={settings.orgName}
              disabled={!canManage}
              data-testid="general-name"
            />
          )}
        </Field>
        <Field label="Street" className="sm:col-span-2">
          {({ inputId }) => (
            <Input
              id={inputId}
              value={line1}
              onChange={(event) => setLine1(event.target.value)}
              autoComplete="address-line1"
              disabled={!canManage}
            />
          )}
        </Field>
        <Field label="City">
          {({ inputId }) => (
            <Input
              id={inputId}
              value={city}
              onChange={(event) => setCity(event.target.value)}
              autoComplete="address-level2"
              disabled={!canManage}
            />
          )}
        </Field>
        <Field label="State">
          {({ inputId }) => (
            <Input
              id={inputId}
              value={region}
              onChange={(event) => setRegion(event.target.value)}
              autoComplete="address-level1"
              disabled={!canManage}
            />
          )}
        </Field>
        <Field label="ZIP">
          {({ inputId }) => (
            <Input
              id={inputId}
              value={postal}
              onChange={(event) => setPostal(event.target.value)}
              autoComplete="postal-code"
              disabled={!canManage}
            />
          )}
        </Field>
        <Field label="Country">
          {({ inputId }) => (
            <Input
              id={inputId}
              value={country}
              onChange={(event) => setCountry(event.target.value)}
              autoComplete="country-name"
              disabled={!canManage}
            />
          )}
        </Field>
      </section>

      <Field
        label="How to pay you"
        hint="Printed at the foot of every invoice. For example: Pay by check to the address above, or by ACH to the account on file."
        error={errors.remitText}
      >
        {({ inputId, describedBy }) => (
          <Textarea
            id={inputId}
            aria-describedby={describedBy}
            rows={3}
            value={remit}
            onChange={(event) => setRemit(event.target.value)}
            disabled={!canManage}
            data-testid="general-remit"
          />
        )}
      </Field>

      <section className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Time zone"
          hint="Decides what today is, so due dates and reminders land on the right day."
          error={errors.timezone}
        >
          {({ inputId, invalid }) => (
            <Combobox
              id={inputId}
              invalid={invalid}
              options={zones}
              value={zone}
              onValueChange={(value) => setZone(value ?? settings.timezone)}
              searchPlaceholder="Search time zones"
              disabled={!canManage}
              aria-label="Time zone"
            />
          )}
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-fg">Working days</legend>
          <div className="flex flex-wrap gap-3" data-testid="general-days">
            {DAYS.map((day) => (
              <Checkbox
                key={day.value}
                label={day.label}
                checked={days.includes(day.value)}
                onCheckedChange={(value) => toggleDay(day.value, value === true)}
                disabled={!canManage}
              />
            ))}
          </div>
          <p className="text-xs text-fg-muted">
            {errors.workingDays ?? 'Reminders and the close checklist only count these days.'}
          </p>
        </fieldset>
      </section>

      <Switch
        checked={footer}
        onCheckedChange={(value) => setFooter(value === true)}
        disabled={!canManage}
        label="Show Made with KitStak on invoice PDFs"
        description="A small line at the bottom of each page. Turn it off for a plain invoice."
      />

      {canManage ? (
        <div>
          <Button type="submit" loading={pending} data-testid="general-save">
            Save General
          </Button>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">Only an owner or admin can change these.</p>
      )}
    </form>
  );
}
