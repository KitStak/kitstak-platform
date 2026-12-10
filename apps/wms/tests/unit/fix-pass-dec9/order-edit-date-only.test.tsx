// @vitest-environment jsdom
/**
 * Edit order showed TO2014's dates a day early: the order stores a bare calendar date
 * ("2026-12-08"), and the picker read it as UTC midnight, which is 12/07 18:00 in Central time.
 * The overview reads it as a local date (lib/format toDate); the Edit screen now does too.
 */
process.env.TZ = 'America/Chicago';
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { DateTimeF } from '@/components/orders/wizard/fields';

function Harness({ value }: { readonly value: string }) {
  const form = useForm({ defaultValues: { orderDate: value } });
  return (
    <FormProvider {...form}>
      <DateTimeF name="orderDate" label="Order date" required />
    </FormProvider>
  );
}

const shown = () => (screen.getByLabelText('Order date') as HTMLInputElement).value;

describe('Edit order dates', () => {
  it('shows a stored calendar date on its own day, not the evening before', () => {
    render(<Harness value="2026-12-08" />);
    expect(shown()).toMatch(/2026\/12\/08 00:00/);
  });

  it('still shows a full timestamp in local time', () => {
    render(<Harness value="2026-12-08T18:00:00.000Z" />);
    expect(shown()).toMatch(/2026\/12\/08 12:00/);
  });
});
