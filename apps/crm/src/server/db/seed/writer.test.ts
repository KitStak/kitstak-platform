/**
 * Seed WMS link step (fix list F-160) against the dev Postgres. The step links only customers of
 * the org being seeded, so a database where the WMS seed already ran for another org seeds again
 * without an error. Needs the @kitstak/db core migrations. Without them or a database it is skipped
 * locally, and fails in CI or with `REQUIRE_DB=1`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, databaseAvailable, type TestOrg } from '@/server/services/__tests__/db-fixture';
import type { SeedItem } from './crm-data';

async function coreTablesAvailable(): Promise<boolean> {
  if (!(await databaseAvailable())) return false;
  // Never skipped there: a missing core table fails the tests below.
  if (process.env.CI === 'true' || process.env.REQUIRE_DB === '1') return true;
  const pg = (await import('pg')).default;
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1_500,
  });
  try {
    await client.connect();
    const result = await client.query<{ ok: boolean }>(
      "select to_regclass('core.customers') is not null and to_regclass('crm.customer_links') is not null as ok",
    );
    return result.rows[0]?.ok === true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await coreTablesAvailable();

// Real database round-trips can exceed the 5s default on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

describe.skipIf(!available)('seed writeWmsLinks (integration)', async () => {
  const { eq } = await import('drizzle-orm');
  const { customerLinks, customers: coreCustomers } = await import('@kitstak/db/schema');
  const { db } = await import('@/server/db');
  const { writeWmsLinks } = await import('./writer');

  /** The codes the WMS seed mirrors into `core.customers` and the CRM seed pairs with accounts. */
  const WMS_CODES = ['APX', 'HRB', 'SMT'] as const;

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let warehouse: TestOrg;
  let demo: TestOrg;
  const boardId = randomUUID();

  const account = (name: string): SeedItem => ({
    id: randomUUID(),
    board: 'crm-accounts',
    group: 'customers',
    name,
    values: {},
    createdAt: new Date(),
    createdBy: demo.users.owner?.id ?? '',
    history: [],
  });

  const linksOf = (orgId: string) => db.select().from(customerLinks).where(eq(customerLinks.orgId, orgId));

  beforeAll(async () => {
    fixture = await createTestOrgs([
      { key: 'warehouse', users: { owner: 'owner' } },
      { key: 'demo', users: { owner: 'owner' } },
    ]);
    warehouse = fixture.orgs.warehouse as TestOrg;
    demo = fixture.orgs.demo as TestOrg;
    // What the WMS seed leaves behind: the paired clients, in the warehouse org.
    await db
      .insert(coreCustomers)
      .values(WMS_CODES.map((code) => ({ orgId: warehouse.orgId, code, name: `${code} warehouse client` })));
  });

  afterAll(async () => {
    // Deleting the orgs removes their customers and, with them, the crm.customer_links rows.
    await fixture?.cleanup();
  });

  it('writes no link, and does not fail, when the paired customers belong to another org', async () => {
    const accounts = [account('Apex Freight'), account('Harbor Logistics'), account('Summit Supply')];
    await expect(writeWmsLinks(db, demo.orgId, boardId, accounts)).resolves.toBe(0);
    expect(await linksOf(demo.orgId)).toEqual([]);
    expect(await linksOf(warehouse.orgId)).toEqual([]);
  });

  it("links the seeded org's own customer, never the same code of another org", async () => {
    const [own] = await db
      .insert(coreCustomers)
      .values({ orgId: demo.orgId, code: 'APX', name: 'Apex Threads Co.' })
      .returning();
    const apex = account('Apex Freight');
    await expect(writeWmsLinks(db, demo.orgId, boardId, [account('Harbor Logistics'), apex])).resolves.toBe(
      1,
    );
    expect(await linksOf(demo.orgId)).toEqual([
      { coreCustomerId: own?.id, orgId: demo.orgId, boardId, itemId: apex.id },
    ]);
    expect(await linksOf(warehouse.orgId)).toEqual([]);
  });
});
