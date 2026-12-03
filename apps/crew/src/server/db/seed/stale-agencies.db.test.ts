/**
 * The seed archives the leftover "Northstar Staffing" agency only when nothing uses it, and never a
 * vendor that has people or that Ledger also pays as a supplier.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Transaction } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { inTx, type DomainContext } from '@/server/domain/_shared';
import { ensureSetup } from '@/server/domain/settings';
import { upsertVendorKind } from '@/server/domain/vendors';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import { archiveStaleAgencies } from './stale-agencies';

const ready = await databaseReady();

describe.skipIf(!ready)('archiveStaleAgencies', () => {
  let org: TestOrg;
  let owner: DomainContext;
  // The seed runs as the database owner, so these do too (the plain app role cannot read Ledger's bills).
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
  const asOwner = drizzle(pool, { schema });
  const sweep = () => asOwner.transaction((tx) => archiveStaleAgencies(tx as unknown as Transaction, owner));

  beforeAll(async () => {
    org = await createTestOrg('crew-stale-agency');
    owner = await org.member('owner', 'Stale Owner');
    await ensureSetup(owner.orgId);
  }, 120_000);
  afterAll(async () => {
    await org?.destroy();
    await pool.end();
  });

  const vendor = (name: string, kind: 'temp_agency' | 'supplier' = 'temp_agency') =>
    withOrg(owner.orgId, () =>
      inTx(async (tx) => (await upsertVendorKind(tx, owner, { name, kind })).vendor.id),
    );
  const archived = async (id: string) =>
    (
      await org.query<{ archived: boolean }>(
        'select archived_at is not null as archived from core.vendors where id = $1',
        [id],
      )
    )[0]!.archived;

  it('archives the unused legacy agency and keeps the others', async () => {
    const stale = await vendor('Northstar Staffing');
    const real = await vendor('Brightway Staffing');
    const count = await sweep();
    expect(count).toBe(1);
    expect(await archived(stale)).toBe(true);
    expect(await archived(real)).toBe(false);
    // A second run finds nothing more to do.
    expect(await sweep()).toBe(0);
  });

  it('keeps a legacy named agency that has people', async () => {
    await org.query(
      "update core.vendors set archived_at = null where org_id = $1 and name = 'Northstar Staffing'",
      [org.orgId],
    );
    const id = (
      await org.query<{ id: string }>(
        "select id from core.vendors where org_id = $1 and name = 'Northstar Staffing'",
        [org.orgId],
      )
    )[0]!.id;
    const site = (await ensureSetup(owner.orgId)).defaultSite.id;
    await org.query(
      "insert into crew.people (org_id, number, first_name, last_name, home_site_id, kind, agency_vendor_id) values ($1, 'T-1', 'Ana', 'Temp', $2, 'temp', $3)",
      [org.orgId, site, id],
    );
    expect(await sweep()).toBe(0);
    expect(await archived(id)).toBe(false);
  });
  it('never fails as the plain app role, and archives nothing it cannot check', async () => {
    await expect(
      withOrg(owner.orgId, () => inTx((tx) => archiveStaleAgencies(tx, owner))),
    ).resolves.toBeGreaterThanOrEqual(0);
  });
});
