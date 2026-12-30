/** F-253: a guest of Projects looks nothing up in the warehouse. Everyone else does, as before. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';

const execute = vi.hoisted(() =>
  vi.fn(async () => ({ rows: [{ id: '1', code: 'SO000001', label: 'Order', status: 'open' }] })),
);
vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: { execute } }));
vi.mock('@/server/env', () => ({ env: { NEXT_PUBLIC_WMS_URL: 'https://wms.test' } }));
vi.mock('./detect', () => ({
  integrationAvailability: async () => ({ crm: false, wms: true }),
  wmsSchemaFor: async () => 'wms',
  wmsTableExists: async () => true,
}));

const { availableTargetTypes, resolveTarget, searchTargets } = await import('./index');
const { findWmsRecordsByCode } = await import('./wms');

const as = (orgRole: DomainContext['orgRole'], more: Partial<DomainContext> = {}) =>
  ({
    orgId: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    orgRole,
    actorKind: 'user',
    ...more,
  }) as DomainContext;

beforeEach(() => execute.mockClear());

it('answers a guest nothing, without asking the warehouse', async () => {
  for (const guest of [as('guest'), as('member', { assignments: [] })]) {
    expect(await searchTargets(guest, 'wms_order', 'SO')).toEqual([]);
    expect(await findWmsRecordsByCode(guest, 'wms_order', ['SO000001'])).toEqual(new Map());
    expect(await availableTargetTypes(guest)).toEqual(['core_customer']);
  }
  expect(execute).not.toHaveBeenCalled();
});

it.each(['viewer', 'member', 'admin', 'owner'] as const)('still answers a %s', async (role) => {
  expect(await searchTargets(as(role), 'wms_order', 'SO')).toHaveLength(1);
  expect((await findWmsRecordsByCode(as(role), 'wms_order', ['SO000001'])).size).toBe(1);
  expect(await availableTargetTypes(as(role))).toContain('wms_order');
});

it('still answers scheduled work and forms, and still reads a record that is linked already', async () => {
  expect(await searchTargets(as('guest', { actorKind: 'automation' }), 'wms_order', 'SO')).toHaveLength(1);
  expect(await resolveTarget(as('guest'), 'wms_order', '1')).toMatchObject({ title: 'SO000001 · Order' });
});
