/**
 * Pins what Crew's four route wrappers do (`apiRoute`, `csvRoute`, `apiUploadRoute`, `apiFileRoute`),
 * step by step, so a move of the plumbing (T-13) cannot change the order of the checks, the status,
 * body or headers of an answer, what is logged or what is audited, without a failing test.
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
const APP = 'https://crew.kitstak.test';
const SIBLING = 'https://portal.kitstak.test';
const CROSS_SITE = 'This request came from a site that is not allowed to change your data.';
const JSON_ONLY = { 'content-type': 'application/json' };
const SIGN_IN = { error: { code: 'UNAUTHENTICATED', message: 'Sign in to KitStak to continue.' } };
const INTERNAL = {
  error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
};
const SCOPE = `scope:${CONTEXT.org.id}`;

const getApiContext = vi.fn<(...args: unknown[]) => Promise<typeof CONTEXT | null>>(
  async () => (steps.push('context'), CONTEXT),
);
const auditDenied = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('audit'));
const assertPlanAllows = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('plan'));
const requirePermission = vi.fn<(...args: unknown[]) => Promise<void>>(
  async () => void steps.push('permission'),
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
vi.mock('@/server/env', () => ({ trustedOrigins: () => [SIBLING] }));
vi.mock('@/server/db/scope', () => ({
  withOrg: (orgId: string, work: () => Promise<unknown>) => (steps.push(`scope:${orgId}`), work()),
}));

const { apiRoute, csvRoute, apiUploadRoute, apiFileRoute, assertSafeOrigin, errorResponse, readJson } =
  await import('./api');
const { DomainError, forbidden } = await import('@/server/errors');

function call(method = 'GET', headers: Record<string, string> = {}, body?: BodyInit) {
  return new Request(`${APP}/api/v1/cards?site=S-1`, { method, headers, body });
}
const write = (headers: Record<string, string> = {}) =>
  call('POST', { 'content-type': 'application/json', ...headers }, '{}');
function upload(headers: Record<string, string> = {}, method = 'POST') {
  const form = new FormData();
  form.set('note', 'front of the card');
  return new Request(`${APP}/api/v1/cards/c1/file?side=front`, { method, headers, body: form });
}
const NO_ROUTE = undefined as unknown as { params: Promise<Record<string, never>> };
const answer = async (response: Response) => ({
  status: response.status,
  body: (await response.json()) as unknown,
  headers: Object.fromEntries(response.headers),
});
const throws = (error: unknown) => async () => {
  throw error;
};
/** The handler arguments every wrapper passes, checked one by one (the request is the same object). */
function expectArgs(args: Record<string, unknown>, request: Request, extra: string[] = []) {
  expect(Object.keys(args).sort()).toEqual(
    ['context', 'ctx', 'params', 'request', 'searchParams', ...extra].sort(),
  );
  expect(args.ctx).toEqual(CTX);
  expect(args.context).toBe(CONTEXT);
  expect(args.request).toBe(request);
}

