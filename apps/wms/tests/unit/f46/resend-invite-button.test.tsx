// @vitest-environment jsdom
/**
 * F-46 follow-up to KS-09: the "Resend invite" button that sits in the Add user refusal for an
 * address with an open invite.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiRequest, success, failure } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  success: vi.fn(),
  failure: vi.fn(),
}));
vi.mock('@/lib/api-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/api-client')>()),
  apiRequest,
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success, error: failure } }));

import { PENDING_INVITE_MESSAGE } from '@/lib/grid-defs/admin/users';
import { ResendInviteButton, showsResendInvite } from '@/components/admin/users/resend-invite-button';

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
  success.mockReset();
  failure.mockReset();
});

describe('Resend invite in the Add user refusal', () => {
  it('shows only for the open invite refusal', () => {
    expect(showsResendInvite(PENDING_INVITE_MESSAGE)).toBe(true);
    expect(showsResendInvite('A user with this email already exists')).toBe(false);
    expect(showsResendInvite(undefined)).toBe(false);
  });

  it('resends the invite for the typed address and says so', async () => {
    apiRequest.mockResolvedValueOnce({
      data: { email: 'billing@team.example', expiresAt: '2026-12-15T12:00:00.000Z' },
    });
    render(<ResendInviteButton email=" Billing@Team.example " />);
    fireEvent.click(screen.getByRole('button', { name: 'Resend invite' }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Invite sent' }) as HTMLButtonElement).disabled).toBe(true),
    );
    expect(apiRequest).toHaveBeenCalledWith('/api/users/resend-invite', {
      method: 'POST',
      body: { email: 'billing@team.example' },
    });
    expect(success).toHaveBeenCalledWith(
      'Invite sent again',
      expect.stringContaining('billing@team.example'),
    );
  });

  it('keeps the button when the resend fails', async () => {
    apiRequest.mockRejectedValueOnce(new Error('There is no open invite for this email any more.'));
    render(<ResendInviteButton email="billing@team.example" />);
    fireEvent.click(screen.getByRole('button', { name: 'Resend invite' }));
    await waitFor(() => expect(failure).toHaveBeenCalled());
    expect((screen.getByRole('button', { name: 'Resend invite' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
