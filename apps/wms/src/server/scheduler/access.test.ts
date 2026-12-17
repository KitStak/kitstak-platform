import { afterEach, expect, it, vi } from 'vitest';

const warehouses = ['locked', 'view', 'missing', 'broken', 'full'];

vi.mock('@/server/api/db', () => ({
  getPlatformDb: () => ({}),
  getTenantDbFor: (schema: string) => schema,
}));
vi.mock('@/server/db/restricted', () => ({ restrictedWarehouse: () => false }));
vi.mock('@/server/tenancy/migrations', () => ({ listTenantSchemas: () => warehouses }));
vi.mock('@/server/tenancy/registry', () => ({
  orgIdForDb: (schema: string) => (schema === 'missing' ? null : schema),
}));
vi.mock('@/server/auth/entitlements', () => ({
  entitlementsAllowAll: () => true,
  wmsAccessForOrg: async (_db: unknown, orgId: string) => {
    if (orgId === 'broken') throw new Error('connection failed');
    if (orgId === 'view') return 'read_only';
    return orgId;
  },
}));
vi.mock('./registry', () => ({ SCHEDULER_TASKS: [] }));
vi.mock('./runner', () => ({
  createSchedulerRunner: ({ listDbs }: { listDbs: () => Promise<unknown> }) => ({ tick: listDbs }),
}));

const { runSchedulerTick } = await import('./index');

afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.__kitstakScheduler = undefined;
  globalThis.__kitstakSchedulerTasks = undefined;
});

it('checks each warehouse on hosted Preview even with billing bypassed', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  expect(await runSchedulerTick()).toEqual([{ schema: 'full', db: 'full' }]);
});

it('retains the offline opt-in for a local fixture without a registered organization', async () => {
  vi.stubEnv('VERCEL_ENV', undefined);
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  expect(await runSchedulerTick()).toEqual(warehouses.map((schema) => ({ schema, db: schema })));
});
