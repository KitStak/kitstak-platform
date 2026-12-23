/**
 * AZ-23: taking access away works on the very next request. A viewer calls real route handlers
 * with one unchanged session cookie; between calls the test changes only the database: the role
 * assignment, the permissions of a custom role, the membership, the warehouse link. Nothing about
 * the access resolution is mocked, so each refusal is the answer production gives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { member } from '@kitstak/db/schema';
import { rolePermissions, userRoles, userWarehouses } from '@/server/db/schema';
import type { AppDb } from '@/server/api/db';
import type { SnapshotCoverage } from '@/server/repositories/reports-inventory';
import { assignRole, seededDb, type SeededDb } from '../foundation-f3/fixtures';

vi.mock('@kitstak/db/forbidden', () => ({ auditForbidden: async () => undefined }));
let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});
// The dashboard's one permission gated part reads snapshot runs. The runs are supplied here so
// the test is about the permission and the cache, not about building a week of inventory.
let coverage: SnapshotCoverage[] = [];
vi.mock('@/server/repositories/reports-inventory', async (original) => ({
  ...(await original<typeof import('@/server/repositories/reports-inventory')>()),
  snapshotCoverage: async () => coverage,
}));

const { signInCookieForUser, forgetSignInCookies } = await import('../../setup/auth-session');
const users = await import('@/app/api/users/route');
const dashboard = await import('@/app/api/dashboard/route');

const BASE = 'http://localhost:3000';
const VIEW = 'settings.users.view';
const SNAPSHOT = 'reports.inventory_snapshot_report.view';

function get(path: string, cookie: string): NextRequest {
  return new NextRequest(`${BASE}${path}`, {
    method: 'GET',
    headers: new Headers({ host: 'localhost:3000', origin: BASE, cookie }),
  });
}

interface DashboardBody {
  readonly data: {
    readonly asOf: string;
    readonly selection: { readonly warehouseIds: readonly string[] };
    readonly snapshotGaps: readonly { readonly warehouseId: string }[];
  };
}

describe('AZ-23 revocation takes effect on the next request (WMS)', { timeout: 120_000 }, () => {
  let viewer: string;
  let cookie: string;
  const list = async () => (await users.GET(get('/api/users', cookie))).status;
  const live = async (query = '') => {
    const response = await dashboard.GET(get(`/api/dashboard${query}`, cookie));
    expect(response.status).toBe(200);
    return ((await response.json()) as DashboardBody).data;
  };

  beforeEach(async () => {
    current = await seededDb();
    viewer = current.ids.viewer;
    cookie = await signInCookieForUser(current.db, viewer);
    coverage = [];
  });
  afterEach(async () => {
    forgetSignInCookies(current.db);
    await current.close();
  });

  it('a removed role assignment is refused with 403 on the next call', async () => {
    expect(await list()).toBe(403);
    await assignRole(current, viewer, 'user-reader', [VIEW]);
    expect(await list()).toBe(200);
    await current.db.delete(userRoles).where(eq(userRoles.userId, viewer));
    expect(await list()).toBe(403);
  });

  it('a custom role that loses the permission is refused with 403 on the next call', async () => {
    await assignRole(current, viewer, 'user-reader', [VIEW]);
    expect(await list()).toBe(200);
    await current.db
      .delete(rolePermissions)
      .where(and(eq(rolePermissions.roleId, 'role-user-reader'), eq(rolePermissions.permission, VIEW)));
    expect(await list()).toBe(403);
  });

  it('a deactivated member is refused on the next call', async () => {
    await assignRole(current, viewer, 'user-reader', [VIEW]);
    expect(await list()).toBe(200);
    const [row] = await current.db.select().from(member).where(eq(member.userId, viewer));
    await current.db
      .update(member)
      .set({ role: `deactivated:${row!.role}` })
      .where(eq(member.userId, viewer));
    expect(await list()).toBe(403);
  });

  it('a deleted member row is refused on the next call', async () => {
    await assignRole(current, viewer, 'user-reader', [VIEW]);
    expect(await list()).toBe(200);
    await current.db.delete(member).where(eq(member.userId, viewer));
    expect(await list()).toBe(403);
  });

  it('a removed warehouse link is out of scope on the next call', async () => {
    expect((await live()).selection.warehouseIds).toEqual([current.ids.wh1]);
    await current.db.delete(userWarehouses).where(eq(userWarehouses.userId, viewer));
    expect((await live()).selection.warehouseIds).toEqual([]);
  });

  it('R4: the cached dashboard drops the snapshot alert as soon as the permission is gone', async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    coverage = [
      {
        warehouseId: current.ids.wh1,
        warehouse: 'W1',
        latestDay: yesterday,
        days: 3,
        missingDays: [yesterday],
      },
    ];
    await assignRole(current, viewer, 'snapshot-reader', [SNAPSHOT]);
    // The cache lives in the module, across the tests of this file: a selection of its own
    // keeps this test from reading an entry another test left behind.
    const selection = `?wh=${current.ids.wh1}`;
    const first = await live(selection);
    expect(first.snapshotGaps.map((gap) => gap.warehouseId)).toEqual([current.ids.wh1]);
    // Warm: the second call is served from the cache (same stamp), alert included.
    const second = await live(selection);
    expect(second.asOf).toBe(first.asOf);
    expect(second.snapshotGaps).toHaveLength(1);
    await current.db
      .delete(rolePermissions)
      .where(
        and(eq(rolePermissions.roleId, 'role-snapshot-reader'), eq(rolePermissions.permission, SNAPSHOT)),
      );
    expect((await live(selection)).snapshotGaps).toEqual([]);
  });
});
