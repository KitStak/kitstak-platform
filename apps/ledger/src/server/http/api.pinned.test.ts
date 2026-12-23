/**
 * Pins what Ledger's four route wrappers do (`apiRoute`, `apiCsvRoute`, `apiFileRoute`,
 * `apiUploadRoute`), step by step, so a move of the plumbing (T-13) cannot change the order of the
 * checks, the status, body or headers of an answer, what is logged or what is audited, without a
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
const ACCESS = {
  rights: ['money:read', 'invoice:write'],
  assignments: [{ app: 'ledger', role: 'ledger.finance' }],
};
const APP = 'https://ledger.kitstak.test';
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
const JSON_ONLY = { 'content-type': 'application/json' };
const SIGN_IN = { error: { code: 'UNAUTHENTICATED', message: 'Sign in to KitStak to continue.' } };
const INTERNAL = {
  error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
};
const NO_ACCESS = { error: { code: 'FORBIDDEN', message: 'Ask an admin for access to Ledger.' } };
const NOT_IN_ROLE = { error: { code: 'FORBIDDEN', message: "Your Ledger role doesn't include this." } };
const SCOPE = `scope:${CONTEXT.org.id}`;
/** Stands in for the database's "month closed" error, which Ledger maps to a plain sentence. */
const CLOSED = new Error('month_closed:2026-11');

const getApiContext = vi.fn<(...args: unknown[]) => Promise<typeof CONTEXT | null>>(
  async () => (steps.push('context'), CONTEXT),
);
const auditDenied = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('audit'));
const assertPlanAllows = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('plan'));
const ledgerAccessFor = vi.fn<(...args: unknown[]) => Promise<typeof ACCESS>>(
  async () => (steps.push('access'), ACCESS),
);
const ledgerAllows = vi.fn<(...args: unknown[]) => boolean>(() => (steps.push('allows'), true));
const ensureLedgerSetup = vi.fn<(...args: unknown[]) => Promise<void>>(async () => void steps.push('setup'));

vi.mock('@/server/session', () => ({
  getApiContext: (...args: unknown[]) => getApiContext(...args),
  auditDenied: (...args: unknown[]) => auditDenied(...args),
}));
vi.mock('@/server/plan-gate', async () => ({
  assertPlanAllows: (...args: unknown[]) => assertPlanAllows(...args),
  isPlanSafeMethod: (await import('@kitstak/auth/request-guards')).isSafeMethod,
}));
vi.mock('@/server/domain/access', () => ({
  ledgerAccessFor: (...args: unknown[]) => ledgerAccessFor(...args),
}));
vi.mock('@kitstak/ledger-bridge/authorize', () => ({
  ledgerAllows: (...args: unknown[]) => ledgerAllows(...args),
}));
vi.mock('@/server/domain/setup', () => ({
  ensureLedgerSetup: (...args: unknown[]) => ensureLedgerSetup(...args),
}));
vi.mock('@/server/domain/posting', () => ({
  asDomainError: (error: unknown) =>
    error === CLOSED ? new DomainErrorClass('CONFLICT', 'That month is closed.') : error,
}));
vi.mock('@/server/env', () => ({ trustedOrigins: () => [SIBLING] }));
vi.mock('@/server/db/scope', () => ({
  withOrg: (orgId: string, work: () => Promise<unknown>) => (steps.push(`scope:${orgId}`), work()),
}));

const {
  apiRoute,
  apiCsvRoute,
  apiFileRoute,
  apiUploadRoute,
  corsPreflight,
  errorResponse,
  readJson,
  withMeta,
  csvResponse,
} = await import('./api');
const { DomainError, forbidden } = await import('@/server/errors');
const DomainErrorClass = DomainError;

function call(method = 'GET', headers: Record<string, string> = {}, body?: BodyInit) {
  return new Request(`${APP}/api/v1/invoices?status=open`, { method, headers, body });
}
const write = (headers: Record<string, string> = {}) =>
  call('POST', { 'content-type': 'application/json', ...headers }, '{}');
function upload(headers: Record<string, string> = {}) {
  const form = new FormData();
  form.set('note', 'the bill');
  return new Request(`${APP}/api/v1/attachments?for=bill`, { method: 'POST', headers, body: form });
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
    ['access', 'context', 'ctx', 'params', 'request', 'searchParams', ...extra].sort(),
  );
  expect(args.ctx).toEqual(CTX);
  expect(args.context).toBe(CONTEXT);
  expect(args.access).toBe(ACCESS);
  expect(args.request).toBe(request);
}

