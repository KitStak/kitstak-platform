// @vitest-environment jsdom
import '../foundation-f4a/dom-shims';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LineDrawer } from '@/components/orders/wizard/line-drawer';
import { newLine } from '@/components/orders/wizard/step-products';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/orders/test',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/query-client', () => ({ useApiQuery: () => ({ isLoading: false }) }));
vi.mock('@/components/orders/wizard/order-wizard-context', () => ({ useOrderWizard: () => ({}) }));
vi.mock('@/components/shared/entity-pickers', () => ({ LocationPicker: () => null, LpPicker: () => null }));

afterEach(cleanup);

function setup() {
  const line = newLine(
    {
      id: 'p',
      sku: 'SKU',
      name: 'Product',
      imageUrl: null,
      uom: 'Unit',
      price: 5,
      weightOz: 1,
      isKit: false,
      atp: 5,
      allocatable: 5,
      packTypes: [],
    },
    2,
  );
  const onApply = vi.fn();
  render(
    <LineDrawer line={line} warehouseId="w" readOnly={false} onOpenChange={vi.fn()} onApply={onApply} />,
  );
  return {
    user: userEvent.setup(),
    apply: screen.getByRole<HTMLButtonElement>('button', { name: 'Apply' }),
    onApply,
    line,
  };
}

describe('Order line required fields (F-100)', () => {
  it.each([
    ['Quantity', 'Enter a quantity'],
    ['Price per item', 'Enter a price'],
  ])('keeps an empty %s invalid after blur', async (name, message) => {
    const { user, apply, onApply } = setup();
    const input = screen.getByRole<HTMLInputElement>('spinbutton', { name });
    await user.clear(input);
    await user.tab();
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(message)).toBeTruthy();
    expect(apply.disabled).toBe(true);
    await user.click(apply);
    expect(onApply).not.toHaveBeenCalled();
  });

  it.each([
    ['Quantity', '0'],
    ['Quantity', '0.9'],
    ['Price per item', '-0.004'],
  ])('keeps %s at %s invalid on blur', async (name, entry) => {
    const { user, apply } = setup();
    const input = screen.getByRole<HTMLInputElement>('spinbutton', { name });
    await user.clear(input);
    await user.type(input, entry);
    await user.tab();
    expect(input.value).toBe(entry);
    expect(apply.disabled).toBe(true);
  });

  it('rejects a negative price and applies an explicit zero after clearing', async () => {
    const { user, apply, onApply, line } = setup();
    const price = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Price per item' });
    await user.clear(price);
    await user.type(price, '-2');
    await user.tab();
    expect(price.value).toBe('-2.00');
    expect(screen.getByText("Price can't be negative")).toBeTruthy();
    expect(apply.disabled).toBe(true);
    await user.clear(price);
    await user.type(price, '0');
    await user.tab();
    expect(price.value).toBe('0.00');
    expect(apply.disabled).toBe(false);
    await user.click(apply);
    expect(onApply).toHaveBeenCalledWith({ ...line, unitPrice: 0 });
  });
});
