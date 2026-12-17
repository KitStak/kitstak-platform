/**
 * Which Pulse client is a warehouse client (fix list F-29), on a throwaway organization with its own
 * tiny warehouse schema. Skipped when no database answers.
 *
 * A client linked to a shared customer is a warehouse client only when the org's warehouse has that
 * customer as a client (a WMS client's id is its shared customer id). A customer only Ledger or CRM
 * made is not one: its client cannot earn from a warehouse bill and gets no link to a WMS page.
 * When the warehouse cannot be read (WMS on but no warehouse yet, or a failed read), a claim on a
 * warehouse bill is refused, even when the request brings its own warehouse link. Only restoring a
 * bill job that has its link keeps the claim.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientSiblingLinks } from '@/features/clients/server/sibling-links';
import type { IntegrationAvailability } from '@/server/integrations';
import { createJobOperation } from '@/server/operations/jobs';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { WMS_BILL_NEEDS_WAREHOUSE_CLIENT } from './jobs';
import {
  addJobLink,
  createClient,
  createJob,
  deleteJob,
  getJob,
  listClients,
  restoreJob,
  updateJob,
} from './test-exports';

const ready = await databaseReady();

const WMS_ON: IntegrationAvailability = {
  crm: false,
  wms: true,
  projects: false,
  readOnly: { crm: false, wms: false, projects: false },
};

describe.skipIf(!ready)('a warehouse client', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let schema: string;
  let warehouseCustomer = '';
  let ledgerCustomer = '';
  let warehouseClient = '';
  let ledgerClient = '';
  const q = (text: string, values?: unknown[]) => org.query(text.replaceAll('$S', `"${schema}"`), values);

  beforeAll(async () => {
    org = await createTestOrg('pulse-wh-client');
    owner = await org.member('owner', 'Wanda Warehouse');
    schema = `wms_${org.orgId.replace(/-/g, '')}`;
    warehouseCustomer = randomUUID();
    ledgerCustomer = randomUUID();
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $3, 'DOCK', 'Dockside Goods'), ($2, $3, 'LEDG', 'Ledger Only Co')`,
      [warehouseCustomer, ledgerCustomer, org.orgId],
    );
    await q(`create schema $S`);
    await q(`create table $S.warehouses (id text primary key)`);
    await q(`create table $S.shipment_orders (id text primary key)`);
    await q(`create table $S.clients (id text primary key, name text)`);
    // Only the warehouse's own client is in its clients table; Ledger made the other customer.
    await q(`insert into $S.clients values ($1, 'Dockside Goods')`, [warehouseCustomer]);
    await org.query(
      `insert into core.wms_tenants (org_id, schema_name, status, created_at) values ($1, $2, 'active', now())`,
      [org.orgId, schema],
    );
    warehouseClient = (
      await createClient(owner, { name: 'Dockside Goods', coreCustomerId: warehouseCustomer })
    ).id;
    ledgerClient = (await createClient(owner, { name: 'Ledger Only Co', coreCustomerId: ledgerCustomer })).id;
  }, 60_000);
  afterAll(async () => {
    await org?.query(`drop schema if exists "${schema}" cascade`);
    await org?.destroy();
  });

  it('marks only a client the warehouse has in the client list', async () => {
    const listed = await listClients(owner, {});
    const flag = (id: string) => listed.find((client) => client.id === id)?.warehouseClient;
    expect(flag(warehouseClient)).toBe(true);
    expect(flag(ledgerClient)).toBe(false);
  });

  it('lets only a warehouse client earn from the warehouse bill', async () => {
    await expect(
      createJob(owner, {
        name: 'Ledger bill',
        clientId: ledgerClient,
        kind: 'ongoing',
        revenueSource: 'wms_bill',
      }),
    ).rejects.toMatchObject({ message: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
    const plain = await createJob(owner, { name: 'Ledger work', clientId: ledgerClient, kind: 'ongoing' });
    expect(plain.warehouseClient).toBe(false);
    expect((await getJob(owner, plain.id)).warehouseClient).toBe(false);

    const billed = await createJob(owner, {
      name: 'Dock bill',
      clientId: warehouseClient,
      kind: 'ongoing',
      revenueSource: 'wms_bill',
    });
    expect(billed.revenueSource).toBe('wms_bill');
    expect(billed.warehouseClient).toBe(true);
  });

  it('refuses a new bill claim when the org has WMS but no warehouse yet', async () => {
    const bare = await createTestOrg('pulse-wh-client-bare');
    try {
      const boss = await bare.member('owner', 'Bea Bare');
      const customer = randomUUID();
      await bare.query(
        `insert into core.customers (id, org_id, code, name) values ($1, $2, 'BARE', 'Bare Goods')`,
        [customer, bare.orgId],
      );
      const clientId = (await createClient(boss, { name: 'Bare Goods', coreCustomerId: customer })).id;
      await expect(
        createJob(boss, { name: 'Bare bill', clientId, kind: 'ongoing', revenueSource: 'wms_bill' }),
      ).rejects.toMatchObject({ message: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
      // The request cannot bring the warehouse link the claim would trust, directly or as an operation.
      const link = { targetType: 'wms_client' as const, targetId: customer, title: 'Bare Goods', url: null };
      await expect(
        createJob(boss, {
          name: 'Bare bill linked',
          clientId,
          kind: 'ongoing',
          revenueSource: 'wms_bill',
          links: [link],
        }),
      ).rejects.toMatchObject({ message: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
      await expect(
        createJobOperation.run(
          createJobOperation.schema.parse({
            name: 'Bare bill operation',
            clientId,
            kind: 'ongoing',
            revenueSource: 'wms_bill',
            links: [link],
          }),
          boss,
        ),
      ).rejects.toMatchObject({ message: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
      const made = await bare.query(`select 1 from pulse.jobs where org_id = $1 and name like 'Bare bill%'`, [
        bare.orgId,
      ]);
      expect(made).toHaveLength(0);
    } finally {
      await bare.destroy();
    }
  });

  it('refuses a bill claim when the warehouse clients cannot be read, and restores a linked bill job', async () => {
    const customer = randomUUID();
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $2, 'PIER', 'Pier Supply')`,
      [customer, org.orgId],
    );
    await q(`insert into $S.clients values ($1, 'Pier Supply')`, [customer]);
    const clientId = (await createClient(owner, { name: 'Pier Supply', coreCustomerId: customer })).id;
    const kept = await createJob(owner, {
      name: 'Pier bill',
      clientId,
      kind: 'ongoing',
      revenueSource: 'wms_bill',
    });
    await deleteJob(owner, kept.id);
    await q(`alter table $S.clients rename to clients_away`);
    try {
      // A new claim (another client the warehouse has) needs the warehouse's answer.
      await expect(
        createJob(owner, {
          name: 'Dock bill two',
          clientId: warehouseClient,
          kind: 'ongoing',
          revenueSource: 'wms_bill',
        }),
      ).rejects.toMatchObject({ message: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
      // Nor can a job earn from the bill by adding the link first and then switching.
      const plain = await createJob(owner, {
        name: 'Ledger switch',
        clientId: ledgerClient,
        kind: 'ongoing',
      });
      await expect(
        addJobLink(owner, plain.id, {
          targetType: 'wms_client',
          targetId: ledgerCustomer,
          title: 'Ledger Only Co',
          url: null,
        }),
      ).rejects.toMatchObject({ message: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
      await expect(updateJob(owner, plain.id, { revenueSource: 'wms_bill' })).rejects.toMatchObject({
        message: WMS_BILL_NEEDS_WAREHOUSE_CLIENT,
      });
      expect((await getJob(owner, plain.id)).revenueSource).not.toBe('wms_bill');
      // Restoring a bill job that has its own warehouse link keeps its claim while the warehouse is away.
      const back = await restoreJob(owner, kept.id);
      expect(back).toMatchObject({ revenueSource: 'wms_bill', deletedAt: null });
    } finally {
      await q(`alter table $S.clients_away rename to clients`);
    }
  });

  it('links to the WMS client page only for a client the warehouse has', async () => {
    const wmsLink = async (coreCustomerId: string) =>
      (await clientSiblingLinks(owner, { coreCustomerId, crmAccountItemId: null }, WMS_ON)).find(
        (link) => link.app === 'wms',
      );
    expect(await wmsLink(warehouseCustomer)).toMatchObject({ path: `/clients/${warehouseCustomer}` });
    expect(await wmsLink(ledgerCustomer)).toBeUndefined();
  });
});
