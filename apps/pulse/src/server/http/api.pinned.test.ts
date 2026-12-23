/**
 * Pins what Pulse's `apiRoute` does, step by step, so a move of the plumbing (T-13) cannot change
 * the order of the checks, the status, body or headers of an answer, or what is audited, without a
 * failing test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const steps: string[] = [];
const CONTEXT = {
  session: null,
  user: { id: '00000000-0000-4000-8000-000000000001', name: 'Ada Lovelace', email: 'ada@example.com' },
  org: { id: '00000000-0000-4000-8000-000000000002', slug: 'acme', name: 'Acme' },
  orgRole: 'owner',
  orgs: [],
};
const CTX = {
  orgId: CONTEXT.org.id,
  orgSlug: 'acme',
  userId: CONTEXT.user.id,
  userName: 'Ada Lovelace',
  orgRole: 'owner',
  signedInAt: null,
  actorKind: 'user',
};
const APP = 'https://pulse.kitstak.test';
const SIBLING = 'https://portal.kitstak.test';
const CORS = {
  'access-control-allow-origin': SIBLING,
  'access-control-allow-credentials': 'true',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'Content-Type',
  'access-control-max-age': '600',
  vary: 'Origin',
};
const CROSS_SITE = 'This request came from a site that is not allowed to change your data.';

const getApiContext = vi.fn<(...args: unknown[]) => Promise<typeof CONTEXT | null>>(
  async () => (steps.push('context'), CONTEXT),
);
const auditDenied = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('audit'));
const assertPlanAllows = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('plan'));
const requirePermission = vi.fn<(...args: unknown[]) => Promise<void>>(
  async () => void steps.push('permission'),
);
const assertAddressRefsReadable = vi.fn<(...args: unknown[]) => Promise<void>>(
  async () => void steps.push('address'),
);
const orgModuleAccess = vi.fn<(...args: unknown[]) => Promise<string>>(
  async () => (steps.push('provider'), 'full'),
);

vi.mock('@/server/session', () => ({
  getApiContext: (...args: unknown[]) => getApiContext(...args),
  auditDenied: (...args: unknown[]) => auditDenied(...args),
}));
vi.mock('@/server/plan-gate', async () => ({
  assertPlanAllows: (...args: unknown[]) => assertPlanAllows(...args),
  isPlanSafeMethod: (await import('@kitstak/auth/request-guards')).isSafeMethod,
}));
vi.mock('@/server/request-permission', () => ({
  requirePermission: (...args: unknown[]) => requirePermission(...args),
}));
vi.mock('@/server/entitlements', () => ({
  orgModuleAccess: (...args: unknown[]) => orgModuleAccess(...args),
}));
vi.mock('@/server/domain/deleted', () => ({
  assertAddressRefsReadable: (...args: unknown[]) => assertAddressRefsReadable(...args),
}));
vi.mock('@/server/env', () => ({ trustedOrigins: () => [SIBLING] }));
vi.mock('@/server/db/scope', async (original) => ({
  ...(await original<typeof import('@/server/db/scope')>()),
  withOrg: (orgId: string, work: () => Promise<unknown>) => (steps.push(`scope:${orgId}`), work()),
}));

const { apiRoute, corsPreflight, csvResponse, errorResponse, withMeta } = await import('./api');
const { DomainError, forbidden } = await import('@/server/errors');

function call(method = 'GET', headers: Record<string, string> = {}, path = '/api/v1/people?job=J-1') {
  return new Request(`${APP}${path}`, { method, headers });
}
const NO_ROUTE = undefined as unknown as { params: Promise<Record<string, never>> };
const answer = async (response: Response) => ({
  status: response.status,
  body: (await response.json()) as unknown,
  headers: Object.fromEntries(response.headers),
});
const JSON_ONLY = { 'content-type': 'application/json' };

beforeEach(() => {
  steps.length = 0;
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());

describe('Pulse apiRoute', () => {
  it('runs session, plan gate, org scope, permission, address check, handler, and answers { data }', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), { people: 3 }));
    const request = call();
    const response = await apiRoute(handler, { permission: 'pulse:read' })(request, NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 200,
      body: { data: { people: 3 } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', `scope:${CONTEXT.org.id}`, 'permission', 'address', 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: false });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'pulse:read');
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(Object.keys(args).sort()).toEqual(['context', 'ctx', 'params', 'request', 'searchParams']);
    expect(args.ctx).toEqual(CTX);
    expect(args.context).toBe(CONTEXT);
    expect(args.request).toBe(request);
    expect(args.params).toEqual({});
    expect((args.searchParams as URLSearchParams).get('job')).toBe('J-1');
    expect(assertAddressRefsReadable).toHaveBeenCalledWith(CTX, args.searchParams);
    expect(orgModuleAccess).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('waits for the route params and hands them to the handler', async () => {
    const handler = vi.fn(async ({ params }: { params: { id: string } }) => params.id);
    const response = await apiRoute<{ id: string }>(handler, { permission: 'pulse:read' })(call(), {
      params: Promise.resolve({ id: 'p1' }),
    });
    expect(await answer(response)).toEqual({ status: 200, body: { data: 'p1' }, headers: JSON_ONLY });
  });

  it('answers null for no data, and puts meta next to data', async () => {
    const empty = await apiRoute(async () => undefined, { permission: 'pulse:read' })(call(), NO_ROUTE);
    expect(await answer(empty)).toEqual({ status: 200, body: { data: null }, headers: JSON_ONLY });
    const paged = await apiRoute(async () => withMeta([1, 2], { total: 9 }), { permission: 'pulse:read' })(
      call(),
      NO_ROUTE,
    );
    expect(await answer(paged)).toEqual({
      status: 200,
      body: { data: [1, 2], meta: { total: 9 } },
      headers: JSON_ONLY,
    });
    const none = await apiRoute(async () => withMeta(undefined, { total: 0 }), { permission: 'pulse:read' })(
      call(),
      NO_ROUTE,
    );
    expect(await answer(none)).toEqual({
      status: 200,
      body: { data: null, meta: { total: 0 } },
      headers: JSON_ONLY,
    });
  });

  it('asks the plan gate for a write on every method but GET, HEAD and OPTIONS, unless planRead', async () => {
    const route = apiRoute(async () => 1, { permission: 'pulse:read' });
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      assertPlanAllows.mockClear();
      await route(call(method), NO_ROUTE);
      expect(assertPlanAllows, method).toHaveBeenCalledWith(CONTEXT.org.id, { write: true });
    }
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      assertPlanAllows.mockClear();
      await route(call(method), NO_ROUTE);
      expect(assertPlanAllows, method).toHaveBeenCalledWith(CONTEXT.org.id, { write: false });
    }
    assertPlanAllows.mockClear();
    await apiRoute(async () => 1, { permission: 'pulse:read', planRead: true })(call('POST'), NO_ROUTE);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: false });
  });

  it('refuses a write from another site before it reads the session, with no audit row', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'pulse:read' });
    const refused = await route(call('POST', { origin: 'https://evil.example' }), NO_ROUTE);
    expect(await answer(refused)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: CROSS_SITE } },
      headers: JSON_ONLY,
    });
    const marked = await route(call('POST', { 'sec-fetch-site': 'cross-site' }), NO_ROUTE);
    expect(marked.status).toBe(403);
    expect(steps).toEqual([]);
    expect(getApiContext).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets a write through from the app itself and from a trusted sibling, and any read', async () => {
    const route = apiRoute(async () => 1, { permission: 'pulse:read' });
    expect((await route(call('POST', { origin: APP }), NO_ROUTE)).status).toBe(200);
    expect((await route(call('POST', { origin: SIBLING }), NO_ROUTE)).status).toBe(200);
    expect((await route(call('POST'), NO_ROUTE)).status).toBe(200);
    expect((await route(call('GET', { origin: 'https://evil.example' }), NO_ROUTE)).status).toBe(200);
  });

  it('answers 401 when nobody is signed in, before the plan gate', async () => {
    getApiContext.mockImplementationOnce(async () => (steps.push('context'), null));
    const handler = vi.fn();
    const response = await apiRoute(handler, { permission: 'pulse:read' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to KitStak to continue.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context']);
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not audit a refusal thrown by the session itself', async () => {
    getApiContext.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not a member.'));
    const response = await apiRoute(vi.fn(), { permission: 'pulse:read' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not a member.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual([]);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('stops at the plan gate with 402 and its code, without a permission check or an audit row', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'pulse:read' });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Pulse is not in the plan.'));
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'NOT_ENTITLED', message: 'Pulse is not in the plan.' } },
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('plan.read_only', 'View only.'));
    expect(await answer(await route(call('POST'), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'plan.read_only', message: 'View only.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'context']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('checks the sibling app a route asks for after the plan gate and before the org scope', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), 1));
    const provider = vi.fn((query: URLSearchParams) => (query.get('from') === 'crm' ? 'crm' : undefined));
    const route = apiRoute(handler, { permission: 'pulse:read', provider });
    await route(call('GET', {}, '/api/v1/x?from=crm'), NO_ROUTE);
    expect(steps).toEqual([
      'context',
      'plan',
      'provider',
      `scope:${CONTEXT.org.id}`,
      'permission',
      'address',
      'handler',
    ]);
    expect(orgModuleAccess).toHaveBeenCalledWith(CONTEXT.org.id, 'crm', 'crm.app');

    steps.length = 0;
    orgModuleAccess.mockImplementationOnce(async () => (steps.push('provider'), 'locked'));
    const locked = await route(call('GET', {}, '/api/v1/x?from=crm'), NO_ROUTE);
    expect(await answer(locked)).toEqual({
      status: 402,
      body: { error: { code: 'NOT_ENTITLED', message: 'That app is unavailable for this workspace.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', 'provider']);
    expect(auditDenied).not.toHaveBeenCalled();

    steps.length = 0;
    orgModuleAccess.mockClear();
    await route(call('GET', {}, '/api/v1/x'), NO_ROUTE);
    expect(orgModuleAccess).not.toHaveBeenCalled();
    expect(steps).toEqual(['context', 'plan', `scope:${CONTEXT.org.id}`, 'permission', 'address', 'handler']);
  });

  it('audits a refused permission and a refusal thrown by the handler, after the answer is built', async () => {
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    const handler = vi.fn();
    const response = await apiRoute(handler, { permission: 'money:read' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not yours.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', `scope:${CONTEXT.org.id}`, 'audit']);
    expect(assertAddressRefsReadable).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);

    const refused = await apiRoute(
      async () => {
        throw new DomainError('FORBIDDEN', 'Not this one.');
      },
      { permission: 'pulse:read' },
    )(call(), NO_ROUTE);
    expect(refused.status).toBe(403);
    expect(auditDenied).toHaveBeenCalledTimes(2);
  });

  it('answers a missing address record with 404 and no audit row, without running the handler', async () => {
    assertAddressRefsReadable.mockRejectedValueOnce(new DomainError('NOT_FOUND', 'That job is gone.'));
    const handler = vi.fn();
    const response = await apiRoute(handler, { permission: 'pulse:read' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'That job is gone.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', `scope:${CONTEXT.org.id}`, 'permission']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('answers a domain error from the handler with its status, code, words and fields', async () => {
    const failing = (error: Error) =>
      apiRoute(
        async () => {
          throw error;
        },
        { permission: 'pulse:read' },
      )(call('POST'), NO_ROUTE);
    expect(
      await answer(await failing(new DomainError('VALIDATION', 'Check the form.', { name: 'Too short.' }))),
    ).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'Check the form.', fields: { name: 'Too short.' } } },
      headers: JSON_ONLY,
    });
    expect((await failing(new DomainError('CONFLICT', 'Already there.'))).status).toBe(409);
    expect((await failing(new DomainError('RATE_LIMITED', 'Slow down.'))).status).toBe(429);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('hides an unknown error behind the fixed 500 body and logs it with the app tag', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boom = new Error('connection reset');
    const response = await apiRoute(
      async () => {
        throw boom;
      },
      { permission: 'pulse:read' },
    )(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } },
      headers: JSON_ONLY,
    });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('[pulse] api error', boom);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('sends CORS headers only on a cors route and only to a trusted sibling, on success and on failure', async () => {
    const open = apiRoute(async () => 1, { permission: 'pulse:read', cors: true });
    expect((await answer(await open(call('GET', { origin: SIBLING }), NO_ROUTE))).headers).toEqual({
      ...JSON_ONLY,
      ...CORS,
    });
    expect(
      (await answer(await open(call('GET', { origin: 'https://evil.example' }), NO_ROUTE))).headers,
    ).toEqual(JSON_ONLY);
    getApiContext.mockResolvedValueOnce(null);
    expect(await answer(await open(call('GET', { origin: SIBLING }), NO_ROUTE))).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to KitStak to continue.' } },
      headers: { ...JSON_ONLY, ...CORS },
    });
    const closed = apiRoute(async () => 1, { permission: 'pulse:read' });
    expect((await answer(await closed(call('GET', { origin: SIBLING }), NO_ROUTE))).headers).toEqual(
      JSON_ONLY,
    );
  });
});

describe('Pulse corsPreflight and errorResponse', () => {
  it('answers a preflight with 204, and the CORS headers for a trusted sibling only', async () => {
    const trusted = await corsPreflight()(call('OPTIONS', { origin: SIBLING }));
    expect(trusted.status).toBe(204);
    expect(await trusted.text()).toBe('');
    expect(Object.fromEntries(trusted.headers)).toEqual(CORS);
    const other = await corsPreflight()(call('OPTIONS', { origin: 'https://evil.example' }));
    expect(other.status).toBe(204);
    expect(Object.fromEntries(other.headers)).toEqual({});
    expect(steps).toEqual([]);
  });

  it('maps an error to the one envelope, with the headers it is given', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await answer(errorResponse(new DomainError('NOT_FOUND', 'Gone.'), { 'x-test': '1' }))).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Gone.' } },
      headers: { ...JSON_ONLY, 'x-test': '1' },
    });
    expect(logged).not.toHaveBeenCalled();
    expect(await answer(errorResponse('plain string'))).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } },
      headers: JSON_ONLY,
    });
    expect(logged).toHaveBeenCalledWith('[pulse] api error', 'plain string');
  });
});

describe('csvResponse', () => {
  const read = async (response: Response) => ({
    status: response.status,
    bytes: [...new Uint8Array(await response.arrayBuffer())],
    headers: Object.fromEntries(response.headers),
  });
  const utf8 = (text: string): number[] => [...new TextEncoder().encode(text)];
  const BOM = [0xef, 0xbb, 0xbf];

  it('answers the file with these headers and one byte order mark', async () => {
    expect(await read(csvResponse('jobs.csv', 'a,b\r\n1,2\r\n'))).toEqual({
      status: 200,
      bytes: [...BOM, ...utf8('a,b\r\n1,2\r\n')],
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="jobs.csv"',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
    expect((await read(csvResponse('jobs.csv', '\uFEFFa,b'))).bytes).toEqual([...BOM, ...utf8('a,b')]);
    expect((await read(csvResponse('jobs.csv', ''))).bytes).toEqual(BOM);
  });

  it('keeps only letters, digits, dot, dash and underscore in the file name', () => {
    const named = (fileName: string) => csvResponse(fileName, '').headers.get('content-disposition');
    expect(named('Aging (May) 2026.csv')).toBe('attachment; filename="Aging-May-2026.csv"');
    expect(named('a"; filename="evil.exe')).toBe('attachment; filename="a-filename-evil.exe"');
    expect(named('../../etc/passwd')).toBe('attachment; filename="..-..-etc-passwd"');
    expect(named('r\u00e9sum\u00e9\r\nX-Injected: 1.csv')).toBe(
      'attachment; filename="r-sum-X-Injected-1.csv"',
    );
    expect(named('--jobs--')).toBe('attachment; filename="jobs"');
    expect(named('')).toBe('attachment; filename="export.csv"');
    expect(named('///')).toBe('attachment; filename="export.csv"');
  });
});
