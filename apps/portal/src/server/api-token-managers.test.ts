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
  revokes: [] as { actorIsManager: boolean }[],
  lists: [] as { includeOthers: boolean }[],
}));

const session = {
  user: { id: 'user-1', email: 'maya@example.com', name: 'Maya Chen' },
  session: { createdAt: new Date() },
};

vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/session', () => ({
  getSession: async () => session,
  requirePageSession: async () => session,
}));
vi.mock('@/server/account', () => ({ isFreshSession: () => true }));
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
vi.mock('@kitstak/billing/server', () => ({ enforceRateLimit: async () => true }));
vi.mock('@kitstak/db/api-tokens', () => ({
  ApiTokenError: class ApiTokenError extends Error {},
  createApiToken: async () => {
    throw new Error('not used here');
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

const { revokeApiTokenAction } = await import('./api-token-actions');
const { default: ApiTokensPage } = await import('@/app/(app)/settings/api-tokens/page');

describe('API token managers with several roles', () => {
  beforeEach(() => {
    state.revokes.length = 0;
    state.lists.length = 0;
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
