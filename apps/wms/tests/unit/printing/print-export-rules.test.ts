/**
 * DYN-27: a printed or downloaded file follows the rules of the API it mirrors. A file route
 * answers with bytes, so the response redaction of `define-route` never sees it; the rules have to
 * hold where the file is built. For every WMS print, label and document route, through the real
 * route pipeline:
 *
 *  - a person with no permission is refused (403), and a person with no session is refused (401);
 *  - the routes that pick the permission by document or action refuse that one document or action;
 *  - a person assigned to one customer gets no file and no record of another customer's order or
 *    purchase order.
 *
 * The field side: no built in print template carries a field a role restriction hides (carrier
 * cost, carrier account, rate shopping). The one `rate` is the contract fee on the purchase order
 * billing charges, which is not a carrier cost: the file has its own permission, and the order
 * billing charges show the same fee as `unitPrice` under no restriction.
 *
 * A print, label or document route added later must join ROUTES, or the first test fails.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { normalizeLayout } from '@/lib/grid-defs/admin/printouts';
import { ORDER_PERMISSIONS } from '@/lib/grid-defs/orders/shipment-orders';
import { poCreateSchema } from '@/lib/grid-defs/receiving/po-schemas';
import { vendorFormSchema } from '@/lib/grid-defs/receiving/vendors';
import { PERMISSION_KEYS } from '@/server/auth/permission-catalog';
import * as schema from '@/server/db/schema';
import { JOB_PERMISSIONS } from '@/server/repositories/jobs';
import { createPurchaseOrder } from '@/server/repositories/purchase-orders-commands';
import { DEEP_RESTRICTED_FIELDS } from '@/server/repositories/roles-redaction';
import { createVendor } from '@/server/repositories/vendors';
import { orderInput } from '../foundation/domain/fixtures';
import {
  call,
  closeWorld,
  cookieFor,
  current,
  openWorld,
  removeFilesRoot,
  req,
} from '../foundation-f7/harness';

vi.mock('@/server/api/db', () => {
  const get = async () => current().db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

type Handler = (
  request: NextRequest,
  segment?: { params: Promise<Record<string, string | string[] | undefined>> },
) => Promise<Response>;
type Module = Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', Handler>>;
interface Route {
  readonly file: string;
  readonly load: () => Promise<Module>;
  /** Method, query string and body of one request per method the route answers. */
  readonly calls: readonly (readonly ['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string?, unknown?])[];
  readonly params?: Record<string, string>;
  /** A signed in person may call it: it reads only what its handler checks itself. */
  readonly session?: true;
}

const ID = { id: 'no-such-id' };
const IDS = { ids: ['no-such-id'] };
const ROUTES: readonly Route[] = [
  {
    file: '/api/end-of-day/print-custom',
    load: () => import('@/app/api/end-of-day/print-custom/route'),
    calls: [['POST', '', IDS]],
  },
  {
    file: '/api/end-of-day/reprint',
    load: () => import('@/app/api/end-of-day/reprint/route'),
    calls: [['POST', '', IDS]],
  },
  {
    file: '/api/files/merge-labels',
    load: () => import('@/app/api/files/merge-labels/route'),
    calls: [['POST', '', IDS]],
    session: true,
  },
  {
    file: '/api/jobs/labels',
    load: () => import('@/app/api/jobs/labels/route'),
    calls: [['POST', '', { ...IDS, op: 'reprint' }]],
  },
  {
    file: '/api/jobs/print',
    load: () => import('@/app/api/jobs/print/route'),
    calls: [['GET', '?doc=pick-list&ids=no-such-id']],
  },
  {
    file: '/api/locations/labels',
    load: () => import('@/app/api/locations/labels/route'),
    calls: [['POST', '', IDS]],
  },
  {
    file: '/api/lp-numbers/labels',
    load: () => import('@/app/api/lp-numbers/labels/route'),
    calls: [['POST', '', IDS]],
  },
  {
    file: '/api/mobile-carts/labels',
    load: () => import('@/app/api/mobile-carts/labels/route'),
    calls: [['POST', '', IDS]],
  },
  {
    file: '/api/ops/shipping/labels',
    load: () => import('@/app/api/ops/shipping/labels/route'),
    calls: [['POST', '', {}]],
  },
  {
    file: '/api/ops/shipping/return-label',
    load: () => import('@/app/api/ops/shipping/return-label/route'),
    calls: [['POST', '', {}]],
  },
  {
    file: '/api/orders/[id]/billing-charges',
    load: () => import('@/app/api/orders/[id]/billing-charges/route'),
    calls: [['GET']],
    params: ID,
  },
  {
    file: '/api/orders/bulk/labels',
    load: () => import('@/app/api/orders/bulk/labels/route'),
    calls: [['POST', '', { ...IDS, action: 'reprint' }]],
  },
  {
    file: '/api/orders/print-records',
    load: () => import('@/app/api/orders/print-records/route'),
    calls: [['POST', '', { ...IDS, type: 'packing-slip' }]],
  },
  {
    file: '/api/packing/label',
    load: () => import('@/app/api/packing/label/route'),
    calls: [['POST', '', {}]],
  },
  {
    file: '/api/packing/retailer-label',
    load: () => import('@/app/api/packing/retailer-label/route'),
    calls: [['POST', '', {}]],
  },
  {
    file: '/api/print',
    load: () => import('@/app/api/print/route'),
    calls: [['POST', '', {}]],
    session: true,
  },
  {
    file: '/api/printers/agent',
    load: () => import('@/app/api/printers/agent/route'),
    calls: [['GET']],
    session: true,
  },
  {
    file: '/api/printers',
    load: () => import('@/app/api/printers/route'),
    calls: [['GET'], ['PUT', '', {}]],
    session: true,
  },
  {
    file: '/api/printouts/[id]/change-log',
    load: () => import('@/app/api/printouts/[id]/change-log/route'),
    calls: [['GET']],
    params: ID,
  },
  {
    file: '/api/printouts/[id]/duplicate',
    load: () => import('@/app/api/printouts/[id]/duplicate/route'),
    calls: [['POST', '', {}]],
    params: ID,
  },
  {
    file: '/api/printouts/[id]/render',
    load: () => import('@/app/api/printouts/[id]/render/route'),
    calls: [['POST', '', { orderIds: [] }]],
    params: ID,
  },
  {
    file: '/api/printouts/[id]',
    load: () => import('@/app/api/printouts/[id]/route'),
    calls: [['GET'], ['PATCH', '', {}], ['DELETE']],
    params: ID,
  },
  {
    file: '/api/printouts/bulk-delete',
    load: () => import('@/app/api/printouts/bulk-delete/route'),
    calls: [['POST', '', IDS]],
  },
  {
    file: '/api/printouts/fields',
    load: () => import('@/app/api/printouts/fields/route'),
    calls: [['GET', '?typeKey=packing-slip']],
  },
  {
    file: '/api/printouts/preview',
    load: () => import('@/app/api/printouts/preview/route'),
    calls: [['POST', '', {}]],
  },
  {
    // The picker read (`typeKeys`) is open to a signed in person; the list is checked in the handler, below.
    file: '/api/printouts',
    load: () => import('@/app/api/printouts/route'),
    calls: [['POST', '', {}]],
  },
  {
    file: '/api/printouts/samples',
    load: () => import('@/app/api/printouts/samples/route'),
    calls: [['GET']],
  },
  { file: '/api/printouts/types', load: () => import('@/app/api/printouts/types/route'), calls: [['GET']] },
  {
    file: '/api/purchase-orders/[id]/billing-charges',
    load: () => import('@/app/api/purchase-orders/[id]/billing-charges/route'),
    calls: [['GET']],
    params: ID,
  },
  {
    file: '/api/purchase-orders/documents',
    load: () => import('@/app/api/purchase-orders/documents/route'),
    calls: [['GET', '?ids=no-such-id']],
  },
  {
    file: '/api/purchase-orders/labels',
    load: () => import('@/app/api/purchase-orders/labels/route'),
    calls: [['GET', '?ids=no-such-id']],
  },
  {
    file: '/api/returns/[id]/label',
    load: () => import('@/app/api/returns/[id]/label/route'),
    calls: [['POST', '', {}], ['DELETE']],
    params: ID,
  },
  {
    file: '/api/shipment-plans/print',
    load: () => import('@/app/api/shipment-plans/print/route'),
    calls: [['POST', '', IDS]],
  },
  {
    file: '/api/shipments/[id]/reprint',
    load: () => import('@/app/api/shipments/[id]/reprint/route'),
    calls: [['POST', '', {}]],
    params: ID,
  },
  {
    file: '/api/shipments/label-candidates',
    load: () => import('@/app/api/shipments/label-candidates/route'),
    calls: [['GET']],
  },
  {
    file: '/api/shipments/reprint',
    load: () => import('@/app/api/shipments/reprint/route'),
    calls: [['POST', '', IDS]],
  },
];

/** A route whose path says it prints, labels or downloads a document. */
const FILE_ROUTE =
  /\/(print|print-[a-z]+|reprint|printers|printouts|labels?|[a-z-]+-labels?|label-[a-z]+|documents|billing-charges)(\/|$)/;
const ROLE_ID = 'role-print-rules';

/** The operator's one role holds exactly these keys from now on. */
async function hold(keys: readonly string[]): Promise<void> {
  const { db } = current();
  await db.delete(schema.rolePermissions);
  if (keys.length)
    await db
      .insert(schema.rolePermissions)
      .values(keys.map((permission) => ({ roleId: ROLE_ID, permission })));
}

async function run(route: Route, cookie: string | undefined, pick?: (typeof route.calls)[number]) {
  const handlers = (await route.load()) as Record<string, Handler | undefined>;
  const results: { readonly label: string; readonly status: number; readonly code: unknown }[] = [];
  for (const [method, query = '', body] of pick ? [pick] : route.calls) {
    const handler = handlers[method];
    if (!handler) throw new Error(`${route.file} has no ${method}`);
    const url = route.file.replace('[id]', 'no-such-id') + query;
    const made = await call(handler, req(method, url, { cookie, body }), route.params);
    results.push({ label: `${method} ${url}`, status: made.status, code: made.json.code });
  }
  return results;
}

beforeAll(async () => {
  const w = await openWorld();
  await w.db.insert(schema.roles).values({ id: ROLE_ID, key: 'print-rules', name: 'Print rules' });
  await w.db.insert(schema.userRoles).values({ userId: w.operatorId, roleId: ROLE_ID });
}, 180_000);
afterAll(() => {
  closeWorld();
  removeFilesRoot();
});

describe('print, label and document routes (DYN-27)', () => {
  it('lists every print, label and document route', () => {
    const files = Object.keys(import.meta.glob('/src/app/api/**/route.ts'))
      .map((file) => file.slice('/src/app'.length, -'/route.ts'.length))
      .filter((file) => FILE_ROUTE.test(file));
    expect(files.sort()).toEqual(ROUTES.map((route) => route.file).sort());
  });

  it('refuses every route with no session', async () => {
    for (const route of ROUTES)
      for (const result of await run(route, undefined)) expect(result.status, result.label).toBe(401);
  }, 240_000);

  it('refuses every permissioned route to a person with no permission, and passes the gate with them all', async () => {
    const operator = await cookieFor(current().operatorId);
    await hold([]);
    for (const route of ROUTES.filter((r) => !r.session))
      for (const result of await run(route, operator)) {
        expect(result.status, result.label).toBe(403);
        expect(result.code, result.label).toBe('FORBIDDEN');
      }
    // The template list is refused in the handler; only the picker read is open.
    const printouts = await import('@/app/api/printouts/route');
    expect((await call(printouts.GET, req('GET', '/api/printouts', { cookie: operator }))).status).toBe(403);

    await hold(PERMISSION_KEYS);
    for (const route of ROUTES)
      for (const result of await run(route, operator)) {
        // Made-up ids and empty bodies then miss in the handler, which is not a refusal.
        expect([401, 402, 403], result.label).not.toContain(result.status);
        expect(result.status, result.label).toBeLessThan(500);
      }
  }, 240_000);

  it('refuses the one document or label action whose permission is missing', async () => {
    const operator = await cookieFor(current().operatorId);
    const jobs = ROUTES.find((route) => route.file === '/api/jobs/print') as Route;
    const docs = {
      'pick-list': JOB_PERMISSIONS.pickList,
      'job-content': JOB_PERMISSIONS.content,
      'pick-short': JOB_PERMISSIONS.pickShort,
      'cart-layout': JOB_PERMISSIONS.cartLayout,
      'packing-list': JOB_PERMISSIONS.packingList,
    };
    for (const [doc, permission] of Object.entries(docs)) {
      await hold(PERMISSION_KEYS.filter((key) => key !== permission));
      const [result] = await run(jobs, operator, ['GET', `?doc=${doc}&ids=no-such-id`]);
      expect(result?.status, doc).toBe(403);
    }
    const labels = ROUTES.find((route) => route.file === '/api/orders/bulk/labels') as Route;
    const actions = {
      create: ORDER_PERMISSIONS.createLabel,
      void: ORDER_PERMISSIONS.voidLabel,
      reprint: ORDER_PERMISSIONS.reprintLabel,
      return: ORDER_PERMISSIONS.createReturnLabel,
      'void-return': ORDER_PERMISSIONS.voidLabel,
    };
    for (const [action, permission] of Object.entries(actions)) {
      await hold(PERMISSION_KEYS.filter((key) => key !== permission));
      const [result] = await run(labels, operator, ['POST', '', { ...IDS, action }]);
      expect(result?.status, action).toBe(403);
    }
  }, 240_000);

  it('gives a person assigned to one customer nothing of another customer', async () => {
    const w = current();
    const admin = await cookieFor(w.userId);
    const operator = await cookieFor(w.operatorId);
    await hold(PERMISSION_KEYS);
    const all = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };

    // An order and a purchase order of the customer the operator is not assigned to, and one of their own.
    const [theirProduct] = await w.db
      .insert(schema.products)
      .values({
        clientId: w.otherClientId,
        sku: 'BETA-01',
        barcode: 'BETA-01',
        name: 'BETA-01',
        category: 'General',
        weightOz: 8,
        lengthIn: 4,
        widthIn: 4,
        heightIn: 2,
        price: 10,
        status: 'Active',
      })
      .returning();
    const orders = await import('@/app/api/orders/route');
    const order = async (clientId: string, productId: string) => {
      const body = orderInput(w, [{ productId, quantity: 1 }], { clientId });
      const made = await call(orders.POST, req('POST', '/api/orders', { cookie: admin, body }));
      expect(made.status).toBe(201);
      return made.data as { id: string; code: string };
    };
    const mine = await order(w.clientId, w.productId);
    const theirs = await order(w.otherClientId, theirProduct.id);
    const purchaseOrder = async (clientId: string, productId: string, code: string) => {
      const address = {
        name: 'Dock',
        line1: '1 Supply Way',
        postalCode: '38118',
        city: 'Memphis',
        country: 'US',
        state: 'TN',
      };
      const vendor = await createVendor(
        w.db,
        w.ctx,
        all,
        vendorFormSchema.parse({
          clientId,
          displayName: `Vendor ${code}`,
          vendorName: `Vendor ${code} LLC`,
          useShipAsBilling: true,
          shipping: { ...address, line2: '', phone: '' },
        }),
      );
      return await createPurchaseOrder(
        w.db,
        w.ctx,
        all,
        poCreateSchema.parse({
          warehouseId: w.warehouseId,
          clientId,
          code,
          poType: 'Purchase Order',
          poDate: new Date().toISOString(),
          vendorId: vendor.id,
          lines: [{ productId, packType: 'Each', orderedQuantity: 3, unitCost: 2.5 }],
        }),
      );
    };
    const myPo = await purchaseOrder(w.clientId, w.productId, 'PO-MINE');
    const theirPo = await purchaseOrder(w.otherClientId, theirProduct.id, 'PO-THEIRS');

    // Order print records: only the assigned customer's order comes back.
    const records = await import('@/app/api/orders/print-records/route');
    const slips = async (cookie: string) => {
      const body = { type: 'packing-slip', ids: [mine.id, theirs.id] };
      const made = await call(records.POST, req('POST', '/api/orders/print-records', { cookie, body }));
      expect(made.status).toBe(200);
      return ((made.data as { records: { orderCode: string }[] }).records ?? []).map((r) => r.orderCode);
    };
    expect(await slips(operator)).toEqual([mine.code]);
    expect((await slips(admin)).sort()).toEqual([mine.code, theirs.code].sort());

    // Purchase order files: the document, the billing charges workbook and the product labels.
    const documents = await import('@/app/api/purchase-orders/documents/route');
    const charges = await import('@/app/api/purchase-orders/[id]/billing-charges/route');
    const labels = await import('@/app/api/purchase-orders/labels/route');
    const files = (cookie: string, id: string) => [
      call(documents.GET, req('GET', `/api/purchase-orders/documents?ids=${id}`, { cookie })),
      call(charges.GET, req('GET', `/api/purchase-orders/${id}/billing-charges`, { cookie }), { id }),
      call(labels.GET, req('GET', `/api/purchase-orders/labels?ids=${id}`, { cookie })),
    ];
    for (const made of await Promise.all(files(operator, myPo.id))) expect(made.status).toBe(200);
    for (const made of await Promise.all(files(admin, theirPo.id))) expect(made.status).toBe(200);
    const [document, workbook, productLabels] = await Promise.all(files(operator, theirPo.id));
    expect(document?.status).toBe(404);
    expect(workbook?.status).toBe(404);
    expect(JSON.stringify(productLabels?.json ?? {})).not.toContain('BETA-01');
    // Their order's billing charges, and their order in a custom printout preview.
    const orderCharges = await import('@/app/api/orders/[id]/billing-charges/route');
    const refused = await call(
      orderCharges.GET,
      req('GET', `/api/orders/${theirs.id}/billing-charges`, { cookie: operator }),
      { id: theirs.id },
    );
    expect(refused.status).toBe(404);
    const preview = await import('@/app/api/printouts/preview/route');
    const sample = async (cookie: string) => {
      const layout = normalizeLayout('packing-slip', {});
      const body = { typeKey: 'packing-slip', layout, sampleIds: [theirs.id], format: 'record' };
      const made = await call(preview.POST, req('POST', '/api/printouts/preview', { cookie, body }));
      return { status: made.status, text: JSON.stringify(made.json) };
    };
    const seen = await sample(operator);
    expect(seen.status).toBeLessThan(500);
    expect(seen.text).not.toContain(theirs.code);
    expect((await sample(admin)).text).toContain(theirs.code);
  }, 240_000);

  it('no print template carries a field a role restriction hides', () => {
    const hidden = new Set(Object.values(DEEP_RESTRICTED_FIELDS).flat());
    const dir = join(import.meta.dirname, '../../../src/server/print/templates');
    const found: string[] = [];
    for (const name of readdirSync(dir).filter((file) => !file.endsWith('.test.ts')))
      for (const match of readFileSync(join(dir, name), 'utf8').matchAll(/\b([A-Za-z]+)\s*:/g))
        if (hidden.has(match[1] as string)) found.push(`${name} ${match[1]}`);
    // The contract fee rate on the purchase order billing charges: a billing fee, not a carrier cost.
    expect([...new Set(found)]).toEqual(['purchase-order.ts rate']);
  });
});
