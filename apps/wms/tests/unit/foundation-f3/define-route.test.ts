import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { dbAll } from '@/server/db/sql';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { auditLog, users, warehouses } from '@/server/db/schema';
import type { AppDb } from '@/server/api/db';
import { assignRole, seededDb, type SeededDb } from './fixtures';

const auditForbidden = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@kitstak/db/forbidden', () => ({ auditForbidden }));
let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { defineRoute } = await import('@/server/api/define-route');
const { created, listResult } = await import('@/server/api/envelope');
const { AppError } = await import('@/server/api/errors');
const { signInCookieForUser, forgetSignInCookies } = await import('../../setup/auth-session');

const BASE = 'http://localhost:3000';

async function cookieFor(userId: string): Promise<string> {
  return await signInCookieForUser(current.db, userId);
}

function request(
  method: string,
  path: string,
  // csrf:false now means "simulate a cross-site request" (the token is retired; the
  // same-origin check is the mutation guard — blueprint §1.4).
  opts: { cookie?: string; csrf?: false; body?: unknown } = {},
): NextRequest {
  const headers = new Headers({
    host: 'localhost:3000',
    origin: opts.csrf === false ? 'https://evil.example' : BASE,
  });
  if (opts.cookie) headers.set('cookie', opts.cookie);
  if (opts.body !== undefined) headers.set('content-type', 'application/json');
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

const listRoute = defineRoute({
  permission: 'settings.warehouse.edit',
  handler: async ({ db, grid }) => {
    const query = grid();
    const rows = await db.select({ id: warehouses.id }).from(warehouses);
    return listResult(rows, { total: rows.length, page: query.page, pageSize: query.pageSize });
  },
});

const createRoute = defineRoute({
  permission: 'session',
  body: z.object({ code: z.string().min(1), name: z.string().min(1) }),
  handler: async ({ db, body }) => {
    await db.insert(warehouses).values({
      id: `wh-${body.code}`,
      code: body.code,
      name: body.name,
      addressLine: 'a',
      city: 'c',
      state: 's',
    });
    if (body.name === 'boom') throw new AppError('RULE_VIOLATION', 'Not allowed');
    return created({ id: `wh-${body.code}` });
  },
});

describe('defineRoute', () => {
  beforeEach(async () => {
    current = await seededDb();
  });
  afterEach(async () => {
    forgetSignInCookies(current.db);
    await current.close();
  });

  it('T-08 masks carrier fields and metadata when any assigned role restricts them', async () => {
    const record = {
      tracking: 'ok',
      shippingCost: 49,
      carrier_account_number: 'private',
      payorAccountNumber: 'hidden',
      rateShoppingName: 'private quote',
      carrierAccounts: [{ label: 'hidden' }],
      isRateShopped: true,
      history: [
        {
          field: 'thirdPartyAccounts',
          fromValue: 'secret',
          toValue: 'private',
          message: 'secret to private',
        },
      ],
      'shipment.rateQuotes.amount': 15,
    };
    const endpoint = defineRoute({
      permission: 'fulfillment.shipment_orders.view',
      handler: async () =>
        listResult([record], { page: 1, pageSize: 1, total: 1, totals: { carrierCost: 49 } }),
    });
    const read = async (id: string) =>
      json(await endpoint(request('GET', '/api/orders', { cookie: await cookieFor(id) })));
    const id = current.ids.viewer;
    await assignRole(current, id, 'sales', ['fulfillment.shipment_orders.view']);
    expect(await read(id)).toMatchObject({ data: [record] });
    await assignRole(
      current,
      id,
      'limited',
      [],
      ['carrier_cost', 'carrier_account_data', 'rate_shopping_data'],
    );
    expect(await read(id)).toMatchObject({
      data: [
        {
          tracking: 'ok',
          shippingCost: null,
          carrier_account_number: null,
          payorAccountNumber: null,
          rateShoppingName: null,
          carrierAccounts: [],
          isRateShopped: null,
          history: [
            {
              field: 'thirdPartyAccounts',
              fromValue: null,
              toValue: null,
              message: 'Restricted field changed',
            },
          ],
          'shipment.rateQuotes.amount': null,
        },
      ],
      meta: { totals: { carrierCost: null } },
      hiddenFields: expect.arrayContaining(['carrier_cost', 'carrier_account_data', 'rate_shopping_data']),
    });
    expect(await read(current.ids.admin)).toMatchObject({ data: [record] });
  }, 120000);
  it('T-08 products picker checks live role grants on every request', async () => {
    const { GET } = await import('@/app/api/pickers/products/route');
    const path = '/api/pickers/products';
    const cookie = await cookieFor(current.ids.viewer);
    const admin = await cookieFor(current.ids.admin);
    for (const [session, status] of [
      [undefined, 401],
      [admin, 200],
      [cookie, 200],
    ] as const) {
      expect((await GET(request('GET', path, session ? { cookie: session } : {}))).status).toBe(status);
    }
    await assignRole(current, current.ids.viewer, 'self-only', []);
    const denied = await GET(request('GET', path, { cookie }));
    expect(denied.status).toBe(403);
    expect(await json(denied)).toMatchObject({ success: false, code: 'FORBIDDEN' });
  }, 60_000);

  it('denies every resource picker to a signed-in user with only self-service rights', async () => {
    await assignRole(current, current.ids.viewer, 'self-only', []);
    const cookie = await cookieFor(current.ids.viewer);
    const pickers = [
      await import('@/app/api/pickers/products/route'),
      await import('@/app/api/pickers/customers/route'),
      await import('@/app/api/pickers/locations/route'),
      await import('@/app/api/pickers/lps/route'),
      await import('@/app/api/pickers/shipment-packages/route'),
      await import('@/app/api/pickers/carrier-services/route'),
      await import('@/app/api/pickers/jobs/route'),
      await import('@/app/api/pickers/orders/route'),
      await import('@/app/api/pickers/orders/grid/route'),
      await import('@/app/api/pickers/vendors/route'),
      await import('@/app/api/pickers/users/route'),
    ];
    for (const picker of pickers) {
      const response = await picker.GET(request('GET', '/api/pickers/test', { cookie }));
      expect(response.status).toBe(403);
    }
  }, 60_000);

  it('401 without a session, 200 with one (envelope + meta)', async () => {
    expect((await listRoute(request('GET', '/api/wh'))).status).toBe(401);
    const res = await listRoute(
      request('GET', '/api/wh?ps=300', { cookie: await cookieFor(current.ids.admin) }),
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ success: true, meta: { total: 2, page: 1, pageSize: 300 } });
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  // CFG-10, N-6 (CONFIGURATION_MATRIX.md 4.3): the WMS has its own API users and no platform tokens.
  it('N-6: a bearer token is not a way in, and no WMS code reads platform API tokens', async () => {
    const headers = {
      host: 'localhost:3000',
      origin: BASE,
      authorization: `Bearer ks_pat_${'a'.repeat(43)}`,
    };
    const call = async (extra: Record<string, string> = {}) =>
      (await listRoute(new NextRequest(`${BASE}/api/x`, { headers: { ...headers, ...extra } }))).status;
    expect(await call()).toBe(401);
    expect(await call({ cookie: await cookieFor(current.ids.admin) })).toBe(200);
    // This database has no token table, so a live token is ruled out in the code: nothing looks one up.
    const src = join(process.cwd(), 'src');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(100);
    expect(
      files.filter((f) =>
        /api-tokens?\b|api_tokens|agent-endpoint|isPlatformBearer|ks_pat_/.test(
          readFileSync(join(src, f), 'utf8'),
        ),
      ),
    ).toEqual([]);
  });

  it('attributes missing profile and warehouse refusals only to the verified active membership', async () => {
    const { member, organization, session, userProfiles } = await import('@kitstak/db/schema');
    const userId = current.ids.viewer;
    const cookie = await cookieFor(userId);
    const [platform] = await current.db.select().from(member).where(eq(member.userId, userId));
    const [empty] = await current.db
      .insert(organization)
      .values({ name: 'Second', slug: 'second', createdAt: new Date() })
      .returning();
    await current.db
      .insert(member)
      .values({ userId, organizationId: empty!.id, role: 'member', createdAt: new Date() });
    await current.db.delete(userProfiles).where(eq(userProfiles.userId, userId));
    const refused = async (activeOrganizationId: string | null) => {
      await current.db.update(session).set({ activeOrganizationId }).where(eq(session.userId, userId));
      auditForbidden.mockClear();
      const res = await listRoute(request('GET', '/api/wh', { cookie }));
      expect(res.status).toBe(403);
      return json(res);
    };
    for (const orgId of [platform!.organizationId, empty!.id]) {
      const response = await refused(orgId);
      expect(response).toMatchObject({ code: 'FORBIDDEN' });
      expect(response.error).toMatchObject({
        message: expect.stringContaining(orgId === empty!.id ? 'does not have' : 'add your WMS profile'),
      });
      expect(auditForbidden).toHaveBeenCalledTimes(1);
      expect(auditForbidden).toHaveBeenCalledWith('wms', userId, orgId, expect.any(Function));
    }
    for (const id of [null, crypto.randomUUID()]) {
      await refused(id);
      expect(auditForbidden).not.toHaveBeenCalled();
    }
    await current.db
      .update(member)
      .set({ role: 'deactivated:member' })
      .where(eq(member.organizationId, empty!.id));
    await refused(empty!.id);
    expect(auditForbidden).not.toHaveBeenCalled();
  });

  it('403 + audit row when the permission is missing', async () => {
    auditForbidden.mockClear();
    const res = await listRoute(request('GET', '/api/wh', { cookie: await cookieFor(current.ids.viewer) }));
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ success: false, code: 'FORBIDDEN' });
    expect(auditForbidden).toHaveBeenCalledTimes(1);
    expect(auditForbidden).toHaveBeenCalledWith(
      'wms',
      current.ids.viewer,
      expect.any(String),
      expect.any(Function),
    );
    expect(
      (await current.db.select().from(auditLog)).some((a) => a.action === 'security.permission_denied'),
    ).toBe(true);
  });

  it('400 VALIDATION for a malformed grid query', async () => {
    const res = await listRoute(
      request('GET', '/api/wh?f.x=bogus:1', { cookie: await cookieFor(current.ids.admin) }),
    );
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ code: 'VALIDATION' });
  });

  it('rejects cross-site mutations (403 + audit)', async () => {
    const res = await createRoute(
      request('POST', '/api/wh', {
        cookie: await cookieFor(current.ids.admin),
        csrf: false,
        body: { code: 'W9', name: 'X' },
      }),
    );
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: 'CSRF' });
    expect(
      (await current.db.select().from(auditLog)).some((a) => a.action === 'security.csrf_rejected'),
    ).toBe(true);
  });

  it('validates bodies and returns fieldErrors', async () => {
    const res = await createRoute(
      request('POST', '/api/wh', { cookie: await cookieFor(current.ids.admin), body: { code: '' } }),
    );
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(Object.keys(body.fieldErrors as object).sort()).toEqual(['code', 'name']);
  });

  it('commits on success (201) and rolls back on a domain error', async () => {
    const cookie = await cookieFor(current.ids.admin);
    expect(
      (await createRoute(request('POST', '/api/wh', { cookie, body: { code: 'W9', name: 'Nine' } }))).status,
    ).toBe(201);
    const failed = await createRoute(
      request('POST', '/api/wh', { cookie, body: { code: 'W8', name: 'boom' } }),
    );
    expect(failed.status).toBe(422);
    expect(await json(failed)).toMatchObject({
      code: 'RULE_VIOLATION',
      error: { code: 'RULE_VIOLATION', message: 'Not allowed' },
    });
    const codes = (await current.db.select({ code: warehouses.code }).from(warehouses)).map((r) => r.code);
    expect(codes).toContain('W9');
    expect(codes).not.toContain('W8');
  });

  it('deactivating a user kills their session on the next request', async () => {
    const cookie = await cookieFor(current.ids.admin);
    expect((await listRoute(request('GET', '/api/wh', { cookie }))).status).toBe(200);
    await current.db.update(users).set({ isActive: false }).where(eq(users.id, current.ids.admin));
    expect((await listRoute(request('GET', '/api/wh', { cookie }))).status).toBe(401);
  });

  it('never leaks internal error details', async () => {
    const broken = defineRoute({
      permission: 'public',
      auth: 'public',
      handler: () => {
        throw new Error('SQLITE_IOERR /secret/path');
      },
    });
    const res = await broken(request('GET', '/api/x'));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret');
    expect(text).toContain('Internal server error');
  });

  it('rate limits mutations per user', async () => {
    const limited = defineRoute({
      permission: 'session',
      rateLimit: { name: 't', limit: 1, windowMs: 60_000 },
      transaction: false,
      handler: () => ({ ok: true }),
    });
    const cookie = await cookieFor(current.ids.admin);
    expect((await limited(request('POST', '/api/t', { cookie, body: {} }))).status).toBe(200);
    const second = await limited(request('POST', '/api/t', { cookie, body: {} }));
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBeTruthy();
  });

  it('runs async mutation handlers in one transaction holding the app write lock', async () => {
    const asyncTx = defineRoute({
      permission: 'session',
      handler: async ({ db }) => {
        const locks = await dbAll<{ objid: number }>(
          db,
          sql`SELECT objid::int8 AS objid FROM pg_locks WHERE locktype = 'advisory' AND granted`,
        );
        await db.update(warehouses).set({ name: 'Renamed in tx' }).where(eq(warehouses.id, current.ids.wh1));
        return { locked: locks.length > 0 };
      },
    });
    const res = await asyncTx(
      request('POST', '/api/t', { cookie: await cookieFor(current.ids.admin), body: {} }),
    );
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ locked: true });
    const [wh] = await current.db.select().from(warehouses).where(eq(warehouses.id, current.ids.wh1));
    expect(wh?.name).toBe('Renamed in tx');
  });

  it('rolls the whole transaction back when an async handler throws', async () => {
    const failing = defineRoute({
      permission: 'session',
      handler: async ({ db }) => {
        await db
          .update(warehouses)
          .set({ name: 'Never committed' })
          .where(eq(warehouses.id, current.ids.wh1));
        throw new AppError('CONFLICT', 'stale');
      },
    });
    const res = await failing(
      request('POST', '/api/t', { cookie: await cookieFor(current.ids.admin), body: {} }),
    );
    expect(res.status).toBe(409);
    const [wh] = await current.db.select().from(warehouses).where(eq(warehouses.id, current.ids.wh1));
    expect(wh?.name).not.toBe('Never committed');
  });
});