beforeEach(() => {
  steps.length = 0;
  vi.clearAllMocks();
});
afterEach(() => vi.restoreAllMocks());

describe('Ledger apiRoute', () => {
  it('runs session, plan gate, then inside the org scope: role, right, first setup, handler', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), { open: 3 }));
    const request = call();
    const response = await apiRoute(handler, { permission: ['money:read', 'invoice:write'] })(
      request,
      NO_ROUTE,
    );
    expect(await answer(response)).toEqual({ status: 200, body: { data: { open: 3 } }, headers: JSON_ONLY });
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'allows', 'setup', 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    expect(ledgerAccessFor).toHaveBeenCalledWith(CTX);
    expect(ledgerAllows).toHaveBeenCalledWith(CTX, ACCESS.assignments, 'money:read', 'invoice:write');
    expect(ensureLedgerSetup).toHaveBeenCalledWith(CONTEXT.org.id);
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request);
    expect(args.params).toEqual({});
    expect((args.searchParams as URLSearchParams).get('status')).toBe('open');
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('asks for no right when any Ledger role will do', async () => {
    await apiRoute(async () => 1, { permission: 'role' })(call(), NO_ROUTE);
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'setup']);
    expect(ledgerAllows).not.toHaveBeenCalled();
  });

  it('waits for the route params, answers null for no data, and puts meta next to data', async () => {
    const handler = vi.fn(async ({ params }: { params: { id: string } }) => params.id);
    const response = await apiRoute<{ id: string }>(handler, { permission: 'role' })(call(), {
      params: Promise.resolve({ id: 'i1' }),
    });
    expect(await answer(response)).toEqual({ status: 200, body: { data: 'i1' }, headers: JSON_ONLY });
    const empty = await apiRoute(async () => undefined, { permission: 'role' })(call(), NO_ROUTE);
    expect(await answer(empty)).toEqual({ status: 200, body: { data: null }, headers: JSON_ONLY });
    const paged = await apiRoute(async () => withMeta([1, 2], { total: 9 }), { permission: 'role' })(
      call(),
      NO_ROUTE,
    );
    expect(await answer(paged)).toEqual({
      status: 200,
      body: { data: [1, 2], meta: { total: 9 } },
      headers: JSON_ONLY,
    });
    const none = await apiRoute(async () => withMeta(undefined, { total: 0 }), { permission: 'role' })(
      call(),
      NO_ROUTE,
    );
    expect(await answer(none)).toEqual({
      status: 200,
      body: { data: null, meta: { total: 0 } },
      headers: JSON_ONLY,
    });
  });

  it('asks the plan gate for a write on every method but GET, HEAD and OPTIONS', async () => {
    const route = apiRoute(async () => 1, { permission: 'role' });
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

  it('refuses a write that is not JSON first, then a write from another site, before the session', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'role' });
    // Both wrong: the JSON refusal wins.
    const plain = await route(call('POST', { origin: 'https://evil.example' }, 'a=1'), NO_ROUTE);
    expect(await answer(plain)).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'Send the request as JSON.' } },
      headers: JSON_ONLY,
    });
    for (const type of [undefined, 'text/plain', 'application/jsonp', 'multipart/form-data']) {
      const other = await route(call('POST', type ? { 'content-type': type } : {}), NO_ROUTE);
      expect(other.status, String(type)).toBe(422);
    }
    const refused = await route(write({ origin: 'https://evil.example' }), NO_ROUTE);
    expect(await answer(refused)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: CROSS_SITE } },
      headers: JSON_ONLY,
    });
    expect((await route(write({ 'sec-fetch-site': 'cross-site' }), NO_ROUTE)).status).toBe(403);
    expect(steps).toEqual([]);
    expect(getApiContext).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets a JSON write through from the app itself and from a trusted sibling, and any read', async () => {
    const route = apiRoute(async () => 1, { permission: 'role' });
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
    const response = await apiRoute(handler, { permission: 'role' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({ status: 401, body: SIGN_IN, headers: JSON_ONLY });
    expect(steps).toEqual(['context']);
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not audit a refusal thrown by the session itself', async () => {
    getApiContext.mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Not a member.'));
    const response = await apiRoute(vi.fn(), { permission: 'role' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Not a member.' } },
      headers: JSON_ONLY,
    });
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('stops at the plan gate with 402 and its code, without a role check or an audit row', async () => {
    const handler = vi.fn();
    const route = apiRoute(handler, { permission: 'role' });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Ledger is not in the plan.'));
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'NOT_ENTITLED', message: 'Ledger is not in the plan.' } },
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

  it('refuses a person with no Ledger role, and one whose role lacks the right, audited, with no setup', async () => {
    const handler = vi.fn();
    ledgerAccessFor.mockImplementationOnce(async () => (steps.push('access'), { ...ACCESS, rights: [] }));
    const none = await apiRoute(handler, { permission: 'role' })(call(), NO_ROUTE);
    expect(await answer(none)).toEqual({ status: 403, body: NO_ACCESS, headers: JSON_ONLY });
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'audit']);

    steps.length = 0;
    ledgerAllows.mockImplementationOnce(() => (steps.push('allows'), false));
    const lacking = await apiRoute(handler, { permission: ['bill:pay'] })(call(), NO_ROUTE);
    expect(await answer(lacking)).toEqual({ status: 403, body: NOT_IN_ROLE, headers: JSON_ONLY });
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'allows', 'audit']);

    // A route that names no right at all is refused, never open.
    const unnamed = await apiRoute(handler, { permission: undefined as never })(call(), NO_ROUTE);
    expect(await answer(unnamed)).toEqual({ status: 403, body: NOT_IN_ROLE, headers: JSON_ONLY });

    expect(ensureLedgerSetup).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(auditDenied).toHaveBeenCalledTimes(3);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
  });

  it('audits a refusal thrown by the handler, and answers its other domain errors as they are', async () => {
    const failing = (error: Error) => apiRoute(throws(error), { permission: 'role' })(write(), NO_ROUTE);
    expect((await failing(new DomainError('FORBIDDEN', 'Not this one.'))).status).toBe(403);
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(
      await answer(await failing(new DomainError('VALIDATION', 'Check the form.', { name: 'Too short.' }))),
    ).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'Check the form.', fields: { name: 'Too short.' } } },
      headers: JSON_ONLY,
    });
    expect((await failing(new DomainError('NOT_FOUND', 'Gone.'))).status).toBe(404);
    expect(auditDenied).toHaveBeenCalledTimes(1);
  });

  it('turns a database refusal Ledger knows into its domain error, with no log line', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await apiRoute(throws(CLOSED), { permission: 'role' })(write(), NO_ROUTE);
    expect(await answer(response)).toEqual({
      status: 409,
      body: { error: { code: 'CONFLICT', message: 'That month is closed.' } },
      headers: JSON_ONLY,
    });
    expect(logged).not.toHaveBeenCalled();
  });

  it('hides an unknown error behind the fixed 500 body and logs it with the app tag', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boom = new Error('connection reset');
    const response = await apiRoute(throws(boom), { permission: 'role' })(call(), NO_ROUTE);
    expect(await answer(response)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('[ledger] api error', boom);
    expect(auditDenied).not.toHaveBeenCalled();
  });

  it('sends CORS headers only on a cors route and only to a trusted sibling, on success and on failure', async () => {
    const open = apiRoute(async () => 1, { permission: 'role', cors: true });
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
      body: SIGN_IN,
      headers: { ...JSON_ONLY, ...CORS },
    });
    const closed = apiRoute(async () => 1, { permission: 'role' });
    expect((await answer(await closed(call('GET', { origin: SIBLING }), NO_ROUTE))).headers).toEqual(
      JSON_ONLY,
    );
  });
});

