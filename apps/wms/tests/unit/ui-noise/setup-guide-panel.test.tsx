// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupGuidePanel } from '@/components/dashboard/setup-guide-panel';
import {
  deriveSetupGuide,
  SETUP_GUIDE_KEY,
  SETUP_STEP_KEYS,
  type SetupStepKey,
} from '@/lib/setup-guide-model';

let params = new URLSearchParams();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), replace, prefetch: vi.fn() }),
  useSearchParams: () => params,
}));

const ALL_DONE = Object.fromEntries(SETUP_STEP_KEYS.map((key) => [key, 1])) as Record<SetupStepKey, number>;
// A live warehouse: every step done and an order shipped, so a normal visit hides the guide.
const live = deriveSetupGuide({
  counts: ALL_DONE,
  rows: [{ stepKey: SETUP_GUIDE_KEY, status: 'completed' }],
  shipped: true,
});

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SetupGuidePanel initial={live} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});

afterEach(() => {
  cleanup();
  replace.mockReset();
  params = new URLSearchParams();
  vi.unstubAllGlobals();
});

describe('SetupGuidePanel opened from Help', () => {
  it('stays hidden on a normal visit to a live warehouse', () => {
    renderPanel();
    expect(screen.queryByTestId('setup-guide')).toBeNull();
  });

  it('shows the finished checklist with All set and a close button', async () => {
    params = new URLSearchParams('guide=open');
    renderPanel();
    expect(screen.getByRole('heading', { name: 'All set' })).toBeTruthy();
    expect(screen.getAllByTestId('step-done')).toHaveLength(SETUP_STEP_KEYS.length);
    expect(screen.queryByText('Your warehouse is ready')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close setup guide' }));
    expect(replace).toHaveBeenCalledWith('/dashboard', { scroll: false });
  });

  it('reopens a dismissed, unfinished guide with the restore action', async () => {
    params = new URLSearchParams('guide=open');
    const dismissed = deriveSetupGuide({
      counts: { ...ALL_DONE, wms_first_order: 0 },
      rows: [{ stepKey: SETUP_GUIDE_KEY, status: 'dismissed' }],
      shipped: false,
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SetupGuidePanel initial={dismissed} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Get set up' })).toBeTruthy();
    const calls = () =>
      vi.mocked(fetch).mock.calls.map(([url, init]) => [String(url), init?.method, init?.body]);
    await waitFor(() =>
      expect(calls()).toContainEqual([
        expect.stringContaining('/api/setup-guide'),
        'POST',
        expect.stringContaining('"restore"'),
      ]),
    );
  });
});
