import { expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const missing = vi.hoisted(() => new Set<string>());
vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({
  db: {
    execute: async (query: SQL) => {
      const table = new PgDialect().sqlToQuery(query).params[0] as string;
      return { rows: [{ exists: !missing.has(table) }] };
    },
  },
}));
vi.mock('@kitstak/db/wms-tenants', () => ({
  findWmsTenantSchema: async () => 'wms',
  isWmsSchemaName: (name: string) => name === 'wms',
}));
vi.mock('@/server/entitlements', () => ({ orgSiblingLevel: async () => 'full' }));

it.each([
  ['crm.columns', false, true],
  ['"wms"."warehouses"', true, false],
] as const)('Projects hides just the incomplete provider when missing %s', async (table, crm, wms) => {
  vi.resetModules();
  missing.clear();
  missing.add(table);
  const { integrationAvailability } = await import('./detect');
  const ctx = { orgId: '11111111-1111-4111-8111-111111111111' } as Parameters<
    typeof integrationAvailability
  >[0];
  for (const use of ['read', 'write'] as const) {
    expect(await integrationAvailability(ctx, use)).toMatchObject({ crm, wms });
  }
});
