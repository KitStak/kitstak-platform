/**
 * DYN-14: the dashboard shows a card only to a viewer whose role includes what the card reads.
 * `dashboardAccess` decides, the loader skips the queries, and the page leaves the card out.
 */
import { describe, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import { dashboardAccess, type LiveDashboard } from '@/server/repositories/dashboard-live';
import { dashboardCardAllowed, dashboardCardHasContent } from '@/components/dashboard/dashboard-cards';
import { DASHBOARD_CARDS } from '@/components/dashboard/dashboard-layout';

const viewer = (...permissions: string[]) =>
  ({ permissions: new Set(permissions) }) as unknown as AuthContext;
const ORDERS = 'fulfillment.shipment_orders.view';
const TASKS = 'fulfillment.task_details.view';
const JOBS = 'fulfillment.job_management.view';
const ids = DASHBOARD_CARDS.map((card) => card.id);

describe('dashboardAccess', () => {
  it('gives nothing to a viewer without the grid permissions', () => {
    expect(dashboardAccess(viewer())).toEqual({ orders: false, tasks: false, jobs: false });
    expect(dashboardAccess(viewer('fulfillment.shipment_orders.create'))).toEqual({
      orders: false,
      tasks: false,
      jobs: false,
    });
  });

  it('reads each part from the view permission of the grid it mirrors', () => {
    expect(dashboardAccess(viewer(ORDERS))).toEqual({ orders: true, tasks: false, jobs: false });
    expect(dashboardAccess(viewer(TASKS))).toEqual({ orders: false, tasks: true, jobs: false });
    expect(dashboardAccess(viewer(JOBS))).toEqual({ orders: false, tasks: false, jobs: true });
  });
});

describe('dashboardCardAllowed', () => {
  const allowed = (access: LiveDashboard['access']) => ids.filter((id) => dashboardCardAllowed(id, access));

  it('shows no card to a viewer with none of the permissions', () => {
    expect(allowed({ orders: false, tasks: false, jobs: false })).toEqual([]);
  });

  it('shows only the jobs card to a viewer with jobs alone', () => {
    expect(allowed({ orders: false, tasks: false, jobs: true })).toEqual(['jobs']);
  });

  it('shows only today’s progress to a viewer with tasks alone', () => {
    expect(allowed({ orders: false, tasks: true, jobs: false })).toEqual(['progress']);
  });

  it('shows every card but jobs to a viewer with orders alone', () => {
    expect(allowed({ orders: true, tasks: false, jobs: false })).toEqual(ids.filter((id) => id !== 'jobs'));
  });

  it('keeps a card the role does not include off the page even when it would stay at zero', () => {
    const data = { access: { orders: false, tasks: false, jobs: false } } as LiveDashboard;
    expect(dashboardCardHasContent('unfulfilled', data)).toBe(false);
    expect(dashboardCardHasContent('progress', data)).toBe(false);
  });
});
