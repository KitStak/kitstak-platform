/**
 * DYN-19 for the WMS: every page with a value in its address. The order page reads the order on the
 * server. The two algorithm pages read theirs too, only for a person who may see it. All others hand the
 * browser the id, and the screen then reads the record from `/api`. So each row of the table has both
 * halves: what the page asks for, and the routes its screen reads with the right each one needs. The page,
 * the routes, the rights and the reads are the real ones, on an in-memory database. Only the session is
 * stubbed. The person without the right holds every other right there is.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { NAMES as WMS_NAMES } from '@kitstak/permissions/apps/wms';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lookupBySlug } from '@/lib/grid-defs/admin/lookups';
import * as schema from '@/server/db/schema';
import { createOrder } from '@/server/domain/orders';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

const request = vi.hoisted(() => ({ user: null as unknown, db: null as unknown }));
vi.mock('@/server/auth/session', async (original) => ({
  ...(await original<typeof import('@/server/auth/session')>()),
  getSessionUser: async () => request.user,
  getRequestSession: async () => ({ ok: true, user: request.user }),
}));
vi.mock('@/server/api/db', async (original) => ({
  ...(await original<typeof import('@/server/api/db')>()),
  getAppDb: async () => request.db,
  getPlatformDb: async () => request.db,
  getTenantDbFor: async () => request.db,
}));
// The log of refusals in Core needs the organization of the session, which is made up here.
vi.mock('@kitstak/db/forbidden', () => ({ auditForbidden: async () => undefined }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));

const APP = join(__dirname, '../../../src/app');

const SECRET = {
  algorithm: 'Quiet allocation plan',
  putaway: 'Quiet putaway plan',
  rule: 'Harbor rule',
  workflow: 'Tell Olive about Halvorsen',
  contract: 'Halvorsen storage contract',
  bill: 'BILL-HALVORSEN-7',
  fee: 'Halvorsen pallet fee',
  client: 'Halvorsen Holdings',
  count: 'Recount the Halvorsen cage',
  uploader: 'Olive Halvorsen',
  carrier: 'Halvorsen parcel account',
  store: 'Halvorsen web store',
  job: 'JOB-HALVORSEN-7',
  location: 'CAGE-HALVORSEN-7',
  customer: 'Ines Halvorsen',
  returned: 'Ines Halvorsen Returns',
  product: 'Halvorsen lamp',
  vendor: 'Halvorsen Lighting Supply',
  lookup: 'Halvorsen rush order',
  printout: 'Halvorsen packing slip',
  screen: 'Halvorsen dock screen',
  plan: 'Load the Halvorsen truck last',
  kit: 'Pack the Halvorsen lamp in foam',
} as const;

interface Read {
  /** The folder of the route under `/api`, with `[id]` for the record. */
  readonly route: string;
  /** The rights that open it, one is enough. */
  readonly rights: readonly string[];
  /** Values of the record it answers with, so the check cannot pass on an empty answer. */
  readonly sends: readonly string[];
  readonly query?: (id: string) => Readonly<Record<string, string>>;
  /** The value of the route's own parameter, when it is not the one in the address of the page. */
  readonly params?: (id: string) => Readonly<Record<string, string>>;
  /**
   * What an address that does not exist is answered with, when it is not 404. A filter on a list finds
   * nothing (`empty`), and a name that is not on the fixed list in the code is refused (`invalid`).
   */
  readonly missing?: 'empty' | 'invalid';
  /** The address is a name from a fixed list in the code, no record, so anyone may hear it is not one. */
  readonly fixedList?: true;
}
interface RecordPage {
  /** The name of the record in the address, and the other values the address has. */
  readonly param: string;
  readonly also?: Readonly<Record<string, string>>;
  readonly id: () => string;
  /** The rights the page itself asks for, one is enough. Without them it sends the person away. */
  readonly gate?: readonly string[];
  /** Values the page itself reads and sends to a person with the right. */
  readonly pageSends?: { readonly rights: readonly string[]; readonly values: readonly string[] };
  /** The page answers an address that does not exist with 404, before the screen asks. */
  readonly pageMissing?: true;
  /** Why the id is not in what the page sends. */
  readonly noId?: string;
  readonly reads: readonly Read[];
}

