'use client';

/**
 * Return Process (`/settings/data-setup/return-process`), Logiwa layout on one page:
 *   1. RMA Code Generation Preferences — prefix + next number with a live preview (the `rma` sequence)
 *      with its own Save right under the fields;
 *   2. Return Parameters — 8 switches with descriptions (company `returnRules`, enforced by M04).
 *      Each switch saves as soon as it is flipped (toast), so a switch never looks changed unsaved;
 *   then
 *   3. Return Reasons — the return_reason lookup grid embedded with Add new / Edit / Delete.
 */
import * as React from 'react';
import { History, RotateCcw } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useWatch } from 'react-hook-form';
import { z } from 'zod';
import { apiRequest, isApiError } from '@/lib/api-client';
import { applyServerFieldErrors, useApiQuery } from '@/lib/query-client';
import { lookupByType, sequencePreview } from '@/lib/grid-defs/admin/lookups';
import {
  countOn,
  RETURN_RULE_DEFS,
  RETURN_RULE_KEYS,
  toggleReturnRule,
  type ReturnRuleKey,
  type ReturnRules,
  type ReturnRulesInput,
} from '@/lib/grid-defs/admin/return-rules';
import { isOutdatedSave } from '@/lib/outdated-save';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { EmptyState } from '@/components/ui/empty-state';
import { Form, FormField, FormGrid, SubmitBar, useZodForm } from '@/components/ui/form';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { TextField } from '@/components/ui/text-field';
import { toast } from '@/components/ui/toast';
import type { ReturnRulesState } from '@/server/repositories/company-return-rules';
import type { SequenceRow } from '@/server/repositories/company-sequences';
import { EntityChangeLogDrawer, usePagePerms } from '../admin-shared';
import { TextInput } from '../form-controls';
import { DataSetupShell } from './data-setup-shell';
import { LookupPage } from './lookup-page';

const pageSchema = z.object({
  rmaPrefix: z
    .string()
    .trim()
    .min(1, 'Prefix is required')
    .max(12, 'At most 12 characters')
    .regex(/^[A-Za-z0-9-]*$/, 'Letters, numbers or dash'),
  rmaNextValue: z
    .number({ error: 'Enter the next number' })
    .int('Whole number')
    .min(1, 'At least 1')
    .max(999_999_999),
});
type V = z.input<typeof pageSchema>;

function toValues(rma: SequenceRow): V {
  return { rmaPrefix: rma.prefix, rmaNextValue: rma.nextValue };
}