beforeEach(() => {
  steps.length = 0;
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());

describe('Crew apiRoute', () => {
  it('runs session, plan gate, permission, then the handler inside the org scope, and answers { data }', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), { cards: 3 }));
    const request = call();
    const response = await apiRoute(handler, { permission: 'membership' })(request, NO_ROUTE);
    expect(await answer(response)).toEqual({ status: 200, body: { data: { cards: 3 } }, headers: JSON_ONLY });
    expect(steps).toEqual(['context', 'plan', 'permission', SCOPE, 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'membership');
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request);
    expect(args.params).toEqual({});
    expect((args.searchParams as URLSearchParams).get('site')).toBe('S-1');
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('waits for the route params, and answers null for no data', async () => {
    const handler = vi.fn(async ({ params }: { params: { id: string } }) => params.id);
    const response = await apiRoute<{ id: string }>(handler, { permission: 'membership' })(call(), {
      params: Promise.resolve({ id: 'c1' }),
    });
    expect(await answer(response)).toEqual({ status: 200, body: { data: 'c1' }, headers: JSON_ONLY });
    const empty = await apiRoute(async () => undefined, { permission: 'membership' })(call(), NO_ROUTE);
    expect(await answer(empty)).toEqual({ status: 200, body: { data: null }, headers: JSON_ONLY });
  });

  it('asks the plan gate for a write on every method but GET, HEAD and OPTIONS', async () => {
    const route = apiRoute(async () => 1, { permission: 'membership' });
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      assertPlanAllows.mockClear();
      await route(call(method, { 'content-type': 'application/json' }, '{}'), NO_ROUTE);
      expect(assertPlanAllows, method).toHaveBeenCalledWith(CONTEXT.org, { write: true });
    }
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      assertPlanAllows.mockClear();
      await route(call(method), NO_ROUTE);
      expect(assertPlanAllows, method).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    }
  });

  it('refuses a write from another site first, then a write that is not JSON, before the session', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'membership' });
    // Both wrong: the origin refusal wins.
    const refused = await route(call('POST', { origin: 'https://evil.example' }, 'a=1'), NO_ROUTE);
    expect(await answer(refused)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: CROSS_SITE } },
      headers: JSON_ONLY,
    });
    expect((await route(write({ 'sec-fetch-site': 'cross-site' }), NO_ROUTE)).status).toBe(403);
    for (const type of [undefined, 'text/plain', 'application/jsonp', 'multipart/form-data']) {
      const plain = await route(call('POST', type ? { 'content-type': type } : {}), NO_ROUTE);
      expect(await answer(plain), String(type)).toEqual({
        status: 422,
        body: { error: { code: 'VALIDATION', message: 'Send the request as JSON.' } },
        headers: JSON_ONLY,
      });
    }
    expect(steps).toEqual([]);
    expect(getApiContext).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets a JSON write through from the app itself and from a trusted sibling, and any read', async () => {
    const route = apiRoute(async () => 1, { permission: 'membership' });
    expect((await route(write({ origin: APP }), NO_ROUTE)).status).toBe(200);
    expect((await route(write({ origin: SIBLING }), NO_ROUTE)).status).toBe(200);
    expect((await route(write(), NO_ROUTE)).status).toBe(200);
    const charset = call('POST', { 'content-type': 'Application/JSON; charset=utf-8' }, '{}');
    expect((await route(charset, NO_ROUTE)).status).toBe(200);
    expect((await route(call('GET', { origin: 'https://evil.example' }), NO_ROUTE)).status).toBe(200);
  });

  it('answers 401 when nobody is signed in, before the plan gate', async () => {
    getApiContext.mockImplementationOnce(async () => (steps.push('context'), null));
    const handler = vi.fn();
    const response = await apiRoute(handler, { permission: 'membership' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({ status: 401, body: SIGN_IN, headers: JSON_ONLY });
    expect(steps).toEqual(['context']);
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not audit a refusal thrown by the session itself', async () => {
    getApiContext.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not a member.'));
    const response = await apiRoute(vi.fn(), { permission: 'membership' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not a member.' } },
      headers: JSON_ONLY,
    });
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('stops at the plan gate with 402 and its code, without a permission check or an audit row', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'membership' });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Crew is not in the plan.'));
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'NOT_ENTITLED', message: 'Crew is not in the plan.' } },
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('plan.read_only', 'View only.'));
    expect(await answer(await route(write(), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'plan.read_only', message: 'View only.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'context']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('audits a refused permission before the org scope opens, and a refusal thrown by the handler', async () => {
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    const handler = vi.fn();
    const response = await apiRoute(handler, { permission: 'claim' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not yours.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', 'audit']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);

    const route = apiRoute(throws(new DomainError('FORBIDDEN', 'Not this one.')), { permission: 'claim' });
    expect((await route(call(), NO_ROUTE)).status).toBe(403);
    expect(auditDenied).toHaveBeenCalledTimes(2);
  });

  it('answers a domain error from the handler with its status, code, words and fields', async () => {
    const failing = (error: Error) =>
      apiRoute(throws(error), { permission: 'membership' })(write(), NO_ROUTE);
    expect(
      await answer(await failing(new DomainError('VALIDATION', 'Check the form.', { name: 'Too short.' }))),
    ).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'Check the form.', fields: { name: 'Too short.' } } },
      headers: JSON_ONLY,
    });
    expect((await failing(new DomainError('NOT_FOUND', 'Gone.'))).status).toBe(404);
    expect((await failing(new DomainError('CONFLICT', 'Already there.'))).status).toBe(409);
    expect((await failing(new DomainError('plan.people_limit', 'Too many people.'))).status).toBe(402);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('hides an unknown error behind the fixed 500 body and logs it with the request id of the platform', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const made = vi.spyOn(crypto, 'randomUUID');
    const boom = new Error('connection reset');
    const response = await apiRoute(throws(boom), { permission: 'membership' })(
      call('GET', { 'x-vercel-id': 'iad1::abc' }),
      NO_ROUTE,
    );
    expect(await answer(response)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('[crew] api error', { requestId: 'iad1::abc', error: boom });
    expect(made).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('makes a request id of its own when the platform sent none', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = '11111111-1111-4111-8111-111111111111';
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(id);
    const boom = new Error('connection reset');
    await apiRoute(throws(boom), { permission: 'membership' })(call(), NO_ROUTE);
    expect(logged).toHaveBeenCalledWith('[crew] api error', { requestId: id, error: boom });
  });
});

