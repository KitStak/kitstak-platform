// @vitest-environment jsdom
/**
 * Fix list F-21 (Report Hub / Schedules dialog): the dialog never prefills an email address
 * (the signed-in user's own address is one click away under "Add me"), and it has a Client
 * picker that starts on the client chosen in the header and is sent with the schedule.
 */
import '../foundation-f4a/dom-shims';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const ME = {
  data: {
    user: { id: 'u1', email: 'operator@gmail.com', name: 'Operator', role: 'Admin' },
    context: { warehouseId: null, clientId: 'c-glow' },
    contextOptions: {
      warehouses: [],
      clients: [
        { id: 'c-glow', name: 'Glow Beauty', code: 'BGGLOW' },
        { id: 'c-other', name: 'Other Co', code: 'OTH' },
      ],
    },
  },
};
const SCHEDULES = { data: [] };
vi.mock('@/lib/permissions-client', () => ({
  useMe: () => ({ data: ME, isPending: false }),
  useCan: () => ({ allowed: true }),
}));
vi.mock('@/lib/query-client', () => ({
  useApiQuery: () => ({
    data: SCHEDULES,
    error: null,
    isPending: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
const apiRequest = vi.fn(async (..._args: unknown[]) => ({ data: {} }));
vi.mock('@/lib/api-client', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  isApiError: () => false,
}));

import { ScheduleReportButton } from '@/components/reports/report-schedules';

describe('F-21: schedule dialog', () => {
  it('starts with no recipients, offers "Add me", and saves the client', async () => {
    const user = userEvent.setup();
    render(
      <ScheduleReportButton
        gridKey="report-transaction-history"
        title="Transaction history"
        queryString=""
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).not.toContain('operator@gmail.com');
    expect(dialog.textContent).toContain('BGGLOW · Glow Beauty');
    expect(dialog.textContent).toContain("Only this client's rows are sent.");
    // Saving with no recipient is refused, not sent to a guessed address.
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(screen.getByRole('alert').textContent).toBe('Add at least one recipient');
    expect(apiRequest).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Add me' }));
    expect(dialog.textContent).toContain('operator@gmail.com');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    const body = (apiRequest.mock.calls[0]![1] as { body: Record<string, unknown> }).body;
    expect(body).toMatchObject({ recipients: ['operator@gmail.com'], clientId: 'c-glow' });
  });
});