const made: Record<string, string> = {};
const VIEW_ALGORITHM = ['automation.algorithms.view'];
const VIEW_BILL = ['settings.billing_report.view', 'settings.billing.view'];
const VIEW_LOCATION = ['settings.locations.view', 'inventory.inventory_by_location.view'];
const VIEW_COUNT = [
  'inventory.count_plans.view',
  'inventory.count_location_details.view',
  'inventory.count_sku_details.view',
];
const SETUP = ['create_setup', 'edit_setup', 'delete_setup'].map((key) => `integrations.integrations.${key}`);

const algorithm = (id: () => string, name: string): RecordPage => ({
  param: 'id',
  id,
  pageSends: { rights: VIEW_ALGORITHM, values: [name] },
  reads: [{ route: 'algorithms/[id]', rights: VIEW_ALGORITHM, sends: [name] }],
});

const RECORD_PAGES: Readonly<Record<string, RecordPage>> = {
  'automation/algorithms/allocation/[id]': algorithm(() => made.allocation!, SECRET.algorithm),
  'automation/algorithms/putaway/[id]': algorithm(() => made.putaway!, SECRET.putaway),
  'automation/workflows/[id]': {
    param: 'id',
    id: () => made.workflow!,
    reads: [
      { route: 'workflows/[id]', rights: ['automation.workflows.view'], sends: [SECRET.workflow] },
      { route: 'workflows/[id]/runs', rights: ['automation.workflows.view'], sends: [] },
    ],
  },
  'billing/[id]': {
    param: 'id',
    id: () => made.contract!,
    gate: ['settings.billing.view'],
    reads: [{ route: 'billing/[id]', rights: ['settings.billing.view'], sends: [SECRET.contract] }],
  },
  'billing/reports/[id]': {
    param: 'id',
    id: () => made.bill!,
    gate: VIEW_BILL,
    reads: [
      { route: 'billing-reports/[id]', rights: VIEW_BILL, sends: [SECRET.bill] },
      { route: 'billing-reports/[id]/lines', rights: VIEW_BILL, sends: [SECRET.fee] },
    ],
  },
  'clients/[id]': {
    param: 'id',
    id: () => made.client!,
    gate: ['settings.clients.view'],
    reads: [{ route: 'clients/[id]', rights: ['settings.clients.view'], sends: [SECRET.client] }],
  },
  'counts/[id]': {
    param: 'id',
    id: () => made.count!,
    reads: [
      { route: 'counts/[id]', rights: VIEW_COUNT, sends: [SECRET.count] },
      { route: 'counts/[id]/sheet', rights: VIEW_COUNT, sends: [] },
    ],
  },
  'imports/[key]': {
    param: 'key',
    id: () => 'shipment-orders',
    gate: ['fulfillment.shipment_orders.import_file'],
    pageMissing: true,
    reads: [
      {
        route: 'imports/[key]',
        rights: ['fulfillment.shipment_orders.import_file'],
        sends: [SECRET.uploader],
        fixedList: true,
      },
    ],
  },
  'integrations/carriers/[provider]': {
    param: 'provider',
    id: () => 'kitstaks-sandbox',
    reads: [
      {
        route: 'carriers',
        rights: [...SETUP, 'integrations.carrier_monitoring.view'],
        sends: [SECRET.carrier],
        query: (provider) => ({ provider }),
        missing: 'empty',
      },
    ],
  },
  'integrations/channels/[provider]': {
    param: 'provider',
    id: () => 'shopify',
    reads: [
      {
        route: 'channels',
        rights: [...SETUP, 'integrations.integration_logs.view', 'integrations.integration_monitoring.view'],
        sends: [SECRET.store],
        query: (provider) => ({ provider }),
        missing: 'empty',
      },
    ],
  },
  'jobs/[id]': {
    param: 'id',
    id: () => made.job!,
    noId: 'the page unwraps the address while it renders',
    reads: [{ route: 'jobs/[id]', rights: ['fulfillment.job_management.view'], sends: [SECRET.job] }],
  },
  'locations/[id]': {
    param: 'id',
    id: () => made.location!,
    gate: VIEW_LOCATION,
    reads: [
      { route: 'locations/[id]', rights: VIEW_LOCATION, sends: [SECRET.location] },
      { route: 'locations/[id]/contents', rights: VIEW_LOCATION, sends: [] },
    ],
  },
  'orders/[id]': {
    param: 'id',
    id: () => made.order!,
    gate: ['fulfillment.shipment_orders.view'],
    pageSends: { rights: ['fulfillment.shipment_orders.view'], values: [SECRET.customer] },
    pageMissing: true,
    reads: [{ route: 'orders/[id]', rights: ['fulfillment.shipment_orders.view'], sends: [SECRET.customer] }],
  },
  'orders/returns/[id]': {
    param: 'id',
    id: () => made.returned!,
    reads: [{ route: 'returns/[id]', rights: ['inventory.return_orders.view'], sends: [SECRET.returned] }],
  },
  'packing-station/[stationId]/[mode]': {
    param: 'stationId',
    also: { mode: 'order' },
    id: () => made.station!,
    reads: [
      {
        route: 'packing/stations',
        rights: ['fulfillment.packing_station.view'],
        sends: ['PACK-01'],
        query: (stationId) => ({ stationId }),
      },
    ],
  },
  'products/[id]': {
    param: 'id',
    id: () => made.product!,
    reads: [
      {
        route: 'products/[id]',
        rights: ['settings.products.view', 'inventory.total_inventory.view'],
        sends: [SECRET.product],
      },
    ],
  },
  'receiving/[id]': {
    param: 'id',
    id: () => made.purchase!,
    noId: 'the screen takes the id from the address in the browser',
    reads: [
      { route: 'purchase-orders/[id]', rights: ['inventory.purchase_orders.view'], sends: [SECRET.vendor] },
      { route: 'purchase-orders/[id]/receipts', rights: ['inventory.purchase_orders.view'], sends: [] },
    ],
  },
  'settings/data-setup/[lookup]': {
    param: 'lookup',
    id: () => 'shipment-order-type',
    gate: ['settings.data_setup.view'],
    pageMissing: true,
    reads: [
      {
        route: 'company/lookups/[type]',
        rights: ['settings.data_setup.view'],
        sends: [SECRET.lookup],
        params: (slug) => ({ type: lookupBySlug(slug)?.type ?? slug }),
        missing: 'invalid',
      },
    ],
  },
  'settings/printouts/[type]': {
    param: 'type',
    id: () => 'packing-slip',
    gate: ['settings.printouts_labels.view'],
    pageMissing: true,
    reads: [
      {
        route: 'printouts',
        rights: ['settings.printouts_labels.view'],
        sends: [SECRET.printout],
        query: (typeKey) => ({ typeKey }),
        missing: 'empty',
      },
    ],
  },
  'settings/printouts/[type]/[id]': {
    param: 'id',
    also: { type: 'packing-slip' },
    id: () => made.printout!,
    gate: ['settings.printouts_labels.edit'],
    reads: [
      { route: 'printouts/[id]', rights: ['settings.printouts_labels.view'], sends: [SECRET.printout] },
    ],
  },
  'settings/printouts/[type]/new': {
    param: 'type',
    id: () => 'packing-slip',
    gate: ['settings.printouts_labels.create'],
    pageMissing: true,
    reads: [],
  },
  'settings/screen-configuration/receiving/[id]': {
    param: 'id',
    id: () => made.screen!,
    gate: ['settings.screen_configuration.edit'],
    reads: [
      {
        route: 'screen-configs/[id]',
        rights: ['settings.screen_configuration.view'],
        sends: [SECRET.screen],
      },
    ],
  },
  'shipment-plans/[id]': {
    param: 'id',
    id: () => made.plan!,
    reads: [
      { route: 'shipment-plans/[id]', rights: ['fulfillment.shipment_plan.view'], sends: [SECRET.plan] },
    ],
  },
  'work-orders/[id]': {
    param: 'id',
    id: () => made.workOrder!,
    reads: [{ route: 'work-orders/[id]', rights: ['inventory.work_orders.view'], sends: [SECRET.kit] }],
  },
};

