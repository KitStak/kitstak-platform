// @vitest-environment jsdom
/** F-245: the welcome of a view only plan offers the tour, and no sample project it cannot make. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const plan = vi.hoisted(() => ({ readOnly: false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/server/actions/onboarding', () => ({
  updateOnboardingAction: vi.fn(async () => ({ ok: true })),
  createSampleProjectAction: vi.fn(),
}));
vi.mock('@/lib/hooks/use-data', () => ({ useMe: () => ({ data: { prefs: {} } }) }));
vi.mock('./guided-tour', () => ({ GuidedTour: () => null }));
vi.mock('@/features/shell/shell-context', () => ({
  usePlanReadOnly: () => plan.readOnly,
  useShell: () => ({ user: { name: 'Pat Lee' }, can: () => true }),
}));

const { OnboardingHost } = await import('./onboarding-host');
const { useOnboardingStore } = await import('./store');

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const labels = async (readOnly: boolean) => {
  plan.readOnly = readOnly;
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <OnboardingHost />
      </QueryClientProvider>,
    );
    useOnboardingStore.getState().openWelcome();
  });
  return document.querySelector('[data-testid="welcome-dialog"]')!.textContent;
};

describe('The first visit welcome', () => {
  it('offers the sample project on a full plan', async () => {
    expect(await labels(false)).toContain('Try a sample project');
  });

  it('leaves it out on a view only plan and keeps the tour', async () => {
    const text = await labels(true);
    expect(text).not.toContain('Try a sample project');
    expect(text).toContain('Show me around');
  });
});
