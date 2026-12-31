import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASE_ERROR_STATUS, BaseDomainError, type BaseErrorCode } from './domain-errors';
import {
  ROUTE_SIGN_IN_MESSAGE,
  createRouteErrorResponse,
  createRouteRunner,
  type RouteErrorInit,
  type RouteRunnerOptions,
} from './route-runner';

class Refusal extends BaseDomainError<BaseErrorCode> {
  constructor(code: BaseErrorCode, message: string, fields?: Record<string, string>) {
    super(code, BASE_ERROR_STATUS, message, fields);
  }
}
const isRefusal = (error: unknown): error is Refusal => error instanceof Refusal;

interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
}
const json = (body: unknown, init: RouteErrorInit): Answer => ({ body, ...init });
const INTERNAL = {
  error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' },
};

interface Context {
  readonly org: string;
}
interface Ctx {
  readonly orgId: string;
}

function build(overrides: Partial<RouteRunnerOptions<Context, Ctx>> = {}) {
  const steps: string[] = [];
  const audited: Context[] = [];
  const toResponse = createRouteErrorResponse<Answer>({ app: 'test', isDomainError: isRefusal, json });
  const runner = createRouteRunner<Context, Ctx>({
    getContext: async () => (steps.push('context'), { org: 'o1' }),
    unauthenticated: (message) => new Refusal('UNAUTHENTICATED', message),
    assertPlanAllows: async (_context, kind) => void steps.push(`plan:${kind.write ? 'write' : 'read'}`),
    toDomainContext: (context) => ({ orgId: context.org }),
    scope: async (context, work) => {
      steps.push(`scope:${context.org}`);
      try {
        return await work();
      } finally {
        steps.push('scope:end');
      }
    },
    permission: 'in-scope',
    auditDenied: (context) => void audited.push(context),
    ...overrides,
  });
  const request = new Request('https://app.test/api/v1/things?page=2', { method: 'POST' });
  /** One call with every hook recording its step. */
  const run = (
    call: {
      readonly route?: { readonly params?: Promise<{ id: string }> };
      readonly write?: boolean;
      readonly guard?: () => void;
      readonly authorize?: () => Promise<string>;
      readonly prepare?: () => Promise<string>;
      readonly handler?: () => Promise<unknown>;
      readonly respond?: (data: unknown) => Answer;
    } = {},
  ) =>
    runner.handle<{ id: string }, unknown, Answer, string, string>({
      request,
      route: call.route,
      guard: (seen) => {
        expect(seen).toBe(request);
        steps.push('guard');
        call.guard?.();
      },
      write: () => call.write ?? true,
      authorize: async (subject) => {
        steps.push(`authorize:${subject.ctx.orgId}:${subject.params.id ?? 'none'}`);
        expect('searchParams' in subject).toBe(false);
        return call.authorize ? call.authorize() : 'granted';
      },
      prepare: async (args) => {
        steps.push(`prepare:${args.searchParams.get('page')}`);
        return call.prepare ? call.prepare() : 'prepared';
      },
      handler: async (args, granted, prepared) => {
        steps.push(`handler:${granted}:${prepared}`);
        expect(args).toEqual({
          ctx: { orgId: 'o1' },
          context: { org: 'o1' },
          request,
          params: call.route?.params ? { id: 'p1' } : {},
          searchParams: new URL(request.url).searchParams,
        });
        return call.handler ? call.handler() : { ok: true };
      },
      respond: (data) => {
        steps.push('respond');
        return call.respond ? call.respond(data) : { status: 200, body: { data } };
      },
      fail: (error) => (steps.push('fail'), toResponse(error)),
    });
  return { run, runner, request, steps, audited };
}

afterEach(() => vi.restoreAllMocks());

