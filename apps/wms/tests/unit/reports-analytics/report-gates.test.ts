/**
 * DYN-23: reports follow the plan and the person's permissions, and the server refuses, not only
 * the screen. For every report list route under `/api/reports`, through the real route pipeline:
 *
 *  - a person without the report's permission is refused (403), whatever else they hold;
 *  - the same person with that one permission reads it (200);
 *  - an organization without the WMS in its plan is refused (402), whatever the permission.
 *
 * Export and scheduled delivery of a report are held to the same permission. A view only plan still
 * reads reports and saves no schedule.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  clearEntitlementsCache,
  grantModule,
  revokeModule,
  setEntitlement,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import { AGING_DEF, UTILIZATION_DEF } from '@/lib/grid-defs/reports/analysis';
import { BILLING_LINES_DEF } from '@/lib/grid-defs/reports/billing';
import {
  REPLENISHMENT_DEF,
  SERIAL_RECEIPTS_DEF,
  SERIAL_SHIPMENTS_DEF,
  SERIAL_TRACKING_DEF,
  SNAPSHOT_DEF,
} from '@/lib/grid-defs/reports/inventory';
import {
  CHANGE_LOG_DEF,
  EXPORT_HISTORY_DEF,
  MISSING_LOG_DEF,
  SERIAL_TRANSACTIONS_DEF,
  TRANSACTION_HISTORY_DEF,
} from '@/lib/grid-defs/reports/logs';
import { ORDER_LINES_DEF } from '@/lib/grid-defs/reports/order-lines';
import { CHANNEL_SALES_DEF, ORDER_INVENTORY_DEF } from '@/lib/grid-defs/reports/orders';
import { PO_RECEIVING_DEF, USER_PERFORMANCE_DEF } from '@/lib/grid-defs/reports/receiving';
import type { ReportDef } from '@/lib/grid-defs/reports/types';
import * as schema from '@/server/db/schema';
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

const { ensurePlatformOrg } = await import('@/server/auth/credentials');
const { SCHEDULABLE } = await import('@/server/repositories/reports-schedules');
const { LOCAL_EXPORT_KEYS } = await import('@/server/repositories/reports-local-export');
const exportsRoute = await import('@/app/api/reports/exports/route');
const schedulesRoute = await import('@/app/api/reports/schedules/route');

type Get = (typeof exportsRoute)['POST'];
const REPORTS: readonly (readonly [ReportDef, () => Promise<{ GET: Get }>])[] = [
  [AGING_DEF, () => import('@/app/api/reports/inventory-aging/route')],
  [UTILIZATION_DEF, () => import('@/app/api/reports/location-utilization/route')],
  [BILLING_LINES_DEF, () => import('@/app/api/reports/billing-lines/route')],
  [REPLENISHMENT_DEF, () => import('@/app/api/reports/replenishment/route')],
  [SNAPSHOT_DEF, () => import('@/app/api/reports/inventory-snapshot/route')],
  [SERIAL_TRACKING_DEF, () => import('@/app/api/reports/serial-numbers/route')],
  [SERIAL_RECEIPTS_DEF, () => import('@/app/api/reports/serial-numbers/receiving-history/route')],
  [SERIAL_SHIPMENTS_DEF, () => import('@/app/api/reports/serial-numbers/shipment-history/route')],
  [CHANGE_LOG_DEF, () => import('@/app/api/reports/change-log/route')],
  [TRANSACTION_HISTORY_DEF, () => import('@/app/api/reports/transaction-history/route')],
  [SERIAL_TRANSACTIONS_DEF, () => import('@/app/api/reports/transaction-history/serial/route')],
  [MISSING_LOG_DEF, () => import('@/app/api/reports/missing-log/route')],
  [EXPORT_HISTORY_DEF, () => import('@/app/api/reports/export-history/route')],
  [ORDER_LINES_DEF, () => import('@/app/api/reports/order-lines/route')],
  [CHANNEL_SALES_DEF, () => import('@/app/api/reports/channel-sales/route')],
  [ORDER_INVENTORY_DEF, () => import('@/app/api/reports/order-inventory/route')],
  [PO_RECEIVING_DEF, () => import('@/app/api/reports/po-receiving/route')],
  [USER_PERFORMANCE_DEF, () => import('@/app/api/reports/user-performance/route')],
];
const ALL_REPORT_KEYS = [...new Set(REPORTS.map(([def]) => def.permission))];
const ROLE_ID = 'role-report-gates';

/** The operator's one role holds exactly these keys from now on. */
async function hold(keys: readonly string[]): Promise<void> {
  const { db } = current();
  await db.delete(schema.rolePermissions);
  if (keys.length)
    await db
      .insert(schema.rolePermissions)
      .values(keys.map((permission) => ({ roleId: ROLE_ID, permission })));
}
const entitlements = () => current().db as unknown as EntitlementsDb;
const read = async (def: ReportDef, load: () => Promise<{ GET: Get }>) =>
  await call((await load()).GET, req('GET', def.path, { cookie: await cookieFor(current().operatorId) }));
