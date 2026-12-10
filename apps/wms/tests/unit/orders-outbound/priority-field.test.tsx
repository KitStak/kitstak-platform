// @vitest-environment jsdom
/** Priority on the order form: a cleared field goes back to 0 on blur, and the level shows next to the number. */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FormProvider, useForm, useWatch } from 'react-hook-form';
import { NumF } from '@/components/orders/wizard/fields';

function Harness() {
  const form = useForm<{ priorityRank: number | null }>({ defaultValues: { priorityRank: 3 } });
  const value = useWatch({ control: form.control, name: 'priorityRank' });
  return (
    <FormProvider {...form}>
      <output data-testid="value">{value === null ? 'null' : String(value)}</output>
      <NumF name="priorityRank" label="Priority" min={0} max={9999} emptyValue={0} suffix="High" />
    </FormProvider>
  );
}

describe('Priority field', () => {
  it('restores 0 when cleared and left', () => {
    render(<Harness />);
    const input = screen.getByLabelText('Priority') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByTestId('value').textContent).toBe('null');
    fireEvent.blur(input);
    expect(screen.getByTestId('value').textContent).toBe('0');
    expect(input.value).toBe('0');
  });

  it('shows the level next to the number', () => {
    render(<Harness />);
    expect(screen.getByText('High')).toBeTruthy();
  });
});