describe('Crew csvRoute', () => {
  const file = { fileName: 'time cards (May).csv', csv: 'name,hours\r\nAda,8\r\n' };

  it('runs session, plan gate as a read, permission, then the handler inside the org scope, and sends the file', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), file));
    const request = call();
    const response = await csvRoute(handler, { permission: 'time:export' as never })(request, NO_ROUTE);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(file.csv);
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="time_cards__May_.csv"',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(steps).toEqual(['context', 'plan', 'permission', SCOPE, 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'time:export');
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request);
  });

  it('refuses another method from another site before the session, and asks the plan gate for a read', async () => {
    const route = csvRoute(async () => file, { permission: 'membership' });
    const refused = await route(call('POST', { origin: 'https://evil.example' }, 'a=1'), NO_ROUTE);
    expect(await answer(refused)).toMatchObject({ status: 403, body: { error: { message: CROSS_SITE } } });
    expect(getApiContext).not.toHaveBeenCalled();
    expect((await route(call('POST', { origin: SIBLING }, 'a=1'), NO_ROUTE)).status).toBe(200);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
  });

  it('answers failures with the JSON envelope: 401, 402, an audited 403, and the logged 500', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = vi.fn(async () => file);
    const route = csvRoute(handler, { permission: 'membership' });
    getApiContext.mockResolvedValueOnce(null);
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 401,
      body: SIGN_IN,
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Crew is not in the plan.'));
    expect((await route(call(), NO_ROUTE)).status).toBe(402);
    expect(auditDenied).not.toHaveBeenCalled();
    expect(requirePermission).not.toHaveBeenCalled();

    steps.length = 0;
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not yours.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', 'audit']);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
    expect(handler).not.toHaveBeenCalled();

    const boom = new Error('connection reset');
    const broken = await csvRoute(throws(boom), { permission: 'membership' })(
      call('GET', { 'x-vercel-id': 'iad1::csv' }),
      NO_ROUTE,
    );
    expect(await answer(broken)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledWith('[crew] api error', { requestId: 'iad1::csv', error: boom });
  });
});

