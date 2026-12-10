/**
 * F-46: WMS leftovers from the Nov 28 E2E.
 *   KS-09  Add user for an address with a billing only invite said "A user with this email already exists".
 *   KS-13  The PO side panel said Client None while the order details named the client.
 *   KS-14  A vendor address with no street line read "No address on file".
 *   KS-18  /returns was a 404.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invitation, member, user } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { users } from '@/server/db/schema';
import { EMAIL_TAKEN_MESSAGE, refusedEmailMessage, userInfoSchemaFor } from '@/lib/grid-defs/admin/users';
import { clientNameOf } from '@/components/receiving/wizard/po-form-model';
import { hasAddress } from '@/components/shared/address-model';
import nextConfig, { buildAliasRedirects, PATH_ALIASES } from '../../../next.config';
import { assignRole, seededDb, type SeededDb } from '../foundation-f3/fixtures';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { buildAuthContext } = await import('@/server/auth/context');
const { warehouseOrgId } = await import('@/server/auth/credentials');
const { createUser, OUTSIDE_ACCOUNT_MESSAGE, PENDING_INVITE_MESSAGE } =
  await import('@/server/repositories/users');

const ACTOR = { userId: null, source: 'test' } as const;
const PASSWORD = 'Typed-By-Admin-2026!x';

async function adminAuth(db: SeededDb['db'], adminId: string) {
  const [row] = await db.select().from(users).where(eq(users.id, adminId)).limit(1);
  if (!row) throw new Error('missing admin fixture');
  return await buildAuthContext(db, {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    userType: row.userType,
    allClients: row.allClients,
    isApiUser: row.isApiUser,
    sessionId: 's-test',
    sessionVersion: row.sessionVersion,
    sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    orgId: '00000000-0000-4000-8000-000000000000',
    orgName: 'KitStak',
    orgSlug: 'kitstak',
    tenantSchema: 'wms',
  });
}

function saveInput(email: string, roleId: string) {
  return {
    firstName: 'Bill',
    lastName: 'Payer',
    email,
    userType: 'Operation' as const,
    sendWelcomeEmail: false,
    isActive: true,
    password: PASSWORD,
    confirmPassword: PASSWORD,
    roleIds: [roleId],
    warehouseIds: [current.ids.wh1],
    allClients: true,
    clientIds: [],
  };
}

/** A KitStak account that belongs to no member row of this warehouse's organization. */
async function outsideAccount(email: string): Promise<void> {
  await current.db.insert(user).values({ id: randomUUID(), name: 'Bill Payer', email });
}

describe('KS-09: Add user says why an address with its own account cannot be added', () => {
  afterEach(async () => {
    await current.close();
  });

  it('an open invite (for example billing only) says to wait for them to accept it', async () => {
    current = await seededDb();
    const auth = await adminAuth(current.db, current.ids.admin);
    await assignRole(current, current.ids.viewer, 'f46-a', []);
    await outsideAccount('billing@team.example');
    // An owner, who may resend it. Anyone else reads that only an owner can (resend-billing-invite-owner.test.ts).
    const orgId = await warehouseOrgId(current.db);
    await current.db
      .update(member)
      .set({ role: 'owner' })
      .where(and(eq(member.organizationId, orgId), eq(member.userId, current.ids.admin)));
    await current.db.insert(invitation).values({
      organizationId: orgId,
      email: 'Billing@Team.example',
      role: 'billing',
      status: 'pending',
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
      inviterId: current.ids.admin,
    });
    await expect(
      createUser(current.db, auth, ACTOR, saveInput('billing@team.example', 'role-f46-a')),
    ).rejects.toThrow(PENDING_INVITE_MESSAGE);
  });

  it('with no invite it still says to invite them first', async () => {
    current = await seededDb();
    const auth = await adminAuth(current.db, current.ids.admin);
    await assignRole(current, current.ids.viewer, 'f46-b', []);
    await outsideAccount('stranger@team.example');
    await expect(
      createUser(current.db, auth, ACTOR, saveInput('stranger@team.example', 'role-f46-b')),
    ).rejects.toThrow(OUTSIDE_ACCOUNT_MESSAGE);
  });
});