describe('Ledger apiCsvRoute', () => {
  const file = { fileName: 'aging (May).csv', csv: 'name,cents\r\nAcme,100\r\n' };
  const CSV_HEADERS = {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="aging-May-.csv"',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };

  it('runs session, plan gate as a read, then role, right, setup and handler in the org scope, and sends the file', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), file));
    const request = call('GET', { origin: SIBLING });
    const response = await apiCsvRoute(handler, { permission: ['ap:read'] })(request, NO_ROUTE);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(file.csv)]),
    );
    // No CORS headers, even for a trusted sibling.
    expect(Object.fromEntries(response.headers)).toEqual(CSV_HEADERS);
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'allows', 'setup', 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    expect(ledgerAllows).toHaveBeenCalledWith(CTX, ACCESS.assignments, 'ap:read');
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request);
  });

  it('has no origin or JSON check, and asks the plan gate for a read whatever the method', async () => {
    const route = apiCsvRoute(async () => file, { permission: 'role' });
    const response = await route(call('POST', { origin: 'https://evil.example' }, 'a=1'), NO_ROUTE);
    expect(response.status).toBe(200);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
  });

  it('answers failures with the JSON envelope: 401, 402, an audited 403, a mapped 409 and the logged 500', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = vi.fn(async () => file);
    const route = apiCsvRoute(handler, { permission: 'role' });
    getApiContext.mockResolvedValueOnce(null);
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 401,
      body: SIGN_IN,
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Ledger is not in the plan.'));
    expect((await route(call(), NO_ROUTE)).status).toBe(402);
    expect(auditDenied).not.toHaveBeenCalled();
    expect(ledgerAccessFor).not.toHaveBeenCalled();

    steps.length = 0;
    ledgerAccessFor.mockImplementationOnce(async () => (steps.push('access'), { ...ACCESS, rights: [] }));
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 403,
      body: NO_ACCESS,
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'audit']);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
    expect(handler).not.toHaveBeenCalled();

    expect((await apiCsvRoute(throws(CLOSED), { permission: 'role' })(call(), NO_ROUTE)).status).toBe(409);
    const boom = new Error('connection reset');
    const broken = await apiCsvRoute(throws(boom), { permission: 'role' })(call(), NO_ROUTE);
    expect(await answer(broken)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('[ledger] api error', boom);
  });
});