describe('Crew apiUploadRoute', () => {
  it('checks the form upload and the origin, then session, plan gate as a write, permission, the form, the handler in scope', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), { saved: true }));
    const request = upload({ origin: APP });
    const response = await apiUploadRoute(handler, { permission: 'cards:write' as never })(request, {
      params: Promise.resolve({ id: 'c1' }),
    } as never);
    expect(await answer(response)).toEqual({
      status: 200,
      body: { data: { saved: true } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', 'permission', SCOPE, 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: true });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'cards:write');
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request, ['form']);
    expect(args.params).toEqual({ id: 'c1' });
    expect((args.searchParams as URLSearchParams).get('side')).toBe('front');
    expect((args.form as FormData).get('note')).toBe('front of the card');
  });

  // Crew's own rule, kept on purpose (OR-129): Crew takes every write, an upload included, from a
  // trusted sibling. Ledger takes uploads from its own pages only.
  it('answers null for no data, and lets a trusted sibling upload', async () => {
    const response = await apiUploadRoute(async () => undefined, { permission: 'membership' })(
      upload({ origin: SIBLING }),
      NO_ROUTE,
    );
    expect(await answer(response)).toEqual({ status: 200, body: { data: null }, headers: JSON_ONLY });
  });

  it('refuses a body that is not a form upload first, then another site, before the session', async () => {
    const handler = vi.fn();
    const route = apiUploadRoute(handler, { permission: 'membership' });
    // Both wrong: the form refusal wins.
    const json = await route(write({ origin: 'https://evil.example' }), NO_ROUTE);
    expect(await answer(json)).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'Send the file as a form upload.' } },
      headers: JSON_ONLY,
    });
    expect((await route(call('POST'), NO_ROUTE)).status).toBe(422);
    const refused = await route(upload({ origin: 'https://evil.example' }), NO_ROUTE);
    expect(await answer(refused)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: CROSS_SITE } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual([]);
    expect(getApiContext).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('reads the form after the permission check and before the org scope, and says so when it did not arrive', async () => {
    const handler = vi.fn();
    const route = apiUploadRoute(handler, { permission: 'membership' });
    const broken = call('POST', { 'content-type': 'multipart/form-data; boundary=x' }, 'not a form');
    expect(await answer(await route(broken, NO_ROUTE))).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'The file did not arrive. Try again.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', 'permission']);
    expect(handler).not.toHaveBeenCalled();

    // A refused permission never reads the body.
    steps.length = 0;
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    const request = upload();
    const refused = await route(request, NO_ROUTE);
    expect(refused.status).toBe(403);
    expect(request.bodyUsed).toBe(false);
    expect(steps).toEqual(['context', 'plan', 'audit']);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
  });

  it('answers 401 and 402 without an audit row, and logs an unknown error with the request id', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const route = apiUploadRoute(vi.fn(), { permission: 'membership' });
    getApiContext.mockResolvedValueOnce(null);
    expect(await answer(await route(upload(), NO_ROUTE))).toEqual({
      status: 401,
      body: SIGN_IN,
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('plan.read_only', 'View only.'));
    expect(await answer(await route(upload(), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'plan.read_only', message: 'View only.' } },
      headers: JSON_ONLY,
    });
    expect(auditDenied).not.toHaveBeenCalled();
    const boom = new Error('disk full');
    const broken = await apiUploadRoute(throws(boom), { permission: 'membership' })(
      upload({ 'x-vercel-id': 'iad1::up' }),
      NO_ROUTE,
    );
    expect(await answer(broken)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledWith('[crew] api error', { requestId: 'iad1::up', error: boom });
  });
});