/** Pages with a value in the address that show no record, with the reason. */
const REASONS: Readonly<Record<string, string>> = {};

const fileOf = (page: string) => `(app)/${page}/page.tsx`;
const pagesWithAddress = () =>
  readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\[[^\]]+\].*\/page\.tsx$/.test(file))
    .sort();

const notFound = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

/** Runs the async server components of a tree, so what they read is in the answer too. */
async function resolved(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(resolved));
  if (!isValidElement(node)) return node;
  const { type, props } = node as ReactElement<Record<string, unknown>>;
  if (typeof type === 'function' && type.constructor.name === 'AsyncFunction')
    return resolved(await (type as (given: unknown) => Promise<unknown>)(props));
  const given = await Promise.all(
    Object.entries(props).map(async ([key, value]) => [key, await resolved(value)] as const),
  );
  return { ...node, props: Object.fromEntries(given) };
}

/** Opens the page as Next does, and returns every value it hands to the browser. */
async function openPage(page: string, params: Readonly<Record<string, string>>): Promise<string> {
  const { default: Page } = (await import(/* @vite-ignore */ join(APP, fileOf(page)))) as {
    default: (props: unknown) => ReactNode | Promise<ReactNode>;
  };
  const node = await Page({ params: Promise.resolve(params), searchParams: Promise.resolve({}) });
  return JSON.stringify(await resolved(node), function (this: unknown, key: string, value: unknown) {
    // The component itself is code. What it is given is what is sent.
    return key === 'type' && isValidElement(this) ? undefined : value;
  });
}

