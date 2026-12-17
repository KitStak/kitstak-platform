/**
 * F-46: Resend on a pending invite, in Organization settings and on the Billing team page, works
 * as it does in the CRM and the WMS. The invite endpoint is called again with no `resend` flag, so
 * the same rights and rules as sending it apply, and a new invite (a new id, so the shared sender
 * really sends it, and a fresh 7 day expiry) replaces the old one, which is canceled.
 */
import { bindOrg, requestOrg } from '@kitstak/db/request-pool';
import { requestActor } from '@kitstak/db/request-actor';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '11111111-1111-4111-8111-111111111111';
const OLD_ID = '33333333-3333-4333-8333-333333333333';
const NEW_ID = '44444444-4444-4444-8444-444444444444';

const state = vi.hoisted(() => ({
  member: true,
  rows: [] as Record<string, unknown>[],
  updates: [] as { set: unknown; where: unknown }[],
  handler: vi.fn(),
  createInvitation: vi.fn(),
  audits: [] as { summary: string }[],
  openBillingInvites: [] as { invitationId: string; email: string; expiresAt: Date }[],
}));

vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ cookie: 'session=abc', origin: 'http://portal.test' }),
  cookies: async () => ({ set: () => undefined }),
}));
vi.mock('@/server/env', () => ({ env: { BETTER_AUTH_URL: 'http://portal.test' } }));
vi.mock('@/server/session', () => ({
  getSession: async () => ({
    user: { id: 'user-1', email: 'maya@example.com', name: 'Maya Chen' },
    session: {},
  }),
}));
vi.mock('@/server/orgs', () => ({ isActiveOrgMember: async () => state.member }));
vi.mock('@/server/auth', () => ({
  auth: { handler: state.handler, api: { createInvitation: state.createInvitation } },
}));
vi.mock('@/server/db', () => {
  const chain = (result: () => unknown) => {
    const link: Record<string, unknown> = {};
    for (const name of ['from', 'where', 'innerJoin', 'orderBy']) link[name] = () => link;
    link.limit = async () => result();
    link.then = (resolve: (value: unknown) => unknown) => resolve(result());
    return link;
  };
  return {
    db: {
      select: () =>
        chain(() => {
          expect(requestOrg()).toBe(ORG);
          return state.rows;
        }),
      update: () => ({
        set: (set: unknown) => ({
          where: async (where: unknown) => {
            expect(requestOrg()).toBe(ORG);
            state.updates.push({ set, where });
          },
        }),
      }),
    },
  };
});
vi.mock('@/server/billing/runtime', () => ({ billingRuntime: () => ({ mode: 'test_gateway' }) }));
vi.mock('@/server/billing/context', () => ({
  getBillingContext: async () => {
    bindOrg(ORG);
    return {
      org: { id: ORG, name: 'Org', slug: 'org', role: 'owner' },
      rt: { mode: 'test_gateway', db: {} },
      session: { user: { id: 'user-1', email: 'maya@example.com', name: 'Maya Chen' } },
      access: {
        isOwner: true,
        isAdmin: false,
        isBillingManager: false,
        canView: true,
        canManage: true,
        canStartTrial: true,
        canAssignManagers: true,
        ownerName: 'Maya Chen',
      },
      actor: { userId: 'user-1', label: 'Maya Chen' },
      emailVerified: true,
      timeZone: 'UTC',
    };
  },
}));
vi.mock('@kitstak/billing/server', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  inviteEmailStatus: async () => 'sent',
  listBillingInvites: async () => state.openBillingInvites,
  checkBillingInvite: async (_db: unknown, input: { email: string }) => ({
    ok: true,
    data: { email: input.email.trim().toLowerCase() },
  }),
  recordAudit: async (_db: unknown, entry: { summary: string }) => {
    state.audits.push(entry);
  },
}));

const { resendInviteBody } = await import('./invite-resend');
const { resendInvitationAction } = await import('./auth-relay-actions');
const { inviteBillingManagerAction, resendBillingInviteAction } = await import('./billing-actions');

beforeEach(() => {
  state.member = true;
  state.rows = [];
  state.updates = [];
  state.audits = [];
  state.openBillingInvites = [];
  state.handler.mockReset();
  state.createInvitation.mockReset();
});

describe('resendInviteBody', () => {
  it('asks for the same address, role and team, with no resend flag', () => {
    const body = resendInviteBody({
      id: OLD_ID,
      email: ' Pat@Example.com ',
      role: 'member',
      teamId: 'team-1',
      organizationId: ORG,
    });
    expect(body).toEqual({
      email: 'pat@example.com',
      role: ['member'],
      organizationId: ORG,
      teamId: 'team-1',
    });
    expect(body).not.toHaveProperty('resend');
  });

  it('keeps every part of a role list, and reads a missing role as member', () => {
    expect(
      resendInviteBody({
        id: OLD_ID,
        email: 'a@b.co',
        role: 'warehouse, billing',
        teamId: null,
        organizationId: ORG,
      }).role,
    ).toEqual(['warehouse', 'billing']);
    expect(
      resendInviteBody({ id: OLD_ID, email: 'a@b.co', role: null, teamId: null, organizationId: ORG }).role,
    ).toEqual(['member']);
  });
});