const schedule = (gridKey: string) => ({
  gridKey,
  name: 'Daily',
  frequency: 'daily',
  time: '08:00',
  timeZone: 'UTC',
  recipients: ['ops@example.test'],
});
const post = async (handler: Get, url: string, body: unknown) =>
  await call(handler, req('POST', url, { cookie: await cookieFor(current().operatorId), body }));

beforeAll(async () => {
  const w = await openWorld();
  await w.db.insert(schema.roles).values({ id: ROLE_ID, key: 'report-gates', name: 'Report gates' });
  await w.db.insert(schema.userRoles).values({ userId: w.operatorId, roleId: ROLE_ID });
}, 180_000);
afterAll(() => {
  vi.unstubAllEnvs();
  clearEntitlementsCache();
  closeWorld();
  removeFilesRoot();
});

describe('report gates (DYN-23)', () => {
  it('lists every report route under /api/reports', async () => {
    // A report route added later must join REPORTS, or this fails.
    const files = Object.keys(import.meta.glob('/src/app/api/reports/**/route.ts'));
    const lists = files.filter((file) => REPORTS.some(([def]) => file === `/src/app${def.path}/route.ts`));
    expect(lists).toHaveLength(REPORTS.length);
    const others = files.filter((file) => !lists.includes(file)).map((file) => file.slice('/src/app'.length));
    expect(others.sort()).toEqual([
      '/api/reports/exports/route.ts',
      '/api/reports/inventory-snapshot/backfill/route.ts',
      '/api/reports/inventory-snapshot/runs/route.ts',
      '/api/reports/location-utilization/summary/route.ts',
      '/api/reports/schedules/[id]/route.ts',
      '/api/reports/schedules/[id]/run/route.ts',
      '/api/reports/schedules/route.ts',
    ]);
  });

  it('refuses each report without its permission and serves it with that permission alone', async () => {
    for (const [def, load] of REPORTS) {
      // Every other report permission, and still not this one.
      await hold(ALL_REPORT_KEYS.filter((key) => key !== def.permission));
      const refused = await read(def, load);
      expect(refused.status, `${def.path} without ${def.permission}`).toBe(403);
      expect(refused.json.code).toBe('FORBIDDEN');
      expect(refused.data).toBeUndefined();

      await hold([def.permission]);
      const served = await read(def, load);
      expect(served.status, `${def.path} with ${def.permission}`).toBe(200);
      expect(Array.isArray(served.data)).toBe(true);
    }
  }, 240_000);

  it('holds export and scheduled delivery to the report permission', async () => {
    await hold([]);
    for (const gridKey of LOCAL_EXPORT_KEYS) {
      const refused = await post(exportsRoute.POST, '/api/reports/exports', { gridKey, query: '' });
      expect(refused.status, `export ${gridKey}`).toBe(403);
    }
    expect(SCHEDULABLE.size).toBeGreaterThan(0);
    for (const gridKey of SCHEDULABLE.keys()) {
      const refused = await post(schedulesRoute.POST, '/api/reports/schedules', schedule(gridKey));
      expect(refused.status, `schedule ${gridKey}`).toBe(403);
    }
    const { db } = current();
    expect(await db.select().from(schema.backgroundTasks)).toEqual([]);

    const [gridKey, entry] = [...SCHEDULABLE.entries()][0];
    await hold([entry.def.permission]);
    const saved = await post(schedulesRoute.POST, '/api/reports/schedules', schedule(gridKey));
    expect(saved.status).toBe(200);
  }, 120_000);

  it('reads but saves no schedule on a view only plan, and refuses every report when the WMS is not in the plan', async () => {
    await hold(ALL_REPORT_KEYS);
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    const orgId = await ensurePlatformOrg(current().db);
    const [def, load] = REPORTS[0];
    const [gridKey] = [...SCHEDULABLE.keys()];

    // A free trial that ended yesterday: view only. Export stays open by design (allowedInViewOnly).
    await setEntitlement(entitlements(), {
      orgId,
      module: 'wms',
      status: 'trialing',
      source: 'trial',
      periodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
      seats: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
    });
    clearEntitlementsCache();
    expect((await read(def, load)).status).toBe(200);
    const scheduled = await post(schedulesRoute.POST, '/api/reports/schedules', schedule(gridKey));
    expect(scheduled.status).toBe(402);
    expect(scheduled.json.code).toBe('PLAN_READ_ONLY');

    await revokeModule(entitlements(), orgId, 'wms');
    clearEntitlementsCache();
    for (const [report, route] of REPORTS) {
      const locked = await read(report, route);
      expect(locked.status, `${report.path} with no plan`).toBe(402);
      expect(locked.json.code).toBe('ENTITLEMENT_MISSING');
      expect(locked.data).toBeUndefined();
    }
    const exported = await post(exportsRoute.POST, '/api/reports/exports', {
      gridKey: def.gridKey,
      query: '',
    });
    expect(exported.status).toBe(402);
    expect(exported.json.code).toBe('ENTITLEMENT_MISSING');

    await grantModule(entitlements(), orgId, 'wms');
    clearEntitlementsCache();
    expect((await read(def, load)).status).toBe(200);
  }, 240_000);
});