const EVERY_RIGHT = Object.keys(WMS_NAMES);
const without = (rights: readonly string[]) => EVERY_RIGHT.filter((right) => !rights.includes(right));

describe('WMS pages with a value in the address (DYN-19)', () => {
  it('are all in the table, or have a reason', () => {
    expect(pagesWithAddress()).toEqual(
      [...Object.keys(RECORD_PAGES).map(fileOf), ...Object.keys(REASONS)].sort(),
    );
  });

  it('name rights that exist', () => {
    const named = Object.values(RECORD_PAGES).flatMap((page) => [
      ...(page.gate ?? []),
      ...(page.pageSends?.rights ?? []),
      ...page.reads.flatMap((read) => read.rights),
    ]);
    expect(named.filter((right) => !EVERY_RIGHT.includes(right))).toEqual([]);
  });
});

describe('WMS record pages by right (DYN-19)', { timeout: 60_000 }, () => {
  let w: World;

  /** The signed in person holds these rights, and reaches the warehouse and every client. */
  async function hold(rights: readonly string[]) {
    await w.db.delete(schema.rolePermissions).where(eq(schema.rolePermissions.roleId, 'role-page'));
    if (rights.length)
      await w.db
        .insert(schema.rolePermissions)
        .values(rights.map((permission) => ({ roleId: 'role-page', permission })));
  }

  async function ask(read: Read, param: string, id: string) {
    const { GET } = (await import(/* @vite-ignore */ join(APP, 'api', read.route, 'route.ts'))) as {
      GET: (request: NextRequest, segment: unknown) => Promise<Response>;
    };
    const params = read.params?.(id) ?? { [param]: id };
    const path = read.route.replace(/\[(\w+)\]/g, (_, key: string) => params[key]!);
    const url = new URL(`http://localhost:3200/api/${path}`);
    for (const [key, value] of Object.entries(read.query?.(id) ?? {})) url.searchParams.set(key, value);
    const response = await GET(new NextRequest(url), { params: Promise.resolve(params) });
    const text = await response.text();
    const { data, error } = JSON.parse(text) as {
      data?: unknown;
      error?: { code: string; message: string };
    };
    return {
      status: response.status,
      text,
      data,
      refusal: error && { code: error.code, message: error.message },
    };
  }

  const sendsNothing = (text: string) => {
    for (const value of Object.values(SECRET)) expect(text).not.toContain(value);
  };

  beforeAll(async () => {
    w = await createWorld();
    request.db = w.db;
    const { db, warehouseId, clientId } = w;
    const at = '2026-01-05T00:00:00.000Z';
    const one = async (rows: Promise<{ id: string }[]>) => (await rows)[0]!.id;

    await db.update(schema.clients).set({ name: SECRET.client }).where(eq(schema.clients.id, clientId));
    await db.update(schema.products).set({ name: SECRET.product }).where(eq(schema.products.id, w.productId));
    await db
      .update(schema.locations)
      .set({ code: SECRET.location })
      .where(eq(schema.locations.id, w.loc.storageA));
    await db
      .update(schema.carrierConnections)
      .set({ setupName: SECRET.carrier })
      .where(eq(schema.carrierConnections.id, w.carrierConnectionId));
    made.client = clientId;
    made.product = w.productId;
    made.location = w.loc.storageA;
    made.station = w.loc.pack;

    const order = await createOrder(db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    made.order = order.id;
    await db
      .update(schema.shipmentOrders)
      .set({ customerName: SECRET.customer })
      .where(eq(schema.shipmentOrders.id, order.id));

    made.allocation = await one(
      db
        .insert(schema.algorithms)
        .values({ name: SECRET.algorithm, warehouseId, kind: 'Allocation' })
        .returning(),
    );
    made.putaway = await one(
      db.insert(schema.algorithms).values({ name: SECRET.putaway, warehouseId, kind: 'Putaway' }).returning(),
    );
    made.workflow = await one(
      db
        .insert(schema.workflows)
        .values({ name: SECRET.workflow, trigger: 'Shipment Order Created', actions: [], warehouseId })
        .returning(),
    );
    made.contract = await one(
      db
        .insert(schema.billingContracts)
        .values({
          name: SECRET.contract,
          clientId,
          warehouseId,
          calcStartDate: '2026-01-01',
          frequency: 'Monthly',
        })
        .returning(),
    );
    made.bill = await one(
      db
        .insert(schema.billingReports)
        .values({
          contractId: made.contract,
          billNumber: SECRET.bill,
          calcStatus: 'Successful',
          clientId,
          warehouseId,
          calculatedAt: at,
          periodStart: '2026-01-01',
          periodEnd: '2026-01-31',
          totalPrice: 77,
        })
        .returning(),
    );
    await db.insert(schema.billingReportLines).values({
      reportId: made.bill,
      feeName: SECRET.fee,
      operationType: 'Storage',
      feeBy: 'Pallet',
      chargeBy: 'Quantity',
      unitPrice: 7,
      quantity: 11,
      totalPrice: 77,
      adjustedPrice: 77,
      isDetail: true,
    } as typeof schema.billingReportLines.$inferInsert);
    made.count = await one(
      db
        .insert(schema.countPlans)
        .values({
          code: 'CP-7',
          warehouseId,
          description: SECRET.count,
          scheduledAt: at,
          countType: 'Location',
        })
        .returning(),
    );
    const fileId = await one(
      db
        .insert(schema.files)
        .values({ name: 'orders.csv', mime: 'text/csv', size: 1, sha256: 'x', storagePath: 'x' })
        .returning(),
    );
    await db
      .insert(schema.importBatches)
      .values({ importKey: 'shipment-orders', status: 'Successful', fileId, uploadedBy: w.userId });
    await db.insert(schema.channelConnections).values({
      provider: 'shopify',
      storeName: SECRET.store,
      clientId,
      settings: {},
    } as typeof schema.channelConnections.$inferInsert);
    made.job = 'job-record-page';
    await db.insert(schema.jobs).values({
      id: made.job,
      code: SECRET.job,
      warehouseId,
      clientId,
      jobType: 'Picking',
      status: 'Pending',
    });
    made.returned = await one(
      db
        .insert(schema.returnOrders)
        .values({ rmaCode: 'RMA-7', warehouseId, clientId, customerName: SECRET.returned })
        .returning(),
    );
    made.purchase = await one(
      db
        .insert(schema.purchaseOrders)
        .values({
          code: 'PO-7',
          warehouseId,
          clientId,
          vendorName: SECRET.vendor,
          status: 'Pending',
          totalQuantity: 1,
          purchasePrice: 1,
        })
        .returning(),
    );
    await db.insert(schema.lookupValues).values({ type: 'so_type', name: SECRET.lookup });
    made.printout = await one(
      db
        .insert(schema.printoutTemplates)
        .values({
          typeKey: 'packing-slip',
          name: SECRET.printout,
          description: 'x',
          recordsPerPage: 'Single Record',
          printMode: 'Direct Print',
          printerType: 'Laser Printer',
          baseTemplate: 'packing-slip',
        })
        .returning(),
    );
    made.screen = await one(
      db
        .insert(schema.screenConfigs)
        .values({ warehouseId, name: SECRET.screen, screenName: 'Receiving' })
        .returning(),
    );
    made.plan = await one(
      db
        .insert(schema.shipmentPlans)
        .values({ code: 'SP-7', warehouseId, clientId, note: SECRET.plan })
        .returning(),
    );
    made.workOrder = await one(
      db
        .insert(schema.workOrders)
        .values({
          code: 'WO-7',
          warehouseId,
          clientId,
          type: 'Work Order without Picking',
          kitProductId: w.product2Id,
          requestedQty: 1,
          kittingInstructions: SECRET.kit,
        })
        .returning(),
    );

    // A warehouse worker who reaches this warehouse and every client: only the right decides below.
    await db
      .update(schema.users)
      .set({ name: SECRET.uploader, role: 'operator', allClients: true })
      .where(eq(schema.users.id, w.userId));
    await db.insert(schema.userWarehouses).values({ userId: w.userId, warehouseId }).onConflictDoNothing();
    await db.insert(schema.roles).values({ id: 'role-page', key: 'page', name: 'Page' });
    await db.insert(schema.userRoles).values({ userId: w.userId, roleId: 'role-page' });
    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, w.userId));
    request.user = { ...user, orgId: randomUUID(), tenantSchema: 'wms' };
  }, 120_000);
  afterAll(() => w?.close());

  describe.each(Object.entries(RECORD_PAGES))('%s', (name, page) => {
    const address = (id: string) => ({ ...page.also, [page.param]: id });
    const { gate, pageSends, pageMissing, noId } = page;

    if (gate) {
      it('sends a person with every other right to the no access page', async () => {
        await hold(without(gate));
        await expect(openPage(name, address(page.id()))).rejects.toMatchObject({
          digest: expect.stringContaining(';/forbidden?from='),
        });
      });
      it.each(gate)('opens with %s alone', async (right) => {
        await hold([right]);
        const sent = await openPage(name, address(page.id()));
        for (const value of pageSends?.values ?? []) expect(sent).toContain(value);
        if (!pageSends) sendsNothing(sent);
      });
    } else {
      it('hands a person with every other right nothing of the record', async () => {
        await hold(without([...(pageSends?.rights ?? []), ...page.reads.flatMap((read) => read.rights)]));
        const sent = await openPage(name, address(page.id()));
        if (!noId) expect(sent).toContain(page.id());
        sendsNothing(sent);
      });
      if (pageSends)
        it.each(pageSends.rights)('sends the record to a person with %s alone', async (right) => {
          await hold([right]);
          const sent = await openPage(name, address(page.id()));
          for (const value of pageSends.values) expect(sent).toContain(value);
        });
    }

    if (pageMissing)
      it('answers an address that does not exist with 404', async () => {
        await hold(EVERY_RIGHT);
        await expect(openPage(name, address('nope'))).rejects.toMatchObject(notFound);
      });
    else
      it('sends nothing for a record that does not exist', async () => {
        await hold(EVERY_RIGHT);
        sendsNothing(await openPage(name, address('nope')));
      });

    describe.each(page.reads.map((read) => [read.route, read] as const))('reads %s', (_route, read) => {
      it('which refuses a person with every other right, for this record and a missing one', async () => {
        await hold(without(read.rights));
        const answer = await ask(read, page.param, page.id());
        expect(answer.status).toBe(403);
        sendsNothing(answer.text);
        const missing = await ask(read, page.param, 'nope');
        if (read.fixedList) expect(missing.status).toBe(404);
        else
          expect({ status: missing.status, refusal: missing.refusal }).toEqual({
            status: 403,
            refusal: answer.refusal,
          });
      });

      it.each(read.rights)('which answers a person with %s alone', async (right) => {
        await hold([right]);
        const answer = await ask(read, page.param, page.id());
        expect(answer.status).toBe(200);
        for (const value of read.sends) expect(answer.text).toContain(value);
      });

      it('which answers an address that does not exist as missing', async () => {
        await hold(EVERY_RIGHT);
        const answer = await ask(read, page.param, 'nope');
        sendsNothing(answer.text);
        if (read.missing === 'empty') expect(answer).toMatchObject({ status: 200, data: [] });
        else expect(answer.status).toBe(read.missing === 'invalid' ? 400 : 404);
      });
    });
  });
});