describe('Resend in Organization settings', () => {
  it('calls the invite endpoint again with the caller session, then cancels the old invite', async () => {
    state.rows = [
      { id: OLD_ID, email: 'pat@example.com', role: 'viewer', teamId: null, organizationId: ORG },
    ];
    state.handler.mockResolvedValueOnce(Response.json({ id: NEW_ID }));
    const result = await resendInvitationAction({ invitationId: OLD_ID, organizationId: ORG });

    expect(result).toEqual({ ok: true, error: null, delivery: 'sent' });
    expect(state.handler).toHaveBeenCalledTimes(1);
    const request = state.handler.mock.calls[0]?.[0] as Request;
    expect(new URL(request.url).pathname).toBe('/api/auth/organization/invite-member');
    expect(request.headers.get('cookie')).toBe('session=abc');
    expect(await request.json()).toEqual({ email: 'pat@example.com', role: ['viewer'], organizationId: ORG });
    expect(requestOrg()).toBeUndefined();
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]?.set).toEqual({ status: 'canceled' });
  });

  it('shows the endpoint refusal as it is, and cancels nothing', async () => {
    state.rows = [
      { id: OLD_ID, email: 'books@example.com', role: 'billing', teamId: null, organizationId: ORG },
    ];
    state.handler.mockResolvedValueOnce(
      Response.json(
        { code: 'BILLING_ROLE_OWNER_ONLY', message: 'Only an owner can add or remove a billing manager.' },
        { status: 403 },
      ),
    );
    const result = await resendInvitationAction({ invitationId: OLD_ID, organizationId: ORG });
    expect(result).toEqual({
      ok: false,
      error: {
        status: 403,
        code: 'BILLING_ROLE_OWNER_ONLY',
        message: 'Only an owner can add or remove a billing manager.',
      },
    });
    expect(state.updates).toEqual([]);
  });

  it('a person outside the organization learns nothing and nothing is sent', async () => {
    state.member = false;
    state.rows = [
      { id: OLD_ID, email: 'pat@example.com', role: 'viewer', teamId: null, organizationId: ORG },
    ];
    const result = await resendInvitationAction({ invitationId: OLD_ID, organizationId: ORG });
    expect(result.ok).toBe(false);
    expect(result.error?.message).toBe('That invite is no longer open. Reload the page.');
    expect(state.handler).not.toHaveBeenCalled();
  });

  it('an invite that is no longer open is said so', async () => {
    const result = await resendInvitationAction({ invitationId: OLD_ID, organizationId: ORG });
    expect(result.error?.code).toBe('INVITATION_NOT_FOUND');
    expect(state.handler).not.toHaveBeenCalled();
  });
});

describe('Resend on the Billing team page', () => {
  it('sends a billing invite again with no resend flag, and cancels the old one', async () => {
    state.openBillingInvites = [{ invitationId: OLD_ID, email: 'books@example.com', expiresAt: new Date() }];
    state.createInvitation.mockImplementationOnce(async () => {
      expect(requestActor()).toBe('user-1');
      return { id: NEW_ID };
    });
    const result = await resendBillingInviteAction(ORG, { invitationId: OLD_ID });

    expect(result).toEqual({ ok: true, data: { email: 'books@example.com', delivery: 'sent' } });
    expect(requestActor()).toBeUndefined();
    expect(state.createInvitation).toHaveBeenCalledTimes(1);
    const body = (state.createInvitation.mock.calls[0]?.[0] as { body: Record<string, unknown> }).body;
    expect(body).toEqual({ email: 'books@example.com', role: 'billing', organizationId: ORG });
    expect(requestOrg()).toBeUndefined();
    expect(state.updates).toHaveLength(1);
    expect(state.audits.map((entry) => entry.summary)).toEqual([
      'Maya Chen sent the billing invite to books@example.com again.',
    ]);
  });

  it('only reaches an open billing invite', async () => {
    const result = await resendBillingInviteAction(ORG, { invitationId: OLD_ID });
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(state.createInvitation).not.toHaveBeenCalled();
  });

  it('sending a billing invite to an address with one open also makes a new invite, so the email goes out', async () => {
    state.createInvitation.mockImplementationOnce(async () => {
      expect(requestActor()).toBe('user-1');
      return { id: NEW_ID };
    });
    const result = await inviteBillingManagerAction(ORG, { email: 'books@example.com' });
    expect(result.ok).toBe(true);
    const body = (state.createInvitation.mock.calls[0]?.[0] as { body: Record<string, unknown> }).body;
    expect(body).not.toHaveProperty('resend');
  });
});
