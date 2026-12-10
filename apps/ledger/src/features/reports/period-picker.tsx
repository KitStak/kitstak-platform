'use client';
/** The period of the profit and loss (`?period=&month=&compare=1`), and a print button for every statement. */
import { useRouter } from 'next/navigation';
import { Printer } from 'lucide-react';
import { Button, Checkbox, Field, Select } from '@/components/ui';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function monthOptions(current: string): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  let year = Number(current.slice(0, 4));
  let month = Number(current.slice(5, 7));
  for (let i = 0; i < 36; i += 1) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    out.push({ value: key, label: `${MONTHS[month - 1]} ${year}` });
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return out;
}

export function PeriodPicker({
  period,
  month,
  compare,
  thisMonth,
}: {
  readonly period: string;
  readonly month: string;
  readonly compare: boolean;
  readonly thisMonth: string;
}) {
  const router = useRouter();
  const go = (next: { period?: string; month?: string; compare?: boolean }) => {
    const query = new URLSearchParams({ period: next.period ?? period, month: next.month ?? month });
    if (next.compare ?? compare) query.set('compare', '1');
    router.push(`/reports/profit-and-loss?${query.toString()}`);
  };
  const options = monthOptions(thisMonth);
  if (!options.some((option) => option.value === month)) options.push({ value: month, label: month });
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="pl-period">
      <Field label="Show" className="w-40">
        {({ inputId }) => (
          <Select
            id={inputId}
            value={period}
            onValueChange={(value) => go({ period: value })}
            options={[
              { value: 'month', label: 'One month' },
              { value: 'quarter', label: 'Its quarter' },
              { value: 'year', label: 'Its year' },
            ]}
          />
        )}
      </Field>
      <Field label="Month" className="w-48">
        {({ inputId }) => (
          <Select
            id={inputId}
            value={month}
            onValueChange={(value) => go({ month: value })}
            options={options}
          />
        )}
      </Field>
      <div className="pb-2">
        <Checkbox
          checked={compare}
          onCheckedChange={(value) => go({ compare: value === true })}
          label="Compare with the period before"
        />
      </div>
    </div>
  );
}

export function PrintButton() {
  return (
    <Button
      variant="secondary"
      leadingIcon={<Printer aria-hidden />}
      onClick={() => window.print()}
      className="print:hidden"
    >
      Print
    </Button>
  );
}
