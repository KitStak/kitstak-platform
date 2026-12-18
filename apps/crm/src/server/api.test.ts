import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const sessionMock = vi.hoisted(() => ({
  getSessionFromHeaders: vi.fn(),
  findOrgMembership: vi.fn(),
}));
const platformToken = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/platform-token', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/platform-token')>()),
  authenticatePlatformToken: platformToken,
}));
const auditMock = vi.hoisted(() => ({ recordAudit: vi.fn().mockResolvedValue(undefined) }));
const passwordChangeMock = vi.hoisted(() => ({ mustChangePassword: vi.fn().mockResolvedValue(false) }));

vi.mock('@/server/auth/session', () => sessionMock);
vi.mock('@/server/audit', () => auditMock);
vi.mock('@/server/auth/password-change', () => passwordChangeMock);
const execute = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock('@/server/db', () => ({ db: { execute } }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => ['http://localhost:3100'] }));
// The org IP allow-list stage reads org metadata through the real `db`; stub it as "disabled".
vi.mock('@/server/services/admin-org', () => ({
  enforceNetworkPolicy: vi.fn().mockResolvedValue(undefined),
}));

const { withApi, apiResult } = await import('./api');
const { NotFoundError } = await import('./http/errors');

const USER = { id: '11111111-1111-4111-8111-111111111111', name: 'Ana', email: 'ana@example.com' };
const ORG_ID = '22222222-2222-4222-8222-222222222222';

function membership(role: 'owner' | 'viewer') {
  return {
    organization: { id: ORG_ID, name: 'Acme', slug: 'acme', logo: null },
    memberId: 'm1',
    roles: [role],
    role,
    permissions: [],
  };
}

