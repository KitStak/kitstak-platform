import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  hasVendorDirectory,
  enrollWarehouseVendor,
  renameWarehouseVendor,
  supplierName,
  archiveCustomer,
  archiveSampleCustomer,
  archiveSampleVendor,
  archiveWarehouseItem,
  createCustomer,
  createVendor,
  editCustomer,
  editVendor,
  restoreCustomer,
  saveWarehouseCustomer,
  saveWarehouseItem,
  setVendorAccountingRef,
  setVendorArchived,
} from './master-data';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const ready = await databaseReady(['core.customers', 'core.items', 'core.vendors', 'ledger.activity']);
describe.skipIf(!ready)('Core master write adapters', () => {
  let org: TestOrg;
  let foreign: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg('master');
    foreign = await createTestOrg('foreign');
  });
  afterAll(async () => {
    await org?.destroy();
    await foreign?.destroy();
  });
  const customer = { code: 'T10', name: 'Warehouse', phone: null, contactName: null, contactEmail: null };
  const extension = {
    ...customer,
    officialName: null,
    currency: 'USD',
    billingPlan: 'monthly',
    taxId: null,
    status: 'Active',
    settings: {},
    customFields: {},
  };
  it('keeps Ledger edits during a warehouse settings change and restores only the original identity and version', async () => {
    const { orgId } = org;
    await org.tx(async (client) => {
      const tx = drizzle(client);
      const id = randomUUID();
      expect(await saveWarehouseCustomer(tx, orgId, id, extension)).toBe(true);
      // A second UUID cannot take the same code. Both the incumbent and the
      // outer transaction must survive the uniqueness conflict.
      expect(await saveWarehouseCustomer(tx, orgId, randomUUID(), extension)).toBe(false);
      expect(await saveWarehouseCustomer(tx, foreign.orgId, id, extension)).toBe(false);
      expect(await saveWarehouseCustomer(tx, orgId, id, { ...extension, code: 'INTRUDER' })).toBe(false);
      await editCustomer(tx, orgId, id, null, { name: 'Ledger update', phone: '5550101' });
      expect(await saveWarehouseCustomer(tx, orgId, id, { ...extension, currency: 'CAD' }, extension)).toBe(
        true,
      );
      await archiveSampleCustomer(tx, orgId, id);
      const read = async () =>
        (
          await client.query(
            'select id,code,name,phone,currency,version,deleted_at from core.customers where org_id=$1 and id=$2',
            [orgId, id],
          )
        ).rows[0];
      expect(await read()).toMatchObject({
        name: 'Ledger update',
        phone: '5550101',
        currency: 'CAD',
        deleted_at: null,
      });
      const identity = { id, code: extension.code };
      expect(await archiveCustomer(tx, foreign.orgId, identity)).toBe(false);
      expect(await archiveCustomer(tx, orgId, { id, code: 'OTHER' })).toBe(false);
      expect(await archiveCustomer(tx, orgId, identity)).toBe(true);
      expect(await archiveCustomer(tx, orgId, identity)).toBe(false);
      const archived = await read();
      expect(archived.deleted_at).toBeTruthy();
      expect(await saveWarehouseCustomer(tx, orgId, id, extension)).toBe(false);
      expect(await restoreCustomer(tx, foreign.orgId, archived)).toBe(false);
      expect(await restoreCustomer(tx, orgId, { ...archived, version: archived.version - 1 })).toBe(false);
      expect(await restoreCustomer(tx, orgId, { ...archived, code: 'OTHER' })).toBe(false);
      expect(await restoreCustomer(tx, orgId, archived)).toBe(true);
      expect(await restoreCustomer(tx, orgId, archived)).toBe(false);
      expect(await read()).toMatchObject({
        id,
        code: 'T10',
        deleted_at: null,
        version: archived.version + 1,
      });
    });
  });
  it('retains the product link on customer archive and forbids rebinding to another customer or org', async () => {
    const { orgId } = org;
    await org.tx(async (client) => {
      const tx = drizzle(client);
      const first = await createCustomer(tx, orgId, null, { ...customer, code: 'FIRST' });
      const second = await createCustomer(tx, orgId, null, { ...customer, code: 'SECOND' });
      const item = {
        sku: 'P1',
        name: 'Pack',
        barcode: null,
        uom: 'Each',
        isKit: false,
        status: 'Active',
        category: null,
      };
      const id = await saveWarehouseItem(tx, orgId, first, null, item);
      expect(id).toBeTruthy();
      expect(await saveWarehouseItem(tx, orgId, second, id!, item)).toBeUndefined();
      expect(await archiveWarehouseItem(tx, foreign.orgId, first, id!)).toBe(false);
      expect(await archiveWarehouseItem(tx, orgId, first, id!)).toBe(true);
      expect(await saveWarehouseItem(tx, orgId, first, null, item)).toBe(id);
      expect(await archiveCustomer(tx, orgId, { id: first, code: 'FIRST' })).toBe(true);
      const linked = await client.query(
        'select customer_id, deleted_at from core.items where org_id=$1 and id=$2',
        [orgId, id],
      );
      expect(linked.rows).toEqual([{ customer_id: first, deleted_at: null }]);
    });
  });
  it('preserves Crew vendor kinds and rejects cross-org or unrelated sample changes', async () => {
    const { orgId } = org;
    await org.tx(async (client) => {
      const tx = drizzle(client);
      const { id } = await createVendor(tx, orgId, null, {
        name: 'Agency',
        kinds: ['temp_agency'],
        phone: null,
        email: null,
        notes: null,
        address: null,
      });
      await expect(editVendor(tx, foreign.orgId, id, null, { name: 'Wrong org' })).rejects.toThrow(
        'unavailable',
      );
      await expect(setVendorArchived(tx, foreign.orgId, id, null, true)).rejects.toThrow('unavailable');
      await archiveSampleVendor(tx, orgId, id);
      await setVendorAccountingRef(tx, orgId, id, 'V10');
      const updated = await editVendor(tx, orgId, id, null, { notes: 'Shared' });
      expect(updated).toMatchObject({
        name: 'Agency',
        kinds: ['temp_agency'],
        notes: 'Shared',
        externalRefs: { qbo_vendor_id: 'V10' },
        archivedAt: null,
        deletedAt: null,
      });
    });
  });

  it('enrolls warehouse suppliers exactly once, rejects name matches and reads shared edits within the org', async () => {
    const id = randomUUID();
    const { orgId } = org;
    await org.tx(async (client) => {
      const tx = drizzle(client);
      expect(await hasVendorDirectory(tx)).toBe(true);
      expect(await enrollWarehouseVendor(tx, orgId, id, 'Acorn')).toBe(true);
      expect(await enrollWarehouseVendor(tx, orgId, randomUUID(), ' ACORN ')).toBe(false);
      expect(await renameWarehouseVendor(tx, orgId, id, 'Acorn', 'Acorn Packaging')).toBe(true);
      await editVendor(tx, orgId, id, null, { name: 'Ledger renamed', kinds: ['supplier', 'temp_agency'] });
      const lookup = async (org: string) =>
        (
          await tx.execute(
            sql`select ${supplierName(org, sql`"vendors"."id"`, sql`'Private'`)} as name from (values(${id}::text)) vendors(id)`,
          )
        ).rows[0]!.name;
      expect(await lookup(orgId)).toBe('Ledger renamed');
      expect(await lookup(foreign.orgId)).toBe('Private');
      expect(await renameWarehouseVendor(tx, orgId, id, 'Ledger renamed', 'WMS-only')).toBe(false);
      expect(await lookup(orgId)).toBe('Ledger renamed');
    });
  });
});