describe('Ledger apiFileRoute', () => {
  const file = {
    fileName: 'invoice (INV-1001).pdf',
    contentType: 'application/pdf',
    body: new Uint8Array([37, 80, 68, 70]),
  };

  it('runs session, plan gate as a read, then role, right, setup and handler in the org scope, and sends the file', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), file));
    const request = call();
    const response = await apiFileRoute(handler, { permission: ['money:read'] })(request, NO_ROUTE);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(file.body);
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="invoice-INV-1001-.pdf"',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'allows', 'setup', 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request);
  });

  it('shows the file in the browser when the handler says inline', async () => {
    const response = await apiFileRoute(async () => ({ ...file, inline: true }), { permission: 'role' })(
      call(),
      NO_ROUTE,
    );
    expect(response.headers.get('content-disposition')).toBe('inline; filename="invoice-INV-1001-.pdf"');
  });

  it('answers a refused right as 403, audited, and 401, 402 and the logged 500 with the JSON envelope', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = vi.fn(async () => file);
    const route = apiFileRoute(handler, { permission: ['money:read'] });
    expect((await route(call('POST', { origin: 'https://evil.example' }, 'a=1'), NO_ROUTE)).status).toBe(200);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: false });
    handler.mockClear();

    ledgerAllows.mockReturnValueOnce(false);
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 403,
      body: NOT_IN_ROLE,
      headers: JSON_ONLY,
    });
    expect(auditDenied).toHaveBeenCalledTimes(1);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);
    expect(handler).not.toHaveBeenCalled();

    getApiContext.mockResolvedValueOnce(null);
    expect(await answer(await route(call(), NO_ROUTE))).toEqual({
      status: 401,
      body: SIGN_IN,
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('NOT_ENTITLED', 'Ledger is not in the plan.'));
    expect((await route(call(), NO_ROUTE)).status).toBe(402);
    expect(auditDenied).toHaveBeenCalledTimes(1);
    const boom = new Error('connection reset');
    const broken = await apiFileRoute(throws(boom), { permission: 'role' })(call(), NO_ROUTE);
    expect(await answer(broken)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledWith('[ledger] api error', boom);
  });
});

