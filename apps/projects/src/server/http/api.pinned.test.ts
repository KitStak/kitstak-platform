/**
 * Pins what Projects's `apiRoute` and `apiFileRoute` do, step by step, so a move of the plumbing (T-13) cannot change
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
  coreAssignments: [{ app: 'core', role: 'core.owner', permissions: ['core.org.read'] }],
  orgs: [],
};
const CTX = {
  orgId: CONTEXT.org.id,
  orgSlug: 'acme',
  userId: CONTEXT.user.id,
  userName: 'Ada Lovelace',
  orgRole: 'owner',
  coreAssignments: CONTEXT.coreAssignments,
  actorKind: 'user',
  signedInAt: null,
};
const APP = 'https://projects.kitstak.test';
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
const orgSiblingLevel = vi.fn<(...args: unknown[]) => Promise<string>>(
  async () => (steps.push('provider'), 'read'),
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
  orgSiblingLevel: (...args: unknown[]) => orgSiblingLevel(...args),
}));
vi.mock('@/server/env', () => ({ trustedOrigins: () => [SIBLING] }));
vi.mock('@kitstak/db/request-pool', () => ({
  runRequest:
    <A extends unknown[], R>(work: (...args: A) => R) =>
    (...args: A): R => (steps.push('request'), work(...args)),
}));

const { apiFileRoute, apiRoute, corsPreflight, errorResponse } = await import('./api');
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

describe('Projects apiRoute', () => {
  it('runs inside the request pool: session, plan gate, permission with the params, handler, and answers { data }', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), { people: 3 }));
    const request = call();
    const response = await apiRoute(handler, { permission: 'core.org.read' })(request, NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 200,
      body: { data: { people: 3 } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request', 'context', 'plan', 'permission', 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: false });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'core.org.read', {});
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(Object.keys(args).sort()).toEqual(['context', 'ctx', 'params', 'request', 'searchParams']);
    expect(args.ctx).toEqual(CTX);
    expect(args.context).toBe(CONTEXT);
    expect(args.request).toBe(request);
    expect(args.params).toEqual({});
    expect((args.searchParams as URLSearchParams).get('job')).toBe('J-1');
    expect(orgSiblingLevel).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('waits for the route params and hands them to the permission check and the handler', async () => {
    const handler = vi.fn(async ({ params }: { params: { id: string } }) => params.id);
    const response = await apiRoute<{ id: string }>(handler, { permission: 'core.org.read' })(call(), {
      params: Promise.resolve({ id: 'p1' }),
    });
    expect(await answer(response)).toEqual({ status: 200, body: { data: 'p1' }, headers: JSON_ONLY });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'core.org.read', { id: 'p1' });
  });

  it('answers null for no data', async () => {
    const empty = await apiRoute(async () => undefined, { permission: 'core.org.read' })(call(), NO_ROUTE);
    expect(await answer(empty)).toEqual({ status: 200, body: { data: null }, headers: JSON_ONLY });
  });

  it('asks the plan gate for a write on every method but GET, HEAD and OPTIONS, unless planRead', async () => {
    const route = apiRoute(async () => 1, { permission: 'core.org.read' });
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
    await apiRoute(async () => 1, { permission: 'core.org.read', planRead: true })(call('POST'), NO_ROUTE);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: false });
  });

  it('refuses a write from another site before it reads the session, with no audit row', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'core.org.read' });
    const refused = await route(call('POST', { origin: 'https://evil.example' }), NO_ROUTE);
    expect(await answer(refused)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: CROSS_SITE } },
      headers: JSON_ONLY,
    });
    const marked = await route(call('POST', { 'sec-fetch-site': 'cross-site' }), NO_ROUTE);
    expect(marked.status).toBe(403);
    expect(steps).toEqual(['request', 'request']);
    expect(getApiContext).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets a write through from the app itself and from a trusted sibling, and any read', async () => {
    const route = apiRoute(async () => 1, { permission: 'core.org.read' });
    expect((await route(call('POST', { origin: APP }), NO_ROUTE)).status).toBe(200);
    expect((await route(call('POST', { origin: SIBLING }), NO_ROUTE)).status).toBe(200);
    expect((await route(call('POST'), NO_ROUTE)).status).toBe(200);
    expect((await route(call('GET', { origin: 'https://evil.example' }), NO_ROUTE)).status).toBe(200);
  });

  it('answers 401 when nobody is signed in, before the plan gate', async () => {
    getApiContext.mockImplementationOnce(async () => (steps.push('context'), null));
    const handler = vi.fn();
    const response = await apiRoute(handler, { permission: 'core.org.read' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to KitStak to continue.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request', 'context']);
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not audit a refusal thrown by the session itself', async () => {
    getApiContext.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not a member.'));
    const response = await apiRoute(vi.fn(), { permission: 'core.org.read' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not a member.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request']);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('stops at the plan gate with 402 and its code, without a permission check or an audit row', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'core.org.read' });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Projects is not in the plan.'));
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'NOT_ENTITLED', message: 'Projects is not in the plan.' } },
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('plan.read_only', 'View only.'));
    expect(await answer(await route(call('POST'), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'plan.read_only', message: 'View only.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request', 'context', 'request', 'context']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('checks the sibling app a route asks for after the plan gate and before the permission', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), 1));
    const provider = vi.fn((query: URLSearchParams) => (query.get('from') === 'crm' ? 'crm' : undefined));
    const route = apiRoute(handler, { permission: 'core.org.read', provider });
    await route(call('GET', {}, '/api/v1/x?from=crm'), NO_ROUTE);
    expect(steps).toEqual(['request', 'context', 'plan', 'provider', 'permission', 'handler']);
    expect(orgSiblingLevel).toHaveBeenCalledWith(CONTEXT.org.id, 'crm', 'read', 'crm.app');

    steps.length = 0;
    orgSiblingLevel.mockImplementationOnce(async () => (steps.push('provider'), 'off'));
    const locked = await route(call('GET', {}, '/api/v1/x?from=crm'), NO_ROUTE);
    expect(await answer(locked)).toEqual({
      status: 402,
      body: { error: { code: 'NOT_ENTITLED', message: 'That app is unavailable for this workspace.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request', 'context', 'plan', 'provider']);
    expect(auditDenied).not.toHaveBeenCalled();

    steps.length = 0;
    orgSiblingLevel.mockClear();
    await route(call('GET', {}, '/api/v1/x'), NO_ROUTE);
    expect(orgSiblingLevel).not.toHaveBeenCalled();
    expect(steps).toEqual(['request', 'context', 'plan', 'permission', 'handler']);
  });

  it('audits a refused permission and a refusal thrown by the handler, after the answer is built', async () => {
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    const handler = vi.fn();
    const response = await apiRoute(handler, { permission: 'project:read' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not yours.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request', 'context', 'plan', 'audit']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);

    const refused = await apiRoute(
      async () => {
        throw new DomainError('FORBIDDEN', 'Not this one.');
      },
      { permission: 'core.org.read' },
    )(call(), NO_ROUTE);
    expect(refused.status).toBe(403);
    expect(auditDenied).toHaveBeenCalledTimes(2);
  });

  it('answers a domain error from the handler with its status, code, words and fields', async () => {
    const failing = (error: Error) =>
      apiRoute(
        async () => {
          throw error;
        },
        { permission: 'core.org.read' },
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
    expect((await failing(new DomainError('LOCKED', 'That day is closed.'))).status).toBe(423);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('hides an unknown error behind the fixed 500 body and logs it with the app tag', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boom = new Error('connection reset');
    const response = await apiRoute(
      async () => {
        throw boom;
      },
      { permission: 'core.org.read' },
    )(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } },
      headers: JSON_ONLY,
    });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('[projects] api error', boom);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('sends CORS headers only on a cors route and only to a trusted sibling, on success and on failure', async () => {
    const open = apiRoute(async () => 1, { permission: 'core.org.read', cors: true });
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
    const closed = apiRoute(async () => 1, { permission: 'core.org.read' });
    expect((await answer(await closed(call('GET', { origin: SIBLING }), NO_ROUTE))).headers).toEqual(
      JSON_ONLY,
    );
  });
});

describe('Projects apiFileRoute', () => {
  const FILE = {
    fileName: 'acme export/2026 (1).zip',
    contentType: 'application/zip',
    body: new Uint8Array([80, 75, 3, 4]),
  };
  const FILE_HEADERS = {
    'cache-control': 'no-store',
    'content-disposition': 'attachment; filename="acme-export-2026-1-.zip"',
    'content-type': 'application/zip',
    'x-content-type-options': 'nosniff',
  };

  it('runs the same steps as apiRoute and answers the file as an attachment that is never cached or sniffed', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), FILE));
    const request = call('GET', {}, '/api/v1/export/everything.zip?job=J-1');
    const response = await apiFileRoute<{ id: string }>(handler, { permission: 'core.org.read' })(request, {
      params: Promise.resolve({ id: 'p1' }),
    });
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual(FILE_HEADERS);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([80, 75, 3, 4]);
    expect(steps).toEqual(['request', 'context', 'plan', 'permission', 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: false });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'core.org.read', { id: 'p1' });
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(Object.keys(args).sort()).toEqual(['context', 'ctx', 'params', 'request', 'searchParams']);
    expect(args.params).toEqual({ id: 'p1' });
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('sends a text body as it is, and the CORS headers of a cors route to a trusted sibling', async () => {
    const route = apiFileRoute(async () => ({ fileName: 'a.csv', contentType: 'text/csv', body: 'a,b' }), {
      permission: 'core.org.read',
      cors: true,
    });
    const response = await route(call('GET', { origin: SIBLING }), NO_ROUTE);
    expect(Object.fromEntries(response.headers)).toEqual({
      ...CORS,
      'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="a.csv"',
      'content-type': 'text/csv',
      'x-content-type-options': 'nosniff',
    });
    expect(await response.text()).toBe('a,b');
  });

  it('refuses a write from another site before it reads the session, and asks the plan gate for a write', async () => {
    const handler = vi.fn(async () => FILE);
    const route = apiFileRoute(handler, { permission: 'core.org.read' });
    const refused = await route(call('POST', { origin: 'https://evil.example' }), NO_ROUTE);
    expect(await answer(refused)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: CROSS_SITE } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request']);
    expect(auditDenied).not.toHaveBeenCalled();
    await route(call('POST', { origin: APP }), NO_ROUTE);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org.id, { write: true });
  });

  it('answers 401 with nobody signed in and stops at the plan gate with 402, the handler never runs', async () => {
    const handler = vi.fn(async () => FILE);
    const route = apiFileRoute(handler, { permission: 'core.org.read' });
    getApiContext.mockImplementationOnce(async () => (steps.push('context'), null));
    const signedOut = await route(call(), NO_ROUTE);
    expect(await answer(signedOut)).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to KitStak to continue.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['request', 'context']);
    steps.length = 0;
    assertPlanAllows.mockImplementationOnce(async () => {
      steps.push('plan');
      throw new DomainError('NOT_ENTITLED', 'Projects is not in your plan.');
    });
    const locked = await route(call(), NO_ROUTE);
    expect(locked.status).toBe(402);
    expect(steps).toEqual(['request', 'context', 'plan']);
    expect(requirePermission).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('checks the sibling app before the permission, and audits a refused permission with the JSON envelope', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), FILE));
    const route = apiFileRoute(handler, { permission: 'core.org.read', provider: () => 'crm', cors: true });
    requirePermission.mockImplementationOnce(async () => {
      steps.push('permission');
      throw forbidden();
    });
    const refused = await route(call('GET', { origin: SIBLING }), NO_ROUTE);
    expect(refused.status).toBe(403);
    expect(Object.fromEntries(refused.headers)).toEqual({ ...CORS, ...JSON_ONLY });
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN');
    expect(steps).toEqual(['request', 'context', 'plan', 'provider', 'permission', 'audit']);
    expect(orgSiblingLevel).toHaveBeenCalledWith(CONTEXT.org.id, 'crm', 'read', 'crm.app');
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
    expect(handler).not.toHaveBeenCalled();
  });

  it('hides an unknown error from the handler behind the fixed 500 body', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boom = new Error('disk full');
    const response = await apiFileRoute(async () => Promise.reject(boom), { permission: 'core.org.read' })(
      call(),
      NO_ROUTE,
    );
    expect(await answer(response)).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } },
      headers: JSON_ONLY,
    });
    expect(logged).toHaveBeenCalledWith('[projects] api error', boom);
  });
});

describe('Projects corsPreflight and errorResponse', () => {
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
    expect(logged).toHaveBeenCalledWith('[projects] api error', 'plain string');
  });
});

/**
 * The file answer of `apiFileRoute`, whole: the status, every header (a new or a missing one
 * fails) and the exact bytes, for each kind of body. The one file Projects sends is
 * "Export everything", named `projects-<slug>-<date>.zip`.
 */