describe('Crew apiFileRoute', () => {
  const file = {
    fileName: 'forklift card (Ada).pdf',
    contentType: 'application/pdf',
    body: new Uint8Array([37, 80, 68, 70]),
  };
  const CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

  it('runs session, plan gate as a read, permission, then the handler inside the org scope, and sends the file', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), file));
    const request = call();
    const response = await apiFileRoute(handler, { permission: 'cards:read' as never })(request, NO_ROUTE);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(file.body);
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="forklift card _Ada_.pdf"',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': CSP,
    });
    expect(steps).toEqual(['context', 'plan', 'permission', SCOPE, 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    expect(requirePermission).toHaveBeenCalledWith(CTX, 'cards:read');
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request);
  });

  it('shows the file in the browser when the handler says inline', async () => {
    const response = await apiFileRoute(async () => ({ ...file, inline: true }), {
      permission: 'membership',
    })(call(), NO_ROUTE);
    expect(response.headers.get('content-disposition')).toBe('inline; filename="forklift card _Ada_.pdf"');
  });

  // Crew's own rule, kept on purpose (OR-129): a card a person may not see answers like a card that
  // does not exist, so the answer never says that the file is there. Ledger answers 403, audited.
  it('answers a refused permission as a missing file, 404, with no audit row', async () => {
    requirePermission.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not yours.'));
    const handler = vi.fn();
    const response = await apiFileRoute(handler, { permission: 'membership' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 404,
      body: {
        error: { code: 'NOT_FOUND', message: "That file doesn't exist or you no longer have access to it." },
      },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan']);
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('keeps any other failure of the permission check as it is, and audits a 403 from the handler', async () => {
    const route = apiFileRoute(vi.fn(), { permission: 'membership' });
    requirePermission.mockRejectedValueOnce(new DomainError('CONFLICT', 'Try again.'));
    expect((await route(call(), NO_ROUTE)).status).toBe(409);
    expect(auditDenied).not.toHaveBeenCalled();
    const refusing = apiFileRoute(throws(new DomainError('FORBIDDEN', 'Not this one.')), {
      permission: 'membership',
    });
    expect((await refusing(call(), NO_ROUTE)).status).toBe(403);
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
  });

  it('answers 401, 402 and the logged 500 with the JSON envelope, after the origin check', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const route = apiFileRoute(async () => file, { permission: 'membership' });
    expect((await route(call('POST', { origin: 'https://evil.example' }, 'a=1'), NO_ROUTE)).status).toBe(403);
    expect((await route(call('POST', { origin: SIBLING }, 'a=1'), NO_ROUTE)).status).toBe(200);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    getApiContext.mockResolvedValueOnce(null);
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 401,
      body: SIGN_IN,
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Crew is not in the plan.'));
    expect((await route(call(), NO_ROUTE)).status).toBe(402);
    const boom = new Error('connection reset');
    const broken = await apiFileRoute(throws(boom), { permission: 'membership' })(
      call('GET', { 'x-vercel-id': 'iad1::file' }),
      NO_ROUTE,
    );
    expect(await answer(broken)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledWith('[crew] api error', { requestId: 'iad1::file', error: boom });
  });
});

describe('Crew assertSafeOrigin, errorResponse and readJson', () => {
  it('throws the cross site refusal for a write from another site only', () => {
    expect(() => assertSafeOrigin(call('GET', { origin: 'https://evil.example' }))).not.toThrow();
    expect(() => assertSafeOrigin(write({ origin: SIBLING }))).not.toThrow();
    let caught: unknown;
    try {
      assertSafeOrigin(write({ origin: 'https://evil.example' }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainError);
    expect(caught).toMatchObject({ code: 'FORBIDDEN', status: 403, message: CROSS_SITE });
  });

  it('maps an error to the one envelope and logs an unknown one with the request id it is given', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await answer(errorResponse(new DomainError('NOT_FOUND', 'Gone.'), 'r1'))).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Gone.' } },
      headers: JSON_ONLY,
    });
    expect(logged).not.toHaveBeenCalled();
    expect(await answer(errorResponse('plain string'))).toEqual({
      status: 500,
      body: INTERNAL,
      headers: JSON_ONLY,
    });
    expect(logged).toHaveBeenCalledWith('[crew] api error', { requestId: undefined, error: 'plain string' });
  });

  it('reads a JSON body and refuses a broken one as a validation error', async () => {
    expect(await readJson(write())).toEqual({});
    await expect(readJson(call('POST', {}, '{'))).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'The request body must be valid JSON.',
    });
  });
});

