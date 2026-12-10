// @vitest-environment jsdom
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

let granted: ReadonlySet<string> = new Set();
vi.mock('@/components/jobs/use-permissions', () => ({
  usePermissionSet: () => ({
    permissions: { has: (k: string) => granted.has(k), can: (k: string) => granted.has(k) },
    isLoading: false,
  }),
}));

import { JobCartControl } from '@/components/jobs/job-cart-control';
import { cartActionBlockReason } from '@/components/jobs/job-cart-model';

const job = { id: 'j1', code: 'J-1', status: 'Pending', operationType: 'Picking', mobileCartId: null };

afterEach(cleanup);

function renderAs(keys: readonly string[]) {
  granted = new Set(keys);
  render(<JobCartControl job={job} cartCode={null} warehouseId="w1" onChanged={() => undefined} />);
  return screen.getByRole<HTMLButtonElement>('button', { name: /Put on a cart/ });
}

describe('F-96 "Put on a cart" needs a cart writer and a cart view permission', () => {
  it('is enabled for a writer who can list the carts', () => {
    expect(renderAs(['fulfillment.job_management.assign', 'settings.mobile_carts.view']).disabled).toBe(
      false,
    );
  });

  it('is disabled with a reason for a writer who cannot list the carts (GET /api/mobile-carts would 403)', () => {
    const button = renderAs(['fulfillment.task_details.execute_task']);
    expect(button.disabled).toBe(true);
    expect(screen.queryByLabelText('You need permission to view mobile carts')).not.toBeNull();
  });

  it('names the missing permission', () => {
    const has = (keys: readonly string[]) => (k: string) => keys.includes(k);
    expect(cartActionBlockReason(has([]))).toMatch(/assign jobs or edit mobile carts/);
    expect(cartActionBlockReason(has(['settings.mobile_carts.view']))).toMatch(/assign jobs/);
    expect(cartActionBlockReason(has(['fulfillment.job_management.assign']))).toMatch(/view mobile carts/);
    expect(
      cartActionBlockReason(has(['settings.mobile_carts.edit', 'inventory.inventory_by_location.view'])),
    ).toBeNull();
  });
});
