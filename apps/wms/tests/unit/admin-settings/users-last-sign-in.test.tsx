// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LastSignInCell } from '@/components/admin/users/users-page';

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/users',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(cleanup);

describe('Users list Last sign-in (F-40)', () => {
  it('stays blank until the user has signed in', () => {
    const { container } = render(<LastSignInCell value={null} />);
    expect(container.textContent).toBe('');
  });

  it('shows the sign-in time once there is one', () => {
    const { container } = render(<LastSignInCell value="2026-11-30T15:04:00.000Z" />);
    expect(container.textContent).not.toBe('');
    expect(container.textContent).not.toMatch(/never/i);
  });
});