describe('Ledger apiUploadRoute', () => {
  it('checks the form upload and the origin, then session, plan gate as a write, role, right and setup, then the form and the handler in scope', async () => {
    const handler = vi.fn(async () => (steps.push('handler'), { saved: true }));
    const request = upload({ origin: APP });
    const response = await apiUploadRoute(handler, { permission: ['bill:enter'] })(request, {
      params: Promise.resolve({ id: 'b1' }),
    } as never);
    expect(await answer(response)).toEqual({
      status: 200,
      body: { data: { saved: true } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'allows', 'setup', 'handler']);
    expect(getApiContext).toHaveBeenCalledWith(request, forbidden);
    expect(assertPlanAllows).toHaveBeenCalledWith(CONTEXT.org, { write: true });
    expect(ledgerAllows).toHaveBeenCalledWith(CTX, ACCESS.assignments, 'bill:enter');
    const [args] = handler.mock.calls[0] as unknown as [Record<string, unknown>];
    expectArgs(args, request, ['form']);
    expect(args.params).toEqual({ id: 'b1' });
    expect((args.searchParams as URLSearchParams).get('for')).toBe('bill');
    expect((args.form as FormData).get('note')).toBe('the bill');
  });

  it('answers null for no data, with no CORS headers', async () => {
    const response = await apiUploadRoute(async () => undefined, { permission: 'role' })(upload(), NO_ROUTE);
    expect(await answer(response)).toEqual({ status: 200, body: { data: null }, headers: JSON_ONLY });
  });

  it('refuses a body that is not a form upload first, then any other origin, a trusted sibling included', async () => {
    const handler = vi.fn();
    const route = apiUploadRoute(handler, { permission: 'role' });
    // Both wrong: the form refusal wins.
    const json = await route(write({ origin: 'https://evil.example' }), NO_ROUTE);
    expect(await answer(json)).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'Send the file as a form upload.' } },
      headers: JSON_ONLY,
    });
    expect((await route(call('POST'), NO_ROUTE)).status).toBe(422);
    for (const origin of ['https://evil.example', SIBLING]) {
      const refused = await route(upload({ origin }), NO_ROUTE);
      expect(await answer(refused), origin).toEqual({
        status: 403,
        body: { error: { code: 'FORBIDDEN', message: CROSS_SITE } },
        headers: JSON_ONLY,
      });
    }
    expect((await route(upload({ 'sec-fetch-site': 'cross-site' }), NO_ROUTE)).status).toBe(403);
    expect(steps).toEqual([]);
    expect(getApiContext).not.toHaveBeenCalled();
    expect(auditDenied).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('reads the form after the role check, so the body of a refused person is never read', async () => {
    const handler = vi.fn();
    const route = apiUploadRoute(handler, { permission: 'role' });
    const broken = call('POST', { 'content-type': 'multipart/form-data; boundary=x' }, 'not a form');
    expect(await answer(await route(broken, NO_ROUTE))).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'The file did not arrive. Try again.' } },
      headers: JSON_ONLY,
    });
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'setup']);
    expect(handler).not.toHaveBeenCalled();

    // A person with no role is refused before the body is read.
    steps.length = 0;
    ledgerAccessFor.mockImplementationOnce(async () => (steps.push('access'), { ...ACCESS, rights: [] }));
    const request = upload();
    const refused = await route(request, NO_ROUTE);
    expect(await answer(refused)).toEqual({ status: 403, body: NO_ACCESS, headers: JSON_ONLY });
    expect(request.bodyUsed).toBe(false);
    expect(steps).toEqual(['context', 'plan', SCOPE, 'access', 'audit']);
    expect(auditDenied).toHaveBeenCalledWith(CONTEXT);

    // A role without the right is refused the same way.
    ledgerAllows.mockReturnValueOnce(false);
    const other = upload();
    const denied = await apiUploadRoute(handler, { permission: ['bill:enter'] })(other, NO_ROUTE);
    expect(denied.status).toBe(403);
    expect(other.bodyUsed).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers 401 and 402 without an audit row or reading the body, and logs an unknown error', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const route = apiUploadRoute(vi.fn(), { permission: 'role' });
    getApiContext.mockResolvedValueOnce(null);
    expect(await answer(await route(upload(), NO_ROUTE))).toEqual({
      status: 401,
      body: SIGN_IN,
      headers: JSON_ONLY,
    });
    assertPlanAllows.mockRejectedValueOnce(new DomainError('plan.read_only', 'View only.'));
    const request = upload();
    expect(await answer(await route(request, NO_ROUTE))).toEqual({
      status: 402,
      body: { error: { code: 'plan.read_only', message: 'View only.' } },
      headers: JSON_ONLY,
    });
    expect(request.bodyUsed).toBe(false);
    expect(auditDenied).not.toHaveBeenCalled();
    const boom = new Error('disk full');
    const broken = await apiUploadRoute(throws(boom), { permission: 'role' })(upload(), NO_ROUTE);
    expect(await answer(broken)).toEqual({ status: 500, body: INTERNAL, headers: JSON_ONLY });
    expect(logged).toHaveBeenCalledWith('[ledger] api error', boom);
  });
});

