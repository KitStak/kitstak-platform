'use client';
/**
 * Earning codes for a payroll provider file (`/time/export`): the code the provider uses for each kind of
 * hours, and the ids its file needs. A blank box uses the provider's usual name, shown as the hint.
 */
import { useState } from 'react';
import { Save } from 'lucide-react';
import { Button, Field, Input } from '@/components/ui';
import { savePayrollCodesAction } from '@/server/actions/time';
import type { PayrollCodesDto } from '@/server/domain/payroll-codes';
import { useRun } from '@/features/people/bits';
import { PROVIDER_NAMES, type ProviderLayout } from '@/lib/time/provider-files';

interface Draft {
  regular: string;
  overtime: string;
  doubleTime: string;
  timeOff: Record<string, string>;
  adpCompanyCode: string;
  adpBatchId: string;
  paychexClientId: string;
}

const draftOf = (codes: PayrollCodesDto): Draft => ({
  regular: codes.saved.regular ?? '',
  overtime: codes.saved.overtime ?? '',
  doubleTime: codes.saved.doubleTime ?? '',
  timeOff: { ...(codes.saved.timeOff ?? {}) },
  adpCompanyCode: codes.saved.adpCompanyCode ?? '',
  adpBatchId: codes.saved.adpBatchId ?? '',
  paychexClientId: codes.saved.paychexClientId ?? '',
});

export function EarningCodes({
  layout,
  codes,
  onSaved,
}: {
  readonly layout: ProviderLayout;
  readonly codes: PayrollCodesDto;
  readonly onSaved: (next: PayrollCodesDto) => void;
}) {
  const { run, pending, fields } = useRun();
  const [draft, setDraft] = useState<Draft>(() => draftOf(codes));
  const usual = codes.effective[layout];
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const save = async () => {
    const saved = await run('codes', () => savePayrollCodesAction(draft), {
      success: 'Earning codes saved',
      refresh: false,
    });
    if (saved) onSaved(saved);
  };
  const box = (
    label: string,
    value: string,
    hint: string,
    onChange: (value: string) => void,
    testId: string,
    required = false,
  ) => (
    <Field label={label} required={required} error={fields[testId] ?? null}>
      {({ inputId, invalid }) => (
        <Input
          id={inputId}
          invalid={invalid}
          value={value}
          placeholder={hint}
          maxLength={40}
          onChange={(event) => onChange(event.target.value)}
          data-testid={`codes-${testId}`}
        />
      )}
    </Field>
  );

  return (
    <div
      className="mt-3 flex flex-col gap-3 rounded-lg border border-border-subtle p-3"
      data-testid="earning-codes"
    >
      <div>
        <p className="text-sm font-semibold text-fg">Earning codes for {PROVIDER_NAMES[layout]}</p>
        <p className="text-xs text-fg-secondary">
          Type the code {PROVIDER_NAMES[layout]} uses for each kind of hours. Leave a box empty to use the
          name shown in it.
        </p>
      </div>
      {layout === 'adp_wfn' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {box(
            'ADP company code',
            draft.adpCompanyCode,
            'For example 3AB',
            (value) => set({ adpCompanyCode: value }),
            'adpCompanyCode',
            true,
          )}
          {box(
            'Batch ID',
            draft.adpBatchId,
            usual.adpBatchId,
            (value) => set({ adpBatchId: value }),
            'adpBatchId',
          )}
        </div>
      ) : null}
      {layout === 'paychex_flex'
        ? box(
            'Paychex client ID',
            draft.paychexClientId,
            'For example 12345678',
            (value) => set({ paychexClientId: value }),
            'paychexClientId',
            true,
          )
        : null}
      <div className="grid gap-3 sm:grid-cols-3">
        {box('Regular hours', draft.regular, usual.regular, (value) => set({ regular: value }), 'regular')}
        {box('Overtime', draft.overtime, usual.overtime, (value) => set({ overtime: value }), 'overtime')}
        {box(
          'Double time',
          draft.doubleTime,
          usual.doubleTime,
          (value) => set({ doubleTime: value }),
          'doubleTime',
        )}
      </div>
      {codes.timeOffTypes.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {codes.timeOffTypes.map((type) =>
            box(
              type.name,
              draft.timeOff[type.code] ?? '',
              usual.timeOff[type.code] ?? type.code,
              (value) => set({ timeOff: { ...draft.timeOff, [type.code]: value } }),
              `timeOff-${type.code}`,
            ),
          )}
        </div>
      ) : null}
      <div>
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<Save aria-hidden />}
          loading={pending === 'codes'}
          onClick={() => void save()}
          data-testid="codes-save"
        >
          Save the codes
        </Button>
      </div>
    </div>
  );
}