/**
 * The file answers of `csvRoute` and `apiFileRoute`, whole: the status, every header (a new or a
 * missing one fails) and the exact bytes, for each kind of file name and body.
 */
describe('Crew file answers, byte for byte', () => {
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
  const PDF = [37, 80, 68, 70, 0, 255, 239, 187, 191];
  const UNSAFE = 'r\u00e9sum\u00e9 "final" \u{1F600}/..\\a;b\r\nX: 1';

  describe('csvRoute', () => {
    const CSV = 'name,hours\r\n"Zo\u00eb, A",8\r\n';
    const send = async (fileName: string, csv = CSV) =>
      whole(await csvRoute(async () => ({ fileName, csv }), { permission: 'membership' })(call(), NO_ROUTE));
    const answer = (name: string, bytes = [...new TextEncoder().encode(CSV)]) => ({
      status: 200,
      headers: {
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${name}"`,
        'content-type': 'text/csv; charset=utf-8',
        'x-content-type-options': 'nosniff',
      },
      bytes,
    });

    it('sends the CSV text as it is, and adds no byte order mark', async () => {
      expect(await send('time-cards_2026.05.csv')).toEqual(answer('time-cards_2026.05.csv'));
      expect(await send('a.csv', '')).toEqual(answer('a.csv', []));
      expect(await send('a.csv', '\uFEFFa')).toEqual(answer('a.csv', [0xef, 0xbb, 0xbf, 97]));
    });

    it('turns each unsafe character into one underscore and has no fallback name', async () => {
      expect(await send(' time cards  May ')).toEqual(answer('_time_cards__May_'));
      expect(await send(UNSAFE)).toEqual(answer('r_sum___final_____.._a_b__X__1'));
      expect(await send('--a--.csv')).toEqual(answer('--a--.csv'));
      expect(await send('')).toEqual(answer(''));
    });
  });

  describe('apiFileRoute', () => {
    const send = async (fileName: string, more: Record<string, unknown> = {}) =>
      whole(
        await apiFileRoute(
          async () => ({ fileName, contentType: 'application/pdf', body: new Uint8Array(PDF), ...more }),
          { permission: 'membership' },
        )(call(), NO_ROUTE),
      );
    const answer = (name: string, more: { kind?: string; bytes?: number[] } = {}) => ({
      status: 200,
      headers: {
        'cache-control': 'no-store',
        'content-disposition': `${more.kind ?? 'attachment'}; filename="${name}"`,
        'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        'content-type': 'application/pdf',
        'x-content-type-options': 'nosniff',
      },
      bytes: more.bytes ?? PDF,
    });

    it('sends bytes and a stream as they are, with these five headers', async () => {
      expect(await send('card_2026.05.pdf')).toEqual(answer('card_2026.05.pdf'));
      const slice = new Uint8Array([9, 37, 80, 9]).subarray(1, 3);
      expect(await send('a.pdf', { body: slice })).toEqual(answer('a.pdf', { bytes: [37, 80] }));
      expect(await send('a.pdf', { body: streamOf([1, 2], [3]) })).toEqual(
        answer('a.pdf', { bytes: [1, 2, 3] }),
      );
    });

    it('keeps spaces, turns each other unsafe character into one underscore, and has no fallback name', async () => {
      expect(await send(' card  May ')).toEqual(answer(' card  May '));
      expect(await send(UNSAFE)).toEqual(answer('r_sum_ _final_ ___.._a_b__X_ 1'));
      expect(await send('')).toEqual(answer(''));
    });

    it('is an attachment unless the handler says inline', async () => {
      expect(await send('a.pdf', { inline: false })).toEqual(answer('a.pdf'));
      expect(await send('a.pdf', { inline: true })).toEqual(answer('a.pdf', { kind: 'inline' }));
    });
  });
});