describe('Ledger corsPreflight, errorResponse and readJson', () => {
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

  it('maps an error to the one envelope with the headers it is given, and logs what it could not map', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await answer(errorResponse(new DomainError('NOT_FOUND', 'Gone.'), { 'x-test': '1' }))).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Gone.' } },
      headers: { ...JSON_ONLY, 'x-test': '1' },
    });
    expect((await answer(errorResponse(CLOSED))).status).toBe(409);
    expect(logged).not.toHaveBeenCalled();
    expect(await answer(errorResponse('plain string'))).toEqual({
      status: 500,
      body: INTERNAL,
      headers: JSON_ONLY,
    });
    expect(logged).toHaveBeenCalledWith('[ledger] api error', 'plain string');
  });

  it('reads a JSON body and refuses a broken one as a validation error', async () => {
    expect(await readJson(write())).toEqual({});
    await expect(readJson(call('POST', {}, '{'))).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'The request body must be valid JSON.',
    });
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

const { fileResponse } = await import('./api');

/**
 * The answer of `fileResponse`, whole: the status, every header (a new or a missing one fails) and
 * the exact bytes, for each kind of file name and body. `apiFileRoute` answers with it as it is.
 */
describe('Ledger file answers, byte for byte', () => {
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
  const fileOf = (fileName: string, more: Record<string, unknown> = {}) => ({
    fileName,
    contentType: 'application/pdf',
    body: new Uint8Array(PDF),
    ...more,
  });
  const send = (fileName: string, more: Record<string, unknown> = {}, headers?: Record<string, string>) =>
    whole(fileResponse(fileOf(fileName, more), headers));
  const answer = (
    name: string,
    more: { kind?: string; bytes?: number[]; extra?: Record<string, string> } = {},
  ) => ({
    status: 200,
    headers: {
      'cache-control': 'no-store',
      'content-disposition': `${more.kind ?? 'attachment'}; filename="${name}"`,
      'content-type': 'application/pdf',
      'x-content-type-options': 'nosniff',
      ...more.extra,
    },
    bytes: more.bytes ?? PDF,
  });

  it('sends bytes and a stream as they are, with these four headers', async () => {
    expect(await send('invoice-INV_1001.pdf')).toEqual(answer('invoice-INV_1001.pdf'));
    const slice = new Uint8Array([9, 37, 80, 9]).subarray(1, 3);
    expect(await send('a.pdf', { body: slice })).toEqual(answer('a.pdf', { bytes: [37, 80] }));
    expect(await send('a.pdf', { body: streamOf([1, 2], [3]) })).toEqual(
      answer('a.pdf', { bytes: [1, 2, 3] }),
    );
  });

  it('turns runs of unsafe characters into one dash, trims the ends and falls back to export.csv', async () => {
    expect(await send(' invoice INV  1001 ')).toEqual(answer('invoice-INV-1001'));
    expect(await send(UNSAFE)).toEqual(answer('r-sum-final-..-a-b-X-1'));
    expect(await send('--a--.pdf')).toEqual(answer('a--.pdf'));
    expect(await send('')).toEqual(answer('export.csv'));
  });

  it('is an attachment unless the file says inline', async () => {
    expect(await send('a.pdf', { inline: false })).toEqual(answer('a.pdf'));
    expect(await send('a.pdf', { inline: true })).toEqual(answer('a.pdf', { kind: 'inline' }));
  });

  it("adds the caller's headers last, so one of the same name replaces the fixed header", async () => {
    expect(await send('a.pdf', {}, { 'X-Robots-Tag': 'noindex', 'Cache-Control': 'private' })).toEqual(
      answer('a.pdf', { extra: { 'x-robots-tag': 'noindex', 'cache-control': 'private' } }),
    );
  });

  it('answers apiFileRoute the same way', async () => {
    const route = apiFileRoute(async () => fileOf('a b.pdf', { inline: true }), { permission: 'role' });
    expect(await whole(await route(call(), NO_ROUTE))).toEqual(answer('a-b.pdf', { kind: 'inline' }));
  });
});