function request(method: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request('http://localhost:3100/api/v1/test?limit=5', {
    method,
    headers: {
      'x-org-id': ORG_ID,
      ...(body === undefined ? {} : { 'content-type': 'application/json', origin: 'http://localhost:3100' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const noParams = { params: Promise.resolve({}) };

async function json(response: Response) {
  return (await response.json()) as { ok: boolean; data?: unknown; meta?: unknown; error?: { code: string } };
}

beforeEach(() => {
  // These suites test the API envelope, not the billing gate: keep the module gate open even when
  // the run sets ENTITLEMENTS_DEV_ALLOW_ALL=0 (the entitlement tests cover the gate on their own).
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  sessionMock.getSessionFromHeaders.mockResolvedValue({ user: USER, session: { id: 's1' } });
  sessionMock.findOrgMembership.mockResolvedValue(membership('owner'));
  auditMock.recordAudit.mockClear();
  execute.mockClear();
  passwordChangeMock.mustChangePassword.mockResolvedValue(false);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('withApi', () => {
  it('wraps handler output in the success envelope with request id and no-store', async () => {
    const handler = withApi({ permission: 'board:read', rateLimit: false }, async (ctx) => ({
      orgId: ctx.org.organization.id,
    }));
    const response = await handler(request('GET'), noParams);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(await json(response)).toEqual({ ok: true, data: { orgId: ORG_ID } });
  });

  it('returns a 402 for a full seat allocation while keeping billing permissions at 403', async () => {
    const billing = await import('@kitstak/billing/server');
    const seats = vi.spyOn(billing, 'checkSeatAvailable').mockResolvedValue({
      ok: false,
      code: 'seat_limit',
      limit: 4,
      used: 4,
      pulseOnly: false,
      message: 'All 4 seats are in use. Add a seat in Billing, then invite again.',
    });
    const { assertSeatAvailable, assertMayChangeBillingManager } = await import('./services/seat-limit');
    const ctx: import('./services/context').ServiceContext = {
      db: { execute: async () => [{ ok: true }] } as unknown as import('./db').Executor,
      roles: ['admin'],
      userId: null,
      orgId: ORG_ID,
    };
    try {
      const invite = withApi({ permission: 'session', rateLimit: false }, async () =>
        assertSeatAvailable(ctx, { role: 'member' }),
      );
      const denied = await invite(request('POST', {}), noParams);
      expect(denied.status).toBe(402);
      expect(await json(denied)).toMatchObject({
        ok: false,
        error: {
          code: 'SEAT_LIMIT_REACHED',
          details: { reason: 'seat_limit', code: 'SEAT_LIMIT_REACHED', limit: 4, used: 4, canManage: false },
        },
      });
      const change = withApi({ permission: 'session', rateLimit: false }, async () =>
        assertMayChangeBillingManager(ctx, { userId: USER.id, role: billing.BILLING_ONLY_ROLE }),
      );
      expect((await change(request('POST', {}), noParams)).status).toBe(403);
    } finally {
      seats.mockRestore();
    }
  });

  it('supports meta and custom status via apiResult', async () => {
    const handler = withApi(
      { permission: 'session', rateLimit: false, query: z.object({ limit: z.coerce.number() }) },
      async (ctx) => apiResult([ctx.query.limit], { meta: { nextCursor: null }, status: 201 }),
    );
    const response = await handler(request('GET'), noParams);
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({ ok: true, data: [5], meta: { nextCursor: null } });
  });

  it('returns 401 when unauthenticated', async () => {
    sessionMock.getSessionFromHeaders.mockResolvedValue(null);
    const response = await withApi({ permission: 'session', rateLimit: false }, async () => 'x')(
      request('GET'),
      noParams,
    );
    expect(response.status).toBe(401);
    expect((await json(response)).error?.code).toBe('UNAUTHENTICATED');
  });

  it('blocks a session that still has an administrator-set password, before the handler runs', async () => {
    passwordChangeMock.mustChangePassword.mockResolvedValue(true);
    const handler = vi.fn(async () => 'x');
    const response = await withApi({ permission: 'board:read', rateLimit: false }, handler)(
      request('GET'),
      noParams,
    );

    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    expect(passwordChangeMock.mustChangePassword).toHaveBeenCalledWith(USER.id);
  });

  it('does not check for a required password change on a public endpoint', async () => {
    passwordChangeMock.mustChangePassword.mockClear();
    const response = await withApi(
      { permission: 'public', auth: 'none', org: 'none', rateLimit: false },
      async () => 'x',
    )(new Request('http://localhost:3100/api/v1/test'), noParams);

    expect(response.status).toBe(200);
    expect(passwordChangeMock.mustChangePassword).not.toHaveBeenCalled();
  });

  it('returns 404 for non-members so org ids cannot be probed', async () => {
    sessionMock.findOrgMembership.mockResolvedValue(null);
    const response = await withApi({ permission: 'board:read', rateLimit: false }, async () => 'x')(
      request('GET'),
      noParams,
    );
    expect(response.status).toBe(404);
  });

  it('returns 400 ORG_REQUIRED when an org-scoped call names no organization', async () => {
    const response = await withApi({ permission: 'board:read', rateLimit: false }, async () => 'x')(
      new Request('http://localhost:3100/api/v1/test'),
      noParams,
    );
    expect(response.status).toBe(400);
    expect((await json(response)).error?.code).toBe('ORG_REQUIRED');
    expect(sessionMock.findOrgMembership).not.toHaveBeenCalled();
  });

  it('enforces RBAC and audits the denial', async () => {
    sessionMock.findOrgMembership.mockResolvedValue(membership('viewer'));
    const response = await withApi({ permission: 'item:write', rateLimit: false }, async () => 'x')(
      request('POST', {}),
      noParams,
    );
    expect(response.status).toBe(403);
    expect(auditMock.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.forbidden' }));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('records a resolved token scope refusal before membership lookup', async () => {
    platformToken.mockResolvedValueOnce({ orgId: ORG_ID, session: { user: USER }, scopes: [] });
    sessionMock.findOrgMembership.mockClear();
    const response = await withApi(
      { permission: 'board:read', platformToken: { level: 'read' }, rateLimit: false },
      async () => 'x',
    )(request('GET', undefined, { authorization: 'Bearer ks_pat_fixture' }), noParams);
    expect(response.status).toBe(403);
    expect(sessionMock.findOrgMembership).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('blocks cross-origin mutations', async () => {
    const response = await withApi({ permission: 'session', rateLimit: false }, async () => 'x')(
      request('POST', {}, { origin: 'https://evil.test' }),
      noParams,
    );
    expect(response.status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });

  it('validates params and body with Zod (422 with issues)', async () => {
    const handler = withApi(
      {
        permission: 'item:write',
        rateLimit: false,
        params: z.object({ id: z.uuid() }),
        body: z.object({ name: z.string().min(1) }),
      },
      async (ctx) => ({ id: ctx.params.id, name: ctx.body.name }),
    );
    const bad = await handler(request('POST', { name: '' }), { params: Promise.resolve({ id: 'nope' }) });
    expect(bad.status).toBe(422);
    const good = await handler(request('POST', { name: 'Deal' }), {
      params: Promise.resolve({ id: USER.id }),
    });
    expect(await json(good)).toEqual({ ok: true, data: { id: USER.id, name: 'Deal' } });
  });

  it('maps thrown AppErrors and hides unexpected errors', async () => {
    const notFound = await withApi({ permission: 'session', rateLimit: false }, async () => {
      throw new NotFoundError('Board');
    })(request('GET'), noParams);
    expect(notFound.status).toBe(404);

    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const crash = await withApi({ permission: 'session', rateLimit: false }, async () => {
      throw new Error('db password=hunter2');
    })(request('GET'), noParams);
    expect(crash.status).toBe(500);
    expect(JSON.stringify(await json(crash))).not.toContain('hunter2');
    expect(stderr).toHaveBeenCalled();
  });

  it('records configured audit events on success', async () => {
    const handler = withApi(
      {
        permission: 'board:delete',
        rateLimit: false,
        audit: { action: 'board.deleted', target: () => ({ type: 'board', id: 'b1' }) },
      },
      async () => null,
    );
    const response = await handler(
      request('DELETE', undefined, { origin: 'http://localhost:3100' }),
      noParams,
    );
    expect(response.status).toBe(200);
    expect(auditMock.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'board.deleted',
        targetType: 'board',
        targetId: 'b1',
        orgId: ORG_ID,
        actorId: USER.id,
      }),
    );
  });

  it('rate limits per user and sets RateLimit headers', async () => {
    sessionMock.getSessionFromHeaders.mockResolvedValue({
      user: { ...USER, id: crypto.randomUUID() },
      session: {},
    });
    const handler = withApi({ permission: 'session', rateLimit: 'auth' }, async () => 'ok');
    let last: Response | undefined;
    for (let i = 0; i < 11; i += 1) last = await handler(request('GET'), noParams);
    expect(last?.status).toBe(429);
    expect(last?.headers.get('retry-after')).toBeTruthy();
  });

  it('passes raw Responses through', async () => {
    const response = await withApi(
      { permission: 'public', auth: 'none', org: 'none', rateLimit: false },
      async () => new Response('stream'),
    )(request('GET'), noParams);
    expect(await response.text()).toBe('stream');
    expect(response.headers.get('x-request-id')).toBeTruthy();
  });
});

const picker = vi.hoisted(() => ({
  access: vi.fn(),
  options: vi.fn(async () => ({ projects: [], people: [] })),
}));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: picker.access,
}));
vi.mock('@/server/services/projects-bridge', () => ({ getProjectOptions: picker.options }));

describe('ADR-017 forced Projects picker reads', () => {
  const path = 'http://localhost:3100/api/v1/crm/projects/options';
  async function options() {
    const { GET } = await import('@/app/api/v1/crm/projects/options/route');
    return GET(new Request(path, { headers: { 'x-org-id': ORG_ID } }), noParams);
  }
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    picker.options.mockClear();
  });
  it('names Projects in the 402 when it is locked or absent', async () => {
    picker.access.mockImplementation(async (_db, _org, module) => (module === 'crm' ? 'full' : 'locked'));
    const res = await options();
    expect(res.status).toBe(402);
    expect(await json(res)).toMatchObject({
      ok: false,
      error: { code: 'entitlement.missing', module: 'projects' },
    });
    expect(picker.access).toHaveBeenCalledWith(expect.anything(), ORG_ID, 'projects', 'projects.app');
    expect(picker.options).not.toHaveBeenCalled();
  });
  it('checks provider access before permission and still refuses an ungranted reader', async () => {
    sessionMock.findOrgMembership.mockResolvedValue({ ...membership('viewer'), assignments: [] });
    picker.access.mockImplementation(async (_db, _org, module) => (module === 'crm' ? 'full' : 'locked'));
    expect((await options()).status).toBe(402);
    picker.access.mockResolvedValue('full');
    expect((await options()).status).toBe(403);
    expect(picker.options).not.toHaveBeenCalled();
  });
  it.each(['read_only', 'full'])('preserves service checks at %s', async (access) => {
    picker.access.mockResolvedValue(access);
    expect((await options()).status).toBe(200);
    expect(picker.options).toHaveBeenCalledOnce();
  });
});
