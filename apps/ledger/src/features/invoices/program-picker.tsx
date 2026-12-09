'use client';

/**
 * "From program" on New invoice (docs/ledger/SPEC.md 9.5). Each KitStak Projects program shows how
 * it bills (weekly or monthly, to which customer) and a button per period that drafts one invoice:
 * a line per variant and a line per fee, never a row twice. "Invoicing settings" sets the cadence and
 * turns on the scheduled draft.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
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
  Select,
  toast,
} from '@/components/ui';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { draftFromProgramAction, saveProgramBillingAction } from '@/server/actions/integrations';

export interface ProgramPickerRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly billsToJob: boolean;
  readonly settings: {
    readonly cadence: 'weekly' | 'monthly';
    readonly weekday: number;
    readonly customerId: string | null;
    readonly active: boolean;
  };
  readonly periods: readonly { readonly period: string; readonly label: string }[];
}

export interface ProgramPreviewView {
  readonly programId: string;
  readonly programName: string;
  readonly period: string;
  readonly label: string;
  readonly lines: readonly { readonly description: string; readonly cents: string }[];
  readonly totalCents: string;
  readonly alreadyInvoiced: number;
  readonly waitingForClose: boolean;
  readonly hasCustomer: boolean;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function useDraft() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const draft = (programId: string, period: string) => {
    setBusy(`${programId}:${period}`);
    start(async () => {
      const result = await draftFromProgramAction({ programId, period });
      setBusy(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Draft invoice made. Check it and send it.');
      router.push(routes.invoice(result.data));
    });
  };
  return { pending, busy, draft };
}

function cadenceWords(settings: ProgramPickerRow['settings']): string {
  const base =
    settings.cadence === 'weekly'
      ? `Bills weekly, weeks start ${WEEKDAYS[settings.weekday]}`
      : 'Bills monthly';
  return settings.active
    ? `${base}. Drafted on its own after each period.`
    : `${base}. Drafted when you press the button.`;
}

export function ProgramPicker({
  programs,
  customers,
}: {
  readonly programs: readonly ProgramPickerRow[];
  readonly customers: readonly { readonly id: string; readonly name: string }[];
}) {
  const { pending, busy, draft } = useDraft();
  const [editing, setEditing] = useState<ProgramPickerRow | null>(null);
  return (
    <div className="flex flex-col gap-4">
      {programs.map((program) => (
        <section
          key={program.id}
          className="rounded-lg border border-border-subtle bg-surface p-4"
          data-testid={`program-${program.key}`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-fg">
                {program.name}
                <Badge tone="outline">{program.key}</Badge>
                {program.settings.active ? <Badge tone="success">Scheduled</Badge> : null}
              </h2>
              <p className="mt-1 text-sm text-fg-secondary">
                {program.customerName ? `Bills ${program.customerName}. ` : 'No customer picked yet. '}
                {cadenceWords(program.settings)}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setEditing(program)}>
              Invoicing settings
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {program.periods.map((period) => (
              <Button
                key={period.period}
                size="sm"
                variant="secondary"
                disabled={pending || !program.customerId}
                onClick={() => draft(program.id, period.period)}
                data-testid="program-draft"
              >
                {busy === `${program.id}:${period.period}` ? 'Drafting' : `Draft ${period.label}`}
              </Button>
            ))}
          </div>
        </section>
      ))}
      {editing ? (
        <BillingSettingsDialog program={editing} customers={customers} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

function BillingSettingsDialog({
  program,
  customers,
  onClose,
}: {
  readonly program: ProgramPickerRow;
  readonly customers: readonly { readonly id: string; readonly name: string }[];
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const [cadence, setCadence] = useState(program.settings.cadence);
  const [weekday, setWeekday] = useState(program.settings.weekday);
  const [customerId, setCustomerId] = useState(program.settings.customerId ?? program.customerId ?? '');
  const [active, setActive] = useState(program.settings.active);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await saveProgramBillingAction({
        programId: program.id,
        cadence,
        weekday,
        customerId: customerId || null,
        active,
      });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Invoicing settings saved');
      onClose();
      router.refresh();
    });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="sm">
        <DialogHeader
          title={`How ${program.name} bills`}
          description="One invoice per period, with a line per variant and a line per fee."
        />
        <DialogBody>
          <div className="flex flex-col gap-3">
            <Field label="Customer" required>
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={customerId || undefined}
                  onValueChange={setCustomerId}
                  options={customers.map((c) => ({ value: c.id, label: c.name }))}
                  placeholder="Pick a customer"
                />
              )}
            </Field>
            <Field label="How often">
              {({ inputId }) => (
                <Select
                  id={inputId}
                  value={cadence}
                  onValueChange={(value) => setCadence(value === 'weekly' ? 'weekly' : 'monthly')}
                  options={[
                    { value: 'monthly', label: 'Every month' },
                    { value: 'weekly', label: 'Every week' },
                  ]}
                />
              )}
            </Field>
            {cadence === 'weekly' ? (
              <Field label="Weeks start on">
                {({ inputId }) => (
                  <Select
                    id={inputId}
                    value={String(weekday)}
                    onValueChange={(value) => setWeekday(Number(value))}
                    options={WEEKDAYS.map((day, index) => ({ value: String(index), label: day }))}
                  />
                )}
              </Field>
            ) : null}
            <Checkbox
              checked={active}
              onCheckedChange={(checked) => setActive(checked === true)}
              label="Draft it on its own"
              description="After each period ends, Ledger drafts the invoice for you to check and send."
            />
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={pending}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One program period before it is drafted (`?from=program&program=&period=`). */
export function ProgramPeriodPreview({ preview }: { readonly preview: ProgramPreviewView }) {
  const { pending, busy, draft } = useDraft();
  const empty = preview.lines.length === 0;
  return (
    <section className="rounded-lg border border-border-subtle bg-surface p-4" data-testid="program-preview">
      <h2 className="text-base font-semibold text-fg">
        {preview.programName}, {preview.label}
      </h2>
      {empty ? (
        <p className="mt-2 text-sm text-fg-secondary">
          {preview.alreadyInvoiced > 0
            ? 'Everything for this period is already on an invoice.'
            : 'Nothing to bill for this period yet.'}
        </p>
      ) : (
        <ul className="mt-3 flex flex-col gap-1 text-sm">
          {preview.lines.map((line, index) => (
            <li key={index} className="flex flex-wrap justify-between gap-2">
              <span className="text-fg">{line.description}</span>
              <span className="tabular-nums text-fg">{formatCents(BigInt(line.cents))}</span>
            </li>
          ))}
          <li className="mt-1 flex justify-between gap-2 border-t border-border-subtle pt-2 font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatCents(BigInt(preview.totalCents))}</span>
          </li>
        </ul>
      )}
      {preview.alreadyInvoiced > 0 && !empty ? (
        <p className="mt-2 text-xs text-fg-muted">
          {preview.alreadyInvoiced} rows of this period are on an invoice already and are left out.
        </p>
      ) : null}
      {preview.waitingForClose ? (
        <p className="mt-2 text-xs text-fg-muted">
          The monthly minimum top up waits until the program month is closed in Projects.
        </p>
      ) : null}
      {!preview.hasCustomer ? (
        <p className="mt-2 text-sm text-fg-secondary">
          Pick the customer this program bills in its invoicing settings first.
        </p>
      ) : null}
      <div className="mt-3">
        <Button
          disabled={pending || empty || !preview.hasCustomer}
          onClick={() => draft(preview.programId, preview.period)}
          data-testid="program-draft"
        >
          {busy ? 'Drafting' : 'Draft invoice'}
        </Button>
      </div>
    </section>
  );
}
