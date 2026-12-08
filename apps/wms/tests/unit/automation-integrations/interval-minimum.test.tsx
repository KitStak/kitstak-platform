// @vitest-environment jsdom
/**
 * F-63: a channel method runs at most every 5 minutes. The interval field says so up front, and a
 * smaller value stays as typed with an error, instead of being silently raised to 5.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntervalRow, type IntervalForm } from '@/components/integrations/channels/edit-store-drawer';
import { intervalsSchema, MIN_INTERVAL_MINUTES } from '@/lib/grid-defs/integrations/channels';

function Harness({ error }: { readonly error?: string }) {
  const [form, setForm] = React.useState<IntervalForm>({ intervals: { 'Download Orders': 15 } });
  return (
    <>
      <IntervalRow method="Download Orders" form={form} setForm={setForm} error={error} />
      <output data-testid="value">{String(form.intervals['Download Orders'])}</output>
    </>
  );
}

describe('F-63: download interval minimum', () => {
  it('shows the minimum next to the field', () => {
    render(<Harness />);
    expect(screen.getByText(/Minimum 5 minutes/)).toBeTruthy();
  });

  it('keeps a value under the minimum and says why it cannot be saved', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'Download Orders interval' });
    await user.clear(input);
    await user.type(input, '1');
    await user.tab();
    expect((input as HTMLInputElement).value).toBe('1');
    expect(screen.getByTestId('value').textContent).toBe('1');
    expect(screen.getByRole('alert').textContent).toBe('Minimum is 5 minutes');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('clears the error once the value is at the minimum', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByRole('spinbutton', { name: 'Download Orders interval' });
    await user.clear(input);
    await user.type(input, '1');
    await user.tab();
    await user.clear(input);
    await user.type(input, '5');
    await user.tab();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('save validation uses the same minimum and message', () => {
    expect(MIN_INTERVAL_MINUTES).toBe(5);
    const res = intervalsSchema.safeParse({ 'Download Orders': 1 });
    expect(res.success).toBe(false);
    expect(res.error?.issues[0]?.message).toBe('Minimum is 5 minutes');
    expect(intervalsSchema.safeParse({ 'Download Orders': 5 }).success).toBe(true);
  });
});