describe('Projects file answers, byte for byte', () => {
  const whole = async (response: Response) => ({
    status: response.status,
    headers: Object.fromEntries(response.headers),
    bytes: [...new Uint8Array(await response.arrayBuffer())],
  });
  const streamOf = (...chunks: number[][]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
        controller.close();
      },
    });
  const ZIP = [80, 75, 3, 4, 0, 255, 239, 187, 191];
  const UNSAFE = 'r\u00e9sum\u00e9 "final" \u{1F600}/..\\a;b\r\nX: 1';
  const send = async (fileName: string, more: Record<string, unknown> = {}, cors = false) =>
    whole(
      await apiFileRoute(
        async () => ({ fileName, contentType: 'application/zip', body: new Uint8Array(ZIP), ...more }),
        { permission: 'core.org.read', cors },
      )(call('GET', cors ? { origin: SIBLING } : {}), NO_ROUTE),
    );
  const answer = (name: string, more: { bytes?: number[]; cors?: Record<string, string> } = {}) => ({
    status: 200,
    headers: {
      ...more.cors,
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${name}"`,
      'content-type': 'application/zip',
      'x-content-type-options': 'nosniff',
    },
    bytes: more.bytes ?? ZIP,
  });

  it('sends bytes, text and a stream as they are, with these four headers', async () => {
    const name = 'projects-acme_1-2026-05-01.zip';
    expect(await send(name)).toEqual(answer(name));
    const slice = new Uint8Array([9, 80, 75, 9]).subarray(1, 3);
    expect(await send(name, { body: slice })).toEqual(answer(name, { bytes: [80, 75] }));
    expect(await send(name, { body: '\u20ac' })).toEqual(answer(name, { bytes: [0xe2, 0x82, 0xac] }));
    expect(await send(name, { body: streamOf([1, 2], [3]) })).toEqual(answer(name, { bytes: [1, 2, 3] }));
  });

  it('turns every run of unsafe characters into one dash', async () => {
    expect(await send(`projects-${UNSAFE}-2026-05-01.zip`)).toEqual(
      answer('projects-r-sum-final-..-a-b-X-1-2026-05-01.zip'),
    );
  });

  it('adds the CORS headers of a cors route for a trusted sibling', async () => {
    expect(await send('projects-acme.zip', {}, true)).toEqual(answer('projects-acme.zip', { cors: CORS }));
  });
});