describe('createRouteRunner, permission in scope', () => {
  it('runs guard, session, plan gate, prepare, then the permission check and the handler inside the scope', async () => {
    const { run, steps, audited } = build();
    const response = await run({ route: { params: Promise.resolve({ id: 'p1' }) } });
    expect(response).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(steps).toEqual([
      'guard',
      'context',
      'plan:write',
      'prepare:2',
      'scope:o1',
      'authorize:o1:p1',
      'handler:granted:prepared',
      'scope:end',
      'respond',
    ]);
    expect(audited).toEqual([]);
  });

  it('asks the plan gate for what the call says, and reads no params when the route has none', async () => {
    const { run, steps } = build();
    await run({ write: false });
    expect(steps.slice(0, 3)).toEqual(['guard', 'context', 'plan:read']);
    expect(steps).toContain('authorize:o1:none');
    await run({ write: false, route: {} });
    expect(steps.filter((step) => step === 'authorize:o1:none')).toHaveLength(2);
  });

  it('runs without a prepare step, and hands the handler nothing prepared', async () => {
    const { runner, request, steps } = build();
    const response = await runner.handle({
      request,
      route: undefined,
      guard: () => undefined,
      write: () => false,
      authorize: async () => undefined,
      handler: async (_args, granted, prepared) => ({ granted, prepared }),
      respond: (data): Answer => ({ status: 200, body: data }),
      fail: (): Answer => ({ status: 500, body: null }),
    });
    expect(response).toEqual({ status: 200, body: { granted: undefined, prepared: undefined } });
    expect(steps).toEqual(['context', 'plan:read', 'scope:o1', 'scope:end']);
  });

  it('stops at the guard before the session is read, with no audit row even for a 403', async () => {
    const { run, steps, audited } = build();
    const response = await run({
      guard: () => {
        throw new Refusal('FORBIDDEN', 'Wrong site.');
      },
    });
    expect(response).toEqual({ status: 403, body: { error: { code: 'FORBIDDEN', message: 'Wrong site.' } } });
    expect(steps).toEqual(['guard', 'fail']);
    expect(audited).toEqual([]);
  });

  it('answers the app error for no signed in person, before the plan gate, with no audit row', async () => {
    const { run, steps, audited } = build({ getContext: async () => null });
    const response = await run();
    expect(response).toEqual({
      status: 401,
      body: { error: { code: 'UNAUTHENTICATED', message: ROUTE_SIGN_IN_MESSAGE } },
    });
    expect(ROUTE_SIGN_IN_MESSAGE).toBe('Sign in to KitStak to continue.');
    expect(steps).toEqual(['guard', 'fail']);
    expect(audited).toEqual([]);
  });

  it('does not audit a 403 thrown by the session itself', async () => {
    const { run, audited } = build({
      getContext: async () => {
        throw new Refusal('FORBIDDEN', 'Not a member.');
      },
    });
    expect((await run()).status).toBe(403);
    expect(audited).toEqual([]);
  });

  it('stops at the plan gate before the params, the permission check and the handler', async () => {
    const { run, steps, audited } = build({
      assertPlanAllows: async () => {
        throw new Refusal('plan.read_only', 'View only.');
      },
    });
    const response = await run();
    expect(response).toEqual({
      status: 402,
      body: { error: { code: 'plan.read_only', message: 'View only.' } },
    });
    expect(steps).toEqual(['guard', 'context', 'fail']);
    expect(audited).toEqual([]);
  });

  it('stops at prepare before the scope opens', async () => {
    const { run, steps, audited } = build();
    const response = await run({
      prepare: async () => {
        throw new Refusal('NOT_ENTITLED', 'Not in the plan.');
      },
    });
    expect(response.status).toBe(402);
    expect(steps).toEqual(['guard', 'context', 'plan:write', 'prepare:2', 'fail']);
    expect(audited).toEqual([]);
  });

  it('audits a refused permission and a 403 from the handler, after the answer is built', async () => {
    const order: string[] = [];
    const { run, steps } = build({ auditDenied: (context) => void order.push(`audit:${context.org}`) });
    const refused = await run({
      authorize: async () => {
        throw new Refusal('FORBIDDEN', 'Not yours.');
      },
    });
    expect(refused).toEqual({ status: 403, body: { error: { code: 'FORBIDDEN', message: 'Not yours.' } } });
    expect(steps).toEqual([
      'guard',
      'context',
      'plan:write',
      'prepare:2',
      'scope:o1',
      'authorize:o1:none',
      'scope:end',
      'fail',
    ]);
    expect(order).toEqual(['audit:o1']);
    await run({
      handler: async () => {
        throw new Refusal('FORBIDDEN', 'Not this one.');
      },
    });
    expect(order).toEqual(['audit:o1', 'audit:o1']);
  });

  it('waits for the audit before it answers', async () => {
    let written = false;
    const { run } = build({
      auditDenied: async () => {
        await new Promise((done) => setTimeout(done, 5));
        written = true;
      },
    });
    await run({
      authorize: async () => {
        throw new Refusal('FORBIDDEN', 'Not yours.');
      },
    });
    expect(written).toBe(true);
  });

  it('audits by the status of the answer, whatever was thrown', async () => {
    const { runner, request, audited } = build();
    const call = (status: number) =>
      runner.handle({
        request,
        route: undefined,
        guard: () => undefined,
        write: () => false,
        authorize: async () => undefined,
        handler: async () => {
          throw new Error('anything');
        },
        respond: () => ({ status: 200 }),
        fail: () => ({ status }),
      });
    await call(404);
    await call(500);
    expect(audited).toEqual([]);
    await call(403);
    expect(audited).toEqual([{ org: 'o1' }]);
  });

  it('answers a throw from respond through fail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { run, steps } = build();
    const response = await run({
      respond: () => {
        throw new TypeError('cannot serialize');
      },
    });
    expect(response).toEqual({ status: 500, body: INTERNAL });
    expect(steps.slice(-2)).toEqual(['respond', 'fail']);
  });
});

