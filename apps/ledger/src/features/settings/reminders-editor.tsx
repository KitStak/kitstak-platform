'use client';
/**
 * Settings, Reminders (SPEC 4.6.2, 6): when Ledger reminds customers, what it says, and a live
 * preview with sample invoices. Reminders go out at 9:00 on working days, one email per customer
 * per day, never twice for the same day, at most 6 per invoice.
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Field, IconButton, Input, Switch, Textarea, toast } from '@/components/ui';
import { saveReminderSetupAction } from '@/server/actions/collections';
import { fillReminder } from '@/lib/calc/reminders';

export interface RuleDraft {
  readonly key: string;
  readonly offsetDays: string;
  readonly repeat: boolean;
  readonly repeatEveryDays: string;
  readonly maxCount: string;
  readonly subject: string;
  readonly body: string;
  readonly active: boolean;
}

const SAMPLE = {
  customer: 'Ana Ruiz',
  invoices: 'INV-1042: $798.66, 14 days past due\nINV-1051: $1,250.00, 7 days past due',
  link: 'https://ledger.kitstak.com/i/...',
};
const DEFAULT_BODY =
  'Hello {customer},\n\n{invoices}\n\nYou can see each invoice and download a PDF here: {link}\n\nThank you.';

let counter = 0;
const key = () => `r${(counter += 1)}`;

function when(rule: RuleDraft): string {
  const days = Number(rule.offsetDays);
  if (!Number.isFinite(days)) return 'Pick a day';
  const base =
    days < 0
      ? `${-days} days before the due date`
      : days === 0
        ? 'On the due date'
        : `${days} days after the due date`;
  return rule.repeat && rule.repeatEveryDays
    ? `${base}, then every ${rule.repeatEveryDays} days${rule.maxCount ? `, ${rule.maxCount} times at most` : ''}`
    : base;
}

export function RemindersEditor({
  initial,
  enabled: initialEnabled,
  graceDays: initialGrace,
  canManage,
}: {
  readonly initial: readonly Omit<RuleDraft, 'key'>[];
  readonly enabled: boolean;
  readonly graceDays: number;
  readonly canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [rules, setRules] = useState<RuleDraft[]>(() => initial.map((rule) => ({ ...rule, key: key() })));
  const [enabled, setEnabled] = useState(initialEnabled);
  const [grace, setGrace] = useState(String(initialGrace));
  const [preview, setPreview] = useState<string | null>(rules[0]?.key ?? null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const shown = rules.find((rule) => rule.key === preview) ?? null;
  const update = (at: string, patch: Partial<RuleDraft>) =>
    setRules((current) => current.map((rule) => (rule.key === at ? { ...rule, ...patch } : rule)));

  const save = () =>
    startTransition(async () => {
      const sorted = [...rules].sort((a, b) => Number(a.offsetDays) - Number(b.offsetDays));
      const result = await saveReminderSetupAction({
        enabled,
        graceDays: Number(grace),
        rules: sorted.map((rule) => ({
          offsetDays: Number(rule.offsetDays),
          repeatEveryDays: rule.repeat && rule.repeatEveryDays ? Number(rule.repeatEveryDays) : null,
          maxCount: rule.repeat && rule.maxCount ? Number(rule.maxCount) : null,
          subject: rule.subject,
          body: rule.body,
          active: rule.active,
        })),
      });
      if (!result.ok) {
        setErrors({ form: result.error.message, ...(result.error.fields ?? {}) });
        return;
      }
      setErrors({});
      setRules(sorted);
      toast.success('Reminders saved');
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-5" data-testid="reminders-editor">
      <div className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3">
        <Switch
          label="Send payment reminders"
          description="At 9:00 on working days, one email per customer per day, listing every invoice that is due a reminder. Amounts in dispute are left out."
          checked={enabled}
          onCheckedChange={setEnabled}
          disabled={!canManage}
        />
        <Field
          label="Days to wait after a promised date"
          hint="When a customer promises to pay, reminders pause. If the money is not in this many days after the date, the promise is missed and reminders start again."
          error={errors.graceDays}
        >
          {({ inputId, describedBy }) => (
            <Input
              id={inputId}
              aria-describedby={describedBy}
              type="number"
              min={0}
              max={60}
              value={grace}
              onChange={(event) => setGrace(event.target.value)}
              className="w-24"
              disabled={!canManage}
            />
          )}
        </Field>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <ol className="flex flex-col gap-3">
          {rules.map((rule, index) => (
            <li
              key={rule.key}
              className={`flex flex-col gap-3 rounded-lg border p-3 ${preview === rule.key ? 'border-primary' : 'border-border-subtle'}`}
              onFocus={() => setPreview(rule.key)}
              onClick={() => setPreview(rule.key)}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-fg">{when(rule)}</span>
                <div className="flex items-center gap-2">
                  <Switch
                    label="On"
                    size="sm"
                    checked={rule.active}
                    onCheckedChange={(on) => update(rule.key, { active: on })}
                    disabled={!canManage}
                  />
                  {canManage ? (
                    <IconButton
                      label="Remove this reminder"
                      icon={<Trash2 aria-hidden />}
                      size="sm"
                      onClick={() => setRules((current) => current.filter((row) => row.key !== rule.key))}
                    />
                  ) : null}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field
                  label="Days from the due date"
                  hint="Before is negative, like -3."
                  error={errors[`rules.${index}.offsetDays`]}
                >
                  {({ inputId, describedBy, invalid }) => (
                    <Input
                      id={inputId}
                      aria-describedby={describedBy}
                      invalid={invalid}
                      type="number"
                      min={-60}
                      max={365}
                      value={rule.offsetDays}
                      onChange={(event) => update(rule.key, { offsetDays: event.target.value })}
                      disabled={!canManage}
                    />
                  )}
                </Field>
                <Field label="Repeat every (days)" hint="Leave empty to send once.">
                  {({ inputId, describedBy }) => (
                    <Input
                      id={inputId}
                      aria-describedby={describedBy}
                      type="number"
                      min={1}
                      max={365}
                      value={rule.repeat ? rule.repeatEveryDays : ''}
                      onChange={(event) =>
                        update(rule.key, {
                          repeat: event.target.value !== '',
                          repeatEveryDays: event.target.value,
                        })
                      }
                      disabled={!canManage}
                    />
                  )}
                </Field>
                <Field label="At most (times)">
                  {({ inputId }) => (
                    <Input
                      id={inputId}
                      type="number"
                      min={1}
                      max={20}
                      value={rule.maxCount}
                      onChange={(event) => update(rule.key, { maxCount: event.target.value })}
                      disabled={!canManage || !rule.repeat}
                    />
                  )}
                </Field>
              </div>
              <Field label="Subject" error={errors[`rules.${index}.subject`]}>
                {({ inputId, invalid }) => (
                  <Input
                    id={inputId}
                    invalid={invalid}
                    value={rule.subject}
                    onChange={(event) => update(rule.key, { subject: event.target.value })}
                    maxLength={300}
                    disabled={!canManage}
                  />
                )}
              </Field>
              <Field
                label="What it says"
                hint="Use {customer}, {invoices} and {link}. Ledger fills them in."
                error={errors[`rules.${index}.body`]}
              >
                {({ inputId, describedBy, invalid }) => (
                  <Textarea
                    id={inputId}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    value={rule.body}
                    onChange={(event) => update(rule.key, { body: event.target.value })}
                    rows={5}
                    disabled={!canManage}
                  />
                )}
              </Field>
            </li>
          ))}
          {canManage && rules.length < 10 ? (
            <li>
              <Button
                variant="secondary"
                leadingIcon={<Plus aria-hidden />}
                onClick={() => {
                  const next: RuleDraft = {
                    key: key(),
                    offsetDays: String(
                      Math.max(0, ...rules.map((rule) => Number(rule.offsetDays) || 0)) + 15,
                    ),
                    repeat: false,
                    repeatEveryDays: '',
                    maxCount: '',
                    subject: 'Reminder: an invoice is past due',
                    body: DEFAULT_BODY,
                    active: true,
                  };
                  setRules((current) => [...current, next]);
                  setPreview(next.key);
                }}
              >
                Add a reminder
              </Button>
            </li>
          ) : null}
        </ol>
        <aside className="flex flex-col gap-2 lg:sticky lg:top-4 lg:self-start" aria-label="Preview">
          <span className="text-xs font-medium text-fg-secondary">Preview with sample invoices</span>
          <div
            className="rounded-lg border border-border-subtle bg-sunken p-4 text-sm"
            data-testid="reminder-preview"
          >
            {shown ? (
              <>
                <p className="font-semibold text-fg">{shown.subject || 'No subject yet'}</p>
                <p className="mt-3 whitespace-pre-wrap text-fg-secondary">
                  {fillReminder(shown.body, SAMPLE)}
                </p>
              </>
            ) : (
              <p className="text-fg-muted">Pick a reminder to see it.</p>
            )}
          </div>
        </aside>
      </div>
      {errors.form ? (
        <p className="text-sm font-medium text-danger-text" role="alert">
          {errors.form}
        </p>
      ) : null}
      {canManage ? (
        <div>
          <Button onClick={save} loading={pending} data-testid="reminders-save">
            Save reminders
          </Button>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">Only an owner or admin can change reminders.</p>
      )}
    </div>
  );
}
