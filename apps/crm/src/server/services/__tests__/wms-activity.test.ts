/**
 * Warehouse activity on deals and accounts (fix list F-65) against the dev Postgres. Each
 * throwaway org with a warehouse gets its own tiny WMS schema (`wms_<org hex>`, only the tables
 * and columns the reader needs, mirroring apps/wms/src/server/db/schema/{outbound,shipping}.ts),
 * so the test never reads or writes a real warehouse. Org A's warehouse also gets the WMS identity
 * tables (apps/wms/src/server/db/schema/identity.ts + wms.user_profiles) for the carrier cost
 * permission. Requires the @kitstak/db core migrations
 * (`core.customers`, `crm.customer_links`, `core.wms_tenants`); skipped when they are missing.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

async function coreTablesAvailable(): Promise<boolean> {
  if (!(await databaseAvailable())) return false;
  const pg = (await import('pg')).default;
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1_500,
  });
  try {
    await client.connect();
    const result = await client.query<{ ok: boolean }>(
      `select to_regclass('core.customers') is not null and to_regclass('crm.customer_links') is not null
              and to_regclass('core.wms_tenants') is not null as ok`,
    );
    return result.rows[0]?.ok === true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await coreTablesAvailable();

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const daysAgo = (days: number, hour = 15) => {
  const at = new Date(Date.now() - days * 86_400_000);
  at.setUTCHours(hour, 0, 0, 0);
  return at.toISOString();
};

describe.skipIf(!available)('wms-activity service (integration)', async () => {
  const { eq, inArray, sql } = await import('drizzle-orm');
  const { customerLinks, customers: coreCustomers } = await import('@kitstak/db/schema');
  const { db } = await import('@/server/db');
  const { items } = await import('@/server/db/schema');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem } = await import('../items');
  const { setCustomerLink } = await import('../wms-link');
  const { getItemWmsActivity, WMS_ACTIVITY_LIMIT } = await import('../wms-activity');
  const { NotFoundError } = await import('@/server/http/errors');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let orgA: TestOrg;
  let orgB: TestOrg;
  let orgC: TestOrg;
  const schemas: string[] = [];
  const customerIds: string[] = [];

  // Org A: a linked account with a won deal, an unlinked account, a deal without an account, a contact,
  // and a linked account on a closed workspace (the rep cannot read it) with a deal the rep can read.
  let accountA: string;
  let dealA: string;
  let hiddenDealA: string;
  let unlinkedAccountA: string;
  let orphanDealA: string;
  let contactA: string;
  let glowId: string;
  // Org B: its own linked account and warehouse.
  let accountB: string;
  let borgId: string;
  // Org C: a linked account but no warehouse.
  let accountC: string;

  async function seedCustomer(orgId: string, code: string, name: string) {
    const [row] = await db.insert(coreCustomers).values({ orgId, code, name, status: 'Active' }).returning();
    if (!row) throw new Error('customer insert failed');
    customerIds.push(row.id);
    return row.id;
  }

  async function boardItem(
    ctx: Awaited<ReturnType<typeof ctxFor>>,
    templateId: string,
    name: string,
    kind: 'open' | 'closed' = 'open',
  ) {
    const workspace = await createWorkspace(ctx, { name: `WMS ${templateId}`, color: 'blue', kind });
    const board = await createBoard(ctx, {
      workspaceId: workspace.id,
      name,
      templateId,
      privacy: 'main',
      withSampleData: false,
    });
    const payload = await getBoardPayload(ctx, board.id, { limit: 10 });
    const groupId = payload.groups[0]?.id;
    const add = async (itemName: string) => (await createItem(ctx, board.id, { name: itemName, groupId })).id;
    return add;
  }

  async function pointDealAt(dealId: string, accountId: string) {
    await db
      .update(items)
      .set({
        values: sql`${items.values} || ${JSON.stringify({ account: { itemIds: [accountId] } })}::jsonb`,
      })
      .where(eq(items.id, dealId));
  }

  /** The org's warehouse schema with just the columns the reader needs, registered as active. */
  async function createWarehouse(orgId: string): Promise<string> {
    const schema = `wms_${orgId.replace(/-/g, '')}`;
    schemas.push(schema);
    await db.execute(sql.raw(`create schema "${schema}"`));
    await db.execute(
      sql.raw(`create table "${schema}".shipment_orders (
        id text primary key, code text not null, client_id text not null, channel text, store_name text,
        store_order_number text, status text not null, carrier text, shipping_service text, tracking_number text,
        tracking_numbers jsonb, shipping_charges_billing_type text, created_at text not null, shipped_at text,
        delivered_at text, cancelled_at text, deleted_at text, version integer default 1)`),
    );
    await db.execute(
      sql.raw(`create table "${schema}".shipments (
        id text primary key, order_id text not null, client_id text not null, carrier_code text not null,
        service_name text not null, label_type text not null default 'Shipping Label',
        label_status text not null default 'Active', tracking_number text not null,
        package_seq integer not null default 1, rate double precision not null default 0,
        shipping_cost double precision not null default 0, other_cost double precision not null default 0,
        currency text not null default 'USD', label_created_at text not null, actual_shipment_at text,
        delivered_at text)`),
    );
    await db.execute(
      sql`insert into core.wms_tenants (org_id, schema_name, status) values (${orgId}, ${schema}, 'active')`,
    );
    return schema;
  }

  /** The WMS identity tables the carrier cost check reads (columns it needs only). */
  async function createWmsIdentity(schema: string) {
    for (const ddl of [
      `create table "${schema}".user_profiles (user_id uuid primary key, legacy_role text not null default 'viewer',
         all_clients boolean not null default true)`,
      `create table "${schema}".users (id text primary key, is_active boolean not null default true)`,
      `create table "${schema}".roles (id text primary key, key text not null, restrictions jsonb not null default '[]')`,
      `create table "${schema}".role_permissions (role_id text not null, permission text not null)`,
      `create table "${schema}".user_roles (user_id text not null, role_id text not null)`,
      `create table "${schema}".user_clients (user_id text not null, client_id text not null)`,
    ])
      await db.execute(sql.raw(ddl));
    await db.execute(
      sql.raw(`insert into "${schema}".roles (id, key, restrictions) values
      ('r-clerk', 'operator', '[]'),
      ('r-client', 'client', '["carrier_cost", "carrier_account_data", "rate_shopping_data"]'),
      ('r-billing', 'billing', '[]')`),
    );
    await db.execute(
      sql.raw(`insert into "${schema}".role_permissions (role_id, permission) values
      ('r-clerk', 'fulfillment.shipment_orders.view'),
      ('r-client', 'fulfillment.shipment_orders.view'),
      ('r-billing', 'settings.billing.view')`),
    );
  }

  /** A WMS person in org A's warehouse: profile, user row and roles. */
  async function wmsUser(
    schema: string,
    userId: string,
    o: { legacyRole?: string; roles?: string[]; allClients?: boolean; active?: boolean; clients?: string[] },
  ) {
    const s = sql.identifier(schema);
    await db.execute(sql`insert into ${s}.user_profiles (user_id, legacy_role, all_clients)
      values (${userId}, ${o.legacyRole ?? 'operator'}, ${o.allClients ?? true})`);
    await db.execute(sql`insert into ${s}.users (id, is_active) values (${userId}, ${o.active ?? true})`);
    for (const role of o.roles ?? [])
      await db.execute(sql`insert into ${s}.user_roles (user_id, role_id) values (${userId}, ${role})`);
    for (const client of o.clients ?? [])
      await db.execute(sql`insert into ${s}.user_clients (user_id, client_id) values (${userId}, ${client})`);
  }

  interface OrderSeed {
    readonly id: string;
    readonly code: string;
    readonly clientId: string;
    readonly status: string;
    readonly createdAt: string;
    readonly shippedAt?: string;
    readonly channel?: string;
    readonly storeOrderNumber?: string;
    readonly carrier?: string;
    readonly service?: string;
    readonly trackingNumber?: string;
    readonly billing?: string;
    readonly deletedAt?: string;
  }

  async function addOrder(schema: string, o: OrderSeed) {
    await db.execute(sql`insert into ${sql.identifier(schema)}.shipment_orders
      (id, code, client_id, channel, store_name, store_order_number, status, carrier, shipping_service, tracking_number,
       shipping_charges_billing_type, created_at, shipped_at, deleted_at)
      values (${o.id}, ${o.code}, ${o.clientId}, ${o.channel ?? 'Manual'}, ${o.channel === 'Shopify' ? 'glow-co' : null},
              ${o.storeOrderNumber ?? null}, ${o.status}, ${o.carrier ?? null}, ${o.service ?? null}, ${o.trackingNumber ?? null},
              ${o.billing ?? null}, ${o.createdAt}, ${o.shippedAt ?? null}, ${o.deletedAt ?? null})`);
  }

  async function addLabel(
    schema: string,
    l: {
      id: string;
      orderId: string;
      clientId: string;
      tracking: string;
      /** Carrier rate (`rate`): the label cost. */
      rate: number;
      /** The client's marked up price: never the label cost. */
      shippingCost?: number;
      otherCost?: number;
      at: string;
      status?: string;
      type?: string;
      carrier?: string;
    },
  ) {
    await db.execute(sql`insert into ${sql.identifier(schema)}.shipments
      (id, order_id, client_id, carrier_code, service_name, label_type, label_status, tracking_number, rate, shipping_cost,
       other_cost, label_created_at, actual_shipment_at)
      values (${l.id}, ${l.orderId}, ${l.clientId}, ${l.carrier ?? 'USPS'}, 'USPS Ground Advantage',
              ${l.type ?? 'Shipping Label'}, ${l.status ?? 'Active'}, ${l.tracking}, ${l.rate}, ${l.shippingCost ?? l.rate},
              ${l.otherCost ?? 0}, ${l.at}, ${l.at})`);
  }

  beforeAll(async () => {
    fixture = await createTestOrgs([
      {
        key: 'a',
        users: {
          owner: 'owner',
          rep: 'member',
          clerk: 'member',
          portal: 'member',
          whadmin: 'member',
          scoped: 'member',
          preseed: 'member',
          gone: 'member',
        },
      },
      { key: 'b', users: { owner: 'owner' } },
      { key: 'c', users: { owner: 'owner' } },
    ]);
    orgA = fixture.orgs.a as TestOrg;
    orgB = fixture.orgs.b as TestOrg;
    orgC = fixture.orgs.c as TestOrg;

    const ownerA = await ctxFor(orgA, 'owner');
    const addAccountA = await boardItem(ownerA, 'crm-accounts', 'Accounts');
    accountA = await addAccountA('Glow Co.');
    unlinkedAccountA = await addAccountA('Not linked Inc.');
    const addDealA = await boardItem(ownerA, 'crm-deals', 'Deals');
    dealA = await addDealA('Glow Co. fulfillment');
    orphanDealA = await addDealA('No account yet');
    await pointDealAt(dealA, accountA);
    contactA = await (await boardItem(ownerA, 'crm-contacts', 'Contacts'))('Jane Glow');
    glowId = await seedCustomer(orgA.orgId, 'GLOW', 'Glow Co. LLC');
    await setCustomerLink(ownerA, accountA, { coreCustomerId: glowId });
    // An account on a closed workspace the rep is not a member of, and a deal (readable) pointing at it.
    const hiddenAccountA = await (
      await boardItem(ownerA, 'crm-accounts', 'Key accounts', 'closed')
    )('Hidden Co.');
    const hideId = await seedCustomer(orgA.orgId, 'HIDE', 'Hidden Co. LLC');
    await setCustomerLink(ownerA, hiddenAccountA, { coreCustomerId: hideId });
    hiddenDealA = await addDealA('Hidden Co. fulfillment');
    await pointDealAt(hiddenDealA, hiddenAccountA);

    const ownerB = await ctxFor(orgB, 'owner');
    accountB = await (await boardItem(ownerB, 'crm-accounts', 'Accounts'))('Borg Ltd');
    borgId = await seedCustomer(orgB.orgId, 'BORG', 'Borg Ltd');
    await setCustomerLink(ownerB, accountB, { coreCustomerId: borgId });

    const ownerC = await ctxFor(orgC, 'owner');
    accountC = await (await boardItem(ownerC, 'crm-accounts', 'Accounts'))('No warehouse Co');
    await setCustomerLink(ownerC, accountC, {
      coreCustomerId: await seedCustomer(orgC.orgId, 'NOWH', 'No warehouse Co'),
    });

    const schemaA = await createWarehouse(orgA.orgId);
    await createWmsIdentity(schemaA);
    const userA = (key: string) => orgA.users[key]?.id as string;
    // May see carrier cost: an operator role with the shipment orders view; a WMS legacy admin.
    await wmsUser(schemaA, userA('clerk'), { roles: ['r-clerk'] });
    await wmsUser(schemaA, userA('whadmin'), { legacyRole: 'admin' });
    // May not: also holds the Client role (carrier_cost restriction); scoped to other clients;
    // a profile with no role rows yet (pre-seed fallback); an inactive WMS user.
    await wmsUser(schemaA, userA('portal'), { roles: ['r-clerk', 'r-client'] });
    await wmsUser(schemaA, userA('scoped'), {
      roles: ['r-clerk'],
      allClients: false,
      clients: ['some-other-client'],
    });
    await wmsUser(schemaA, userA('preseed'), { legacyRole: 'manager' });
    await wmsUser(schemaA, userA('gone'), { roles: ['r-clerk'], active: false });

    // The shipped order (billing blank: the warehouse pays): one active shipping label, carrier rate
    // $11.25 (the client pays $13.70 after markup, plus $2 other cost), a voided relabel and an
    // active return label that never count.
    await addOrder(schemaA, {
      id: 'so-6',
      code: 'SO000006',
      clientId: glowId,
      status: 'Shipped',
      createdAt: daysAgo(3, 14),
      shippedAt: daysAgo(2, 16),
      channel: 'Shopify',
      storeOrderNumber: '#1006',
      carrier: 'USPS',
      service: 'Ground Advantage',
      trackingNumber: '9400111899223344556677',
    });
    await addLabel(schemaA, {
      id: 'lbl-6',
      orderId: 'so-6',
      clientId: glowId,
      tracking: '9400111899223344556677',
      rate: 11.25,
      shippingCost: 13.7,
      otherCost: 2,
      at: daysAgo(2, 16),
    });
    await addLabel(schemaA, {
      id: 'lbl-6v',
      orderId: 'so-6',
      clientId: glowId,
      tracking: '9400000000000000000000',
      rate: 9.99,
      shippingCost: 12.1,
      at: daysAgo(2, 15),
      status: 'Voided',
    });
    await addLabel(schemaA, {
      id: 'lbl-6r',
      orderId: 'so-6',
      clientId: glowId,
      tracking: '9400999999999999999999',
      rate: 7,
      at: daysAgo(2, 17),
      type: 'Return Label',
    });
    // Shipping billed to the recipient: shown with its tracking, never a label cost.
    await addOrder(schemaA, {
      id: 'so-9',
      code: 'SO000009',
      clientId: glowId,
      status: 'Shipped',
      createdAt: daysAgo(5, 10),
      shippedAt: daysAgo(4, 10),
      billing: 'Recipient',
    });
    await addLabel(schemaA, {
      id: 'lbl-9',
      orderId: 'so-9',
      clientId: glowId,
      tracking: '1Z9',
      rate: 20,
      at: daysAgo(4, 10),
    });
    // Prepaid: the warehouse pays.
    await addOrder(schemaA, {
      id: 'so-10',
      code: 'SO000010',
      clientId: glowId,
      status: 'Shipped',
      createdAt: daysAgo(6, 10),
      shippedAt: daysAgo(5, 9),
      billing: 'Prepaid',
    });
    await addLabel(schemaA, {
      id: 'lbl-10',
      orderId: 'so-10',
      clientId: glowId,
      tracking: '1Z10',
      rate: 4.1,
      at: daysAgo(5, 9),
    });
    // The hidden account's order.
    await addOrder(schemaA, {
      id: 'so-h',
      code: 'SO000050',
      clientId: hideId,
      status: 'Open',
      createdAt: daysAgo(1),
    });
    // An imported Shopify order not shipped yet.
    await addOrder(schemaA, {
      id: 'so-7',
      code: 'SO000007',
      clientId: glowId,
      status: 'Open',
      createdAt: daysAgo(1),
      channel: 'Shopify',
      storeOrderNumber: '#1007',
    });
    // Out of the window, deleted, and another client: never shown.
    await addOrder(schemaA, {
      id: 'so-1',
      code: 'SO000001',
      clientId: glowId,
      status: 'Delivered',
      createdAt: daysAgo(90),
    });
    await addOrder(schemaA, {
      id: 'so-8',
      code: 'SO000008',
      clientId: glowId,
      status: 'Open',
      createdAt: daysAgo(1),
      deletedAt: daysAgo(1),
    });
    await addOrder(schemaA, {
      id: 'so-x',
      code: 'SO000099',
      clientId: 'some-other-client',
      status: 'Open',
      createdAt: daysAgo(1),
    });
    // A row carrying org B's client id inside org A's warehouse: org B must never see it.
    await addOrder(schemaA, {
      id: 'so-leak',
      code: 'SO000098',
      clientId: borgId,
      status: 'Open',
      createdAt: daysAgo(1),
    });

    const schemaB = await createWarehouse(orgB.orgId);
    await addOrder(schemaB, {
      id: 'so-b1',
      code: 'SO000001',
      clientId: borgId,
      status: 'Open',
      createdAt: daysAgo(1),
    });
  }, 60_000);

  afterAll(async () => {
    for (const schema of schemas)
      await db.execute(sql.raw(`drop schema if exists "${schema}" cascade`)).catch(() => undefined);
    if (customerIds.length) await db.delete(coreCustomers).where(inArray(coreCustomers.id, customerIds));
    // Deleting the orgs cascades core.wms_tenants.
    await fixture?.cleanup();
  });

  const CODES = ['SO000007', 'SO000006', 'SO000009', 'SO000010'];

  /** No `labelCost` key anywhere in the answer, and no carrier rate or marked up price in it. */
  function expectNoCost(dto: Awaited<ReturnType<typeof getItemWmsActivity>>) {
    for (const order of dto.orders) {
      expect('labelCost' in order).toBe(false);
      for (const shipment of order.shipments) expect('labelCost' in shipment).toBe(false);
    }
    const json = JSON.stringify(dto);
    for (const amount of ['11.25', '13.7', '4.1', '"cost"']) expect(json).not.toContain(amount);
  }

  it('shows the linked client’s recent orders on the deal, newest first, with tracking', async () => {
    const rep = await ctxFor(orgA, 'rep');
    const dto = await getItemWmsActivity(rep, dealA);
    expect(dto.available).toBe(true);
    expect(dto.reason).toBeNull();
    expect(dto.client).toMatchObject({ id: glowId, code: 'GLOW', name: 'Glow Co. LLC' });
    expect(dto.orders.map((order) => order.code)).toEqual(CODES);
    expect(dto.truncated).toBe(false);
    expect(dto.limit).toBe(WMS_ACTIVITY_LIMIT);

    const shipped = dto.orders[1];
    expect(shipped).toMatchObject({
      status: 'Shipped',
      channel: 'Shopify',
      storeOrderNumber: '#1006',
      carrier: 'USPS',
      service: 'Ground Advantage',
      currency: 'USD',
    });
    expect(shipped?.url).toMatch(/\/orders\/so-6$/);
    expect(shipped?.at).toBe(shipped?.shippedAt);
    // The voided relabel and the return label are left out: one package, one tracking number.
    expect(shipped?.shipments).toHaveLength(1);
    expect(shipped?.tracking).toEqual([
      {
        number: '9400111899223344556677',
        url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223344556677',
      },
    ]);

    const open = dto.orders[0];
    expect(open).toMatchObject({
      status: 'Open',
      storeOrderNumber: '#1007',
      shippedAt: null,
      tracking: [],
    });
  });

  it('only marks the current shipment revision on the linked account', async () => {
    const owner = await ctxFor(orgA, 'owner');
    vi.stubEnv('KITSTAK_CRM_EVENTS_PREVIEW_ORG', orgA.orgId);
    try {
      await db.execute(sql`insert into crm.workflow_activity(org_id,kind,entity_id,customer_id,version,event_id,occurred_at)
      values(${orgA.orgId},'shipment.confirmed.v1','so-6',${glowId},1,gen_random_uuid(),now())`);
      const read = async () =>
        (await getItemWmsActivity(owner, accountA)).orders.find((o) => o.code === 'SO000006');
      expect((await read())?.confirmedAt).toBeTruthy();
      await db.execute(sql`update crm.workflow_activity set version=2 where org_id=${orgA.orgId}`);
      expect((await read())?.confirmedAt).toBeUndefined();
    } finally {
      vi.stubEnv('KITSTAK_CRM_EVENTS_PREVIEW_ORG', undefined);
    }
  });

  it('shows the same orders on the account itself', async () => {
    const owner = await ctxFor(orgA, 'owner');
    const dto = await getItemWmsActivity(owner, accountA);
    expect(dto.available).toBe(true);
    expect(dto.orders.map((order) => order.code)).toEqual(CODES);
  });

  it('sends label cost, the carrier rate the warehouse paid, to a user the WMS shows carrier cost to', async () => {
    for (const key of ['clerk', 'whadmin']) {
      for (const itemId of [dealA, accountA]) {
        const dto = await getItemWmsActivity(await ctxFor(orgA, key), itemId);
        expect(dto.orders.map((order) => order.code)).toEqual(CODES);
        const [open, shipped, recipient, prepaid] = dto.orders;
        // No label yet: null, not absent.
        expect(open).toHaveProperty('labelCost', null);
        // Carrier rate of the one active shipping label; never shipping_cost (13.70) or other_cost,
        // never the voided relabel (9.99) or the return label (7).
        expect(shipped?.labelCost).toBe(11.25);
        expect(shipped?.shipments.map((s) => [s.id, s.labelCost])).toEqual([['lbl-6', 11.25]]);
        // Billed to the recipient: the package shows, its cost is not ours.
        expect(recipient?.labelCost).toBeNull();
        expect(recipient?.shipments.map((s) => [s.id, s.labelCost])).toEqual([['lbl-9', null]]);
        expect(recipient?.tracking.map((t) => t.number)).toEqual(['1Z9']);
        expect(prepaid?.labelCost).toBe(4.1);
      }
    }
  });

  it('leaves label cost out of the answer for users the WMS hides carrier cost from', async () => {
    // CRM-only users (a member and the org owner), a Client role restriction, a client scope
    // without this client, a profile with no roles yet, an inactive WMS user.
    for (const key of ['rep', 'owner', 'portal', 'scoped', 'preseed', 'gone']) {
      const dto = await getItemWmsActivity(await ctxFor(orgA, key), dealA);
      expect(dto.orders.map((order) => order.code)).toEqual(CODES);
      expectNoCost(dto);
    }
  });

  it('shows a deal no warehouse activity when the caller cannot read its account', async () => {
    const rep = await ctxFor(orgA, 'rep');
    expect(await getItemWmsActivity(rep, hiddenDealA)).toEqual({
      available: false,
      reason: 'not_linked',
      client: null,
      orders: [],
      days: 30,
      limit: WMS_ACTIVITY_LIMIT,
      truncated: false,
    });
    // Someone who can read the account sees its orders on the deal.
    const owner = await ctxFor(orgA, 'owner');
    const dto = await getItemWmsActivity(owner, hiddenDealA);
    expect(dto.available).toBe(true);
    expect(dto.orders.map((order) => order.code)).toEqual(['SO000050']);
  });

  it('answers empty, without an error, when the record is not linked', async () => {
    const rep = await ctxFor(orgA, 'rep');
    for (const itemId of [unlinkedAccountA, orphanDealA]) {
      const dto = await getItemWmsActivity(rep, itemId);
      expect(dto).toMatchObject({ available: false, reason: 'not_linked', client: null, orders: [] });
    }
  });

  it('answers empty for records that are not deals or accounts', async () => {
    const rep = await ctxFor(orgA, 'rep');
    expect(await getItemWmsActivity(rep, contactA)).toMatchObject({
      available: false,
      reason: 'not_applicable',
      orders: [],
    });
  });

  it('answers empty when the org has no warehouse', async () => {
    const owner = await ctxFor(orgC, 'owner');
    const dto = await getItemWmsActivity(owner, accountC);
    expect(dto).toMatchObject({ available: false, reason: 'not_installed', orders: [] });
    expect(dto.client?.code).toBe('NOWH');
  });

  it('answers empty when the org is not licensed for the WMS', async () => {
    const previous = process.env.ENTITLEMENTS_DEV_ALLOW_ALL;
    process.env.ENTITLEMENTS_DEV_ALLOW_ALL = '0';
    try {
      const owner = await ctxFor(orgA, 'owner');
      expect(await getItemWmsActivity(owner, dealA)).toMatchObject({
        available: false,
        reason: 'not_licensed',
        orders: [],
      });
    } finally {
      if (previous === undefined) delete process.env.ENTITLEMENTS_DEV_ALLOW_ALL;
      else process.env.ENTITLEMENTS_DEV_ALLOW_ALL = previous;
    }
  });

  it('never shows another org’s data', async () => {
    // Org B reads its own warehouse only, even though org A's warehouse holds a row with B's client id.
    const ownerB = await ctxFor(orgB, 'owner');
    const dtoB = await getItemWmsActivity(ownerB, accountB);
    expect(dtoB.orders.map((order) => order.id)).toEqual(['so-b1']);
    // Org B's warehouse has no WMS identity tables: no cost, no error.
    expectNoCost(dtoB);

    // Org B cannot read org A's records at all.
    await expect(getItemWmsActivity(ownerB, dealA)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getItemWmsActivity(ownerB, accountA)).rejects.toBeInstanceOf(NotFoundError);

    // The composite customer FK rejects foreign links before the reader can see one.
    await expect(
      db
        .insert(customerLinks)
        .values({ coreCustomerId: borgId, orgId: orgA.orgId, boardId: orgA.orgId, itemId: unlinkedAccountA }),
    ).rejects.toMatchObject({ cause: { code: '23503' } });
    const rep = await ctxFor(orgA, 'rep');
    expect(await getItemWmsActivity(rep, unlinkedAccountA)).toMatchObject({
      available: false,
      reason: 'not_linked',
      orders: [],
    });

    // A deal pointing at an account of another org reads as not linked.
    await pointDealAt(orphanDealA, accountB);
    expect(await getItemWmsActivity(rep, orphanDealA)).toMatchObject({
      available: false,
      reason: 'not_linked',
      orders: [],
    });
  });
});
