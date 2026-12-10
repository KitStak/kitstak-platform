'use client';
/**
 * The filters of a report, kept in the address so a link opens the same view (SPEC 4.13): dates
 * through the KitStak date picker, choices through the KitStak select. Each change goes straight
 * to the new address; there is no Apply button to forget.
 */
import { useRouter } from 'next/navigation';
import { Combobox, Field, IsoDatePicker, Select } from '@/components/ui';

export type ReportFilter =
  | {
      readonly kind: 'date';
      readonly key: string;
      readonly label: string;
      readonly value: string;
      readonly max?: string;
    }
  | {
      readonly kind: 'select';
      readonly key: string;
      readonly label: string;
      readonly value: string;
      readonly options: readonly { readonly value: string; readonly label: string }[];
    }
  | {
      readonly kind: 'search';
      readonly key: string;
      readonly label: string;
      readonly value: string | null;
      readonly options: readonly { readonly value: string; readonly label: string }[];
      readonly placeholder: string;
    };

export function ReportFilters({
  path,
  filters,
  testId,
}: {
  readonly path: string;
  readonly filters: readonly ReportFilter[];
  readonly testId?: string;
}) {
  const router = useRouter();
  const go = (key: string, value: string | null) => {
    const query = new URLSearchParams();
    for (const filter of filters) {
      const next = filter.key === key ? value : filter.value;
      if (next) query.set(filter.key, next);
    }
    const text = query.toString();
    router.push(text ? `${path}?${text}` : path);
  };
  return (
    <div
      className="mb-4 flex flex-wrap items-end gap-3 print:hidden"
      data-testid={testId ?? 'report-filters'}
    >
      {filters.map((filter) => (
        <Field
          key={filter.key}
          label={filter.label}
          className={filter.kind === 'search' ? 'w-full sm:w-72' : 'w-full sm:w-48'}
        >
          {({ inputId }) =>
            filter.kind === 'date' ? (
              <IsoDatePicker
                id={inputId}
                value={filter.value}
                max={filter.max}
                onChange={(value) => value && go(filter.key, value)}
              />
            ) : filter.kind === 'select' ? (
              <Select
                id={inputId}
                value={filter.value}
                onValueChange={(value) => go(filter.key, value)}
                options={[...filter.options]}
              />
            ) : (
              <Combobox
                id={inputId}
                value={filter.value}
                placeholder={filter.placeholder}
                onValueChange={(value) => go(filter.key, value)}
                options={[...filter.options]}
              />
            )
          }
        </Field>
      ))}
    </div>
  );
}
