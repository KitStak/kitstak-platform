/**
 * AZ-23, the two branches of the `ks_live_` token block check (`authenticateApiToken`).
 *
 *  - Direct login (local, CI): the token row is read and the owner's sign in block is checked on
 *    the same connection. `revocation.integration.test.ts` (R2) covers it against Postgres.
 *  - Restricted login (`kitstak_crm`, production): the token row can only be read inside its
 *    workspace, and `core.sign_in_blocks` only outside one, as the sign in role. So the branch
 *    looks the workspace up, reads the token inside it, steps back out for the block check, and
 *    only then marks the token as used.
 *
 * The PR database has no restricted roles, so the restricted branch is driven here with the
 * database replaced: every statement is recorded with the scope it ran in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';
const TOKEN_ID = '33333333-3333-4333-8333-333333333333';
const RAW = `ks_live_${'a'.repeat(43)}`;

const state = vi.hoisted(() => ({
  restricted: true,
  /** The workspace the current statement runs in, or null for the sign in role. */
  scope: null as string | null,
  tokenOrg: null as string | null,
  rows: [] as unknown[],
  blocked: false as boolean | Error,
  log: [] as string[],
}));

vi.mock('@kitstak/db/request-pool', () => ({
  restrictedLogin: () => state.restricted,
  runForOrg: async <T>(orgId: string, work: () => Promise<T>): Promise<T> => {
    const outer = state.scope;
    state.scope = orgId;
    try {
      return await work();
    } finally {
      state.scope = outer;
    }
  },
}));
vi.mock('@kitstak/auth/sign-in-block', () => ({
  isSignInBlocked: async (_db: unknown, userId: string) => {
    state.log.push(`block-check ${userId} in ${state.scope ?? 'sign-in-role'}`);
    if (state.blocked instanceof Error) throw state.blocked;
    return state.blocked;
  },
}));
vi.mock('@/server/env', () => ({ env: { DATABASE_URL: 'postgres://kitstak_crm@localhost/test' } }));
vi.mock('@/server/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('./admin-security', () => ({ hashToken: (raw: string) => `digest-of-${raw}` }));
vi.mock('@/server/db', () => {
  const where = () => {
    const result = Promise.resolve(state.rows);
    return Object.assign(result, {
      limit: async () => {
        state.log.push(`read-token in ${state.scope ?? 'sign-in-role'}`);
        return state.rows;
      },
    });
  };
  return {
    db: {
      execute: async () => {
        state.log.push(`find-workspace in ${state.scope ?? 'sign-in-role'}`);
        return { rows: [{ org_id: state.tokenOrg }] };
      },
      select: () => ({ from: () => ({ innerJoin: () => ({ where }) }) }),
      update: () => ({
        set: () => ({
          where: async () => {
            state.log.push(`mark-used in ${state.scope ?? 'sign-in-role'}`);
          },
        }),
      }),
    },
  };
});

const { authenticateApiToken } = await import('./admin-token-auth');
const { UnauthenticatedError } = await import('@/server/http/errors');

const headers = () => new Headers({ authorization: `Bearer ${RAW}` });
const liveRow = () => ({
  token: {
    id: TOKEN_ID,
    orgId: ORG,
    userId: OWNER,
    scopes: ['boards:read'],
    lastUsedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    expiresAt: null,
  },
  owner: { id: OWNER, email: 'owner@example.test' },
});

beforeEach(() => {
  state.restricted = true;
  state.scope = null;
  state.tokenOrg = ORG;
  state.rows = [liveRow()];
  state.blocked = false;
  state.log = [];
});

describe('AZ-23 the ks_live token block check, restricted login branch', () => {
  it('accepts a token whose owner has no block: workspace, token, block check, then marked as used', async () => {
    const principal = await authenticateApiToken(headers());
    expect(principal).toMatchObject({ kind: 'crm', tokenId: TOKEN_ID, orgId: ORG });
    expect(principal?.session.user.id).toBe(OWNER);
    expect(state.log).toEqual([
      'find-workspace in sign-in-role',
      `read-token in ${ORG}`,
      // The workspace role cannot read core.sign_in_blocks: the check has to run outside it.
      `block-check ${OWNER} in sign-in-role`,
      `mark-used in ${ORG}`,
    ]);
  });

  it('refuses a token as soon as its owner has a sign in block, and does not mark it as used', async () => {
    await expect(authenticateApiToken(headers())).resolves.not.toBeNull();
    state.log = [];

    // The block is the only thing that changes between the two calls.
    state.blocked = true;
    await expect(authenticateApiToken(headers())).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(state.log).toEqual([
      'find-workspace in sign-in-role',
      `read-token in ${ORG}`,
      `block-check ${OWNER} in sign-in-role`,
    ]);

    // Lifting the block brings the same token back.
    state.blocked = false;
    await expect(authenticateApiToken(headers())).resolves.not.toBeNull();
  });

  it('refuses when the block check itself fails (fails closed), and does not mark the token as used', async () => {
    state.blocked = new Error('permission denied for table sign_in_blocks');
    await expect(authenticateApiToken(headers())).rejects.toThrow('permission denied');
    expect(state.log).not.toContain(`mark-used in ${ORG}`);
  });

  it('refuses a token no workspace owns (revoked, expired or unknown) before any other read', async () => {
    state.tokenOrg = null;
    await expect(authenticateApiToken(headers())).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(state.log).toEqual(['find-workspace in sign-in-role']);
  });

  it('refuses a token that is gone by the time it is read inside its workspace', async () => {
    state.rows = [];
    await expect(authenticateApiToken(headers())).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(state.log).toEqual(['find-workspace in sign-in-role', `read-token in ${ORG}`]);
  });
});

describe('AZ-23 the ks_live token block check, direct login branch', () => {
  beforeEach(() => {
    state.restricted = false;
  });

  it('checks the block before the token is marked as used', async () => {
    await expect(authenticateApiToken(headers())).resolves.toMatchObject({ tokenId: TOKEN_ID });
    expect(state.log).toEqual([
      'read-token in sign-in-role',
      `block-check ${OWNER} in sign-in-role`,
      'mark-used in sign-in-role',
    ]);
    state.log = [];
    state.blocked = true;
    await expect(authenticateApiToken(headers())).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(state.log).toEqual(['read-token in sign-in-role', `block-check ${OWNER} in sign-in-role`]);
  });
});

describe('a request with no usable bearer token', () => {
  it('is not a token request without the header, and is refused when the header is malformed', async () => {
    await expect(authenticateApiToken(new Headers())).resolves.toBeNull();
    await expect(
      authenticateApiToken(new Headers({ authorization: 'Bearer not-a-token' })),
    ).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(state.log).toEqual([]);
  });
});