describe('createRouteRunner, permission before scope', () => {
  it('runs the permission check before prepare and before the scope opens', async () => {
    const { run, steps } = build({ permission: 'before-scope' });
    const response = await run({ route: { params: Promise.resolve({ id: 'p1' }) } });
    expect(response.status).toBe(200);
    expect(steps).toEqual([
      'guard',
      'context',
      'plan:write',
      'authorize:o1:p1',
      'prepare:2',
      'scope:o1',
      'handler:granted:prepared',
      'scope:end',
      'respond',
    ]);
  });

  it('never prepares or opens the scope for a refused permission, and audits it', async () => {
    const { run, steps, audited } = build({ permission: 'before-scope' });
    const response = await run({
      authorize: async () => {
        throw new Refusal('FORBIDDEN', 'Not yours.');
      },
    });
    expect(response.status).toBe(403);
    expect(steps).toEqual(['guard', 'context', 'plan:write', 'authorize:o1:none', 'fail']);
    expect(audited).toEqual([{ org: 'o1' }]);
  });

  it('checks the permission once per call', async () => {
    const { run, steps } = build({ permission: 'before-scope' });
    await run();
    expect(steps.filter((step) => step.startsWith('authorize'))).toHaveLength(1);
  });
});

describe('createRouteErrorResponse', () => {
  it('keeps the status, code, words and fields of a domain error, and logs nothing', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const toResponse = createRouteErrorResponse<Answer>({ app: 'test', isDomainError: isRefusal, json });
    expect(toResponse(new Refusal('VALIDATION', 'Check the form.', { name: 'Too short.' }))).toEqual({
      status: 422,
      body: { error: { code: 'VALIDATION', message: 'Check the form.', fields: { name: 'Too short.' } } },
    });
    expect(toResponse(new Refusal('NOT_FOUND', 'Gone.'), { headers: { Vary: 'Origin' } })).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Gone.' } },
      headers: { Vary: 'Origin' },
    });
    expect(logged).not.toHaveBeenCalled();
  });

  it('passes no headers key when the caller gave none', () => {
    const seen: RouteErrorInit[] = [];
    const toResponse = createRouteErrorResponse<Answer>({
      app: 'test',
      isDomainError: isRefusal,
      json: (body, init) => (seen.push(init), json(body, init)),
    });
    toResponse(new Refusal('NOT_FOUND', 'Gone.'));
    toResponse(new Refusal('NOT_FOUND', 'Gone.'), { headers: {} });
    expect(seen).toEqual([{ status: 404 }, { status: 404, headers: {} }]);
  });

  it('hides anything else behind the fixed 500 body and logs it with the app tag', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const toResponse = createRouteErrorResponse<Answer>({ app: 'test', isDomainError: isRefusal, json });
    const boom = new Error('connection reset: password=hunter2');
    expect(toResponse(boom, { headers: { Vary: 'Origin' } })).toEqual({
      status: 500,
      body: INTERNAL,
      headers: { Vary: 'Origin' },
    });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('[test] api error', boom);
  });

  it('logs what the caller asks for next to the app tag', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const toResponse = createRouteErrorResponse<Answer>({ app: 'test', isDomainError: isRefusal, json });
    const boom = new Error('boom');
    toResponse(boom, { logged: (error) => ({ requestId: 'r1', error }) });
    expect(logged).toHaveBeenCalledWith('[test] api error', { requestId: 'r1', error: boom });
  });

  it('maps an error the app knows before it classifies it, and logs the mapped one', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const known = new Error('month_closed');
    const other = new Error('other');
    const wrapped = new Error('wrapped');
    const toResponse = createRouteErrorResponse<Answer>({
      app: 'test',
      isDomainError: isRefusal,
      mapError: (error) =>
        error === known
          ? new Refusal('CONFLICT', 'That month is closed.')
          : error === other
            ? wrapped
            : error,
      json,
    });
    expect(toResponse(known)).toEqual({
      status: 409,
      body: { error: { code: 'CONFLICT', message: 'That month is closed.' } },
    });
    expect(logged).not.toHaveBeenCalled();
    expect(toResponse(other).status).toBe(500);
    expect(logged).toHaveBeenCalledWith('[test] api error', wrapped);
  });
});
