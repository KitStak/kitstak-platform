/**
 * Pins the order of the checks in `withApi` (T-13). `api.test.ts` covers what each check answers;
 * this file covers which one answers first. Every check is told to refuse from step n on, and the
 * answer has to be step n's: a check that moves in either direction fails here. The order is this
 * app's own, see the note in `api.ts` on why it is not `@kitstak/auth/route-runner`.
 */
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

vi.mock('@/server/db', () => ({ db: { execute: vi.fn().mockResolvedValue([]) } }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => ['http://localhost:3100'] }));
vi.mock('@/server/audit', () => ({ recordAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@kitstak/db/forbidden', () => ({ auditForbidden: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/server/http/origin', async (original) => ({
  ...(await original<typeof import('./http/origin')>()),
  checkRequestOrigin: () => (check('origin') ? { ok: false, reason: 'test' } : { ok: true }),
}));
vi.mock('@/server/auth/session', () => ({
  getSessionFromHeaders: async () =>
    check('session') ? null : { user: { id: 'u1', name: 'Ana' }, session: { id: 's1' } },
  findOrgMembership: async () =>
    check('membership')
      ? null
      : {
          organization: { id: 'org-1', name: 'Acme', slug: 'acme', logo: null },
          memberId: 'm1',
          roles: ['owner'],
          role: 'owner',
          permissions: [],
        },
}));
vi.mock('@/server/auth/password-change', () => ({
  mustChangePassword: async () => check('password'),
}));
vi.mock('@/server/services/admin-org', async () => {
  const { ForbiddenError } = await import('./http/errors');
  return {
    enforceNetworkPolicy: async () => {
      if (check('network')) throw new ForbiddenError('network');
    },
  };
});
vi.mock('@/server/entitlements', () => ({
  orgCrmAccess: async () => (check('plan') ? 'locked' : 'full'),
  orgAppAccess: async () => (check('provider') ? 'locked' : 'full'),
}));
vi.mock('@/server/rbac/authorize', () => ({ crmAllows: () => !check('permission') }));
vi.mock('@/server/rate-limit', async () => {
  const { RateLimitedError } = await import('./http/errors');
  return {
    enforceRateLimit: () => {
      if (check('rate')) throw new RateLimitedError(1);
      return {};
    },
    rateLimitHeaders: () => ({}),
  };
});

const { withApi } = await import('./api');

/** Each check in order, and the start of the message only its refusal has. */
const ORDER = [
  ['origin', 403, 'Cross-origin request blocked'],
  ['session', 401, 'You need to sign in'],
  ['password', 403, 'Choose a new password'],
  ['membership', 404, 'Organization not found'],
  ['network', 403, 'network'],
  ['plan', 402, 'CRM is not in your plan'],
  ['provider', 402, 'Projects is unavailable'],
  ['permission', 403, "You don't have permission"],
  ['rate', 429, 'Too many requests'],
  ['params', 422, 'params'],
  ['query', 422, 'query'],
  ['body', 422, 'body'],
] as const;

/** A schema that is one more check, and says its own name when it refuses. */
const schema = (name: string) => z.unknown().refine(() => !check(name), { error: name });

const handled = vi.fn(async () => ({ done: true }));
const route = withApi(
  {
    permission: 'item:write',
    pickerProvider: 'projects',
    params: schema('params'),
    query: schema('query'),
    body: schema('body'),
  },
  handled,
);

async function call() {
  const response = await route(
    new Request('http://localhost:3100/api/v1/test', {
      method: 'POST',
      headers: { 'x-org-id': 'org-1', 'content-type': 'application/json' },
      body: '{}',
    }),
    { params: Promise.resolve({}) },
  );
  const body = (await response.json()) as {
    error?: { message: string; details?: { issues?: { message: string }[] } };
  };
  return {
    status: response.status,
    message: body.error?.details?.issues?.[0]?.message ?? body.error?.message ?? '',
  };
}

describe('the order of the checks in withApi', () => {
  beforeEach(() => {
    state.refused.clear();
    state.ran.length = 0;
    handled.mockClear();
  });

  it('runs every check once, in order, and then the handler', async () => {
    expect((await call()).status).toBe(200);
    expect(state.ran).toEqual(ORDER.map(([name]) => name));
    expect(handled).toHaveBeenCalledOnce();
  });

  it.each(ORDER.map(([name, status, message], index) => ({ name, status, message, index })))(
    '$name answers before everything after it',
    async ({ status, message, index }) => {
      for (const [name] of ORDER.slice(index)) state.refused.add(name);
      const answer = await call();
      expect(answer.status).toBe(status);
      expect(answer.message.startsWith(message)).toBe(true);
      expect(state.ran).toEqual(ORDER.slice(0, index + 1).map(([name]) => name));
      expect(handled).not.toHaveBeenCalled();
    },
  );
});
