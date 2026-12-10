// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelpPanel } from '@/components/layout/help-panel';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/orders',
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  push.mockReset();
});

describe('Help > Setup guide (F-37 follow-up)', () => {
  it('opens the dashboard with the guide shown, and closes Help', async () => {
    const onClose = vi.fn();
    render(
      <HelpPanel view={{ kind: 'home' }} onViewChange={vi.fn()} onClose={onClose} onShortcuts={vi.fn()} />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Setup guide' }));
    expect(push).toHaveBeenCalledWith('/dashboard?guide=open');
    expect(onClose).toHaveBeenCalledOnce();
  });
});
