/**
 * Which Pulse client is a warehouse client (fix list F-29), on a throwaway organization with its own
 * tiny warehouse schema. Skipped when no database answers.
 *
 * A client linked to a shared customer is a warehouse client only when the org's warehouse has that
 * customer as a client (a WMS client's id is its shared customer id). A customer only Ledger or CRM
 * made is not one: its client cannot earn from a warehouse bill and gets no link to a WMS page.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientSiblingLinks } from '@/features/clients/server/sibling-links';
import type { IntegrationAvailability } from '@/server/integrations';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { WMS_BILL_NEEDS_WAREHOUSE_CLIENT } from './jobs';
import { createClient, createJob, getJob, listClients } from './test-exports';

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

  it('links to the WMS client page only for a client the warehouse has', async () => {
    const wmsLink = async (coreCustomerId: string) =>
      (await clientSiblingLinks(owner, { coreCustomerId, crmAccountItemId: null }, WMS_ON)).find(
        (link) => link.app === 'wms',
      );
    expect(await wmsLink(warehouseCustomer)).toMatchObject({ path: `/clients/${warehouseCustomer}` });
    expect(await wmsLink(ledgerCustomer)).toBeUndefined();
  });
});
