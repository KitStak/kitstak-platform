/**
 * Pins the order of the checks in `defineRoute` (T-13). `tests/unit/foundation-f3/define-route.test.ts`
 * covers what each check answers; this file covers which one answers first. Every check is told to
 * refuse from step n on, and the answer has to be step n's: a check that moves in either direction
 * fails here. The order is this app's own, see the note in `define-route.ts` on why it is not
 * `@kitstak/auth/route-runner`.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const state = vi.hoisted(() => ({
  refused: new Set<string>(),
  ran: [] as string[],
}));
const check = vi.hoisted(() => (name: string) => {
  state.ran.push(name);
  return state.refused.has(name);
});

vi.mock('@kitstak/db/forbidden', () => ({ auditForbidden: async () => undefined }));
vi.mock('./db', () => {
  const get = async () => ({});
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});
vi.mock('@/server/auth/audit', () => ({ writeAudit: async () => undefined }));
vi.mock('@/server/auth/session', () => ({
  readCookie: () => null,
  getRequestSession: async () =>
    check('session')
      ? { ok: false, reason: 'none' }
      : { ok: true, user: { id: 'u1', orgId: 'org-1', email: 'ana@example.com', tenantSchema: 'wms' } },
}));
vi.mock('@/server/auth/entitlements', async () => {
  const { AppError } = await import('./errors');
  return {
    requireWmsEntitlement: async () => {
      if (check('plan')) throw new AppError('ENTITLEMENT_MISSING', 'plan');
      return 'full';
    },
    requirePickerProvider: async () => {
      if (check('provider')) throw new AppError('ENTITLEMENT_MISSING', 'provider');
    },
  };
});
vi.mock('@/server/auth/context', () => ({
  buildAuthContext: async () => {
    check('context');
    return { user: { id: 'u1', email: 'ana@example.com' }, permissions: new Set(['x']), restrictions: [] };
  },
}));
vi.mock('@/server/auth/origin', async (original) => ({
  ...(await original<typeof import('@/server/auth/origin')>()),
  verifyOrigin: () => (check('origin') ? { ok: false, reason: 'cross_origin' } : { ok: true }),
}));
vi.mock('@/server/auth/permissions', async (original) => ({
  ...(await original<typeof import('@/server/auth/permissions')>()),
  allows: () => !check('permission'),
}));
vi.mock('@/server/auth/rate-limit', async (original) => ({
  ...(await original<typeof import('@/server/auth/rate-limit')>()),
  hitRateLimit: async () => ({ allowed: !check('rate'), retryAfterSeconds: 1 }),
}));
vi.mock('@/server/db/sql', async (original) => ({
  ...(await original<typeof import('@/server/db/sql')>()),
  withWriteTx: async (db: unknown, work: (tx: unknown) => Promise<unknown>) => {
    check('transaction');
    return work(db);
  },
}));

const { defineRoute } = await import('./define-route');

/** Each step in order. A step with no status cannot refuse; it only has its place. */
const ORDER = [
  ['session', 401, 'Authentication required'],
  ['plan', 402, 'plan'],
  ['provider', 402, 'provider'],
  ['context', null, ''],
  ['origin', 403, 'Cross-site requests are not allowed'],
  ['permission', 403, 'You do not have permission'],
  ['rate', 429, 'Too many requests'],
  ['params', 400, 'Invalid path: params'],
  ['query', 400, 'Invalid query: query'],
  ['body', 400, 'body'],
  ['transaction', null, ''],
] as const;

/** A schema that is one more check, and says its own name when it refuses. */
const schema = (name: string) => z.unknown().refine(() => !check(name), { error: name });

const handled = vi.fn(async () => ({ done: true }));
const route = defineRoute({
  permission: 'settings.warehouse.edit',
  pickerProvider: () => 'accounts',
  params: schema('params'),
  query: schema('query'),
  body: schema('body'),
  handler: () => handled(),
});

async function call() {
  const response = await route(
    new NextRequest('http://localhost:3000/api/test', { method: 'POST', body: '{}' }),
    { params: Promise.resolve({}) },
  );
  const body = (await response.json()) as { error?: { message: string } };
  return { status: response.status, message: body.error?.message ?? '' };
}

describe('the order of the checks in defineRoute', () => {
  beforeEach(() => {
    state.refused.clear();
    state.ran.length = 0;
    handled.mockClear();
    handled.mockResolvedValue({ done: true });
  });

  it('runs every step once, in order, and then the handler', async () => {
    expect((await call()).status).toBe(200);
    expect(state.ran).toEqual(ORDER.map(([name]) => name));
    expect(handled).toHaveBeenCalledOnce();
  });

  it.each(
    ORDER.map(([name, status, message], index) => ({ name, status, message, index })).filter(
      (step) => step.status !== null,
    ),
  )('$name answers before everything after it', async ({ status, message, index }) => {
    for (const [name] of ORDER.slice(index)) state.refused.add(name);
    const answer = await call();
    expect(answer.status).toBe(status);
    expect(answer.message.startsWith(message)).toBe(true);
    expect(state.ran).toEqual(ORDER.slice(0, index + 1).map(([name]) => name));
    expect(handled).not.toHaveBeenCalled();
  });
});
