'use client';
/** The "As of" date of an aging screen or report, kept in the address (`?asOf=`), and the customer picker of the statement report. */
import { useRouter } from 'next/navigation';
import { Combobox, Field, IsoDatePicker } from '@/components/ui';

function hrefWith(path: string, params: Readonly<Record<string, string | null | undefined>>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

export function AsOfPicker({
  path,
  asOf,
  today,
  params = {},
}: {
  readonly path: string;
  readonly asOf: string;
  readonly today: string;
  readonly params?: Readonly<Record<string, string | null | undefined>>;
}) {
  const router = useRouter();
  return (
    <Field label="As of" className="w-48">
      {({ inputId }) => (
        <IsoDatePicker
          id={inputId}
          value={asOf}
          max={today}
          onChange={(value) => {
            if (value) router.push(hrefWith(path, { ...params, asOf: value === today ? null : value }));
          }}
        />
      )}
    </Field>
  );
}

export function StatementPicker({
  customers,
  customerId,
  asOf,
  today,
}: {
  readonly customers: readonly { readonly id: string; readonly name: string }[];
  readonly customerId: string | null;
  readonly asOf: string;
  readonly today: string;
}) {
  const router = useRouter();
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <Field label="Customer" className="w-72">
        {({ inputId }) => (
          <Combobox
            id={inputId}
            value={customerId}
            onValueChange={(value) =>
              router.push(
                hrefWith('/reports/customer-statement', {
                  customer: value,
                  asOf: asOf === today ? null : asOf,
                }),
              )
            }
            options={customers.map((row) => ({ value: row.id, label: row.name }))}
            placeholder="Pick a customer"
            searchPlaceholder="Search customers"
            aria-label="Customer"
          />
        )}
      </Field>
      <AsOfPicker
        path="/reports/customer-statement"
        asOf={asOf}
        today={today}
        params={{ customer: customerId }}
      />
    </div>
  );
}
