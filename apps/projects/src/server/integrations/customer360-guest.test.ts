/** F-255: the customer summary of a project reads the warehouse for everyone but a guest. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';

const execute = vi.hoisted(() => vi.fn(async () => ({ rows: [{ id: 'client', open_orders: 4 }] })));
const wmsSchemaFor = vi.hoisted(() => vi.fn(async () => 'wms'));
vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({
  db: { execute, select: () => ({ from: () => ({ where: async () => [] }) }) },
}));
vi.mock('@/server/env', () => ({
  env: { NEXT_PUBLIC_WMS_URL: 'https://wms.test' },
  appUrls: () => ({ crm: 'https://crm.test', wms: 'https://wms.test' }),
}));
vi.mock('@/server/domain/programs', () => ({ listPrograms: async () => [] }));
vi.mock('./customers', () => ({
  getCustomers: async () => new Map([['customer', { id: 'customer', code: 'ACME', name: 'Acme' }]]),
}));
vi.mock('./detect', () => ({
  integrationAvailability: async () => ({ crm: false, wms: true, readOnly: { crm: false, wms: false } }),
  wmsSchemaFor,
  wmsTableExists: async () => false,
  tableExists: async () => false,
}));

const { customer360 } = await import('./customer360');

const summary = (orgRole: DomainContext['orgRole'], more: Partial<DomainContext> = {}) =>
  customer360(
    {
      orgId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      orgSlug: 'acme',
      orgRole,
      actorKind: 'user',
      ...more,
    } as DomainContext,
    { id: '33333333-3333-4333-8333-333333333333', crmCustomerId: 'customer', crmItemId: null },
    { recentOrders: false },
  );

beforeEach(() => {
  execute.mockClear();
  wmsSchemaFor.mockClear();
});

it('shows a guest the customer and nothing from the warehouse, without asking it', async () => {
  for (const found of [await summary('guest'), await summary('member', { assignments: [] })])
    expect(found).toMatchObject({
      customer: { name: 'Acme' },
      available: { wms: false },
      wms: null,
      risks: [],
    });
  expect(wmsSchemaFor).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});

it.each(['viewer', 'member', 'admin', 'owner'] as const)('still shows it to a %s', async (role) => {
  expect(await summary(role)).toMatchObject({ available: { wms: true }, wms: { openOrders: 4 } });
});