describe('KS-09: the wizard shows the reason the server gave', () => {
  const values = {
    firstName: 'A',
    lastName: 'B',
    email: 'Billing@team.example',
    userType: 'Operation',
    password: 'Aa1!aaaaaaaa',
    confirmPassword: 'Aa1!aaaaaaaa',
    sendWelcomeEmail: false,
    isActive: true,
  };

  it('keeps the server reason, and says "already exists" only with no reason', () => {
    expect(refusedEmailMessage([PENDING_INVITE_MESSAGE])).toBe(PENDING_INVITE_MESSAGE);
    expect(refusedEmailMessage(['', OUTSIDE_ACCOUNT_MESSAGE])).toBe(OUTSIDE_ACCOUNT_MESSAGE);
    expect(refusedEmailMessage(undefined)).toBe(EMAIL_TAKEN_MESSAGE);
    expect(refusedEmailMessage([])).toBe(EMAIL_TAKEN_MESSAGE);
  });

  it('the step 1 schema flags a refused address with its reason', () => {
    const issue = (taken: ReadonlyMap<string, string> | ReadonlySet<string>) =>
      userInfoSchemaFor(false, undefined, taken)
        .safeParse(values)
        .error?.issues.find((i) => i.path[0] === 'email')?.message;
    expect(issue(new Map([['billing@team.example', PENDING_INVITE_MESSAGE]]))).toBe(PENDING_INVITE_MESSAGE);
    expect(issue(new Map([['billing@team.example', '']]))).toBe(EMAIL_TAKEN_MESSAGE);
    expect(issue(new Set(['billing@team.example']))).toBe(EMAIL_TAKEN_MESSAGE);
  });
});

describe('KS-13: the PO side panel names the client', () => {
  const clients = [{ id: 'c-1', name: 'BG-TEST Client' }];

  it('names a client that came in as a default, with no label', () => {
    expect(clientNameOf({ clientId: 'c-1', clientLabel: '' }, clients)).toBe('BG-TEST Client');
  });

  it('falls back to the picked label, then to None', () => {
    expect(clientNameOf({ clientId: 'c-9', clientLabel: 'Picked' }, clients)).toBe('Picked');
    expect(clientNameOf({ clientId: 'c-1', clientLabel: '' }, undefined)).toBe('None');
    expect(clientNameOf({ clientId: '', clientLabel: '' }, clients)).toBe('None');
  });
});

describe('KS-14: a vendor address without a street line still shows', () => {
  it('counts any filled place field, but not a default country alone', () => {
    expect(hasAddress({ city: 'Dallas', state: 'TX', country: 'US' })).toBe(true);
    expect(hasAddress({ name: 'Acme receiving', country: 'US' })).toBe(true);
    expect(hasAddress({ line1: '1 Main' })).toBe(true);
    expect(hasAddress({ line1: '', city: '  ', country: 'US' })).toBe(false);
    expect(hasAddress(null)).toBe(false);
  });
});

describe('KS-18: /returns goes to the returns list', () => {
  it('redirects /returns and its sub paths to Orders > Returns', () => {
    expect(buildAliasRedirects(PATH_ALIASES, () => true)).toEqual([
      { source: '/returns', destination: '/orders/returns', permanent: false },
      { source: '/returns/:path*', destination: '/orders/returns/:path*', permanent: false },
    ]);
  });

  it('only once the returns page exists', () => {
    const seen: string[] = [];
    expect(buildAliasRedirects(PATH_ALIASES, (route) => (seen.push(route), false))).toEqual([]);
    expect(seen).toEqual(['/orders/returns', '/orders/returns']);
  });

  it('the real app has the returns page', () => {
    expect(buildAliasRedirects().map((r) => r.source)).toEqual(['/returns', '/returns/:path*']);
  });

  it('the app serves /returns next to the /fulfillment redirects', async () => {
    const sources = ((await nextConfig.redirects?.()) ?? []).map((rule) => rule.source);
    expect(sources).toEqual(expect.arrayContaining(['/returns', '/returns/:path*', '/fulfillment/orders']));
  });
});
