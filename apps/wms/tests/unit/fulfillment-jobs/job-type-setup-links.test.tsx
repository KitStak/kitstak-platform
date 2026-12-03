// @vitest-environment jsdom
/**
 * Setup pointers for a warehouse with nothing configured (BNT1: no job types, no allocation
 * algorithm). The job type form links to Allocation algorithms when its list is empty, and the
 * work order Picking dialog links to Job types when the warehouse has no Work Order job type.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/settings/job-types',
  useSearchParams: () => new URLSearchParams(),
}));

let algorithms: { id: string; name: string }[] = [];
vi.mock('@/lib/query-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/query-client')>()),
  useApiQuery: () => ({ data: { data: algorithms }, isPending: false }),
}));

vi.mock('@/components/shared', () => ({
  WarehouseSelect: ({ id }: { id?: string }) => <input id={id} aria-label="Warehouse" readOnly />,
}));

const pickingPreview = {
  succeeded: [],
  failed: [{ id: 'wo1', code: 'WO1500', message: 'No active Work Order job type' }],
  outcomes: [
    {
      id: 'wo1',
      code: 'WO1500',
      outcome: 'failed',
      message: 'No active Work Order job type in warehouse BNT1.',
      shortages: [],
    },
  ],
  jobTypes: [],
  dryRun: true,
};
vi.mock('@/lib/api-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/api-client')>()),
  apiFetch: vi.fn(async () => pickingPreview),
}));

import { GeneralStep, defaultSettings, type JF } from '@/components/job-types/job-type-steps';
import { PickingDialog } from '@/components/work-orders/picking-dialog';
import { QueryProvider } from '@/lib/query-client';

function General() {
  const form = useForm<JF>({
    defaultValues: {
      code: '',
      warehouseId: 'wh-bnt1',
      operationType: 'Work Order',
      allocationAlgorithmId: null,
      description: '',
      settings: defaultSettings(),
    } as JF,
  });
  return (
    <FormProvider {...form}>
      <GeneralStep form={form} isEdit={false} />
    </FormProvider>
  );
}

describe('job type form', () => {
  it('links to Allocation algorithms when the warehouse has none', () => {
    algorithms = [];
    render(<General />);
    const link = screen.getByRole('link', { name: /allocation algorithms/i });
    expect(link.getAttribute('href')).toBe('/automation/algorithms/allocation');
  });

  it('shows no setup link when the warehouse has an algorithm', () => {
    algorithms = [{ id: 'a1', name: 'Default' }];
    render(<General />);
    expect(screen.queryByRole('link', { name: /allocation algorithms/i })).toBeNull();
  });
});

describe('work order picking dialog', () => {
  it('links to Job types when the warehouse has no Work Order job type', async () => {
    render(
      <QueryProvider>
        <PickingDialog open onOpenChange={() => {}} ids={['wo1']} />
      </QueryProvider>,
    );
    const link = await screen.findByRole('link', { name: /job types/i });
    expect(link.getAttribute('href')).toBe('/settings/job-types');
  });
});