function Card({
  title,
  description,
  aside,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly aside?: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-surface shadow-xs">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <p className="mt-0.5 text-xs text-secondary">{description}</p>
        </div>
        {aside}
      </header>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

function RulesList({
  rules,
  canEdit,
  saving,
  onToggle,
}: {
  readonly rules: ReturnRules;
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly onToggle: (key: ReturnRuleKey, on: boolean) => void;
}) {
  const groups = [
    { key: 'match', title: 'Match what was shipped' },
    { key: 'limits', title: 'Limits and warehouses' },
  ] as const;
  return (
    <div className="flex flex-col gap-5">
      {groups.map((g) => (
        <div key={g.key}>
          <p className="mb-1 text-2xs font-bold text-faint">{g.title}</p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {RETURN_RULE_DEFS.filter((d) => d.group === g.key).map((d) => {
              const id = `return-rule-${d.key}`;
              return (
                <li key={d.key}>
                  <label
                    htmlFor={id}
                    className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 hover:bg-surface-sunken/60"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground">{d.label}</span>
                      <span className="block text-xs text-secondary">{d.description}</span>
                    </span>
                    <Switch
                      id={id}
                      checked={rules[d.key]}
                      disabled={!canEdit || saving}
                      onCheckedChange={(on) => onToggle(d.key, on)}
                      aria-label={d.label}
                    />
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Return parameters: every switch saves on change, with a toast; a failed save puts it back. */
function RulesCard({ state, canEdit }: { readonly state: ReturnRulesState; readonly canEdit: boolean }) {
  const qc = useQueryClient();
  const [saved, setSaved] = React.useState({ rules: state.rules, version: state.version });
  const [shown, setShown] = React.useState<ReturnRules>(state.rules);
  const [saving, setSaving] = React.useState(false);
  const [conflict, setConflict] = React.useState(false);
  const on = countOn(shown);
  const save = async (next: ReturnRules, body: ReturnRulesInput, message: string) => {
    setShown(next);
    setSaving(true);
    try {
      const { data } = await apiRequest<ReturnRulesState>('/api/company/return-rules', {
        method: 'PUT',
        body,
      });
      setSaved({ rules: data.rules, version: data.version });
      setShown(data.rules);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['return-rules'] }),
        qc.invalidateQueries({ queryKey: ['returns', 'rules'] }),
      ]);
      toast.success(message, `${countOn(data.rules)} of ${RETURN_RULE_KEYS.length} return parameters on.`);
    } catch (error) {
      setShown(saved.rules);
      if (isOutdatedSave(error)) setConflict(true);
      toast.error(
        "Couldn't save the return parameters",
        isApiError(error) ? error.message : 'Something went wrong',
      );
    } finally {
      setSaving(false);
    }
  };
  const onToggle = (key: ReturnRuleKey, value: boolean) => {
    const change = toggleReturnRule(shown, saved.version, key, value);
    void save(change.rules, change.body, change.toast);
  };
  const allOn = Object.fromEntries(RETURN_RULE_KEYS.map((k) => [k, true])) as ReturnRules;
  return (
    <>
      {conflict ? (
        <Callout
          variant="attention"
          title="These settings changed since you opened them"
          action={
            <Button size="sm" onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        >
          Someone else saved the return process. Reload to see their changes.
        </Callout>
      ) : null}
      <Card
        title="Return parameters"
        description="Return receiving enforces these rules on every return order. A change saves as soon as you switch it."
        aside={
          <span className="flex items-center gap-2">
            {canEdit && on < RETURN_RULE_KEYS.length ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() =>
                  void save(allOn, { ...allOn, version: saved.version }, 'All return parameters turned on')
                }
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                Turn all on
              </Button>
            ) : null}
            <Badge tone={on === RETURN_RULE_KEYS.length ? 'success' : 'neutral'}>
              {on}/{RETURN_RULE_KEYS.length} on
            </Badge>
          </span>
        }
      >
        <RulesList rules={shown} canEdit={canEdit} saving={saving} onToggle={onToggle} />
      </Card>
    </>
  );
}

function Editor({
  rma,
  canEdit,
  onLog,
}: {
  readonly rma: SequenceRow;
  readonly canEdit: boolean;
  readonly onLog: () => void;
}) {
  const qc = useQueryClient();
  const initial = React.useMemo(() => toValues(rma), [rma]);
  const form = useZodForm(pageSchema, initial);
  const w = useWatch({ control: form.control });
  const prefix = (w.rmaPrefix ?? '').toUpperCase();
  const next = Number(w.rmaNextValue) || 1;
  const submit = async (values: V) => {
    const parsed = pageSchema.parse(values);
    try {
      await apiRequest<SequenceRow>('/api/company/code-generation', {
        method: 'PUT',
        body: {
          key: 'rma',
          autoGenerate: true,
          prefix: parsed.rmaPrefix.toUpperCase(),
          nextValue: parsed.rmaNextValue,
          padding: rma.padding,
        },
      }).catch((error: unknown) => {
        // The sequence API names its fields prefix / nextValue; map them onto this form.
        if (isApiError(error)) {
          if (error.fieldErrors.prefix?.[0])
            form.setError('rmaPrefix', { type: 'server', message: error.fieldErrors.prefix[0] });
          if (error.fieldErrors.nextValue?.[0])
            form.setError('rmaNextValue', { type: 'server', message: error.fieldErrors.nextValue[0] });
        }
        throw error;
      });
      await qc.invalidateQueries({ queryKey: ['code-generation'] });
      toast.success(
        'RMA codes saved',
        `Next RMA ${sequencePreview(parsed.rmaPrefix.toUpperCase(), parsed.rmaNextValue, rma.padding)}.`,
      );
      form.reset(values);
    } catch (error) {
      applyServerFieldErrors(form, error);
      toast.error("Couldn't save the RMA codes", isApiError(error) ? error.message : 'Something went wrong');
    }
  };
  return (
    <Form form={form} onSubmit={submit} guardUnsaved className="flex flex-col gap-5">
      <Card
        title="RMA code generation preferences"
        description="Every new return order gets the next code."
        aside={
          <Button size="sm" variant="ghost" onClick={onLog}>
            <History className="h-3.5 w-3.5" aria-hidden />
            Change log
          </Button>
        }
      >
        <FormGrid columns={3}>
          <TextInput<V>
            name="rmaPrefix"
            label="Prefix"
            required
            maxLength={12}
            transform={(v) => v.toUpperCase()}
            disabled={!canEdit}
            placeholder="RMA"
          />
          <FormField<V> name="rmaNextValue" label="Next number" required info="The number the next RMA uses">
            {(c) => (
              <TextField
                id={c.id}
                name={c.name}
                ref={c.ref as React.Ref<HTMLInputElement>}
                inputMode="numeric"
                disabled={!canEdit}
                invalid={c.invalid}
                aria-invalid={c['aria-invalid']}
                aria-describedby={c['aria-describedby']}
                className="font-mono tabular-nums"
                value={c.value === null || c.value === undefined ? '' : String(c.value)}
                onBlur={c.onBlur}
                onChange={(e) => {
                  const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 9);
                  c.onChange(digits === '' ? 0 : Number(digits));
                }}
              />
            )}
          </FormField>
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-secondary">Code preview</span>
            <div className="flex h-8 items-center gap-1.5" aria-live="polite">
              {[0, 1].map((i) => (
                <code
                  key={i}
                  className="rounded-md border border-border bg-surface-sunken px-2 py-0.5 font-mono text-sm text-foreground"
                >
                  {sequencePreview(prefix || 'RMA', next + i, rma.padding)}
                </code>
              ))}
            </div>
          </div>
        </FormGrid>
        {!rma.autoGenerate ? (
          <p className="mt-3 text-xs text-attention">
            RMA codes are entered by hand today. Saving turns automatic RMA codes on.
          </p>
        ) : null}
        {/* Save sits right under the fields it saves, not below the fold. */}
        {canEdit && (form.formState.isDirty || !rma.autoGenerate) ? (
          <SubmitBar
            className="mt-4 border-t border-border pt-3"
            submitLabel="Save"
            cancelLabel="Discard changes"
            requireDirty={rma.autoGenerate}
            onCancel={form.formState.isDirty ? () => form.reset(initial) : undefined}
          />
        ) : null}
      </Card>
    </Form>
  );
}

export function ReturnProcessPage() {
  const perms = usePagePerms('settings.data_setup', ['view'] as const);
  const seq = useApiQuery<readonly SequenceRow[]>(['code-generation'], '/api/company/code-generation', {
    staleTime: 0,
  });
  const rules = useApiQuery<ReturnRulesState>(['return-rules'], '/api/company/return-rules', {
    staleTime: 0,
  });
  const [log, setLog] = React.useState(false);
  const rma = seq.data?.data.find((r) => r.key === 'rma');
  const state = rules.data?.data;
  const reasonDef = lookupByType('return_reason');
  const failed = seq.isError || rules.isError;
  return (
    <DataSetupShell>
      <PageHeader title="Return process" crumbLabel="Return process" />
      <div className="flex flex-col gap-5 px-6 pb-6 pt-4">
        {failed ? (
          <EmptyState
            title="Couldn't load the return process"
            description={(seq.error ?? rules.error)?.message}
            action={
              <Button
                onClick={() => {
                  void seq.refetch();
                  void rules.refetch();
                }}
              >
                Retry
              </Button>
            }
          />
        ) : !rma || !state ? (
          <>
            <Skeleton className="h-40 w-full rounded-xl" />
            <Skeleton className="h-96 w-full rounded-xl" />
          </>
        ) : (
          <>
            <Editor
              key={`${rma.prefix}-${rma.nextValue}-${rma.autoGenerate}`}
              rma={rma}
              canEdit={perms.view}
              onLog={() => setLog(true)}
            />
            <RulesCard state={state} canEdit={perms.view} />
          </>
        )}
        {reasonDef ? (
          <LookupPage
            def={reasonDef}
            variant="section"
            sectionTitle="Return reasons"
            sectionDescription="Customer and actual reasons offered when an RMA is created and when returns are received."
          />
        ) : null}
      </div>
      <EntityChangeLogDrawer
        open={log}
        onOpenChange={setLog}
        path={log ? '/api/company/change-log' : null}
        title="Return process change log"
      />
    </DataSetupShell>
  );
}
