/**
 * A person can hold several roles in one organization ("member,admin"). Whether they manage API
 * tokens (see and revoke everyone's) is read from the whole role list, not from its first part, in
 * the revoke action and on the Settings, API tokens page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '11111111-1111-4111-8111-111111111111';
const TOKEN = '22222222-2222-4222-8222-222222222222';

const state = vi.hoisted(() => ({
  roleString: 'member',
  fresh: true,
  withinLimit: true,
  creates: [] as unknown[],
  disabled: [] as { capability: string }[],
  revokes: [] as { actorIsManager: boolean }[],
  lists: [] as { includeOthers: boolean }[],
}));

const session = {
  user: { id: 'user-1', email: 'maya@example.com', name: 'Maya Chen' },
  session: { createdAt: new Date() },
};

vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
// Keep the real capability and role checks, including per-request settings reads.
vi.mock('@/server/db', () => ({
  db: { select: () => ({ from: () => ({ where: async () => state.disabled }) }) },
}));
vi.mock('@/server/session', () => ({
  getSession: async () => session,
  requirePageSession: async () => session,
}));
vi.mock('@/server/account', () => ({ isFreshSession: () => state.fresh }));
vi.mock('@/server/orgs', () => ({
  resolveActiveOrg: async () => ({
    id: ORG,
    name: 'Org',
    slug: 'org',
    logo: null,
    role: state.roleString.split(',')[0]?.trim() || 'member',
    roleString: state.roleString,
  }),
}));
vi.mock('@/server/token-apps', () => ({ tokenAppsFor: async () => ['crm'] }));
vi.mock('@kitstak/billing/server', () => ({ enforceRateLimit: async () => state.withinLimit }));
vi.mock('@kitstak/db/api-tokens', () => ({
  ApiTokenError: class ApiTokenError extends Error {},
  createApiToken: async (_db: unknown, input: unknown) => {
    state.creates.push(input);
    return { token: 'synthetic', record: { id: TOKEN } };
  },
  revokeApiToken: async (_db: unknown, input: { actorIsManager: boolean }) => {
    state.revokes.push(input);
  },
  listApiTokens: async (_db: unknown, input: { includeOthers: boolean }) => {
    state.lists.push(input);
    return [];
  },
}));
vi.mock('@/features/api-tokens/api-token-forms', () => ({
  CreateTokenForm: () => null,
  RevokeTokenButton: () => null,
}));
vi.mock('@/components/ui', () => ({
  Badge: () => null,
  Card: () => null,
  Eyebrow: () => null,
  Notice: () => null,
}));

const { createApiTokenAction, revokeApiTokenAction } = await import('./api-token-actions');
const { default: ApiTokensPage } = await import('@/app/(app)/settings/api-tokens/page');

beforeEach(() => {
  state.roleString = 'member';
  state.fresh = true;
  state.withinLimit = true;
  state.creates.length = 0;
  state.disabled.length = 0;
  state.revokes.length = 0;
  state.lists.length = 0;
});

describe('API token issuance', () => {
  const input = { name: 'Test', apps: ['crm'], access: 'read', days: 30 };

  it.each(['member', 'viewer', 'guest', 'member,admin'])(
    'takes the identity and organization from the session for %s',
    async (role) => {
      state.roleString = role;
      const result = await createApiTokenAction({
        ...input,
        orgId: 'other-org',
        userId: 'other-user',
        scopes: ['ledger:write'],
      });
      expect(result.ok).toBe(true);
      expect(state.creates).toEqual([
        { orgId: ORG, userId: session.user.id, name: input.name, scopes: ['crm:read'], days: input.days },
      ]);
    },
  );

  it('rejects stale sign-in, unavailable apps, disabled identity and exhausted rate limits before issuance', async () => {
    state.fresh = false;
    expect(await createApiTokenAction(input)).toMatchObject({ ok: false, code: 'sign_in_again' });
    state.fresh = true;
    expect(await createApiTokenAction({ ...input, apps: ['crm', 'ledger'] })).toMatchObject({
      ok: false,
      field: 'apps',
    });
    state.disabled.push({ capability: 'core.identity' });
    expect((await createApiTokenAction(input)).ok).toBe(false);
    state.disabled.length = 0;
    state.withinLimit = false;
    expect((await createApiTokenAction(input)).ok).toBe(false);
    expect(state.creates).toEqual([]);
  });
});

describe('API token managers with several roles', () => {
  it('withdraws manager access from the page and action while identity is disabled', async () => {
    state.roleString = 'member,admin';
    state.disabled.push({ capability: 'core.identity' });
    await ApiTokensPage();
    expect(await revokeApiTokenAction({ tokenId: TOKEN })).toEqual({ ok: true });
    expect(state.lists[0]?.includeOthers).toBe(false);
    expect(state.revokes[0]?.actorIsManager).toBe(false);
    state.disabled.length = 0;
    await ApiTokensPage();
    expect(state.lists[1]?.includeOthers).toBe(true);
  });

  it.each([
    ['member,admin', true],
    ['admin,member', true],
    ['member, owner', true],
    ['viewer', false],
    ['member', false],
  ])('revoke treats %s as a manager: %s', async (role, manager) => {
    state.roleString = role;
    expect(await revokeApiTokenAction({ tokenId: TOKEN })).toEqual({ ok: true });
    expect(state.revokes).toEqual([expect.objectContaining({ actorIsManager: manager })]);
  });

  it.each([
    ['member,admin', true],
    ['admin,member', true],
    ['viewer', false],
  ])('the page lists everyone’s tokens for %s: %s', async (role, manager) => {
    state.roleString = role;
    await ApiTokensPage();
    expect(state.lists).toEqual([expect.objectContaining({ includeOthers: manager })]);
  });
});
