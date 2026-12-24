/**
 * LIFE-04: the plan screen and the cancel screen offer "Export everything" for every app that still
 * opens, before the person removes an app or ends the plan. The pages are the real ones, with a real
 * `PlanState` (`derivePlanState`); only the sign in, the plan read and the two forms are stubbed.
 */
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductId } from '@kitstak/billing/catalog';
import {
  derivePlanState,
  type PlanEntitlementInput,
  type PlanState,
  type PlanSubscriptionInput,
} from '@kitstak/billing/plan-state';

const mocks = vi.hoisted(() => ({ state: null as unknown, canManage: true }));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error('REDIRECT ' + to);
  },
}));
vi.mock('@/server/billing/context', () => ({
  requireBillingContext: async () => ({
    rt: { db: {} },
    session: { user: { id: 'u1' } },
    org: { id: 'o1', name: 'Acme', slug: 'acme' },
    access: { canView: true, canManage: mocks.canManage, ownerName: 'Olive Owner' },
    emailVerified: true,
    timeZone: 'UTC',
  }),
}));
vi.mock('@kitstak/billing/server', () => ({
  getPlanState: async () => mocks.state,
  canStartTrial: async () => ({ ok: true }),
}));
vi.mock('@/server/env', () => ({
  env: {
    NEXT_PUBLIC_CRM_URL: 'https://crm.test',
    NEXT_PUBLIC_WMS_URL: 'https://wms.test/',
    NEXT_PUBLIC_PROJECTS_URL: 'https://projects.test',
    NEXT_PUBLIC_PULSE_URL: 'https://pulse.test',
    NEXT_PUBLIC_CREW_URL: 'https://crew.test',
    NEXT_PUBLIC_LEDGER_URL: 'https://ledger.test',
  },
}));
// The two forms are client components with their own tests. Here they only mark their place.
vi.mock('@/features/billing/plan-picker/plan-picker', () => ({
  PlanPicker: ({ mode }: { mode: string }) => <div data-testid={`picker-${mode}`} />,
}));
vi.mock('@/features/billing/cancel/cancel-flow', () => ({
  CancelFlow: () => <div data-testid="cancel-form" />,
}));

const NOW = new Date();
const days = (count: number) => new Date(NOW.getTime() + count * 24 * 60 * 60 * 1000);

const PAID: PlanSubscriptionInput = {
  status: 'active',
  interval: 'monthly',
  seats: 5,
  warehouses: 1,
  items: [
    { product: 'crm', quantity: 5, unitCents: 3920 },
    { product: 'wms', quantity: 1, unitCents: 132900 },
  ],
  recurringCents: 152500,
  currentPeriodEnd: days(30),
  trialEnd: null,
  cancelAtPeriodEnd: false,
  cancelAt: null,
  canceledAt: null,
  endedAt: null,
  pauseStartsAt: null,
  pauseResumesAt: null,
  pastDueSince: null,
  amountDueCents: null,
  nextPaymentAttempt: null,
  paymentMethod: null,
};

type Access = PlanEntitlementInput['access'];

/** A plan with the CRM and the WMS, on a trial or paid, with the access each app has now. */
function plan(source: 'trial' | 'stripe', access: { crm: Access; wms: Access }): PlanState {
  const row = (value: Access): PlanEntitlementInput => ({
    status: source === 'trial' ? 'trialing' : 'active',
    source,
    periodEnd: days(9),
    access: value,
  });
  return derivePlanState({
    orgId: 'o1',
    mode: 'test_gateway',
    now: NOW,
    account: source === 'trial' ? { cart: null, trialStartedAt: days(-5), trialEndsAt: days(9) } : null,
    subscription: source === 'trial' ? null : PAID,
    entitlements: {
      crm: row(access.crm),
      wms: row(access.wms),
      projects: null,
      pulse: null,
      crew: null,
      ledger: null,
    },
    usage: { seatsUsed: 3, pendingInvites: 0, warehousesUsed: 1 },
  });
}

const FULL = { crm: 'full', wms: 'full' } as const;
const LINKS: Partial<Record<ProductId, string>> = {
  crm: 'https://crm.test/acme/admin/usage',
  wms: 'https://wms.test/api/exports/everything.zip',
};

type Page = (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
const PAGES = { plan: () => import('./plan/page'), cancel: () => import('./cancel/page') };
const open = async (name: keyof typeof PAGES, query: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await ((await PAGES[name]()).default as unknown as Page)({ searchParams: Promise.resolve(query) }),
  );

/** The apps the screen offers an export for, with the address of each link. */
const offered = (html: string): Record<string, string> =>
  Object.fromEntries(
    [...html.matchAll(/<a\b[^>]*>/g)]
      .map(([tag]) => [
        /data-testid="export-everything-(\w+)"/.exec(tag)?.[1],
        /href="([^"]*)"/.exec(tag)?.[1],
      ])
      .filter(([app]) => app),
  );

beforeEach(() => {
  Object.assign(mocks, { state: plan('stripe', FULL), canManage: true });
});

describe('the export offered before an app is removed (LIFE-04)', () => {
  it('is on the plan screen of a paid plan, for the apps in the plan', async () => {
    const html = await open('plan');
    expect(html).toContain('data-testid="picker-change"');
    expect(offered(html)).toEqual(LINKS);
    expect(html).toContain('Removing an app?');
  });

  it('is on the plan screen of a trial, also for an admin who may not pay', async () => {
    mocks.state = plan('trial', FULL);
    for (const canManage of [true, false]) {
      mocks.canManage = canManage;
      const html = await open('plan', { apps: '1' });
      expect(html).toContain('data-testid="picker-trial_change"');
      expect(offered(html)).toEqual(LINKS);
    }
  });

  it('is on the cancel screen, above the form that ends the plan', async () => {
    const html = await open('cancel');
    expect(offered(html)).toEqual(LINKS);
    expect(html).toContain('data-testid="cancel-form"');
    expect(html.indexOf('data-testid="export-offer"')).toBeLessThan(
      html.indexOf('data-testid="cancel-form"'),
    );
  });

  it.each(['plan', 'cancel'] as const)(
    'covers a view only app and leaves out a locked one on the %s screen',
    async (name) => {
      mocks.state = plan('stripe', { crm: 'locked', wms: 'read_only' });
      expect(offered(await open(name))).toEqual({ wms: LINKS.wms });
    },
  );
});
